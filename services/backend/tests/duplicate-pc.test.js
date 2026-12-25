// Duplicate lab PC identity: agent + Electron kiosk on one PC must be
// ONE approved system (PC-001, row/seat), never an online duplicate
// with no system number while PC-001 sits offline. Seating uses only
// online PCs with a system number; offline assigned PCs are blockers.
// LAN security: agent + kiosk share one identity file; a second
// component registering with only hostname+IP (no token) must NOT
// inherit approval — it stays pending until faculty approve it once
// in Laboratory, which merges it into the canonical PC.
const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const crypto = require('crypto');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join(os.tmpdir(), 'cbt-duplicate-pc-test-' + Date.now());
const PORT = 3096;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let H;
const agentId = 'agent-' + crypto.randomUUID();
const kioskId = 'kiosk-' + crypto.randomUUID();
let agentToken;
let kioskToken;

function directDb() {
  const Database = require('better-sqlite3');
  return new Database(path.join(DATA_DIR, 'cbt.db'));
}
async function devices() {
  return (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: H })).data.devices;
}

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123',
      JWT_SECRET: 'duplicate-pc-test-secret-at-least-32-chars',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const al = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  H = { Authorization: `Bearer ${al.data.token}` };
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('same hostname+IP without token stays pending; faculty approval merges into approved PC', async () => {
  const reg = await axios.post(`${BASE}/api/kiosk/register`, {
    device_id: agentId, hostname: 'VenkatSai', device_label: 'VenkatSai',
    app_version: 'agent-1.0.0', os_info: 'win32 10',
  });
  agentToken = reg.data.device_token;
  assert.equal(reg.data.approved, false);

  const [pending] = await devices();
  const approved = await axios.patch(`${BASE}/api/admin/kiosks/devices/${pending.id}`,
    { approved: true, lab_row: 1, lab_seat: 1 }, { headers: H });
  assert.equal(approved.data.device.system_number, 'PC-001');

  // A component with a lost/new identity registers from the same PC:
  // hostname+IP alone must not inherit the approved PC (anyone at
  // that PC before the kiosk opens could claim it).
  const reg2 = await axios.post(`${BASE}/api/kiosk/register`, {
    device_id: kioskId, hostname: 'VenkatSai', device_label: 'VenkatSai',
    app_version: '1.0.0', os_info: 'win32 10',
  });
  kioskToken = reg2.data.device_token;
  assert.equal(reg2.data.device_id, kioskId, 'pending duplicate, not canonical identity');
  assert.equal(reg2.data.approved, false, 'approval not inherited');
  assert.equal(reg2.data.system_number, null);
  const hbPending = await axios.post(`${BASE}/api/kiosk/heartbeat`, {},
    { headers: { Authorization: `Bearer ${kioskToken}` } });
  assert.equal(hbPending.data.approved, false, 'heartbeat does not upgrade pending duplicate');

  // Faculty approve it once in Laboratory: merges into PC-001.
  const dup = (await devices()).find((d) => d.device_id === kioskId);
  const merged = await axios.patch(`${BASE}/api/admin/kiosks/devices/${dup.id}`,
    { approved: true }, { headers: H });
  assert.equal(merged.data.merged, true);
  assert.equal(merged.data.device.system_number, 'PC-001');

  const list = await devices();
  assert.equal(list.length, 1, 'no duplicate row after approval merge');
  assert.equal(list[0].lab_row, 1);
  assert.equal(list[0].lab_seat, 1);

  // Both component tokens keep working.
  for (const token of [agentToken, kioskToken]) {
    const hb = await axios.post(`${BASE}/api/kiosk/heartbeat`, {},
      { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(hb.data.device_id, agentId);
    assert.equal(hb.data.system_number, 'PC-001');
  }
});

test('pre-existing duplicate row merges into approved PC on heartbeat', async () => {
  // Simulate the old bug: duplicate online row, no system number.
  const dupToken = crypto.randomBytes(32).toString('hex');
  const dupHash = crypto.createHash('sha256').update(dupToken).digest('hex');
  const db = directDb();
  db.prepare(`INSERT INTO kiosk_devices
      (device_id, hostname, device_label, ip_address, last_seen_ip, app_version,
       device_token, registration_status, approved, is_active, last_heartbeat)
      VALUES (?,?,?,?,?,?,?,?,1,1,datetime('now'))`)
    .run('dup-' + crypto.randomUUID(), 'VenkatSai', 'VenkatSai',
      '127.0.0.1', '127.0.0.1', 'agent-1.0.0', dupHash, 'registered');
  db.close();
  assert.equal((await devices()).length, 2);

  const hb = await axios.post(`${BASE}/api/kiosk/heartbeat`, {},
    { headers: { Authorization: `Bearer ${dupToken}` } });
  assert.equal(hb.data.merged, true);
  assert.equal(hb.data.device_id, agentId);
  assert.equal(hb.data.system_number, 'PC-001');

  const list = await devices();
  assert.equal(list.length, 1, 'duplicate deleted after merge');
  assert.equal(list[0].device_id, agentId);
  assert.equal(list[0].online, true);
});

test('seating only online assigned PCs; offline PC-001 is a named blocker', async () => {
  const classes = (await axios.get(`${BASE}/api/meta/classes`, { headers: H })).data.classes;
  const subjects = (await axios.get(`${BASE}/api/meta/subjects`, { headers: H })).data.subjects;
  await axios.post(`${BASE}/api/questions`, {
    subject_id: subjects[0].id, question_text: 'Q?', option_a: 'A', option_b: 'B',
    option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: H });
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Duplicate PC Test', subject_id: subjects[0].id, class_id: classes[0].id,
    scheduled_date: '2026-12-24', scheduled_time: '09:00', duration_minutes: 30, num_questions: 1,
  }, { headers: H });
  await axios.post(`${BASE}/api/students`, {
    admission_number: 'DUP001', surname: 'Test', first_name: 'Student', class_id: classes[0].id,
  }, { headers: H });

  // Online PC-001 seats fine.
  const plan = await axios.post(`${BASE}/api/admin/seating/plans`,
    { exam_id: exam.data.id, mode: 'normal' }, { headers: H });
  const detail = await axios.get(`${BASE}/api/admin/seating/plans/${plan.data.planId}`, { headers: H });
  assert.equal(detail.data.assignments[0].device_id, agentId);
  assert.equal(detail.data.assignments[0].system_number, 'PC-001');

  // PC-001 goes offline: new seating must refuse and name the blocker,
  // never seat the student on the offline system.
  const db = directDb();
  db.prepare("UPDATE kiosk_devices SET last_heartbeat=datetime('now','-10 minutes') WHERE device_id=?")
    .run(agentId);
  db.close();
  const blocked = await axios.post(`${BASE}/api/admin/seating/plans`,
    { exam_id: exam.data.id, mode: 'normal' }, { headers: H, validateStatus: () => true });
  assert.equal(blocked.status, 400);
  assert.match(blocked.data.error, /Blocker: assigned system\(s\) offline: PC-001/);
});
