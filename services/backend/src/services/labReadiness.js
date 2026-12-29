'use strict';
// Lab readiness (backend only): PC health score + spare recommendation,
// Wake-on-LAN attempt, one-click lab setup checker, and non-blocking
// auto-backup around Start Exam / End Exam.
//
// This module deliberately takes the db handle (and logActivity) as
// parameters instead of requiring ../db/db, so it can be unit-tested
// against an in-memory database and never initializes the real DB.
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const crypto = require('crypto');

// One online definition: the shared heartbeat window from labDevices
// (same as Laboratory/live lobby counts), never a local copy.
const { ONLINE_WINDOW_MS } = require('../utils/labDevices');

// ---------------------------------------------------------------- schema
// Only schema addition: kiosk_devices.mac_address (for Wake-on-LAN).
// db.js also adds it via addColumnIfMissing and schema.sql declares it for
// fresh DBs; this idempotent ensure covers in-memory/older handles.
function ensureLabReadinessSchema(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='kiosk_devices'"
  ).all();
  if (!tables.length) return { mac_address: false };
  const cols = db.prepare('PRAGMA table_info(kiosk_devices)').all().map((c) => c.name);
  if (!cols.includes('mac_address')) {
    db.exec('ALTER TABLE kiosk_devices ADD COLUMN mac_address TEXT');
  }
  return { mac_address: true };
}

function tableExists(db, name) {
  return !!db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name=?"
  ).get(name);
}
function columnExists(db, table, column) {
  if (!tableExists(db, table)) return false;
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

// ---------------------------------------------------------------- helpers
function parseHeartbeat(value) {
  if (!value) return null;
  const s = String(value).trim();
  // Stored as SQLite datetime('now') = UTC 'YYYY-MM-DD HH:MM:SS' (no zone).
  const iso = /Z$|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s.replace(' ', 'T')}Z`;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : null;
}
function isOnline(dev, now = Date.now()) {
  const hb = dev && parseHeartbeat(dev.last_heartbeat);
  return !!hb && (now - hb) < ONLINE_WINDOW_MS;
}
function physicalOrder(a, b) {
  const row = (a.lab_row ?? 9999) - (b.lab_row ?? 9999);
  if (row) return row;
  const seat = (a.lab_seat ?? 9999) - (b.lab_seat ?? 9999);
  if (seat) return seat;
  return String(a.system_number || a.hostname || a.device_id)
    .localeCompare(String(b.system_number || b.hostname || b.device_id), undefined, { numeric: true });
}

// ------------------------------------------------------------- PC health
// Deterministic 0-100 score. Deductions are listed in `reasons` so the UI
// can explain the score instead of showing a magic number.
function scoreDevice(dev, { now = Date.now(), latestCommand = null } = {}) {
  const reasons = [];
  let score = 100;
  const deduct = (points, reason) => { score -= points; reasons.push(reason); };

  const online = isOnline(dev, now);
  const hb = parseHeartbeat(dev.last_heartbeat);
  const heartbeatAgeSeconds = hb ? Math.max(0, Math.floor((now - hb) / 1000)) : null;

  if (!dev.is_active) deduct(50, 'PC is deactivated');
  if (!dev.approved) deduct(40, 'PC is not approved for exams');
  if (!hb) deduct(40, 'PC has never sent a heartbeat (agent not running?)');
  else if (!online) {
    if (heartbeatAgeSeconds > 3600) deduct(40, `PC offline for over an hour (last heartbeat ${heartbeatAgeSeconds}s ago)`);
    else if (heartbeatAgeSeconds > 300) deduct(30, `PC offline (last heartbeat ${heartbeatAgeSeconds}s ago)`);
    else deduct(20, `PC heartbeat is stale (${heartbeatAgeSeconds}s ago)`);
  }
  if (!dev.system_number) deduct(10, 'No permanent system number set');
  if (!dev.lab_row || !dev.lab_seat) deduct(10, 'Lab row/seat not set in layout');
  if (latestCommand && latestCommand.command === 'START_KIOSK' && latestCommand.status === 'failed') {
    deduct(25, 'Kiosk failed to open on this PC last time');
  }
  const mac = dev.mac_address ? normalizeMac(dev.mac_address) : null;
  if (!mac) deduct(5, 'No MAC address saved (Wake-on-LAN unavailable)');

  score = Math.max(0, Math.min(100, score));
  const health_status = score >= 80 ? 'healthy' : score >= 50 ? 'warning' : 'critical';
  return { online, heartbeatAgeSeconds, mac, score, health_status, reasons };
}

function assignedDeviceIds(db, examId) {
  const ids = new Set();
  if (!tableExists(db, 'seating_plans') || !tableExists(db, 'seating_assignments')) return ids;
  let plans;
  if (examId) {
    plans = db.prepare(
      "SELECT id FROM seating_plans WHERE exam_id = ? AND status = 'locked' ORDER BY id DESC LIMIT 1"
    ).all(examId);
  } else if (tableExists(db, 'exams')) {
    // No exam chosen: PCs seated for an exam currently in lobby/live are in
    // use; every other approved online PC is a potential spare.
    plans = db.prepare(
      `SELECT sp.id FROM seating_plans sp JOIN exams e ON e.id = sp.exam_id
       WHERE sp.status = 'locked' AND e.flow_state IN ('kiosk_lobby','live')`
    ).all();
  } else {
    plans = [];
  }
  for (const plan of plans) {
    for (const row of db.prepare(
      'SELECT device_id FROM seating_assignments WHERE plan_id = ?'
    ).all(plan.id)) ids.add(row.device_id);
  }
  return ids;
}

function pcHealth(db, { examId = null, now = Date.now() } = {}) {
  ensureLabReadinessSchema(db);
  const rows = db.prepare('SELECT * FROM kiosk_devices').all().sort(physicalOrder);
  const assigned = assignedDeviceIds(db, examId);
  const hasCommands = tableExists(db, 'device_commands');

  const pcs = rows.map((d) => {
    const latest = hasCommands ? db.prepare(
      'SELECT command, status FROM device_commands WHERE device_id = ? ORDER BY id DESC LIMIT 1'
    ).get(d.device_id) : null;
    const s = scoreDevice(d, { now, latestCommand: latest });
    const isAssigned = assigned.has(d.device_id);
    // A spare must be usable as-is: approved, online AND assigned a
    // system number, row and seat. An online-but-unassigned PC is
    // never a spare.
    const hasAssignment = !!(String(d.system_number || '').trim() && d.lab_row && d.lab_seat);
    const spareCandidate = !!(d.approved && d.is_active && s.online && hasAssignment && !isAssigned);
    return {
      id: d.id,
      device_id: d.device_id,
      system_number: d.system_number || null,
      hostname: d.hostname || null,
      device_label: d.device_label || null,
      lab_row: d.lab_row ?? null,
      lab_seat: d.lab_seat ?? null,
      approved: !!d.approved,
      is_active: !!d.is_active,
      online: s.online,
      last_heartbeat: d.last_heartbeat || null,
      heartbeat_age_seconds: s.heartbeatAgeSeconds,
      last_seen_ip: d.last_seen_ip || d.ip_address || null,
      mac_address: s.mac,
      has_mac: !!s.mac,
      health_score: s.score,
      health_status: s.health_status,
      reasons: s.reasons,
      latest_command_status: latest ? latest.status : null,
      assigned: isAssigned,
      has_system_assignment: hasAssignment,
      ready_to_use: !!(d.approved && d.is_active && s.online && hasAssignment),
      is_spare_candidate: spareCandidate,
      spare_rank: null,
    };
  });

  // Best spares first: healthiest, then physical lab order.
  const spares = pcs.filter((p) => p.is_spare_candidate)
    .sort((a, b) => (b.health_score - a.health_score) || physicalOrder(a, b));
  spares.forEach((p, i) => { p.spare_rank = i + 1; });

  const approved = pcs.filter((p) => p.approved && p.is_active);
  const seated = assigned.size;
  // Keep at least one spare; for a seated exam aim for ~10% spare cover.
  const recommended = seated > 0
    ? Math.max(1, Math.ceil(seated * 0.1))
    : (approved.length ? 1 : 0);
  const spareOnline = spares.length;
  const summary = {
    total: pcs.length,
    approved: approved.length,
    online: pcs.filter((p) => p.online).length,
    approved_online: approved.filter((p) => p.online).length,
    offline: pcs.filter((p) => !p.online).length,
    healthy: pcs.filter((p) => p.health_status === 'healthy').length,
    warning: pcs.filter((p) => p.health_status === 'warning').length,
    critical: pcs.filter((p) => p.health_status === 'critical').length,
    seated,
    spare_online: spareOnline,
    spare_recommended: recommended,
    // Ready = approved + online + system number/row/seat assigned.
    ready_online: pcs.filter((p) => p.approved && p.is_active && p.online
      && p.system_number && p.lab_row && p.lab_seat).length,
    online_unassigned: pcs.filter((p) => p.is_active && p.online
      && !(p.system_number && p.lab_row && p.lab_seat)).length,
  };
  const needed = spareOnline < recommended;
  return {
    generated_at: new Date(now).toISOString(),
    exam_id: examId ? Number(examId) : null,
    summary,
    pcs,
    spare_recommendation: {
      needed,
      recommended_count: recommended,
      spare_online: spareOnline,
      message: !approved.length
        ? 'No approved PCs yet. Approve PCs in Laboratory first.'
        : needed
          ? `Keep ${recommended} spare approved online PC(s) for fallback; only ${spareOnline} available now. Wake/approve another PC before Start Exam.`
          : `${spareOnline} spare approved online PC(s) ready for fallback (recommended ${recommended}).`,
      candidates: spares.slice(0, Math.max(recommended, 1)).map((p) => ({
        id: p.id, device_id: p.device_id, system_number: p.system_number,
        hostname: p.hostname, health_score: p.health_score, spare_rank: p.spare_rank,
      })),
    },
  };
}

// ------------------------------------------------------------ Wake-on-LAN
// Accepts AA:BB:CC:DD:EE:FF, AA-BB-..., AABB.CCDD.EEFF, or AABBCCDDEEFF.
// Returns canonical uppercase colon form, or null when invalid.
function normalizeMac(value) {
  if (value === null || value === undefined) return null;
  const hex = String(value).trim().replace(/[:.\-\s]/g, '');
  if (!/^[0-9A-Fa-f]{12}$/.test(hex)) return null;
  const upper = hex.toUpperCase();
  if (upper === '000000000000' || upper === 'FFFFFFFFFFFF') return null;
  return upper.match(/.{2}/g).join(':');
}

function magicPacket(mac) {
  const normalized = normalizeMac(mac);
  if (!normalized) throw new Error('Invalid MAC address.');
  const macBytes = Buffer.from(normalized.replace(/:/g, ''), 'hex');
  const packet = Buffer.alloc(6 + 16 * 6, 0xff);
  for (let i = 0; i < 16; i++) macBytes.copy(packet, 6 + i * 6);
  return packet;
}

function isIpv4(value) {
  const parts = String(value || '').trim().split('.');
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}
// Lab subnets are almost always /24; derive x.y.z.255 from the PC's last
// known IP when no broadcast was supplied. The assumption is reported back
// (broadcast_source) instead of being hidden.
function deriveBroadcast(ip) {
  if (!isIpv4(ip)) return null;
  const [a, b, c] = String(ip).trim().split('.');
  return `${a}.${b}.${c}.255`;
}

// Sends the magic packet over UDP. Honest result: `sent` only means the
// packet left this PC; Wake-on-LAN has no acknowledgement, so `confirmed`
// is always false and the caller must watch the heartbeat to know the PC
// actually woke. socketFactory is injectable for tests.
function sendWakeOnLan(mac, { broadcastAddress, port, deviceIp, socketFactory } = {}) {
  const normalized = normalizeMac(mac);
  if (!normalized) {
    return Promise.resolve({
      attempted: false, sent: false, confirmed: false, mac_address: null,
      error: 'A valid MAC address is required (like AA:BB:CC:DD:EE:FF).',
    });
  }
  let broadcast = broadcastAddress ? String(broadcastAddress).trim() : null;
  let broadcastSource = broadcast ? 'supplied' : null;
  if (broadcast && !isIpv4(broadcast)) {
    return Promise.resolve({
      attempted: false, sent: false, confirmed: false, mac_address: normalized,
      error: 'broadcast_address must be an IPv4 address.',
    });
  }
  if (!broadcast) {
    broadcast = deriveBroadcast(deviceIp);
    broadcastSource = broadcast ? 'derived_/24_from_device_ip' : 'global_broadcast';
    if (!broadcast) broadcast = '255.255.255.255';
  }
  const ports = port !== undefined && port !== null && port !== ''
    ? [Number(port)] : [9, 7];
  if (ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)) {
    return Promise.resolve({
      attempted: false, sent: false, confirmed: false, mac_address: normalized,
      error: 'port must be between 1 and 65535.',
    });
  }
  const packet = magicPacket(normalized);
  const createSocket = socketFactory || (() => dgram.createSocket('udp4'));
  return new Promise((resolve) => {
    let socket;
    try { socket = createSocket(); } catch (err) {
      return resolve({
        attempted: true, sent: false, confirmed: false, mac_address: normalized,
        broadcast_address: broadcast, broadcast_source: broadcastSource, ports,
        bytes: packet.length, error: err.message,
      });
    }
    const errors = [];
    let sentCount = 0;
    let pending = ports.length;
    const finish = () => {
      try { socket.close(); } catch (_) {}
      resolve({
        attempted: true,
        sent: sentCount > 0,
        confirmed: false,
        mac_address: normalized,
        broadcast_address: broadcast,
        broadcast_source: broadcastSource,
        ports,
        packets_sent: sentCount,
        bytes: packet.length,
        ...(errors.length ? { errors } : {}),
        message: sentCount > 0
          ? 'Wake-on-LAN magic packet sent. This cannot confirm the PC woke up: watch for its heartbeat in Laboratory. WoL must be enabled in the PC BIOS/NIC and the PC must have power and a wired LAN connection.'
          : 'Wake-on-LAN packet could not be sent from this PC.',
      });
    };
    const sendAll = () => {
      for (const p of ports) {
        try {
          socket.send(packet, 0, packet.length, p, broadcast, (err) => {
            if (err) errors.push(`port ${p}: ${err.message}`);
            else sentCount++;
            if (--pending === 0) finish();
          });
        } catch (err) {
          errors.push(`port ${p}: ${err.message}`);
          if (--pending === 0) finish();
        }
      }
    };
    if (typeof socket.bind === 'function') {
      socket.once('error', (err) => { errors.push(err.message); finish(); });
      socket.bind(() => {
        try { socket.setBroadcast(true); } catch (_) {}
        sendAll();
      });
    } else {
      sendAll();
    }
  });
}

// ------------------------------------------------------- setup checker
function setupCheck(db, {
  examId = null, dataDir = null, dbPath = null, localIPs = [], now = Date.now(),
} = {}) {
  ensureLabReadinessSchema(db);
  const checks = [];
  const add = (key, label, status, detail, action) => {
    checks.push({ key, label, status, detail, ...(action ? { action } : {}) });
  };

  let exam = null;
  let studentsNeeded = null;
  if (examId) {
    exam = tableExists(db, 'exams')
      ? db.prepare('SELECT id, title, class_id, flow_state FROM exams WHERE id = ?').get(examId)
      : null;
    if (exam && tableExists(db, 'students')) {
      studentsNeeded = exam.class_id
        ? db.prepare('SELECT COUNT(*) AS c FROM students WHERE class_id = ? AND active = 1').get(exam.class_id).c
        : db.prepare('SELECT COUNT(*) AS c FROM students WHERE active = 1').get().c;
    }
  }

  // Network: teacher PC reachable on the LAN (not only loopback).
  const lanIps = (localIPs || []).filter((ip) => ip && ip !== '127.0.0.1');
  if (lanIps.length) {
    add('network', 'Teacher PC on lab network', 'pass',
      `LAN address(es): ${lanIps.join(', ')}. Student PCs must be on the same network.`);
  } else {
    add('network', 'Teacher PC on lab network', 'fail',
      'No LAN IP address found; student PCs cannot reach this teacher PC.',
      'Connect the teacher PC to the lab LAN (cable/Wi-Fi), then run the check again.');
  }

  // PCs: approved + assigned (system number/row/seat) + online,
  // against the exam class size when known. An online PC with no
  // assignment is not an available system and must not make these
  // checks pass.
  const health = pcHealth(db, { examId, now });
  const { summary } = health;
  const assignedApproved = health.pcs.filter((p) => p.approved && p.is_active && p.has_system_assignment).length;
  const onlineUnassignedPcs = health.pcs.filter((p) => p.is_active && p.online && !p.has_system_assignment);
  const unassignedNote = onlineUnassignedPcs.length
    ? ` ${onlineUnassignedPcs.length} PC(s) are online but are missing a system number, row or seat`
      + ` (${onlineUnassignedPcs.map((p) => p.system_number || p.hostname || p.device_label || 'lab PC').join(', ')}), so they are not counted.`
    : '';
  const assignAction = 'Open Laboratory and choose Assign system for each such PC (system number, row and seat).';
  if (!assignedApproved) {
    add('pcs_approved', 'Approved lab PCs', 'fail',
      `No approved PC has a system number, row and seat yet. Kiosk mode cannot open anywhere.${unassignedNote}`,
      onlineUnassignedPcs.length ? assignAction : 'Register, approve and assign PCs in Laboratory (one-time setup).');
  } else if (studentsNeeded !== null && assignedApproved < studentsNeeded) {
    add('pcs_approved', 'Approved lab PCs', 'fail',
      `Only ${assignedApproved} approved, assigned PC(s) for ${studentsNeeded} student(s) in this exam class.${unassignedNote}`,
      onlineUnassignedPcs.length ? assignAction : 'Approve and assign more PCs in Laboratory, or split the class into batches.');
  } else {
    add('pcs_approved', 'Approved lab PCs', onlineUnassignedPcs.length ? 'warn' : 'pass',
      `${assignedApproved} approved, assigned PC(s)${studentsNeeded !== null ? ` for ${studentsNeeded} student(s)` : ''}.${unassignedNote}`,
      onlineUnassignedPcs.length ? assignAction : undefined);
  }

  const onlineNeeded = studentsNeeded !== null
    ? Math.min(studentsNeeded, assignedApproved) : assignedApproved;
  if (!summary.ready_online) {
    add('pcs_online', 'PCs online and ready', 'fail',
      `No approved, assigned PC is online.${unassignedNote}`,
      onlineUnassignedPcs.length ? assignAction
        : 'Switch on the lab PCs and check the Student Kiosk is running on them.');
  } else if ((onlineNeeded && summary.ready_online < onlineNeeded) || onlineUnassignedPcs.length) {
    add('pcs_online', 'PCs online and ready', 'warn',
      `${summary.ready_online} system(s) ready to use; ${onlineNeeded} needed for this exam.${unassignedNote}`,
      onlineUnassignedPcs.length ? assignAction
        : 'Switch on the offline PCs, or move those students to spare PCs.');
  } else {
    add('pcs_online', 'PCs online and ready', 'pass',
      `${summary.ready_online} system(s) ready to use.`);
  }

  if (!summary.approved) {
    add('spare', 'Spare PC for fallback', 'warn',
      'No approved PCs yet, so there is no spare for fallback.',
      'Approve at least one extra PC beyond the class size.');
  } else if (summary.spare_online >= summary.spare_recommended) {
    add('spare', 'Spare PC for fallback', 'pass',
      `${summary.spare_online} spare approved online PC(s) ready (recommended ${summary.spare_recommended}).`);
  } else if (summary.spare_online > 0) {
    add('spare', 'Spare PC for fallback', 'warn',
      `${summary.spare_online} spare PC(s) online; ${summary.spare_recommended} recommended for this class size.`,
      'Wake/approve another PC to keep as spare.');
  } else {
    add('spare', 'Spare PC for fallback', 'warn',
      'No spare approved online PC. If a PC gets stuck mid-exam there is nowhere to move that student.',
      'Keep at least one extra approved PC online as spare.');
  }

  // Cameras: configured/enabled only. Frame/detection liveness is the CCTV
  // page's job; this check must not claim frames are flowing.
  let camerasEnabled = 0;
  let camerasConfigured = 0;
  if (tableExists(db, 'cctv_cameras')) {
    camerasConfigured = db.prepare('SELECT COUNT(*) AS c FROM cctv_cameras').get().c;
    camerasEnabled = db.prepare('SELECT COUNT(*) AS c FROM cctv_cameras WHERE enabled = 1').get().c;
  }
  if (camerasEnabled > 0) {
    add('cameras', 'CCTV cameras configured', 'pass',
      `${camerasEnabled} camera(s) enabled (${camerasConfigured} configured). This confirms configuration only, not live frames; verify preview/detection on the CCTV page.`);
  } else {
    add('cameras', 'CCTV cameras configured', 'warn',
      'No CCTV camera is enabled. The exam can run, but there is no camera monitoring/detection.',
      'Add a camera on the CCTV page if monitoring is required.');
  }

  // Storage: free space where the DB/backups live.
  let storage = { free_bytes: null, total_bytes: null, db_bytes: null };
  try {
    if (dataDir && typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync(dataDir);
      storage.free_bytes = Number(st.bavail) * Number(st.bsize);
      storage.total_bytes = Number(st.blocks) * Number(st.bsize);
    }
    if (dbPath && fs.existsSync(dbPath)) storage.db_bytes = fs.statSync(dbPath).size;
  } catch (_) { /* reported as unknown below */ }
  const GB = 1024 * 1024 * 1024;
  if (storage.free_bytes === null) {
    add('storage', 'Disk space for results/backups', 'warn',
      'Free disk space could not be read on this PC.',
      'Check the teacher PC has at least 1 GB free before the exam.');
  } else if (storage.free_bytes < 200 * 1024 * 1024) {
    add('storage', 'Disk space for results/backups', 'fail',
      `Only ${(storage.free_bytes / (1024 * 1024)).toFixed(0)} MB free. Backups/results may fail to save.`,
      'Free disk space on the teacher PC before Start Exam.');
  } else if (storage.free_bytes < GB) {
    add('storage', 'Disk space for results/backups', 'warn',
      `${(storage.free_bytes / (1024 * 1024)).toFixed(0)} MB free. Enough for one exam, but clear space soon.`,
      'Free disk space on the teacher PC.');
  } else {
    add('storage', 'Disk space for results/backups', 'pass',
      `${(storage.free_bytes / GB).toFixed(1)} GB free${storage.db_bytes !== null ? `; database is ${(storage.db_bytes / (1024 * 1024)).toFixed(1)} MB` : ''}.`);
  }

  // Time: server clock is the exam clock. NTP cannot be verified offline,
  // so say so instead of pretending.
  const serverTime = new Date(now);
  add('time', 'Teacher PC clock (exam time)', 'pass',
    `Server time ${serverTime.toISOString()} (UTC offset ${-serverTime.getTimezoneOffset()} min). Student timers use this clock; NTP sync cannot be verified offline, so compare it with a phone clock before Start Exam.`);

  const counts = { pass: 0, warn: 0, fail: 0 };
  for (const c of checks) counts[c.status]++;
  const ready = counts.fail === 0;
  return {
    generated_at: serverTime.toISOString(),
    server_time: serverTime.toISOString(),
    exam: exam ? { id: exam.id, title: exam.title, flow_state: exam.flow_state } : null,
    students_needed: studentsNeeded,
    ready,
    overall: !ready ? 'not_ready' : counts.warn ? 'ready_with_warnings' : 'ready',
    summary: counts,
    checks,
    pcs: summary,
    cameras: { configured: camerasConfigured, enabled: camerasEnabled },
    storage,
    network: { local_ips: lanIps },
  };
}

// ------------------------------------------------------------ auto backup
function autoBackupEnabled(env = process.env) {
  const v = String(env.CBT_AUTO_BACKUP ?? '').trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'off' || v === 'no');
}

const inFlight = new Map();

// Reuses the existing backup mechanism (better-sqlite3 db.backup into
// DATA_DIR/backups, same folder as Admin -> Backup) but never throws and
// never blocks the caller: Start/End Exam fire it and move on. Success and
// failure are both written to the activity log when a logger is supplied.
async function autoBackup({
  db, dataDir, reason = 'manual', examId = null, actor = 'admin', ip = '',
  logActivity = null, env = process.env, now = new Date(),
} = {}) {
  const safeReason = String(reason || 'manual').replace(/[^a-z0-9-]/gi, '-').toLowerCase();
  if (!autoBackupEnabled(env)) {
    return { attempted: false, ok: false, skipped: true, reason: safeReason, exam_id: examId, error: 'Auto backup disabled (CBT_AUTO_BACKUP=0).' };
  }
  const key = `${safeReason}:${examId ?? ''}`;
  if (inFlight.has(key)) return inFlight.get(key);

  const run = (async () => {
    const backupDir = path.join(dataDir, 'backups');
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const suffix = crypto.randomBytes(3).toString('hex');
    const filename = `cbt-auto-${safeReason}${examId ? `-exam${examId}` : ''}-${stamp}-${suffix}.db`;
    const backupPath = path.join(backupDir, filename);
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      await db.backup(backupPath);
      const size = fs.existsSync(backupPath) ? fs.statSync(backupPath).size : null;
      pruneAutoBackups(backupDir, env);
      if (logActivity) {
        try {
          logActivity(actor, 'DATABASE_AUTO_BACKUP_CREATED',
            `${filename} reason=${safeReason}${examId ? ` exam=${examId}` : ''}`, ip);
        } catch (_) {}
      }
      return { attempted: true, ok: true, file: filename, size_bytes: size, reason: safeReason, exam_id: examId };
    } catch (err) {
      try { if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath); } catch (_) {}
      if (logActivity) {
        try {
          logActivity(actor, 'DATABASE_AUTO_BACKUP_FAILED',
            `reason=${safeReason}${examId ? ` exam=${examId}` : ''} error=${err.message}`, ip);
        } catch (_) {}
      }
      // Logged, not thrown: a backup failure must never block an exam.
      console.error(`[lab-readiness] auto backup failed (${safeReason}):`, err.message);
      return { attempted: true, ok: false, reason: safeReason, exam_id: examId, error: err.message };
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, run);
  return run;
}

// Keep only the newest N auto backups so exam-day backups cannot fill the
// teacher PC disk. Manual/admin backups (other prefixes) are never touched.
function pruneAutoBackups(backupDir, env = process.env) {
  const keep = Math.max(1, Number(env.CBT_AUTO_BACKUP_KEEP) || 20);
  try {
    const files = fs.readdirSync(backupDir)
      .filter((f) => f.startsWith('cbt-auto-') && f.endsWith('.db'))
      .map((f) => ({ f, mtime: fs.statSync(path.join(backupDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const { f } of files.slice(keep)) {
      try { fs.unlinkSync(path.join(backupDir, f)); } catch (_) {}
    }
  } catch (_) {}
}

// Daily scheduled backup: Start/End Exam backups only exist on exam
// days, so a lab that only prepares (imports, seating) for weeks had
// no recent copy. Due when the newest auto backup is over 24h old
// (or none exists). Retention is the same prune as exam backups.
const DAILY_BACKUP_MS = 24 * 60 * 60 * 1000;
function dailyBackupDue(dataDir, now = new Date()) {
  const backups = listAutoBackups(dataDir);
  if (!backups.length) return true;
  return now.getTime() - new Date(backups[0].created_at).getTime() >= DAILY_BACKUP_MS;
}
async function maybeDailyBackup({ db, dataDir, logActivity = null, env = process.env, now = new Date() } = {}) {
  if (!autoBackupEnabled(env)) {
    return { attempted: false, ok: false, skipped: true, reason: 'daily', error: 'Auto backup disabled (CBT_AUTO_BACKUP=0).' };
  }
  if (!dailyBackupDue(dataDir, now)) {
    return { attempted: false, ok: true, skipped: true, reason: 'daily', error: null };
  }
  return autoBackup({ db, dataDir, reason: 'daily', logActivity, env, now });
}
// Check shortly after start (covers a PC that is off overnight and
// only on during lab hours), then hourly. unref: never keeps the
// server alive on its own. Returns the timer for tests/shutdown.
function startDailyBackupScheduler({ db, dataDir, logActivity = null, env = process.env, intervalMs = 60 * 60 * 1000, firstDelayMs = 60 * 1000 } = {}) {
  const run = () => { maybeDailyBackup({ db, dataDir, logActivity, env }).catch(() => {}); };
  const first = setTimeout(run, firstDelayMs);
  if (first.unref) first.unref();
  const timer = setInterval(run, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}

function listAutoBackups(dataDir) {
  const backupDir = path.join(dataDir, 'backups');
  try {
    return fs.readdirSync(backupDir)
      .filter((f) => f.startsWith('cbt-auto-') && f.endsWith('.db'))
      .map((f) => {
        const st = fs.statSync(path.join(backupDir, f));
        return { file: f, size_bytes: st.size, created_at: st.mtime.toISOString() };
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  } catch (_) {
    return [];
  }
}

module.exports = {
  ONLINE_WINDOW_MS,
  ensureLabReadinessSchema,
  parseHeartbeat,
  isOnline,
  scoreDevice,
  pcHealth,
  normalizeMac,
  magicPacket,
  isIpv4,
  deriveBroadcast,
  sendWakeOnLan,
  setupCheck,
  autoBackup,
  autoBackupEnabled,
  listAutoBackups,
  dailyBackupDue,
  maybeDailyBackup,
  startDailyBackupScheduler,
};
