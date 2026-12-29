const express = require('express');
const fs = require('fs');
const crypto = require('crypto');
const db = require('../db/db');
const { logActivity } = require('../utils/activityLog');
const { createRateLimiter, createFailureRateLimiter } = require('../middleware/rateLimit');
// One PC registering in a loop must not flood Laboratory with pending
// devices. Generous: a real PC registers once (agent + kiosk share
// one identity), reinstalls are rare.
const registerLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 60, keyFn: (req) => `register:${req.ip}` });
// Device-token guessing throttle: real agents heartbeat constantly
// and successes never count; only 401/403 failures burn the budget.
const deviceFailureLimiter = createFailureRateLimiter({
  windowMs: 15 * 60 * 1000, max: 60, keyFn: (req) => `device:${req.ip}`,
});
const {
  addDeviceToken, findDeviceByTokenHash,
  findReusableDevice, mergeDuplicateDevices,
} = require('../utils/labDevices');

const { evaluateStudent } = require('../utils/compatibility');
const { liveExamState } = require('../utils/liveExam');
const router = express.Router();

// Agent reports whether an old all-users (per-machine) Student Kiosk copy
// still exists on the PC. Explicit 0 clears the Laboratory flag once it is
// uninstalled; absent/invalid keeps the last known value (older agents and
// the kiosk window heartbeat do not send it).
function legacyCopyValue(v) {
  if (v === true || v === 1 || v === '1') return 1;
  if (v === false || v === 0 || v === '0') return 0;
  return null;
}
function hashToken(t) { return crypto.createHash('sha256').update(String(t)).digest('hex'); }
function genToken() { return crypto.randomBytes(32).toString('hex'); }

function requireDevice(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return res.status(401).json({ error: 'No device token.' });
  const token = header.split(' ')[1];
  const hash = hashToken(token);
  const device = findDeviceByTokenHash(db, hash);
  if (!device) return res.status(401).json({ error: 'Invalid device token.' });
  if (!device.is_active) return res.status(403).json({ error: 'Device deactivated.' });
  req.device = device;
  req.deviceToken = token;
  next();
}

// Register a device. Registration does NOT authorize a NEW device for
// exams; an administrator must approve it. Agent and Electron kiosk
// share one identity file on the PC, so they present the same
// device_id/token. Same hostname+IP is NOT identity proof on a LAN:
// re-registering against an APPROVED PC without its current token
// creates a pending device for faculty to approve once in Laboratory
// (approval merges it into the canonical PC); it never inherits
// approval, system number or the assigned student's kiosk session.
router.post('/register', registerLimiter, (req, res) => {
  const { device_id, hostname, device_label, app_version, os_info, update_status, protocol_version, legacy_copy } = req.body || {};
  if (!device_id || typeof device_id !== 'string' || device_id.length < 8) {
    return res.status(400).json({ error: 'Valid device_id is required.' });
  }
  const ip = req.ip;
  const issueToken = (canonical) => {
    const token = genToken();
    addDeviceToken(db, canonical.device_id, hashToken(token));
    db.prepare(`UPDATE kiosk_devices SET hostname = COALESCE(?, hostname),
        device_label = COALESCE(?, device_label), ip_address = ?,
        app_version = COALESCE(?, app_version), os_info = COALESCE(?, os_info), update_status = COALESCE(?, update_status),
        protocol_version = COALESCE(?, protocol_version), legacy_copy = COALESCE(?, legacy_copy),
        registration_status = 'registered', last_seen_ip = ?,
        last_heartbeat = datetime('now'), updated_at = datetime('now')
      WHERE device_id = ?`)
      .run(hostname || null, device_label || null, ip, app_version || null,
        os_info || null, update_status || null,
        Number.isFinite(Number(protocol_version)) && protocol_version != null ? Number(protocol_version) : null,
        legacyCopyValue(legacy_copy),
        ip, canonical.device_id);
    return token;
  };
  const reply = (canonical, token, reused) => res.json({
    device_token: token,
    device_id: canonical.device_id,
    approved: !!canonical.approved,
    system_number: canonical.system_number || null,
    reused: !!reused,
    status: canonical.approved ? 'approved' : 'pending_approval',
    compatibility: evaluateStudent({ app_version: app_version || canonical.app_version,
      protocol_version: protocol_version != null ? protocol_version : canonical.protocol_version }),
  });

  const existing = db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(device_id);
  if (existing) {
    // Allow credential rotation only if the caller presents a current
    // valid device token for this PC (either component's token).
    const header = req.headers.authorization;
    let authorized = false;
    if (header && header.startsWith('Bearer ')) {
      const t = header.split(' ')[1];
      const owner = t && findDeviceByTokenHash(db, hashToken(t));
      if (owner && owner.device_id === device_id) authorized = true;
    }
    if (!authorized) {
      logActivity('kiosk', 'DEVICE_REGISTRATION_REJECTED', `${device_id} credential replacement attempt`, ip);
      return res.status(403).json({ error: 'Device already registered. Credential replacement requires the existing device token; contact an administrator.' });
    }
    // Approval / system number / layout are preserved on re-register.
    const token = issueToken(existing);
    const canonical = mergeDuplicateDevices(db,
      db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(device_id));
    logActivity('kiosk', 'DEVICE_RE_REGISTERED', `${canonical.device_id} ${hostname || ''}`, ip);
    return reply(canonical, token, canonical.device_id !== device_id);
  }

  const reusable = findReusableDevice(db, { hostname, ip, excludeDeviceId: device_id });
  if (reusable && reusable.approved) {
    // LAN security: same hostname+IP alone must NOT inherit an approved
    // PC's identity. Anyone sitting at that PC before the kiosk opens
    // (or taking its IP while it is off) could otherwise claim the
    // approved system, join its device room and receive the assigned
    // student's kiosk assignment token. Reuse requires presenting a
    // current valid token for that PC; without one this registers as a
    // new PENDING device below and faculty approve it once in
    // Laboratory (approval then merges it into the canonical PC).
    // Agent + kiosk normally share one identity file, so this path is
    // only for a lost/reinstalled component.
    const header = req.headers.authorization;
    let proven = false;
    if (header && header.startsWith('Bearer ')) {
      const t = header.split(' ')[1];
      const owner = t && findDeviceByTokenHash(db, hashToken(t));
      if (owner && owner.device_id === reusable.device_id) proven = true;
    }
    if (proven) {
      const token = issueToken(reusable);
      const canonical = mergeDuplicateDevices(db,
        db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(reusable.device_id));
      logActivity('kiosk', 'DEVICE_REUSED',
        `${hostname || ''} ${ip} -> ${canonical.device_id} ${canonical.system_number || 'unassigned'}`, ip);
      return reply(canonical, token, true);
    }
    logActivity('kiosk', 'DEVICE_REUSE_PENDING_APPROVAL',
      `${hostname || ''} ${ip} matches approved ${reusable.system_number || reusable.device_id}; registered pending instead`, ip);
    // fall through: create a new unapproved device row
  } else if (reusable) {
    const token = issueToken(reusable);
    const canonical = mergeDuplicateDevices(db,
      db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(reusable.device_id));
    logActivity('kiosk', 'DEVICE_REUSED',
      `${hostname || ''} ${ip} -> ${canonical.device_id} ${canonical.system_number || 'unassigned'}`, ip);
    return reply(canonical, token, true);
  }

  const token = genToken();
  db.prepare(`INSERT INTO kiosk_devices (device_id, hostname, device_label, ip_address, app_version, os_info, device_token, registration_status, approved, last_seen_ip, last_heartbeat, protocol_version, legacy_copy) VALUES (?,?,?,?,?,?,?,?,?,?,datetime('now'),?,?)`)
    .run(device_id, hostname || null, device_label || null, ip, app_version || null, os_info || null, hashToken(token), 'registered', 0, ip,
      protocol_version != null && Number.isFinite(Number(protocol_version)) ? Number(protocol_version) : null,
      legacyCopyValue(legacy_copy));
  addDeviceToken(db, device_id, hashToken(token));
  logActivity('kiosk', 'DEVICE_REGISTERED', `${device_id} ${hostname || ''}`, ip);
  const created = db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(device_id);
  return reply(created, token, false);
});

// Heartbeat. Also heals a duplicate row created before the reuse fix:
// the duplicate merges into the approved PC (system number/layout kept)
// and the caller adopts the returned canonical device_id.
router.post('/heartbeat', deviceFailureLimiter, requireDevice, (req, res) => {
  const { app_version, agent, update_status, protocol_version, legacy_copy } = req.body || {};
  const ip = req.ip;
  db.prepare(`UPDATE kiosk_devices SET last_heartbeat = datetime('now'), last_seen_ip = ?, app_version = COALESCE(?, app_version), update_status = COALESCE(?, update_status), protocol_version = COALESCE(?, protocol_version), legacy_copy = COALESCE(?, legacy_copy), updated_at = datetime('now') WHERE device_id = ?`)
    .run(ip, app_version || null, update_status || null,
      protocol_version != null && Number.isFinite(Number(protocol_version)) ? Number(protocol_version) : null,
      legacyCopyValue(legacy_copy),
      req.device.device_id);
  const current = db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(req.device.device_id);
  const canonical = mergeDuplicateDevices(db, current);
  if (canonical.device_id !== req.device.device_id) {
    logActivity('kiosk', 'DEVICE_DUPLICATE_MERGED',
      `${req.device.device_id} -> ${canonical.device_id} ${canonical.system_number || ''}`, ip);
  }
  // Command pull fallback: socket delivery alone can silently miss
  // (socket not connected, duplicate agent identity, firewall). The
  // background agent heartbeats every few seconds, so hand it the
  // latest un-acked command here too; it dedupes by commandId and
  // acks over HTTP. Only the agent asks (agent:true) so the kiosk
  // window's own heartbeat can never steal a launch command.
  const compatibility = evaluateStudent(canonical);
  // Self-healing launch retry: the agent acks START_KIOSK 'started' on
  // spawn, which closes the command — if the kiosk window/lobby then
  // never opens (host hiccup after an update restart, page load fail),
  // neither socket nor heartbeat ever redelivered it and Teacher sat at
  // "did not open within 20s" until someone walked to the PC. Presence
  // in the lobby is the only proof the window opened; while it is
  // missing, re-issue START as a NEW command (agent dedupes by
  // commandId, so re-sending the same id would be swallowed), bounded
  // so a truly broken PC still surfaces as need-attention.
  if (agent && compatibility.allowed) {
    const retryMs = Number(process.env.CBT_KIOSK_LAUNCH_RETRY_MS) || 15000;
    const latest = db.prepare(`SELECT * FROM device_commands WHERE device_id = ?
      ORDER BY id DESC LIMIT 1`).get(canonical.device_id);
    if (latest && latest.command === 'START_KIOSK'
        && ['acked', 'failed'].includes(latest.status)) {
      let payload = {};
      try { payload = latest.payload ? JSON.parse(latest.payload) : {}; } catch (e) {}
      const retries = Number(payload.retry) || 0;
      const ackedAt = latest.acked_at || latest.created_at;
      const ageMs = ackedAt
        ? Date.now() - new Date(String(ackedAt).replace(' ', 'T') + 'Z').getTime() : 0;
      // Individual retry with per-PC jitter: only this PC retries, and
      // failed PCs never retry in a synchronized wave on the Teacher.
      const { retryJitterMs } = require('../utils/launchState');
      if (retries < 2 && ageMs > retryMs + Math.min(retryJitterMs(canonical.device_id, retries + 1), retryMs / 2)
          && payload.examId && payload.studentId) {
        const { currentAssignment } = require('../utils/kioskLaunch');
        const { getPresence } = require('../utils/presence');
        const cur = currentAssignment(canonical.device_id);
        const presence = getPresence(db, payload.examId, payload.studentId);
        if (cur && Number(cur.examId) === Number(payload.examId)
            && !presence) {
          db.prepare(`INSERT INTO device_commands (device_id, command, payload, status, launch_state, launch_state_at)
            VALUES (?,?,?, 'sent', 'sent', datetime('now'))`)
            .run(canonical.device_id, 'START_KIOSK',
              JSON.stringify({ ...payload, retry: retries + 1 }));
          logActivity('kiosk', 'KIOSK_LAUNCH_RETRY',
            `${canonical.device_id} exam=${payload.examId} retry=${retries + 1} (no lobby presence)`, ip);
        }
      }
    }
  }
  // Mid-exam reboot reconciliation: PC comes back (agent heartbeat)
  // but kiosk window is gone. Original START was acked long ago and
  // presence exists, so launch-retry never fired. If assignment is
  // lobby/live, attempt not submitted, and student screen proof
  // (presence/attempt last_seen) is stale, re-issue START (cooldown
  // 60s via latest command age) so exam auto-reopens after login.
  if (agent && compatibility.allowed) {
    try {
      const { currentAssignment } = require('../utils/kioskLaunch');
      const cur = currentAssignment(canonical.device_id);
      if (cur) {
        const examRow = db.prepare('SELECT flow_state FROM exams WHERE id=?').get(cur.examId);
        const attempt = db.prepare('SELECT status,last_seen_at FROM exam_attempts WHERE exam_id=? AND student_id=?').get(cur.examId, cur.studentId);
        const presenceRow = db.prepare('SELECT status,updated_at FROM exam_presence WHERE exam_id=? AND student_id=?').get(cur.examId, cur.studentId);
        const staleMs = Number(process.env.CBT_KIOSK_REOPEN_STALE_MS) || 45000;
        const proofAt = attempt?.last_seen_at || presenceRow?.updated_at;
        const proofAge = proofAt ? Date.now() - new Date(String(proofAt).replace(' ','T') + (String(proofAt).endsWith('Z')?'':'Z')).getTime() : Infinity;
        const latestStart = db.prepare(`SELECT created_at FROM device_commands WHERE device_id=? AND command='START_KIOSK' ORDER BY id DESC LIMIT 1`).get(canonical.device_id);
        const startAge = latestStart ? Date.now() - new Date(String(latestStart.created_at).replace(' ','T')+'Z').getTime() : Infinity;
        const submitted = attempt && attempt.status !== 'in_progress';
        if (examRow && ['kiosk_lobby','live'].includes(examRow.flow_state)
            && !submitted && presenceRow?.status !== 'absent'
            && proofAge > staleMs && startAge > 60000) {
          db.prepare(`INSERT INTO device_commands (device_id, command, payload, status) VALUES (?,?,?, 'sent')`)
            .run(canonical.device_id, 'START_KIOSK', JSON.stringify({ examId: cur.examId, studentId: cur.studentId, reopen: true }));
          logActivity('kiosk', 'KIOSK_REOPEN_AFTER_REBOOT', `${canonical.device_id} exam=${cur.examId} proof_age_ms=${Math.round(proofAge)}`, ip);
        }
      }
    } catch (e) { console.error('kiosk reopen reconciliation failed:', e.message); }
  }
  let command = null;
  if (agent && compatibility.allowed) {
    // A CHECK_UPDATE queued after a Start/Stop must never shadow it:
    // heartbeat used to take only the newest 'sent' row, and an
    // unhandled CHECK_UPDATE (socket missed) sat there forever while
    // the older Start/Stop was never delivered. Urgent kiosk commands
    // go first (newest wins, as before); CHECK_UPDATE is delivered on
    // a later heartbeat once no Start/Stop is pending.
    const pending = db.prepare(`SELECT * FROM device_commands
      WHERE device_id = ? AND status = 'sent'
        AND command IN ('START_KIOSK', 'STOP_EXAM', 'CHECK_UPDATE')
      ORDER BY CASE WHEN command = 'CHECK_UPDATE' THEN 1 ELSE 0 END, id DESC`)
      .all(canonical.device_id);
    for (const cmd of pending) {
      let payload = {};
      try { payload = cmd.payload ? JSON.parse(cmd.payload) : {}; } catch (e) {}
      if (cmd.command === 'STOP_EXAM') {
        command = { type: 'stop', commandId: cmd.id, examId: payload.examId };
        break;
      }
      if (cmd.command === 'CHECK_UPDATE') {
        command = { type: 'check_update', commandId: cmd.id };
        break;
      }
      // START_KIOSK — batched dispatch: a queued command whose batch
      // time has not arrived must not be delivered early by heartbeat.
      if (cmd.launch_state === 'queued' && cmd.deliver_at
          && new Date(cmd.deliver_at).getTime() > Date.now()) continue;
      const { mintAssignment, currentAssignment } = require('../utils/kioskLaunch');
      const cur = currentAssignment(canonical.device_id);
      if (cur && Number(payload.examId) === Number(cur.examId)) {
        command = { type: 'start', commandId: cmd.id, examId: cur.examId,
          examTitle: cur.examTitle, studentId: cur.studentId,
          assignmentToken: mintAssignment({ deviceId: canonical.device_id,
            studentId: cur.studentId, examId: cur.examId }),
          serverUrl: `${req.protocol}://${req.get('host')}` };
        break;
      }
      // Stale launch (exam stopped/moved): cancel, never open wrong
      // exam, and keep scanning so it cannot shadow a queued command.
      db.prepare(`UPDATE device_commands SET status = 'acked', acked_at = datetime('now') WHERE id = ?`).run(cmd.id);
    }
  }
  res.json({
    ok: true, is_active: !!canonical.is_active, server_time: Date.now(),
    device_id: canonical.device_id,
    system_number: canonical.system_number || null,
    approved: !!canonical.approved,
    merged: canonical.device_id !== req.device.device_id,
    compatibility,
    command,
  });
});

// Agent acks a command it acted on (socket ack does the same).
router.post('/command-ack', deviceFailureLimiter, requireDevice, (req, res) => {
  const { commandId, status } = req.body || {};
  if (!commandId) return res.status(400).json({ error: 'commandId required.' });
  // 'received' = progress only; command stays open (see server.js ack).
  const { setLaunchState } = require('../utils/launchState');
  const own = db.prepare('SELECT id FROM device_commands WHERE id = ? AND device_id = ?')
    .get(commandId, req.device.device_id);
  if (own && status === 'received') setLaunchState(db, commandId, 'received');
  else {
    db.prepare(`UPDATE device_commands SET status = ?, acked_at = datetime('now')
      WHERE id = ? AND device_id = ?`)
      .run(status === 'failed' ? 'failed' : 'acked', commandId, req.device.device_id);
    if (own && status === 'failed') setLaunchState(db, commandId, 'failed', 'Kiosk failed to open on this PC.');
    else if (own && status === 'started') setLaunchState(db, commandId, 'window_open');
  }
  res.json({ ok: true });
});

// Manual Open Exam Kiosk: hand this PC its current assignment token
// so the window never sits on "Waiting for your exam" when the
// teacher already started the kiosk for it.
router.get('/assignment', deviceFailureLimiter, requireDevice, (req, res) => {
  const { mintAssignment, currentAssignment } = require('../utils/kioskLaunch');
  const current = db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(req.device.device_id);
  const canonical = mergeDuplicateDevices(db, current);
  const compatibility = evaluateStudent(canonical);
  if (!compatibility.allowed) {
    return res.status(409).json({ assignment: null, compatibility, error: compatibility.message });
  }
  const cur = currentAssignment(canonical.device_id);
  if (!cur) return res.json({ assignment: null, compatibility });
  res.json({ assignment: { examId: cur.examId, examTitle: cur.examTitle,
    assignmentToken: mintAssignment({ deviceId: canonical.device_id,
      studentId: cur.studentId, examId: cur.examId }) } });
});

// Server health (public)
router.get('/health', (req, res) => {
  res.json({ status: 'ok', server_time: Date.now() });
});

// Whether an exam is live in the lab — kiosk lobby, running, or any
// attempt in progress (blocks student update installs; the lobby
// counts because students are already seated in front of kiosks).
router.get('/exam-active', deviceFailureLimiter, requireDevice, (req, res) => {
  const live = liveExamState(db);
  res.json({ active: live.active, flowState: live.flowState,
    inProgressAttempts: live.inProgressAttempts });
});

// Latest approved update
router.get('/updates/latest', deviceFailureLimiter, requireDevice, (req, res) => {
  const current = (req.query.version || req.device.app_version || '').trim();
  // Only offer an installer this PC's OS can use: Windows lab .exe,
  // Linux lab .deb/.AppImage. Platform comes from the kiosk, falling
  // back to the OS recorded at registration.
  const platform = String(req.query.platform || req.device.os_info || '').toLowerCase();
  const exts = platform.includes('linux') ? ['.deb', '.appimage']
    : platform.includes('win') ? ['.exe'] : null;
  const releases = db.prepare(`SELECT * FROM kiosk_releases WHERE is_approved = 1 ORDER BY uploaded_at DESC`).all();
  const release = exts
    ? releases.find((r) => exts.some((e) => r.filename.toLowerCase().endsWith(e)))
    : releases[0];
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
router.get('/updates/download/:filename', deviceFailureLimiter, requireDevice, (req, res) => {
  const release = db.prepare('SELECT * FROM kiosk_releases WHERE filename = ? AND is_approved = 1').get(req.params.filename);
  if (!release) return res.status(404).json({ error: 'Release not found.' });
  if (!require('fs').existsSync(release.filepath)) return res.status(404).json({ error: 'File missing.' });
  res.download(release.filepath, release.filename);
});

// Report update result
router.post('/updates/result', deviceFailureLimiter, requireDevice, (req, res) => {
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
router.get('/updates/pending', deviceFailureLimiter, requireDevice, (req, res) => {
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

router.get('/updates/package/:releaseId/:component', deviceFailureLimiter, requireDevice, (req, res) => {
  const pkg = db.prepare('SELECT * FROM release_packages WHERE release_id = ? AND component = ?').get(req.params.releaseId, req.params.component);
  if (!pkg) return res.status(404).json({ error: 'Package not found.' });
  if (!fs.existsSync(pkg.filepath)) return res.status(404).json({ error: 'File missing.' });
  res.download(pkg.filepath);
});

router.post('/updates/report', deviceFailureLimiter, requireDevice, (req, res) => {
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