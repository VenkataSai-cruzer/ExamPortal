const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Force logout (offline + kiosk assignment), empty/no section, and
// server-side student pagination.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-force-logout-test-' + Date.now());
const PORT = 3149;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let adminHeaders;
let classId;
let emptyClassId;
let kioskStudentId;
let offlineStudentId;

function openDb() {
  const Database = require('better-sqlite3');
  return new Database(path.join(DATA_DIR, 'cbt.db'));
}

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT), CBT_ADMIN_PASSWORD: 'admin12345', JWT_SECRET: process.env.JWT_SECRET || 'test-secret-at-least-32-characters-long', },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const al = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin12345' });
  adminHeaders = { Authorization: `Bearer ${al.data.token}` };
  classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: adminHeaders })).data.classes[0].id;
  const empty = await axios.post(`${BASE}/api/meta/classes`, { name: 'Empty Section ZZ' }, { headers: adminHeaders });
  emptyClassId = empty.data.id;

  // 3 in a section, 2 with no section.
  for (const [adm, surname, cid] of [
    ['FL001', 'Alpha', classId], ['FL002', 'Beta', classId], ['FL003', 'Gamma', classId],
    ['FL004', 'Delta', null], ['FL005', 'Epsilon', null],
  ]) {
    await axios.post(`${BASE}/api/students`,
      { admission_number: adm, surname, first_name: 'Test', class_id: cid }, { headers: adminHeaders });
  }
  const all = (await axios.get(`${BASE}/api/students`, { headers: adminHeaders })).data.students;
  kioskStudentId = all.find((s) => s.admission_number === 'FL001').id;
  offlineStudentId = all.find((s) => s.admission_number === 'FL004').id;
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('pagination: page/pageSize slice with honest total, page clamps', async () => {
  const p1 = (await axios.get(`${BASE}/api/students?page=1&pageSize=2`, { headers: adminHeaders })).data;
  assert.strictEqual(p1.students.length, 2);
  assert.strictEqual(p1.total, 5);
  assert.strictEqual(p1.activeCount, 5);
  assert.strictEqual(p1.page, 1);
  const p3 = (await axios.get(`${BASE}/api/students?page=3&pageSize=2`, { headers: adminHeaders })).data;
  assert.strictEqual(p3.students.length, 1);
  // Beyond the end clamps to the last page instead of an empty list.
  const p9 = (await axios.get(`${BASE}/api/students?page=99&pageSize=2`, { headers: adminHeaders })).data;
  assert.strictEqual(p9.page, 3);
  assert.strictEqual(p9.students.length, 1);
  // No pagination params keeps the legacy full-list behaviour.
  const full = (await axios.get(`${BASE}/api/students`, { headers: adminHeaders })).data;
  assert.strictEqual(full.students.length, 5);
});

test('empty section and no-section filters', async () => {
  const none = (await axios.get(`${BASE}/api/students?classId=none`, { headers: adminHeaders })).data;
  assert.strictEqual(none.total, 2);
  assert.ok(none.students.every((s) => s.class_id === null));
  const empty = (await axios.get(`${BASE}/api/students?classId=${emptyClassId}`, { headers: adminHeaders })).data;
  assert.strictEqual(empty.total, 0);
  assert.deepStrictEqual(empty.students, []);
  await assert.rejects(
    axios.get(`${BASE}/api/students?classId=abc`, { headers: adminHeaders }),
    (err) => err.response.status === 400
  );
  // LIKE wildcards in search are literal, not "match everyone".
  const wild = (await axios.get(`${BASE}/api/students?search=${encodeURIComponent('%')}`, { headers: adminHeaders })).data;
  assert.strictEqual(wild.total, 0);
});

test('force logout of an offline student with no session is honest', async () => {
  const res = await axios.post(`${BASE}/api/students/${offlineStudentId}/force-logout`, {}, { headers: adminHeaders });
  assert.strictEqual(res.data.hadSession, false);
  assert.strictEqual(res.data.stoppedDeviceSessions, 0);
  assert.match(res.data.message, /no active session/i);
});

test('force logout ends the kiosk assignment so auto-relogin cannot resume', async () => {
  const db = openDb();
  const subjectId = db.prepare('SELECT id FROM subjects LIMIT 1').get().id;
  const exam = db.prepare(
    `INSERT INTO exams (title, subject_id, class_id, scheduled_date, scheduled_time, duration_minutes, num_questions)
     VALUES ('FL Exam', ?, ?, '2026-12-31', '09:00', 30, 1)`
  ).run(subjectId, classId);
  db.prepare(
    `INSERT INTO kiosk_devices (device_id, hostname, approved, is_active, system_number, lab_row, lab_seat)
     VALUES ('fl-device-1', 'PC-FL', 1, 1, 'PC-901', 1, 1)`
  ).run();
  db.prepare(
    `INSERT INTO device_sessions (device_id, exam_id, student_id, assignment_token, status, expires_at)
     VALUES ('fl-device-1', ?, ?, 'hashed-token', 'active', datetime('now', '+2 hours'))`
  ).run(exam.lastInsertRowid, kioskStudentId);
  db.prepare(`UPDATE students SET active_token = 'live-token-hash', active_login_at = datetime('now') WHERE id = ?`)
    .run(kioskStudentId);
  db.close();

  const res = await axios.post(`${BASE}/api/students/${kioskStudentId}/force-logout`, {}, { headers: adminHeaders });
  assert.strictEqual(res.data.hadSession, true);
  assert.strictEqual(res.data.stoppedDeviceSessions, 1);
  assert.match(res.data.message, /kiosk assignment ended/i);

  const db2 = openDb();
  const student = db2.prepare('SELECT active_token, active_login_at FROM students WHERE id = ?').get(kioskStudentId);
  assert.strictEqual(student.active_token, null);
  assert.strictEqual(student.active_login_at, null);
  const session = db2.prepare('SELECT status FROM device_sessions WHERE student_id = ?').get(kioskStudentId);
  assert.strictEqual(session.status, 'stopped');
  db2.close();

  // Second call (PC still offline) stays a clean no-op, not an error.
  const again = await axios.post(`${BASE}/api/students/${kioskStudentId}/force-logout`, {}, { headers: adminHeaders });
  assert.strictEqual(again.data.hadSession, false);
  assert.strictEqual(again.data.stoppedDeviceSessions, 0);
});
