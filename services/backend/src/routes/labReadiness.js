const express = require('express');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { getLocalIPs } = require('../utils/network');
const { requireExamAccess } = require('../utils/facultyScope');
const svc = require('../services/labReadiness');

// Lab readiness for faculty: PC health/spare, Wake-on-LAN, one-click setup
// checker, auto-backup status/manual trigger. Mounted at
// /api/admin/lab-readiness. Faculty (admin+teacher) for reads/WoL/MAC;
// backup list/trigger stay admin-only, matching Admin -> Backup RBAC.
const router = express.Router();
router.use(requireAdmin);
svc.ensureLabReadinessSchema(db);

function examIdParam(req, res) {
  const raw = req.query.exam_id ?? (req.body && req.body.exam_id);
  if (raw === undefined || raw === null || raw === '') return null;
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) {
    res.status(400).json({ error: 'exam_id must be a positive whole number.' });
    return undefined;
  }
  const exam = db.prepare('SELECT id, subject_id FROM exams WHERE id = ?').get(id);
  if (!exam) {
    res.status(404).json({ error: 'Exam not found.' });
    return undefined;
  }
  // Same faculty subject scoping as the exams routes.
  if (!requireExamAccess(req, res, exam)) return undefined;
  return id;
}

function findDevice(idOrDeviceId) {
  const byId = /^\d+$/.test(String(idOrDeviceId))
    ? db.prepare('SELECT * FROM kiosk_devices WHERE id = ?').get(Number(idOrDeviceId))
    : null;
  return byId || db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(String(idOrDeviceId));
}

// GET /api/admin/lab-readiness/pcs/health?exam_id=
// -> { generated_at, exam_id, summary, pcs[], spare_recommendation }
router.get('/pcs/health', (req, res) => {
  const examId = examIdParam(req, res);
  if (examId === undefined) return;
  res.json(svc.pcHealth(db, { examId }));
});

// PATCH /api/admin/lab-readiness/pcs/:id/mac  { mac_address }
// :id is the numeric device id or the device_id. mac_address null/'' clears.
router.patch('/pcs/:id/mac', (req, res) => {
  const device = findDevice(req.params.id);
  if (!device) return res.status(404).json({ error: 'PC not found.' });
  const raw = req.body ? req.body.mac_address : undefined;
  if (raw === undefined) return res.status(400).json({ error: 'mac_address is required (use null to clear).' });
  let mac = null;
  if (raw !== null && String(raw).trim() !== '') {
    mac = svc.normalizeMac(raw);
    if (!mac) return res.status(400).json({ error: 'MAC address must look like AA:BB:CC:DD:EE:FF.' });
  }
  db.prepare("UPDATE kiosk_devices SET mac_address = ?, updated_at = datetime('now') WHERE id = ?")
    .run(mac, device.id);
  logActivity(req.admin.username || 'admin', 'KIOSK_DEVICE_MAC_UPDATED',
    `id=${device.id} device_id=${device.device_id} mac=${mac || 'cleared'}`, req.ip);
  res.json({
    message: mac ? 'MAC address saved. Wake-on-LAN can now be attempted for this PC.' : 'MAC address cleared.',
    device: { id: device.id, device_id: device.device_id, system_number: device.system_number, mac_address: mac },
  });
});

// POST /api/admin/lab-readiness/pcs/:id/wake
// { mac_address?, broadcast_address?, port? }
// A supplied mac_address is saved on the PC first, so faculty only type it
// once. Result is honest: sent != woke (WoL has no acknowledgement).
router.post('/pcs/:id/wake', async (req, res) => {
  const device = findDevice(req.params.id);
  if (!device) return res.status(404).json({ error: 'PC not found.' });
  const body = req.body || {};
  let mac = device.mac_address ? svc.normalizeMac(device.mac_address) : null;
  if (body.mac_address !== undefined && body.mac_address !== null && String(body.mac_address).trim() !== '') {
    mac = svc.normalizeMac(body.mac_address);
    if (!mac) return res.status(400).json({ error: 'MAC address must look like AA:BB:CC:DD:EE:FF.' });
    db.prepare("UPDATE kiosk_devices SET mac_address = ?, updated_at = datetime('now') WHERE id = ?")
      .run(mac, device.id);
  }
  if (!mac) {
    return res.status(400).json({
      error: 'No MAC address saved for this PC. Save its MAC address first (from the PC network settings / router list), then try Wake again.',
      attempted: false, sent: false, confirmed: false,
    });
  }
  const result = await svc.sendWakeOnLan(mac, {
    broadcastAddress: body.broadcast_address,
    port: body.port,
    deviceIp: device.last_seen_ip || device.ip_address,
  });
  logActivity(req.admin.username || 'admin', 'KIOSK_DEVICE_WAKE_ATTEMPT',
    `id=${device.id} device_id=${device.device_id} mac=${mac} sent=${result.sent} broadcast=${result.broadcast_address || '-'}`, req.ip);
  res.status(result.sent ? 200 : 502).json({
    ...result,
    device: { id: device.id, device_id: device.device_id, system_number: device.system_number, hostname: device.hostname },
  });
});

// POST /api/admin/lab-readiness/wake { mac_address, broadcast_address?, port? }
// Wake a PC that is not registered yet (MAC only).
router.post('/wake', async (req, res) => {
  const body = req.body || {};
  const mac = svc.normalizeMac(body.mac_address);
  if (!mac) return res.status(400).json({ error: 'A valid mac_address is required (like AA:BB:CC:DD:EE:FF).', attempted: false, sent: false, confirmed: false });
  const result = await svc.sendWakeOnLan(mac, {
    broadcastAddress: body.broadcast_address,
    port: body.port,
    deviceIp: body.device_ip,
  });
  logActivity(req.admin.username || 'admin', 'KIOSK_DEVICE_WAKE_ATTEMPT',
    `mac=${mac} sent=${result.sent} broadcast=${result.broadcast_address || '-'}`, req.ip);
  res.status(result.sent ? 200 : 502).json(result);
});

// GET|POST /api/admin/lab-readiness/setup-check?exam_id=  (one-click checker)
// -> { ready, overall, summary{pass,warn,fail}, checks[], pcs, cameras, storage, network }
function setupCheckHandler(req, res) {
  const examId = examIdParam(req, res);
  if (examId === undefined) return;
  res.json(svc.setupCheck(db, {
    examId,
    dataDir: db.DATA_DIR,
    dbPath: db.DB_PATH,
    localIPs: getLocalIPs(),
  }));
}
router.get('/setup-check', setupCheckHandler);
router.post('/setup-check', setupCheckHandler);

// Auto backups (admin-only, like manual backup): list + manual trigger.
// Start/End Exam hooks create these automatically; see routes/exams.js.
router.get('/auto-backups', requireFacultyScope, (req, res) => {
  res.json({ enabled: svc.autoBackupEnabled(), backups: svc.listAutoBackups(db.DATA_DIR) });
});
router.post('/auto-backup', requireFacultyScope, async (req, res) => {
  const examId = examIdParam(req, res);
  if (examId === undefined) return;
  const result = await svc.autoBackup({
    db, dataDir: db.DATA_DIR, reason: 'manual', examId,
    actor: req.admin.username || 'admin', ip: req.ip, logActivity,
  });
  res.status(result.ok ? 201 : 500).json(result);
});

module.exports = router;
