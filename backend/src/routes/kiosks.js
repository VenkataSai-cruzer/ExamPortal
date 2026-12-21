const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../middleware/auth');

const router = express.Router();
router.use(requireAdmin);

const { DATA_DIR } = db;
const RELEASES_DIR = path.join(DATA_DIR, 'kiosk-releases');
const DEPLOYMENTS_DIR = path.join(DATA_DIR, 'deployments');
if (!fs.existsSync(RELEASES_DIR)) fs.mkdirSync(RELEASES_DIR, { recursive: true });
if (!fs.existsSync(DEPLOYMENTS_DIR)) fs.mkdirSync(DEPLOYMENTS_DIR, { recursive: true });

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 500 * 1024 * 1024 } });

// ---------- Helpers ----------
function sha256Buffer(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function hasActiveExam() {
  return db.prepare(`SELECT COUNT(*) as c FROM exam_attempts WHERE status = 'in_progress'`).get().c > 0;
}

// ---------- Devices ----------
router.get('/devices', (req, res) => {
  const rows = db.prepare(`SELECT id, device_id, hostname, device_label, ip_address, app_version, os_info, is_active, approved, registration_status, last_heartbeat, last_seen_ip, created_at, updated_at FROM kiosk_devices ORDER BY last_heartbeat DESC, created_at DESC`).all();
  const now = Date.now();
  const devices = rows.map((d) => {
    const hb = d.last_heartbeat ? new Date(d.last_heartbeat + 'Z').getTime() : 0;
    const online = hb > 0 && (now - hb) < 90000; // 90s
    return { ...d, online };
  });
  res.json({ devices });
});

router.get('/devices/:id', (req, res) => {
  const d = db.prepare(`SELECT id, device_id, hostname, device_label, ip_address, app_version, os_info, is_active, approved, registration_status, last_heartbeat, last_seen_ip, created_at, updated_at FROM kiosk_devices WHERE id = ?`).get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Device not found.' });
  const updates = db.prepare(`SELECT * FROM kiosk_update_results WHERE device_id = ? ORDER BY created_at DESC LIMIT 20`).all(d.device_id);
  res.json({ device: d, updates });
});

router.patch('/devices/:id', requireFacultyScope, (req, res) => {
  const d = db.prepare('SELECT * FROM kiosk_devices WHERE id = ?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Device not found.' });
  const { device_label, is_active, registration_status, approved } = req.body || {};
  const wasApproved = !!d.approved;
  db.prepare(`UPDATE kiosk_devices SET device_label = COALESCE(?, device_label), is_active = COALESCE(?, is_active), registration_status = COALESCE(?, registration_status), approved = COALESCE(?, approved), updated_at = datetime('now') WHERE id = ?`)
    .run(device_label ?? null, (is_active === undefined ? null : (is_active ? 1 : 0)), registration_status ?? null, (approved === undefined ? null : (approved ? 1 : 0)), req.params.id);
  if (approved === true && !wasApproved) {
    logActivity('admin', 'KIOSK_DEVICE_APPROVED', `id=${req.params.id} device_id=${d.device_id}`, req.ip);
  } else {
    logActivity('admin', 'KIOSK_DEVICE_UPDATED', `id=${req.params.id}`, req.ip);
  }
  res.json({ message: 'Device updated.' });
});

router.delete('/devices/:id', requireFacultyScope, (req, res) => {
  const d = db.prepare('SELECT * FROM kiosk_devices WHERE id = ?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Device not found.' });
  db.prepare('DELETE FROM kiosk_devices WHERE id = ?').run(req.params.id);
  logActivity('admin', 'KIOSK_DEVICE_DELETED', d.device_id, req.ip);
  res.json({ message: 'Device deleted.' });
});

// ---------- Releases ----------
router.get('/releases', (req, res) => {
  const rows = db.prepare(`SELECT id, version, filename, checksum, size_bytes, is_approved, notes, uploaded_by, uploaded_at FROM kiosk_releases ORDER BY uploaded_at DESC`).all();
  res.json({ releases: rows });
});

router.post('/releases', requireFacultyScope, upload.single('installer'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Installer file is required.' });
  const version = (req.body.version || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(version) || version.includes('..')) {
    return res.status(400).json({ error: 'Version must be 1-32 characters: letters, digits, dot, dash, underscore.' });
  }
  const notes = req.body.notes || null;
  const checksum = sha256Buffer(req.file.buffer);
  const filename = `CBT-Kiosk-${version}.exe`;
  const filepath = path.join(RELEASES_DIR, filename);
  try {
    fs.writeFileSync(filepath, req.file.buffer);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to store installer.' });
  }
  try {
    const result = db.prepare(`INSERT INTO kiosk_releases (version, filename, filepath, checksum, size_bytes, is_approved, notes, uploaded_by) VALUES (?,?,?,?,?,?,?,?)`)
      .run(version, filename, filepath, checksum, req.file.size, 0, notes, req.admin.id);
    logActivity('admin', 'KIOSK_RELEASE_UPLOADED', `${version} (${checksum})`, req.ip);
    res.status(201).json({ id: result.lastInsertRowid, version, checksum });
  } catch (err) {
    // cleanup file on db failure
    try { fs.unlinkSync(filepath); } catch (_) {}
    res.status(409).json({ error: 'Version already exists or invalid.' });
  }
});

router.patch('/releases/:id', requireFacultyScope, (req, res) => {
  const r = db.prepare('SELECT * FROM kiosk_releases WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Release not found.' });
  const { is_approved, notes } = req.body || {};
  if (is_approved && r.uploaded_by === req.admin.id) {
    return res.status(403).json({ error: 'The uploader cannot approve their own kiosk release. Another administrator must approve it.' });
  }
  db.prepare(`UPDATE kiosk_releases SET is_approved = COALESCE(?, is_approved), notes = COALESCE(?, notes) WHERE id = ?`)
    .run(is_approved === undefined ? null : (is_approved ? 1 : 0), notes ?? null, req.params.id);
  logActivity('admin', 'KIOSK_RELEASE_UPDATED', `id=${req.params.id} approved=${is_approved}`, req.ip);
  res.json({ message: 'Release updated.' });
});

router.delete('/releases/:id', requireFacultyScope, (req, res) => {
  const r = db.prepare('SELECT * FROM kiosk_releases WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Release not found.' });
  try { if (fs.existsSync(r.filepath)) fs.unlinkSync(r.filepath); } catch (_) {}
  db.prepare('DELETE FROM kiosk_releases WHERE id = ?').run(req.params.id);
  logActivity('admin', 'KIOSK_RELEASE_DELETED', r.version, req.ip);
  res.json({ message: 'Release deleted.' });
});

// ---------- Deployments ----------
router.get('/deployments', (req, res) => {
  const rows = db.prepare(`SELECT * FROM deployments ORDER BY started_at DESC LIMIT 50`).all();
  res.json({ deployments: rows });
});

router.post('/deployments', requireFacultyScope, upload.single('package'), (req, res) => {
  if (hasActiveExam()) {
    return res.status(409).json({ error: 'Cannot deploy while an examination is running.' });
  }
  const version = (req.body.version || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(version) || version.includes('..')) {
    return res.status(400).json({ error: 'Version must be 1-32 characters: letters, digits, dot, dash, underscore.' });
  }
  const notes = req.body.release_notes || null;

  // Create verified DB backup (keep inside CBT_DATA_DIR so it survives updates)
  const backupDir = path.join(DATA_DIR, 'backups');
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `cbt-predeploy-${timestamp}.db`);

  const perform = async () => {
    try {
      await db.backup(backupPath);
    } catch (err) {
      throw new Error('Database backup failed: ' + (err && err.message));
    }
    let packagePath = null;
    let packageChecksum = null;
    if (req.file) {
      packageChecksum = sha256Buffer(req.file.buffer);
      const safeName = `release-${version}-${timestamp}.zip`;
      packagePath = path.join(DEPLOYMENTS_DIR, safeName);
      fs.writeFileSync(packagePath, req.file.buffer);
    }
    const result = db.prepare(`INSERT INTO deployments (version, release_notes, package_path, package_checksum, status, performed_by, performer_name, backup_ref, migration_status, health_result) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(version, notes, packagePath, packageChecksum, 'backed_up', req.admin.id, req.admin.username || 'admin', path.basename(backupPath), 'pending', 'pending');
    logActivity('admin', 'DEPLOYMENT_CREATED', `${version} backup=${path.basename(backupPath)}`, req.ip);
    return { id: result.lastInsertRowid, backup: path.basename(backupPath) };
  };

  perform().then((out) => {
    res.status(201).json({ message: 'Deployment recorded and database backed up. Apply application files manually or via deployment script, then mark healthy.', ...out });
  }).catch((err) => {
    res.status(500).json({ error: err.message });
  });
});

router.patch('/deployments/:id', requireFacultyScope, (req, res) => {
  const d = db.prepare('SELECT * FROM deployments WHERE id = ?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Deployment not found.' });
  const { status, migration_status, health_result, rollback_status, error_message } = req.body || {};
  db.prepare(`UPDATE deployments SET status = COALESCE(?, status), migration_status = COALESCE(?, migration_status), health_result = COALESCE(?, health_result), rollback_status = COALESCE(?, rollback_status), error_message = COALESCE(?, error_message), finished_at = CASE WHEN ? IN ('healthy','failed','rolled_back') THEN datetime('now') ELSE finished_at END WHERE id = ?`)
    .run(status ?? null, migration_status ?? null, health_result ?? null, rollback_status ?? null, error_message ?? null, status ?? d.status, req.params.id);
  res.json({ message: 'Deployment updated.' });
});

router.post('/deployments/:id/rollback', requireFacultyScope, (req, res) => {
  const d = db.prepare('SELECT * FROM deployments WHERE id = ?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Deployment not found.' });
  if (!d.backup_ref) return res.status(400).json({ error: 'No backup reference for this deployment.' });
  db.prepare(`UPDATE deployments SET rollback_status = 'requested', status = 'rolled_back' WHERE id = ?`).run(req.params.id);
  logActivity('admin', 'DEPLOYMENT_ROLLBACK_REQUESTED', `id=${req.params.id} backup=${d.backup_ref}`, req.ip);
  res.json({ message: `Rollback recorded. Restore database from backup ${d.backup_ref} via backup/restore procedure, then restart server.`, backup: d.backup_ref });
});

// ---------- Start Kiosk (on-demand) ----------
router.post('/start', (req, res) => {
  const { examId, planId } = req.body || {};
  if (!examId || !planId) return res.status(400).json({ error: 'examId and planId are required.' });
  const plan = db.prepare('SELECT * FROM seating_plans WHERE id = ? AND exam_id = ?').get(planId, examId);
  if (!plan) return res.status(404).json({ error: 'Seating plan not found.' });
  if (plan.status !== 'locked') return res.status(400).json({ error: 'Seating plan must be locked.' });
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });

  const assignments = db.prepare(`
    SELECT sa.*, s.admission_number, s.surname, s.first_name
    FROM seating_assignments sa JOIN students s ON s.id = sa.student_id
    WHERE sa.plan_id = ?
  `).all(planId);

  const io = req.app.get('io');
  const results = [];
  const expiresAt = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(); // 4h session

  // Pre-flight: determine online/approved state per assignment so the
  // transaction only touches devices that are eligible. This keeps the
  // transaction small and avoids emitting tokens for unavailable devices.
  const eligible = [];
  const ineligible = [];
  for (const a of assignments) {
    const dev = db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(a.device_id);
    const online = dev && dev.last_heartbeat && (Date.now() - new Date(dev.last_heartbeat + 'Z').getTime()) < 45000;
    if (!dev || !dev.is_active || !dev.approved) {
      ineligible.push({ deviceId: a.device_id, studentId: a.student_id, status: 'unavailable', reason: 'Device not approved or deactivated.' });
      continue;
    }
    if (!online) {
      ineligible.push({ deviceId: a.device_id, studentId: a.student_id, status: 'offline', reason: 'Device offline.' });
      continue;
    }
    eligible.push({ assignment: a, dev });
  }
  results.push(...ineligible);

  // Create device sessions, assignment tokens, and device commands in one
  // atomic transaction so a partial start cannot leave orphaned sessions or
  // commands if something fails partway through.
  const started = db.transaction(() => {
    const out = [];
    for (const { assignment: a, dev } of eligible) {
      const nonce = crypto.randomBytes(16).toString('hex');
      const token = jwt.sign({ deviceId: a.device_id, studentId: a.student_id, examId: Number(examId), nonce }, JWT_SECRET, { expiresIn: '4h' });
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      db.prepare(`INSERT INTO device_sessions (device_id, exam_id, student_id, assignment_token, status, expires_at, created_by) VALUES (?,?,?,?, 'pending', ?, ?)`).run(a.device_id, examId, a.student_id, tokenHash, expiresAt, req.admin.id);

      const cmdRes = db.prepare(`INSERT INTO device_commands (device_id, command, payload, status) VALUES (?,?,?, 'sent')`).run(a.device_id, 'START_KIOSK', JSON.stringify({ examId, examTitle: exam.title, studentId: a.student_id, admission: a.admission_number }));
      const commandId = cmdRes.lastInsertRowid;
      out.push({ deviceId: a.device_id, studentId: a.student_id, status: 'sent', assignmentToken: token, commandId });
    }
    return out;
  })();

  results.push(...started.map((r) => ({ deviceId: r.deviceId, studentId: r.studentId, status: r.status, assignmentToken: r.assignmentToken })));

  // Emit after commit so a successful response only happens when the DB
  // changes are durable.
  for (const r of started) {
    if (io) {
      io.to(`device:${r.deviceId}`).emit('kiosk:start', {
        commandId: r.commandId,
        examId: exam.id,
        examTitle: exam.title,
        studentId: r.studentId,
        admissionNumber: assignments.find((a) => a.device_id === r.deviceId).admission_number,
        studentName: `${assignments.find((a) => a.device_id === r.deviceId).surname} ${assignments.find((a) => a.device_id === r.deviceId).first_name}`,
        assignmentToken: r.assignmentToken,
        serverUrl: `${req.protocol}://${req.get('host')}`,
      });
    }
  }
  logActivity('admin', 'KIOSK_START', `exam=${examId} plan=${planId}`, req.ip);
  res.json({ results });
});

// ---------- Stop Exam ----------
router.post('/stop', (req, res) => {
  const { examId } = req.body || {};
  if (!examId) return res.status(400).json({ error: 'examId is required.' });
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });

  // finalize all in-progress attempts
  const attempts = db.prepare(`SELECT * FROM exam_attempts WHERE exam_id = ? AND status = 'in_progress'`).all(examId);
  const { finalizeAttempt } = require('../utils/finalizeAttempt');
  const finalized = [];
  for (const att of attempts) {
    try {
      const updated = finalizeAttempt(att.id, false);
      finalized.push({ attemptId: att.id, studentId: att.student_id, score: updated.correct_count });
    } catch (err) {
      finalized.push({ attemptId: att.id, studentId: att.student_id, error: err.message });
    }
  }

  // mark sessions stopped
  db.prepare(`UPDATE device_sessions SET status='stopped', stopped_at=datetime('now') WHERE exam_id = ? AND status IN ('pending','active')`).run(examId);

  const io = req.app.get('io');
  // broadcast to all devices assigned to this exam
  const sessions = db.prepare('SELECT DISTINCT device_id FROM device_sessions WHERE exam_id = ?').all(examId);
  for (const s of sessions) {
    const cmdRes = db.prepare(`INSERT INTO device_commands (device_id, command, payload, status) VALUES (?,?,?, 'sent')`).run(s.device_id, 'STOP_EXAM', JSON.stringify({ examId }));
    if (io) {
      io.to(`device:${s.device_id}`).emit('kiosk:stop', { commandId: cmdRes.lastInsertRowid, examId });
    }
  }
  logActivity('admin', 'EXAM_STOPPED', `exam=${examId} finalized=${finalized.length}`, req.ip);
  res.json({ message: 'Exam stopped.', finalizedCount: finalized.length, finalized });
});

// ---------- Device ack via REST fallback ----------
router.post('/devices/:id/ack', (req, res) => {
  const { commandId, status } = req.body || {};
  if (commandId) {
    db.prepare(`UPDATE device_commands SET status = ?, acked_at = datetime('now') WHERE id = ?`).run(status || 'acked', commandId);
  }
  res.json({ ok: true });
});

module.exports = router;