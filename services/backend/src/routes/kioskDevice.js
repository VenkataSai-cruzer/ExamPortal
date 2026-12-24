const express = require('express');
const fs = require('fs');
const crypto = require('crypto');
const db = require('../db/db');
const { logActivity } = require('../utils/activityLog');

const router = express.Router();

function hashToken(t) { return crypto.createHash('sha256').update(String(t)).digest('hex'); }
function genToken() { return crypto.randomBytes(32).toString('hex'); }

function requireDevice(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return res.status(401).json({ error: 'No device token.' });
  const token = header.split(' ')[1];
  const hash = hashToken(token);
  const device = db.prepare('SELECT * FROM kiosk_devices WHERE device_token = ?').get(hash);
  if (!device) return res.status(401).json({ error: 'Invalid device token.' });
  if (!device.is_active) return res.status(403).json({ error: 'Device deactivated.' });
  req.device = device;
  req.deviceToken = token;
  next();
}

// Register a device. Registration does NOT authorize the device for exams;
// an administrator must approve it. Existing device credentials cannot be
// replaced without presenting the current valid device token.
router.post('/register', (req, res) => {
  const { device_id, hostname, device_label, app_version, os_info } = req.body || {};
  if (!device_id || typeof device_id !== 'string' || device_id.length < 8) {
    return res.status(400).json({ error: 'Valid device_id is required.' });
  }
  const ip = req.ip;

  const existing = db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(device_id);
  if (existing) {
    // Allow credential rotation only if the caller presents the current valid device token.
    const header = req.headers.authorization;
    let authorized = false;
    if (header && header.startsWith('Bearer ')) {
      const t = header.split(' ')[1];
      if (t && hashToken(t) === existing.device_token) authorized = true;
    }
    if (!authorized) {
      logActivity('kiosk', 'DEVICE_REGISTRATION_REJECTED', `${device_id} credential replacement attempt`, ip);
      return res.status(403).json({ error: 'Device already registered. Credential replacement requires the existing device token; contact an administrator.' });
    }
    const token = genToken();
    const tokenHash = hashToken(token);
    db.prepare(`UPDATE kiosk_devices SET hostname = COALESCE(?, hostname), device_label = COALESCE(?, device_label), ip_address = ?, app_version = COALESCE(?, app_version), os_info = COALESCE(?, os_info), device_token = ?, registration_status = 'registered', approved = 0, last_seen_ip = ?, updated_at = datetime('now') WHERE device_id = ?`)
      .run(hostname || null, device_label || null, ip, app_version || null, os_info || null, tokenHash, ip, device_id);
    logActivity('kiosk', 'DEVICE_RE_REGISTERED', `${device_id} ${hostname || ''}`, ip);
    return res.json({ device_token: token, device_id, approved: false, status: 'pending_approval' });
  }

  const token = genToken();
  const tokenHash = hashToken(token);
  db.prepare(`INSERT INTO kiosk_devices (device_id, hostname, device_label, ip_address, app_version, os_info, device_token, registration_status, approved, last_seen_ip) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(device_id, hostname || null, device_label || null, ip, app_version || null, os_info || null, tokenHash, 'registered', 0, ip);
  logActivity('kiosk', 'DEVICE_REGISTERED', `${device_id} ${hostname || ''}`, ip);
  res.json({ device_token: token, device_id, approved: false, status: 'pending_approval' });
});

// Heartbeat
router.post('/heartbeat', requireDevice, (req, res) => {
  const { app_version } = req.body || {};
  const ip = req.ip;
  db.prepare(`UPDATE kiosk_devices SET last_heartbeat = datetime('now'), last_seen_ip = ?, app_version = COALESCE(?, app_version), updated_at = datetime('now') WHERE device_id = ?`)
    .run(ip, app_version || null, req.device.device_id);
  res.json({ ok: true, is_active: !!req.device.is_active, server_time: Date.now() });
});

// Server health (public)
router.get('/health', (req, res) => {
  res.json({ status: 'ok', server_time: Date.now() });
});

// Whether any exam attempt is currently in progress (blocks updates)
router.get('/exam-active', requireDevice, (req, res) => {
  const c = db.prepare(`SELECT COUNT(*) as c FROM exam_attempts WHERE status = 'in_progress'`).get().c;
  res.json({ active: c > 0 });
});

// Latest approved update
router.get('/updates/latest', requireDevice, (req, res) => {
  const current = (req.query.version || req.device.app_version || '').trim();
  const release = db.prepare(`SELECT * FROM kiosk_releases WHERE is_approved = 1 ORDER BY uploaded_at DESC LIMIT 1`).get();
  if (!release) return res.json({ available: false });
  if (current && current === release.version) return res.json({ available: false, current: release.version });
  // Serve download URL relative to server
  const downloadUrl = `/api/kiosk/updates/download/${encodeURIComponent(release.filename)}`;
  res.json({
    available: true,
    version: release.version,
    checksum: release.checksum,
    size: release.size_bytes,
    filename: release.filename,
    downloadUrl,
    notes: release.notes,
  });
});

// Download installer (device token required)
router.get('/updates/download/:filename', requireDevice, (req, res) => {
  const release = db.prepare('SELECT * FROM kiosk_releases WHERE filename = ? AND is_approved = 1').get(req.params.filename);
  if (!release) return res.status(404).json({ error: 'Release not found.' });
  if (!require('fs').existsSync(release.filepath)) return res.status(404).json({ error: 'File missing.' });
  res.download(release.filepath, release.filename);
});

// Report update result
router.post('/updates/result', requireDevice, (req, res) => {
  const { from_version, to_version, status, details } = req.body || {};
  if (!status || !['started','success','failed'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status.' });
  }
  db.prepare(`INSERT INTO kiosk_update_results (device_id, from_version, to_version, status, details) VALUES (?,?,?,?,?)`)
    .run(req.device.device_id, from_version || null, to_version || null, status, details || null);
  if (status === 'success' && to_version) {
    db.prepare(`UPDATE kiosk_devices SET app_version = ?, updated_at = datetime('now') WHERE device_id = ?`).run(to_version, req.device.device_id);
  }
  logActivity('kiosk', 'UPDATE_RESULT', `${req.device.device_id} ${from_version}->${to_version} ${status}`, req.ip);
  res.json({ ok: true });
});

// Pending update jobs for this device
router.get('/updates/pending', requireDevice, (req, res) => {
  const jobs = db.prepare(`SELECT duj.*, rp.filepath, rp.sha256 as pkg_sha256, r.version as release_version
    FROM device_update_jobs duj
    LEFT JOIN release_packages rp ON rp.release_id = duj.release_id AND rp.component = duj.component
    LEFT JOIN releases r ON r.release_id = duj.release_id
    WHERE duj.device_id = ? AND duj.status IN ('pending','available')`).all(req.device.device_id);
  const out = jobs.map((j) => ({
    jobId: j.id,
    releaseId: j.release_id,
    releaseVersion: j.release_version,
    component: j.component,
    targetVersion: j.target_version,
    downloadUrl: j.filepath ? `/api/kiosk/updates/package/${encodeURIComponent(j.release_id)}/${encodeURIComponent(j.component)}` : null,
    sha256: j.pkg_sha256 || j.sha256,
  }));
  res.json({ jobs: out });
});

router.get('/updates/package/:releaseId/:component', requireDevice, (req, res) => {
  const pkg = db.prepare('SELECT * FROM release_packages WHERE release_id = ? AND component = ?').get(req.params.releaseId, req.params.component);
  if (!pkg) return res.status(404).json({ error: 'Package not found.' });
  if (!fs.existsSync(pkg.filepath)) return res.status(404).json({ error: 'File missing.' });
  res.download(pkg.filepath);
});

router.post('/updates/report', requireDevice, (req, res) => {
  const { releaseId, component, installedVersion, status, details } = req.body || {};
  if (!component || !installedVersion || !status) return res.status(400).json({ error: 'component, installedVersion, status required.' });
  db.prepare(`INSERT INTO device_update_reports (device_id, release_id, component, installed_version, status, details) VALUES (?,?,?,?,?,?)`)
    .run(req.device.device_id, releaseId || null, component, installedVersion, status, details || null);
  if (releaseId) {
    db.prepare(`UPDATE device_update_jobs SET status = ?, updated_at = datetime('now'), last_error = ? WHERE release_id = ? AND device_id = ? AND component = ?`)
      .run(status === 'updated' ? 'updated' : (status === 'failed' ? 'failed' : status), details || null, releaseId, req.device.device_id, component);
  }
  if (status === 'updated' && (component === 'electron' || component === 'agent')) {
    // update device version fields if applicable
    if (component === 'electron') db.prepare('UPDATE kiosk_devices SET kiosk_version = ?, updated_at = datetime(\'now\') WHERE device_id = ?').run(installedVersion, req.device.device_id);
    if (component === 'agent') db.prepare('UPDATE kiosk_devices SET agent_version = ?, updated_at = datetime(\'now\') WHERE device_id = ?').run(installedVersion, req.device.device_id);
  }
  res.json({ ok: true });
});

module.exports = router;