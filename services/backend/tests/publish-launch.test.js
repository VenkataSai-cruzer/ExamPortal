const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Publish is the single go-live action: kiosk mode must open directly
// on all student systems, and nothing may open before publish.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-publish-test-' + Date.now());
const PORT = 3113;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let admin;
let examId;

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123', CBT_DISCOVERY: '0',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const login = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  admin = { Authorization: `Bearer ${login.data.token}` };
  const classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: admin })).data.classes[0].id;
  const subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: admin })).data.subjects[0].id;
  const q = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Q', option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D',
    correct_option: 'A',
  }, { headers: admin });
  for (const n of [1, 2]) {
    await axios.post(`${BASE}/api/students`, {
      admission_number: `PUB00${n}`, surname: 'Pub', first_name: `Student${n}`, class_id: classId,
    }, { headers: admin });
    const deviceId = `pub-pc-${n}`;
    const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: `LAB-${n}` });
    await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
    const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
    const dev = devices.find((d) => d.device_id === deviceId);
    await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`,
      { approved: true, is_active: true, system_number: `PC-00${n}`, lab_row: 1, lab_seat: n }, { headers: admin });
    await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
  }
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Publish Launch Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 1, question_ids: [q.data.id],
  }, { headers: admin });
  examId = exam.data.id;
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

function startCommands() {
  const Database = require('better-sqlite3');
  const db = new Database(path.join(DATA_DIR, 'cbt.db'), { readonly: true });
  const rows = db.prepare("SELECT * FROM device_commands WHERE command = 'START_KIOSK'").all();
  const exam = db.prepare('SELECT is_published, is_released FROM exams WHERE id = ?').get(examId);
  db.close();
  return { rows, exam };
}

test('nothing opens before publish; publish opens kiosk on all systems', async () => {
  const beforePublish = startCommands();
  assert.strictEqual(beforePublish.rows.length, 0, 'no kiosk may open before publish');
  assert.strictEqual(beforePublish.exam.is_released, 0);

  const res = await axios.post(`${BASE}/api/exams/${examId}/publish`, {}, { headers: admin });
  assert.strictEqual(res.data.kioskLaunch.launched, 2, 'both student systems opened');
  assert.match(res.data.message, /Kiosk mode opened on 2/);

  const afterPublish = startCommands();
  assert.strictEqual(afterPublish.rows.length, 2, 'START_KIOSK sent to both PCs');
  assert.strictEqual(afterPublish.exam.is_published, 1);
  assert.strictEqual(afterPublish.exam.is_released, 1, 'publish also releases');
});


test('preflight reports readiness; unpublish closes kiosks', async () => {
  const pre = await axios.get(`${BASE}/api/exams/${examId}/preflight`, { headers: admin });
  assert.strictEqual(pre.data.students, 2);
  assert.strictEqual(pre.data.pcsOnline, 2);
  assert.strictEqual(pre.data.ready, true);

  const un = await axios.post(`${BASE}/api/exams/${examId}/unpublish`, {}, { headers: admin });
  assert.match(un.data.message, /Kiosk mode closed/);
  const Database = require('better-sqlite3');
  const db = new Database(path.join(DATA_DIR, 'cbt.db'), { readonly: true });
  const stops = db.prepare("SELECT COUNT(*) as c FROM device_commands WHERE command = 'STOP_EXAM'").get().c;
  const exam = db.prepare('SELECT is_published, is_released FROM exams WHERE id = ?').get(examId);
  db.close();
  assert.strictEqual(stops, 2, 'STOP sent to both PCs');
  assert.strictEqual(exam.is_published, 0);
  assert.strictEqual(exam.is_released, 0);
});
