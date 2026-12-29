const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { requireExamAccess } = require('../utils/facultyScope');
const { isDeviceOnline, samePhysicalPc, mergeDuplicateDevices } = require('../utils/labDevices');
const { logActivity } = require('../utils/activityLog');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../middleware/auth');

const { evaluateStudent } = require('../utils/compatibility');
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
  const rows = db.prepare(`SELECT id, device_id, hostname, device_label, ip_address, app_version, update_status, protocol_version, legacy_copy, os_info, is_active, approved, registration_status, system_number, lab_row, lab_seat, last_heartbeat, last_seen_ip, created_at, updated_at FROM kiosk_devices ORDER BY COALESCE(lab_row,9999), COALESCE(lab_seat,9999), system_number, hostname`).all();
  // Latest command per device in one query (was one query per PC;
  // a 60-120 PC lab polls this list for health flags).
  const latestByDevice = new Map();
  if (rows.length) {
    for (const cmd of db.prepare(
      `SELECT device_id, command, status FROM device_commands
       WHERE id IN (SELECT MAX(id) FROM device_commands GROUP BY device_id)`
    ).all()) latestByDevice.set(cmd.device_id, cmd);
  }
  const devices = rows.map((d) => {
    const online = isDeviceOnline(d); // shared heartbeat window, same as lobby/live
    const latest = latestByDevice.get(d.device_id);
    const flagReasons = [];
    if (d.approved && d.is_active && !online) flagReasons.push('Offline / no heartbeat');
    if (latest?.command === 'START_KIOSK' && latest.status === 'failed') flagReasons.push('Kiosk failed to open');
    if (d.approved && (!d.system_number || !d.lab_row || !d.lab_seat)) flagReasons.push('System number/row/seat not set');
    if (d.legacy_copy) flagReasons.push('Old all-users copy installed — uninstall it on this PC (Settings > Apps, needs admin) so updates need no UAC');
    const compatibility = evaluateStudent(d);
    if (!compatibility.allowed) flagReasons.push(compatibility.message);
    else if (compatibility.status === 'update-needed') flagReasons.push('Student Kiosk update recommended');
    return { ...d, compatibility, online, health_flagged: flagReasons.length > 0, flag_reasons: flagReasons, latest_command_status: latest?.status || null };
  });
  res.json({ devices });
});

router.get('/devices/:id', (req, res) => {
  const d = db.prepare(`SELECT id, device_id, hostname, device_label, ip_address, app_version, update_status, protocol_version, legacy_copy, os_info, is_active, approved, registration_status, system_number, lab_row, lab_seat, last_heartbeat, last_seen_ip, created_at, updated_at FROM kiosk_devices WHERE id = ?`).get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Device not found.' });
  const updates = db.prepare(`SELECT * FROM kiosk_update_results WHERE device_id = ? ORDER BY created_at DESC LIMIT 20`).all(d.device_id);
  res.json({ device: d, updates });
});

router.patch('/devices/:id', requireFacultyScope, (req, res) => {
  const d = db.prepare('SELECT * FROM kiosk_devices WHERE id = ?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Device not found.' });
  const { device_label, is_active, registration_status, approved, system_number, lab_row, lab_seat } = req.body || {};
  const wasApproved = !!d.approved;
  let sysNum = system_number === undefined ? d.system_number : (String(system_number || '').trim().toUpperCase() || null);
  if (sysNum && !/^[A-Z0-9][A-Z0-9-]{0,19}$/.test(sysNum)) return res.status(400).json({ error: 'System number must be like PC-001 (letters, digits, dash).' });
  if (sysNum) {
    const clash = db.prepare('SELECT id FROM kiosk_devices WHERE system_number = ? AND id != ?').get(sysNum, req.params.id);
    if (clash) return res.status(409).json({ error: `System number ${sysNum} is already assigned to another PC.` });
  }
  // Approving a pending duplicate of an already-approved PC (same
  // hostname+IP, e.g. a reinstalled agent/kiosk component) merges it
  // into that PC below instead of giving one physical PC two systems.
  const approvedTwin = approved === true && !d.approved
    ? db.prepare('SELECT * FROM kiosk_devices WHERE is_active = 1 AND approved = 1 AND id != ?').all(req.params.id)
        .find((other) => samePhysicalPc(d, other))
    : null;
  // One-time lab setup: approving a PC gives it a permanent system number.
  if (approved === true && !sysNum && !approvedTwin) sysNum = require('../utils/kioskLaunch').nextSystemNumber();
  const rowVal = lab_row === undefined ? d.lab_row : (lab_row === null || lab_row === '' ? null : Number(lab_row));
  const seatVal = lab_seat === undefined ? d.lab_seat : (lab_seat === null || lab_seat === '' ? null : Number(lab_seat));
  if ((rowVal !== null && (!Number.isInteger(rowVal) || rowVal < 1)) || (seatVal !== null && (!Number.isInteger(seatVal) || seatVal < 1))) {
    return res.status(400).json({ error: 'Lab row and seat must be positive whole numbers.' });
  }
  db.prepare(`UPDATE kiosk_devices SET device_label = COALESCE(?, device_label), is_active = COALESCE(?, is_active), registration_status = COALESCE(?, registration_status), approved = COALESCE(?, approved), system_number = ?, lab_row = ?, lab_seat = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(device_label ?? null, (is_active === undefined ? null : (is_active ? 1 : 0)), registration_status ?? null, (approved === undefined ? null : (approved ? 1 : 0)), sysNum, rowVal, seatVal, req.params.id);
  if (approved === true && !wasApproved) {
    logActivity('admin', 'KIOSK_DEVICE_APPROVED', `id=${req.params.id} device_id=${d.device_id}`, req.ip);
  } else {
    logActivity('admin', 'KIOSK_DEVICE_UPDATED', `id=${req.params.id}`, req.ip);
  }
  let updated = db.prepare('SELECT id, device_id, hostname, device_label, system_number, lab_row, lab_seat, approved, is_active FROM kiosk_devices WHERE id = ?').get(req.params.id);
  if (approvedTwin) {
    // Faculty approval is the identity proof: fold the duplicate (and
    // its token) into the canonical approved PC, keeping its system
    // number/layout. The component adopts the canonical device_id on
    // its next heartbeat.
    const fresh = db.prepare('SELECT * FROM kiosk_devices WHERE id = ?').get(req.params.id);
    const canonical = mergeDuplicateDevices(db, fresh);
    logActivity('admin', 'KIOSK_DEVICE_MERGED', `${d.device_id} -> ${canonical.device_id} ${canonical.system_number || ''}`, req.ip);
    updated = db.prepare('SELECT id, device_id, hostname, device_label, system_number, lab_row, lab_seat, approved, is_active FROM kiosk_devices WHERE device_id = ?').get(canonical.device_id);
    return res.json({ message: `Approved and merged into ${canonical.system_number || 'the existing PC'} (same physical system).`, device: updated, merged: true });
  }
  res.json({ message: 'Device updated.', device: updated });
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
  // Keep the real installer type: Windows lab .exe, Linux lab .deb/.AppImage.
  // (Previously every upload was renamed .exe, so a Linux installer could
  // never be served to Linux kiosks.)
  const extMatch = /\.(exe|deb|appimage)$/i.exec(req.file.originalname || '');
  if (!extMatch) {
    return res.status(400).json({ error: 'Installer must be a Windows .exe or Linux .deb/.AppImage file.' });
  }
  const ext = extMatch[1].toLowerCase() === 'appimage' ? 'AppImage' : extMatch[1].toLowerCase();
  const filename = `CBT-Kiosk-${version}.${ext}`;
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
  const startExam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId);
  if (!startExam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, startExam)) return;
  const other = db.prepare(
    `SELECT id, title, flow_state FROM exams WHERE id != ? AND flow_state IN ('kiosk_lobby','live') ORDER BY id LIMIT 1`
  ).get(examId);
  if (other) return res.status(409).json({ error: `Lab is busy: "${other.title}" is ${other.flow_state === 'live' ? 'Live' : 'in Kiosk Lobby'}. End/stop that exam first.` });
  const { startKiosksForPlan } = require('../utils/kioskLaunch');
  const result = startKiosksForPlan({
    examId, planId,
    io: req.app.get('io'),
    serverUrl: `${req.protocol}://${req.get('host')}`,
    actorId: req.admin.id, ip: req.ip,
  });
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json({ results: result.results });
});

// ---------- Stop Exam ----------
router.post('/stop', (req, res) => {
  const { examId } = req.body || {};
  if (!examId) return res.status(400).json({ error: 'examId is required.' });
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;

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