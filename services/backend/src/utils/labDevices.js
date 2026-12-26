// Lab PC identity + seating eligibility.
//
// One physical PC runs two components (background agent + Electron
// kiosk), each with its own device-id file, so the same PC used to
// register twice: one approved row with the permanent system number
// (PC-001, row/seat) sitting offline, and a duplicate row with no
// system number online. Seating then picked the offline PC-001 and
// Start Kiosk opened nothing.
//
// Rules now:
//  - Same hostname + same IP re-registering reuses the existing PC
//    row, preserving approval, system number and lab layout. Each
//    component gets its own token (kiosk_device_tokens) so rotating
//    one component's token never breaks the other.
//  - A duplicate row that already exists is merged into the canonical
//    row on heartbeat; references move, the duplicate is deleted.
//  - Seating only ever uses approved PCs that have a system number
//    AND are online. Offline assigned PCs are named as blockers.
const ONLINE_WINDOW_MS = 20000; // heartbeat is every 15s; matches readiness

function physicalOrder(a, b) {
  const row = (a.lab_row ?? 9999) - (b.lab_row ?? 9999);
  if (row) return row;
  const seat = (a.lab_seat ?? 9999) - (b.lab_seat ?? 9999);
  if (seat) return seat;
  return String(a.system_number || a.hostname || a.device_id)
    .localeCompare(String(b.system_number || b.hostname || b.device_id), undefined, { numeric: true });
}

function isDeviceOnline(dev, now = Date.now()) {
  return !!(dev && dev.last_heartbeat
    && (now - new Date(dev.last_heartbeat + 'Z').getTime()) < ONLINE_WINDOW_MS);
}

function normalizeIp(ip) {
  return String(ip || '').trim().toLowerCase()
    .replace(/^::ffff:/, '')
    .replace(/^\[|\]$/g, '');
}
function normalizeHostname(h) { return String(h || '').trim().toLowerCase(); }

function deviceIps(dev) {
  return [dev.ip_address, dev.last_seen_ip].map(normalizeIp).filter(Boolean);
}
// Same physical PC: same hostname and a shared IP (registered or last seen).
function samePhysicalPc(a, b) {
  const host = normalizeHostname(a.hostname);
  if (!host || host !== normalizeHostname(b.hostname)) return false;
  const ips = new Set(deviceIps(a));
  return deviceIps(b).some((ip) => ips.has(ip));
}

// Canonical row wins: approved + system number first, then approved,
// then system number, then the oldest registration.
function canonicalRank(d) {
  return (d.approved ? 2 : 0) + (d.system_number ? 1 : 0);
}
function pickCanonical(devices) {
  return [...devices].sort((a, b) =>
    canonicalRank(b) - canonicalRank(a) || a.id - b.id)[0] || null;
}

function ensureDeviceTokens(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS kiosk_device_tokens (
    token_hash TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen_at TEXT
  )`);
}
function addDeviceToken(db, deviceId, tokenHash) {
  ensureDeviceTokens(db);
  db.prepare(`INSERT OR REPLACE INTO kiosk_device_tokens (token_hash, device_id, last_seen_at)
    VALUES (?,?,datetime('now'))`).run(tokenHash, deviceId);
  // Keep the legacy column pointing at a valid token for older code paths.
  db.prepare('UPDATE kiosk_devices SET device_token = ? WHERE device_id = ?')
    .run(tokenHash, deviceId);
}
function findDeviceByTokenHash(db, hash) {
  ensureDeviceTokens(db);
  return db.prepare(`SELECT kd.* FROM kiosk_device_tokens t
      JOIN kiosk_devices kd ON kd.device_id = t.device_id
      WHERE t.token_hash = ?`).get(hash)
    || db.prepare('SELECT * FROM kiosk_devices WHERE device_token = ?').get(hash)
    || null;
}

// Existing PC row for this hostname+IP, if any (re-register reuse).
function findReusableDevice(db, { hostname, ip, excludeDeviceId } = {}) {
  const probe = { hostname, ip_address: ip, last_seen_ip: ip };
  if (!normalizeHostname(hostname) || !normalizeIp(ip)) return null;
  const candidates = db.prepare(
    'SELECT * FROM kiosk_devices WHERE is_active = 1 AND device_id != ?'
  ).all(excludeDeviceId || '')
    .filter((d) => samePhysicalPc(probe, d));
  return pickCanonical(candidates);
}

const DEVICE_REF_TABLES = [
  'exam_attempts', 'exam_presence', 'kiosk_update_results',
  'seating_assignments', 'device_sessions', 'device_commands',
  'device_update_jobs', 'device_update_reports',
];
function moveDeviceReferences(db, fromId, toId) {
  const tables = new Set(db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table'"
  ).all().map((r) => r.name));
  for (const table of DEVICE_REF_TABLES) {
    if (!tables.has(table)) continue;
    if (table === 'seating_assignments') {
      // Canonical PC already seated in that plan: drop the duplicate seat.
      db.prepare(`DELETE FROM seating_assignments WHERE device_id = ?
        AND plan_id IN (SELECT plan_id FROM seating_assignments WHERE device_id = ?)`)
        .run(fromId, toId);
    }
    if (table === 'device_update_jobs') {
      db.prepare(`DELETE FROM device_update_jobs WHERE device_id = ?
        AND EXISTS (SELECT 1 FROM device_update_jobs j
          WHERE j.device_id = ? AND j.release_id = device_update_jobs.release_id
            AND j.component = device_update_jobs.component)`)
        .run(fromId, toId);
    }
    db.prepare(`UPDATE ${table} SET device_id = ? WHERE device_id = ?`).run(toId, fromId);
  }
}

// Merge every duplicate row for the same physical PC into the canonical
// row. Returns the canonical device (possibly `current` itself).
function mergeDuplicateDevices(db, current) {
  if (!current || !normalizeHostname(current.hostname)) return current;
  const group = db.prepare('SELECT * FROM kiosk_devices WHERE is_active = 1').all()
    .filter((d) => d.device_id === current.device_id || samePhysicalPc(current, d));
  if (group.length < 2) return current;
  const canonical = pickCanonical(group);
  // LAN security: hostname+IP is not identity proof (anyone on that PC,
  // or taking its IP, can claim it). Never let an UNAPPROVED duplicate
  // merge into an approved PC — that would silently upgrade its token
  // to the approved system and its kiosk assignment. A duplicate merges
  // only after faculty approve it in Laboratory (admin action = proof).
  const duplicates = group.filter((d) => d.device_id !== canonical.device_id
    && !(canonical.approved && !d.approved));
  if (!duplicates.length) return current;
  ensureDeviceTokens(db);
  db.transaction(() => {
    for (const dup of duplicates) {
      // The duplicate component keeps working: its token now belongs
      // to the canonical PC.
      if (dup.device_token) {
        db.prepare(`INSERT OR IGNORE INTO kiosk_device_tokens (token_hash, device_id)
          VALUES (?,?)`).run(dup.device_token, canonical.device_id);
      }
      db.prepare('UPDATE kiosk_device_tokens SET device_id = ? WHERE device_id = ?')
        .run(canonical.device_id, dup.device_id);
      moveDeviceReferences(db, dup.device_id, canonical.device_id);
      db.prepare('DELETE FROM kiosk_devices WHERE device_id = ?').run(dup.device_id);
    }
    // Canonical row inherits the freshest contact details, never loses
    // approval / system number / layout.
    const freshest = [...group].sort((a, b) =>
      String(b.last_heartbeat || '').localeCompare(String(a.last_heartbeat || '')))[0];
    db.prepare(`UPDATE kiosk_devices SET
        hostname = COALESCE(hostname, ?),
        ip_address = COALESCE(?, ip_address),
        last_seen_ip = COALESCE(?, last_seen_ip),
        last_heartbeat = COALESCE(?, last_heartbeat),
        updated_at = datetime('now')
      WHERE device_id = ?`)
      .run(freshest.hostname || null, freshest.ip_address || null,
        freshest.last_seen_ip || null, freshest.last_heartbeat || null,
        canonical.device_id);
  })();
  return db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?')
    .get(canonical.device_id) || canonical;
}

// Seating eligibility partition. Only `eligible` may ever be seated:
// approved + permanent system number + online right now.
function seatingDevices(db, now = Date.now()) {
  const approved = db.prepare(
    'SELECT * FROM kiosk_devices WHERE approved = 1 AND is_active = 1'
  ).all().sort(physicalOrder);
  const eligible = approved.filter((d) => d.system_number && isDeviceOnline(d, now));
  const offlineAssigned = approved.filter((d) => d.system_number && !isDeviceOnline(d, now));
  const unassigned = approved.filter((d) => !d.system_number);
  return { approved, eligible, offlineAssigned, unassigned };
}

function deviceLabel(d) {
  return d.system_number || d.hostname || d.device_label || d.device_id;
}

// Clear, faculty-readable blocker when online assigned PCs are short.
function seatingShortageMessage(partition, studentCount) {
  const { eligible, offlineAssigned, unassigned } = partition;
  let msg = `Only ${eligible.length} online lab system(s) with a system number for ${studentCount} student(s).`;
  if (offlineAssigned.length) {
    msg += ` Blocker: assigned system(s) offline: ${offlineAssigned.map(deviceLabel).join(', ')}`
      + ' — switch those PCs on / start the kiosk agent, then try again.';
  }
  if (unassigned.length) {
    msg += ` ${unassigned.length} approved PC(s) have no system number yet`
      + ` (${unassigned.map(deviceLabel).join(', ')}) — set system number/row/seat in Laboratory.`;
  }
  if (!offlineAssigned.length && !unassigned.length) {
    msg += ' Register/approve more systems in Laboratory (keep spare systems for fallback).';
  }
  return msg;
}

module.exports = {
  ONLINE_WINDOW_MS, physicalOrder, isDeviceOnline,
  normalizeIp, normalizeHostname, samePhysicalPc,
  ensureDeviceTokens, addDeviceToken, findDeviceByTokenHash,
  findReusableDevice, mergeDuplicateDevices,
  seatingDevices, seatingShortageMessage, deviceLabel,
};
