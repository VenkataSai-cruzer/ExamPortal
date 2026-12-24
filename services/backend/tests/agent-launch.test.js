const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Agent-level simulation: a student PC connects exactly like the real
// kiosk agent (socket + device:identify) and must receive kiosk:start
// with a usable assignment token the moment the teacher publishes.
// This is the closest we can get to the lab without the lab.
let ioClient;
try {
  ioClient = require('../../../apps/teacher/node_modules/socket.io-client').io;
} catch (e) {
  ioClient = null;
}

const DATA_DIR = path.join(os.tmpdir(), 'cbt-agent-test-' + Date.now());
const PORT = 3115;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let admin;
let examId;
let deviceToken;

before(async () => {
  if (!ioClient) return;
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
  await axios.post(`${BASE}/api/students`, {
    admission_number: 'AGT001', surname: 'Agent', first_name: 'Student', class_id: classId,
  }, { headers: admin });
  await axios.post(`${BASE}/api/students`, {
    admission_number: 'AGT002', surname: 'NoPC', first_name: 'Student', class_id: classId,
  }, { headers: admin });
  const q = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Q', option_a: 'A', option_b: 'B',
    option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: admin });
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Agent Launch Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 1, question_ids: [q.data.id],
  }, { headers: admin });
  examId = exam.data.id;

  const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: 'agent-pc-1', hostname: 'LAB-01' });
  deviceToken = reg.data.device_token;
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceToken}` } });
  const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
  const dev = devices.find((d) => d.device_id === 'agent-pc-1');
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`,
    { approved: true, is_active: true }, { headers: admin });
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceToken}` } });
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('publish delivers kiosk:start to the connected agent with assignment token', async (t) => {
  if (!ioClient) { t.skip('socket.io-client not installed'); return; }
  const socket = ioClient(BASE, { transports: ['websocket'] });
  const started = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('kiosk:start not received in 10s')), 10000);
    socket.on('connect', () => socket.emit('device:identify', { token: deviceToken }));
    socket.on('kiosk:start', (payload) => { clearTimeout(timer); resolve(payload); });
  });
  await new Promise((r) => setTimeout(r, 1000)); // let identify land
  // Unknown/old device token must be told to re-register, not silently ignored.
  const bad = ioClient(BASE, { transports: ['websocket'] });
  const failed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('identify-failed not received')), 5000);
    bad.on('connect', () => bad.emit('device:identify', { token: 'old-token-from-previous-db' }));
    bad.on('device:identify-failed', (p) => { clearTimeout(timer); resolve(p); });
  });
  assert.strictEqual((await failed).reason, 'unknown-device');
  bad.close();

  const res = await axios.post(`${BASE}/api/exams/${examId}/publish`, {}, { headers: admin });
  assert.strictEqual(res.data.kioskLaunch.launched, 1);
  const unseated = res.data.kioskLaunch.results.find((r) => r.status === 'unseated');
  assert.ok(unseated && unseated.admissionNumber === 'AGT002' && /No free approved/.test(unseated.reason), 'unseated student reported with reason');
  const payload = await started;
  socket.close();
  assert.strictEqual(payload.examId, examId);
  assert.ok(payload.assignmentToken, 'assignment token delivered to agent');
  assert.strictEqual(payload.admissionNumber, 'AGT001');
  assert.ok(payload.serverUrl, 'server URL delivered for kiosk launch');
});
