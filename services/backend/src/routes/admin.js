const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { logActivity, verifyActivityChain } = require('../utils/activityLog');
const { getLocalIPs, getPrimaryLocalIP } = require('../utils/network');
const clientTracker = require('../utils/clientTracker');
const { isDeviceOnline } = require('../utils/labDevices');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

router.use(requireAdmin);

// -------------------- Diagnostics / support bundle --------------------
// One-click export like VS Code/Slack "Export diagnostics": versions,
// platform, DB integrity + counts, redacted log tails. Admin-only,
// generated locally, nothing uploaded automatically.
router.get('/diagnostics', (req, res) => {
  const { buildDiagnostics } = require('../utils/diagnostics');
  const bundle = buildDiagnostics(db);
  logActivity('admin', 'DIAGNOSTICS_EXPORTED', '', req.ip);
  res.setHeader('Content-Disposition', `attachment; filename="proctify-diagnostics-${bundle.version}.json"`);
  res.json(bundle);
});

// -------------------- Server / Network status --------------------
router.get('/server-status', (req, res) => {
  const clients = clientTracker.getUniqueClients();
  // Header count must match Laboratory: approved, active PCs with a fresh
  // heartbeat. connectedClients only counts student exam/lobby sockets, so
  // idle online PCs read as 0 in the header while Laboratory showed them online.
  const onlinePcs = db.prepare(
    'SELECT last_heartbeat FROM kiosk_devices WHERE approved = 1 AND is_active = 1'
  ).all().filter((d) => isDeviceOnline(d)).length;
  res.json({
    status: 'online',
    localIPs: getLocalIPs(),
    primaryIP: getPrimaryLocalIP(),
    port: process.env.PORT || 3000,
    connectedClients: clients.length,
    onlinePcs,
    clients,
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

// -------------------- School profile --------------------
router.put('/profile', requireFacultyScope, (req, res) => {
  const { full_name, school_name } = req.body;
  const admin = db.prepare('SELECT * FROM admin WHERE id = ?').get(req.admin.id);
  db.prepare(`UPDATE admin SET full_name = ?, school_name = ?, updated_at = datetime('now') WHERE id = ?`).run(
    full_name || admin.full_name,
    school_name || admin.school_name,
    req.admin.id
  );
  logActivity('admin', 'PROFILE_UPDATED', '', req.ip);
  res.json({ message: 'Profile updated.' });
});

router.post('/logo', requireFacultyScope, upload.single('logo'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No logo file uploaded.' });
  if (!req.file.mimetype || !req.file.mimetype.startsWith('image/')) {
    return res.status(400).json({ error: 'Logo must be an image file.' });
  }
  if (req.file.size > 2 * 1024 * 1024) {
    return res.status(400).json({ error: 'Logo must be smaller than 2 MB.' });
  }
  const base64 = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
  db.prepare(`UPDATE admin SET school_logo = ?, updated_at = datetime('now') WHERE id = ?`).run(base64, req.admin.id);
  logActivity('admin', 'LOGO_UPDATED', '', req.ip);
  res.json({ message: 'Logo updated.', school_logo: base64 });
});

// -------------------- Activity log --------------------
router.get('/activity-log/verify', requireFacultyScope, (req, res) => {
  res.json(verifyActivityChain());
});

router.get('/activity-log', requireFacultyScope, (req, res) => {
  const { limit = 100 } = req.query;
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 1000);
  const rows = db.prepare('SELECT * FROM activity_log ORDER BY created_at DESC LIMIT ?').all(safeLimit);
  res.json({ log: rows });
});

// -------------------- Backup / Restore --------------------
// Keep backups inside CBT_DATA_DIR so they survive application updates.
const { DATA_DIR: ADMIN_DATA_DIR } = db;
const BACKUP_DIR = path.join(ADMIN_DATA_DIR, 'backups');
if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });

router.post('/backup', requireFacultyScope, (req, res) => {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(BACKUP_DIR, `cbt-backup-${timestamp}.db`);

  try {
    db.backup(backupPath)
      .then(() => {
        logActivity('admin', 'DATABASE_BACKUP_CREATED', backupPath, req.ip);
        res.json({ message: 'Backup created successfully.', file: path.basename(backupPath) });
      })
      .catch((err) => {
        console.error(err);
        res.status(500).json({ error: 'Backup failed.' });
      });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Backup failed.' });
  }
});

router.get('/backups', requireFacultyScope, (req, res) => {
  const files = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith('.db'))
    .map((f) => {
      const stat = fs.statSync(path.join(BACKUP_DIR, f));
      return { name: f, size: stat.size, createdAt: stat.birthtime };
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ backups: files });
});

router.get('/backups/:filename/download', requireFacultyScope, (req, res) => {
  const safeName = path.basename(req.params.filename);
  const filePath = path.join(BACKUP_DIR, safeName);
  if (!safeName.endsWith('.db') || !filePath.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Backup not found.' });
  }
  res.download(filePath);
});

// Restore: replace live DB with an uploaded backup file. Requires app restart to take effect cleanly.
router.post('/restore', requireFacultyScope, upload.single('backup'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No backup file uploaded.' });
  if (!req.file.originalname.toLowerCase().endsWith('.db')) {
    return res.status(400).json({ error: 'Backup file must be a .db file.' });
  }

  // Validate before staging: must be a real SQLite database, pass an
  // integrity check, and contain the expected core tables. A renamed or
  // crafted file must never silently replace the live database.
  const header = req.file.buffer.subarray(0, 16).toString('utf8');
  if (!header.startsWith('SQLite format 3')) {
    return res.status(400).json({ error: 'Backup file is not a valid SQLite database.' });
  }
  const os = require('os');
  const tmpPath = path.join(os.tmpdir(), `cbt-restore-check-${Date.now()}.db`);
  try {
    fs.writeFileSync(tmpPath, req.file.buffer);
    const Database = require('better-sqlite3');
    const check = new Database(tmpPath, { readonly: true });
    try {
      const integrity = check.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') {
        return res.status(400).json({ error: 'Backup database failed its integrity check.' });
      }
      const tables = new Set(
        check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
      );
      for (const required of ['admin', 'students', 'exams', 'exam_attempts']) {
        if (!tables.has(required)) {
          return res.status(400).json({ error: `Backup is missing the "${required}" table; refusing to restore.` });
        }
      }
    } finally {
      check.close();
    }
  } catch (err) {
    console.error(err);
    return res.status(400).json({ error: 'Backup file could not be validated as a database.' });
  } finally {
    try { fs.unlinkSync(tmpPath); } catch (e) {}
  }

  try {
    const { DB_PATH } = require('../db/db');
    // Keep a safety copy of the current database before any restore.
    if (fs.existsSync(DB_PATH)) {
      const safety = path.join(BACKUP_DIR, `cbt-pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
      fs.copyFileSync(DB_PATH, safety);
    }
    const restorePath = DB_PATH + '.restore-pending';
    fs.writeFileSync(restorePath, req.file.buffer);
    logActivity(req.admin.username || 'admin', 'DATABASE_RESTORE_STAGED', restorePath, req.ip);
    res.json({
      message:
        'Backup uploaded and staged successfully. Please restart the server for the restore to take effect (this prevents data corruption while the app is running).',
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to stage restore.' });
  }
});

// -------------------- Data retention (preview + policy config; no permanent purge) --------------------
router.get('/retention/preview', (req, res) => {
  const activeExams = db.prepare(`SELECT COUNT(*) as c FROM exam_attempts WHERE status = 'in_progress'`).get().c;
  const policies = db.prepare('SELECT * FROM retention_policies ORDER BY entity').all();
  const cutoff = (days) => new Date(Date.now() - days * 86400000).toISOString();
  const counts = {
    students: db.prepare('SELECT COUNT(*) as c FROM students').get().c,
    questions: db.prepare('SELECT COUNT(*) as c FROM questions').get().c,
    exams: db.prepare('SELECT COUNT(*) as c FROM exams').get().c,
    attempts_total: db.prepare('SELECT COUNT(*) as c FROM exam_attempts').get().c,
    attempts_submitted: db.prepare(`SELECT COUNT(*) as c FROM exam_attempts WHERE status IN ('submitted','auto_submitted')`).get().c,
    attempts_in_progress: activeExams,
    certificates: db.prepare('SELECT COUNT(*) as c FROM certificates').get().c,
    activity_log: db.prepare('SELECT COUNT(*) as c FROM activity_log').get().c,
    kiosk_devices: db.prepare('SELECT COUNT(*) as c FROM kiosk_devices').get().c,
    backups: fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db')).length,
  };
  const attemptPolicy = policies.find((p) => p.entity === 'exam_attempts');
  const days = attemptPolicy ? attemptPolicy.retention_days : 365;
  const eligibleAttempts = db.prepare(
    `SELECT COUNT(*) as c FROM exam_attempts WHERE status IN ('submitted','auto_submitted') AND datetime(started_at) < datetime(?)`
  ).get(cutoff(days)).c;
  res.json({
    activeExams,
    counts,
    policies,
    eligible: { exam_attempts: eligibleAttempts, retention_days: days },
    note: 'Preview only. No records are deleted. Purge requires explicit confirmation and is not enabled.',
  });
});

router.get('/retention/policies', (req, res) => {
  res.json({ policies: db.prepare('SELECT * FROM retention_policies ORDER BY entity').all() });
});

router.put('/retention/policies/:entity', requireFacultyScope, (req, res) => {
  const { retention_days, enabled } = req.body || {};
  const existing = db.prepare('SELECT * FROM retention_policies WHERE entity = ?').get(req.params.entity);
  if (!existing) return res.status(404).json({ error: 'Policy not found.' });
  if (retention_days !== undefined) {
    const n = Number(retention_days);
    if (!Number.isInteger(n) || n < 1) return res.status(400).json({ error: 'retention_days must be a positive integer.' });
  }
  db.prepare(`UPDATE retention_policies SET retention_days = COALESCE(?, retention_days), enabled = COALESCE(?, enabled), updated_at = datetime('now') WHERE entity = ?`)
    .run(retention_days === undefined ? null : Number(retention_days), enabled === undefined ? null : (enabled ? 1 : 0), req.params.entity);
  logActivity('admin', 'RETENTION_POLICY_UPDATED', req.params.entity, req.ip);
  res.json({ message: 'Policy updated.' });
});

router.post('/retention/plan', requireFacultyScope, (req, res) => {
  const activeExams = db.prepare(`SELECT COUNT(*) as c FROM exam_attempts WHERE status = 'in_progress'`).get().c;
  if (activeExams > 0) {
    return res.status(409).json({ error: 'Cannot plan purge while an exam is in progress.' });
  }
  const { entity, confirm } = req.body || {};
  if (confirm !== true) {
    return res.status(400).json({ error: 'confirm must be true to generate a purge plan.' });
  }
  const policy = db.prepare('SELECT * FROM retention_policies WHERE entity = ?').get(entity);
  if (!policy) return res.status(404).json({ error: 'Unknown entity.' });
  const cutoff = new Date(Date.now() - policy.retention_days * 86400000).toISOString();
  let ids = [];
  if (entity === 'exam_attempts') {
    ids = db.prepare(`SELECT id FROM exam_attempts WHERE status IN ('submitted','auto_submitted') AND datetime(started_at) < datetime(?) LIMIT 1000`).all(cutoff).map((r) => r.id);
  } else if (entity === 'activity_log') {
    ids = db.prepare(`SELECT id FROM activity_log WHERE datetime(created_at) < datetime(?) LIMIT 1000`).all(cutoff).map((r) => r.id);
  }
  logActivity('admin', 'RETENTION_PURGE_PLANNED', `${entity} count=${ids.length}`, req.ip);
  res.json({ entity, retention_days: policy.retention_days, cutoff, candidate_count: ids.length, candidate_ids: ids, note: 'Dry-run plan only. No records deleted.' });
});

module.exports = router;
