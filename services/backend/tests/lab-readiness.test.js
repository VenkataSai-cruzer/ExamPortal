const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const axios = require('axios');
const Database = require('better-sqlite3');
const testSpawnEnv = require('./helpers/spawnEnv');
const svc = require('../src/services/labReadiness');

const schema = fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8');
const hb = (ageSeconds) => new Date(Date.now() - ageSeconds * 1000)
  .toISOString().replace('T', ' ').slice(0, 19);

function freshDb() {
  const db = new Database(':memory:');
  db.exec(schema);
  svc.ensureLabReadinessSchema(db);
  return db;
}
function addDevice(db, overrides = {}) {
  const d = {
    device_id: 'pc-1', hostname: 'LAB-1', system_number: 'PC-001',
    lab_row: 1, lab_seat: 1, approved: 1, is_active: 1,
    last_heartbeat: hb(5), mac_address: 'AA:BB:CC:DD:EE:01', ...overrides,
  };
  const info = db.prepare(
    `INSERT INTO kiosk_devices (device_id, hostname, system_number, lab_row, lab_seat,
       approved, is_active, last_heartbeat, mac_address)
     VALUES (@device_id, @hostname, @system_number, @lab_row, @lab_seat,
       @approved, @is_active, @last_heartbeat, @mac_address)`
  ).run(d);
  return { ...d, id: info.lastInsertRowid };
}

// ------------------------------------------------------------------ unit
test('schema ensure adds mac_address to an old kiosk_devices table', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE kiosk_devices (id INTEGER PRIMARY KEY, device_id TEXT)');
  svc.ensureLabReadinessSchema(db);
  svc.ensureLabReadinessSchema(db); // idempotent
  const cols = db.prepare('PRAGMA table_info(kiosk_devices)').all().map((c) => c.name);
  assert.ok(cols.includes('mac_address'));
  db.close();
});

test('health score: healthy PC scores high, offline/unapproved explain deductions', () => {
  const db = freshDb();
  addDevice(db);
  addDevice(db, {
    device_id: 'pc-2', hostname: 'LAB-2', system_number: 'PC-002', lab_seat: 2,
    last_heartbeat: hb(7200), mac_address: null,
  });
  addDevice(db, {
    device_id: 'pc-3', hostname: 'LAB-3', system_number: null, lab_row: null,
    lab_seat: null, approved: 0, last_heartbeat: null, mac_address: null,
  });
  const health = svc.pcHealth(db);
  const byId = Object.fromEntries(health.pcs.map((p) => [p.device_id, p]));
  assert.strictEqual(byId['pc-1'].health_score, 100);
  assert.strictEqual(byId['pc-1'].health_status, 'healthy');
  assert.strictEqual(byId['pc-1'].online, true);
  assert.ok(byId['pc-2'].health_score < 80);
  assert.strictEqual(byId['pc-2'].online, false);
  assert.ok(byId['pc-2'].reasons.some((r) => /offline/i.test(r)));
  assert.ok(byId['pc-2'].reasons.some((r) => /MAC/.test(r)));
  assert.strictEqual(byId['pc-3'].health_status, 'critical');
  assert.ok(byId['pc-3'].reasons.some((r) => /not approved/i.test(r)));
  assert.strictEqual(health.summary.approved, 2);
  assert.strictEqual(health.summary.approved_online, 1);
  db.close();
});

test('spare recommendation excludes PCs seated in the locked plan', () => {
  const db = freshDb();
  db.prepare("INSERT INTO classes (name) VALUES ('III CSE-A')").run();
  db.prepare("INSERT INTO subjects (name) VALUES ('DBMS')").run();
  const examId = db.prepare(
    `INSERT INTO exams (title, subject_id, class_id, scheduled_date, scheduled_time)
     VALUES ('DBMS Mid', 1, 1, '2026-12-31', '09:00')`
  ).run().lastInsertRowid;
  const studentId = db.prepare(
    "INSERT INTO students (admission_number, surname, first_name, class_id, password_hash) VALUES ('R001','A','B',1,'x')"
  ).run().lastInsertRowid;
  addDevice(db); // pc-1 seated
  addDevice(db, { device_id: 'pc-2', hostname: 'LAB-2', system_number: 'PC-002', lab_seat: 2, mac_address: 'AA:BB:CC:DD:EE:02' });
  addDevice(db, { device_id: 'pc-3', hostname: 'LAB-3', system_number: 'PC-003', lab_seat: 3, last_heartbeat: hb(3600), mac_address: null });
  const planId = db.prepare(
    "INSERT INTO seating_plans (exam_id, mode, status) VALUES (?, 'normal', 'locked')"
  ).run(examId).lastInsertRowid;
  db.prepare('INSERT INTO seating_assignments (plan_id, student_id, device_id) VALUES (?, ?, ?)')
    .run(planId, studentId, 'pc-1');

  const health = svc.pcHealth(db, { examId });
  assert.strictEqual(health.summary.seated, 1);
  assert.strictEqual(health.summary.spare_online, 1, 'only pc-2 is an online spare');
  assert.strictEqual(health.spare_recommendation.needed, false);
  assert.strictEqual(health.spare_recommendation.candidates[0].device_id, 'pc-2');
  const seated = health.pcs.find((p) => p.device_id === 'pc-1');
  assert.strictEqual(seated.assigned, true);
  assert.strictEqual(seated.is_spare_candidate, false);

  // Take the spare offline: recommendation must flag the gap.
  db.prepare("UPDATE kiosk_devices SET last_heartbeat = ? WHERE device_id = 'pc-2'").run(hb(3600));
  const degraded = svc.pcHealth(db, { examId });
  assert.strictEqual(degraded.summary.spare_online, 0);
  assert.strictEqual(degraded.spare_recommendation.needed, true);
  assert.match(degraded.spare_recommendation.message, /spare/i);
  db.close();
});

test('setup checker: empty lab is not ready, seeded lab is ready with warnings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-lab-check-'));
  const db = freshDb();
  const empty = svc.setupCheck(db, { dataDir: dir, localIPs: [] });
  assert.strictEqual(empty.ready, false);
  assert.strictEqual(empty.overall, 'not_ready');
  const byKey = Object.fromEntries(empty.checks.map((c) => [c.key, c.status]));
  assert.strictEqual(byKey.network, 'fail');
  assert.strictEqual(byKey.pcs_approved, 'fail');
  assert.strictEqual(byKey.pcs_online, 'fail');
  assert.strictEqual(byKey.cameras, 'warn');
  assert.ok(['pass', 'warn'].includes(byKey.storage));
  assert.strictEqual(byKey.time, 'pass');
  assert.ok(empty.server_time);

  addDevice(db);
  addDevice(db, { device_id: 'pc-2', hostname: 'LAB-2', system_number: 'PC-002', lab_seat: 2, mac_address: 'AA:BB:CC:DD:EE:02' });
  const ready = svc.setupCheck(db, { dataDir: dir, localIPs: ['192.168.1.10'] });
  assert.strictEqual(ready.ready, true);
  // No camera configured -> warning, honestly not a pass.
  assert.strictEqual(ready.overall, 'ready_with_warnings');
  assert.strictEqual(ready.checks.find((c) => c.key === 'spare').status, 'pass');
  assert.match(ready.checks.find((c) => c.key === 'cameras').detail, /No CCTV/);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('MAC normalization and magic packet shape', () => {
  assert.strictEqual(svc.normalizeMac('aa-bb-cc-dd-ee-ff'), 'AA:BB:CC:DD:EE:FF');
  assert.strictEqual(svc.normalizeMac('aabb.ccdd.eeff'), 'AA:BB:CC:DD:EE:FF');
  assert.strictEqual(svc.normalizeMac('AABBCCDDEEFF'), 'AA:BB:CC:DD:EE:FF');
  assert.strictEqual(svc.normalizeMac('AA:BB:CC'), null);
  assert.strictEqual(svc.normalizeMac('not-a-mac'), null);
  assert.strictEqual(svc.normalizeMac('FF:FF:FF:FF:FF:FF'), null);
  const packet = svc.magicPacket('AA:BB:CC:DD:EE:FF');
  assert.strictEqual(packet.length, 102);
  assert.ok(packet.subarray(0, 6).every((b) => b === 0xff));
  assert.strictEqual(packet.subarray(6, 12).toString('hex'), 'aabbccddeeff');
  assert.strictEqual(packet.subarray(96, 102).toString('hex'), 'aabbccddeeff');
  assert.strictEqual(svc.deriveBroadcast('192.168.1.42'), '192.168.1.255');
  assert.strictEqual(svc.deriveBroadcast('bogus'), null);
});

test('Wake-on-LAN sends via injected socket and never claims confirmation', async () => {
  const sent = [];
  const fakeSocket = () => ({
    once() {}, bind(cb) { cb(); }, setBroadcast() {}, close() {},
    send(buf, off, len, port, host, cb) { sent.push({ len, port, host }); cb(null); },
  });
  const result = await svc.sendWakeOnLan('aa-bb-cc-dd-ee-ff', {
    deviceIp: '192.168.1.42', socketFactory: fakeSocket,
  });
  assert.strictEqual(result.attempted, true);
  assert.strictEqual(result.sent, true);
  assert.strictEqual(result.confirmed, false);
  assert.strictEqual(result.broadcast_address, '192.168.1.255');
  assert.strictEqual(result.broadcast_source, 'derived_/24_from_device_ip');
  assert.deepStrictEqual(sent.map((s) => s.port), [9, 7]);
  assert.ok(sent.every((s) => s.len === 102));

  const invalid = await svc.sendWakeOnLan('nope', { socketFactory: fakeSocket });
  assert.strictEqual(invalid.attempted, false);
  assert.strictEqual(invalid.sent, false);

  const failing = await svc.sendWakeOnLan('AA:BB:CC:DD:EE:FF', {
    broadcastAddress: '255.255.255.255', port: 9,
    socketFactory: () => ({
      once() {}, bind(cb) { cb(); }, setBroadcast() {}, close() {},
      send(buf, off, len, port, host, cb) { cb(new Error('network unreachable')); },
    }),
  });
  assert.strictEqual(failing.sent, false);
  assert.strictEqual(failing.confirmed, false);
  assert.ok(failing.errors.length);
});

test('auto backup writes a real DB copy, logs, prunes, and never throws', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-lab-backup-'));
  const db = new Database(path.join(dir, 'cbt.db'));
  db.exec('CREATE TABLE t (id INTEGER)');
  const logs = [];
  const logActivity = (actor, action, details) => logs.push({ actor, action, details });

  const first = await svc.autoBackup({
    db, dataDir: dir, reason: 'before-start-exam', examId: 7, logActivity,
  });
  assert.strictEqual(first.ok, true);
  assert.match(first.file, /^cbt-auto-before-start-exam-exam7-.*\.db$/);
  assert.ok(fs.existsSync(path.join(dir, 'backups', first.file)));
  assert.ok(logs.some((l) => l.action === 'DATABASE_AUTO_BACKUP_CREATED'));

  // Prune: keep only the newest 2 auto backups.
  for (let i = 0; i < 3; i++) {
    await svc.autoBackup({
      db, dataDir: dir, reason: 'after-end-exam', examId: 7, logActivity,
      env: { CBT_AUTO_BACKUP_KEEP: '2' },
    });
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.strictEqual(svc.listAutoBackups(dir).length, 2);

  const disabled = await svc.autoBackup({
    db, dataDir: dir, reason: 'manual', env: { CBT_AUTO_BACKUP: '0' },
  });
  assert.strictEqual(disabled.skipped, true);
  assert.strictEqual(disabled.attempted, false);

  const broken = await svc.autoBackup({
    db: { backup: async () => { throw new Error('disk full'); } },
    dataDir: dir, reason: 'before-start-exam', examId: 9, logActivity,
  });
  assert.strictEqual(broken.ok, false);
  assert.match(broken.error, /disk full/);
  assert.ok(logs.some((l) => l.action === 'DATABASE_AUTO_BACKUP_FAILED'));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// ------------------------------------------------------------- integration
const PORT = 3198;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-lab-readiness-'));
let serverProc; let admin; const deviceRowIds = {};

before(async () => {
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123',
      JWT_SECRET: process.env.JWT_SECRET || 'lab-readiness-test-secret-0123456789',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const login = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  admin = { Authorization: `Bearer ${login.data.token}` };
  for (const n of [1, 2]) {
    const deviceId = `lab-pc-${n}`;
    const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: `LAB-${n}` });
    await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
    const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
    const dev = devices.find((d) => d.device_id === deviceId);
    deviceRowIds[deviceId] = dev.id;
    await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`,
      { approved: true, is_active: true, lab_row: 1, lab_seat: n }, { headers: admin });
    await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
  }
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('API requires faculty auth', async () => {
  const res = await axios.get(`${BASE}/api/admin/lab-readiness/pcs/health`, { validateStatus: () => true });
  assert.strictEqual(res.status, 401);
});

test('API: MAC save, health/spare, setup checker, Wake-on-LAN attempt', async () => {
  const badMac = await axios.patch(
    `${BASE}/api/admin/lab-readiness/pcs/${deviceRowIds['lab-pc-1']}/mac`,
    { mac_address: 'hello' }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(badMac.status, 400);

  const saved = await axios.patch(
    `${BASE}/api/admin/lab-readiness/pcs/${deviceRowIds['lab-pc-1']}/mac`,
    { mac_address: 'aa-bb-cc-dd-ee-01' }, { headers: admin });
  assert.strictEqual(saved.data.device.mac_address, 'AA:BB:CC:DD:EE:01');

  const health = (await axios.get(`${BASE}/api/admin/lab-readiness/pcs/health`, { headers: admin })).data;
  assert.strictEqual(health.summary.approved, 2);
  assert.strictEqual(health.summary.approved_online, 2);
  assert.strictEqual(health.summary.spare_online, 2);
  const pc1 = health.pcs.find((p) => p.device_id === 'lab-pc-1');
  assert.strictEqual(pc1.has_mac, true);
  assert.ok(pc1.health_score >= 80);

  const check = (await axios.post(`${BASE}/api/admin/lab-readiness/setup-check`, {}, { headers: admin })).data;
  assert.ok(Array.isArray(check.checks));
  assert.deepStrictEqual(
    check.checks.map((c) => c.key),
    ['network', 'pcs_approved', 'pcs_online', 'spare', 'cameras', 'storage', 'time']);
  assert.strictEqual(check.checks.find((c) => c.key === 'pcs_online').status, 'pass');
  assert.strictEqual(typeof check.ready, 'boolean');

  // Wake the PC with a saved MAC (loopback broadcast keeps the test local).
  const wake = await axios.post(
    `${BASE}/api/admin/lab-readiness/pcs/${deviceRowIds['lab-pc-1']}/wake`,
    { broadcast_address: '127.0.0.1', port: 9 }, { headers: admin, validateStatus: () => true });
  assert.ok([200, 502].includes(wake.status));
  assert.strictEqual(wake.data.attempted, true);
  assert.strictEqual(wake.data.sent, wake.status === 200);
  assert.strictEqual(wake.data.confirmed, false);
  assert.strictEqual(wake.data.mac_address, 'AA:BB:CC:DD:EE:01');

  // PC without a MAC: honest 400, nothing attempted.
  const noMac = await axios.post(
    `${BASE}/api/admin/lab-readiness/pcs/${deviceRowIds['lab-pc-2']}/wake`,
    {}, { headers: admin, validateStatus: () => true });
  assert.strictEqual(noMac.status, 400);
  assert.strictEqual(noMac.data.attempted, false);
  assert.match(noMac.data.error, /MAC/);

  // Supplying the MAC on wake saves it for next time.
  const wake2 = await axios.post(
    `${BASE}/api/admin/lab-readiness/pcs/lab-pc-2/wake`,
    { mac_address: 'AA:BB:CC:DD:EE:02', broadcast_address: '127.0.0.1', port: 9 },
    { headers: admin, validateStatus: () => true });
  assert.ok([200, 502].includes(wake2.status));
  assert.strictEqual(wake2.data.attempted, true);
  assert.strictEqual(wake2.data.confirmed, false);
  const health2 = (await axios.get(`${BASE}/api/admin/lab-readiness/pcs/health`, { headers: admin })).data;
  assert.strictEqual(health2.pcs.find((p) => p.device_id === 'lab-pc-2').mac_address, 'AA:BB:CC:DD:EE:02');
});

test('API: Start Exam and End Exam fire non-blocking auto backups', async () => {
  const subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: admin })).data.subjects[0].id;
  const classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: admin })).data.classes[0].id;
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Lab Readiness Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00',
    duration_minutes: 30, num_questions: 1,
  }, { headers: admin });
  const examId = exam.data.id;
  assert.ok(examId);

  // Put the exam in the lobby directly (seating/kiosk flow is covered by
  // pdf-flow tests); this test proves the backup hooks on the transitions.
  const direct = new Database(path.join(DATA_DIR, 'cbt.db'));
  direct.prepare("UPDATE exams SET flow_state = 'kiosk_lobby' WHERE id = ?").run(examId);
  direct.close();

  const backupDir = path.join(DATA_DIR, 'backups');
  const waitForBackup = async (prefix) => {
    for (let i = 0; i < 40; i++) {
      const files = fs.existsSync(backupDir) ? fs.readdirSync(backupDir) : [];
      const hit = files.find((f) => f.startsWith(prefix));
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  };

  const started = await axios.post(`${BASE}/api/exams/${examId}/start-exam`, { confirmOverride: true }, { headers: admin });
  assert.strictEqual(started.data.flow_state, 'live');
  assert.strictEqual(started.data.auto_backup.attempted, true);
  assert.strictEqual(started.data.auto_backup.status, 'started');
  const beforeFile = await waitForBackup(`cbt-auto-before-start-exam-exam${examId}-`);
  assert.ok(beforeFile, 'before-start auto backup file created');

  const ended = await axios.post(`${BASE}/api/exams/${examId}/end-exam`, {}, { headers: admin });
  assert.strictEqual(ended.data.flow_state, 'ended');
  assert.strictEqual(ended.data.auto_backup.attempted, true);
  const afterFile = await waitForBackup(`cbt-auto-after-end-exam-exam${examId}-`);
  assert.ok(afterFile, 'after-end auto backup file created');

  const listed = (await axios.get(`${BASE}/api/admin/lab-readiness/auto-backups`, { headers: admin })).data;
  assert.strictEqual(listed.enabled, true);
  assert.ok(listed.backups.some((b) => b.file === beforeFile));
  assert.ok(listed.backups.some((b) => b.file === afterFile));

  // Backup file lands before its activity-log row; poll for both rows
  // instead of racing the async backup writer.
  let log = [];
  for (let i = 0; i < 40; i++) {
    log = (await axios.get(`${BASE}/api/admin/activity-log?limit=100`, { headers: admin })).data.log;
    const has = (tag) => log.some((l) => l.action === 'DATABASE_AUTO_BACKUP_CREATED'
      && String(l.details).includes(tag));
    if (has('before-start-exam') && has('after-end-exam')) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(log.some((l) => l.action === 'DATABASE_AUTO_BACKUP_CREATED'
    && String(l.details).includes('before-start-exam')));
  assert.ok(log.some((l) => l.action === 'DATABASE_AUTO_BACKUP_CREATED'
    && String(l.details).includes('after-end-exam')));
});
