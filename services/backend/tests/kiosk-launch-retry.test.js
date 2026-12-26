const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Beta.8 two-laptop regression: PC online by heartbeat, Start Kiosk
// command acked 'started' by the agent (spawn ack), but the kiosk
// window/lobby never confirmed presence. The command was then closed,
// so neither socket nor heartbeat ever redelivered it and Teacher sat
// at "did not open within 20s" with a manual workaround. The launch
// must self-heal: heartbeat re-delivers a fresh START (new commandId,
// agent dedupe must not swallow it) until presence confirms, bounded.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-kiosk-retry-test-' + Date.now());
const PORT = 3116;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let admin;
let examId;
let deviceToken;
const devHeaders = () => ({ Authorization: `Bearer ${deviceToken}` });
const heartbeat = async () =>
  (await axios.post(`${BASE}/api/kiosk/heartbeat`, { agent: true, app_version: '0.1.0-beta.8', protocol_version: 1 }, { headers: devHeaders() })).data;

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123', CBT_DISCOVERY: '0',
      CBT_KIOSK_LAUNCH_RETRY_MS: '1000',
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
    admission_number: '101', surname: 'Retry', first_name: 'Student', class_id: classId,
  }, { headers: admin });
  const q = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Q', option_a: 'A', option_b: 'B',
    option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: admin });
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Retry Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 1, question_ids: [q.data.id],
  }, { headers: admin });
  examId = exam.data.id;

  const reg = await axios.post(`${BASE}/api/kiosk/register`,
    { device_id: 'retry-pc-1', hostname: 'LAPTOP-RETRY', app_version: '0.1.0-beta.8', protocol_version: 1 });
  deviceToken = reg.data.device_token;
  await heartbeat();
  const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
  const dev = devices.find((d) => d.device_id === 'retry-pc-1');
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`,
    { approved: true, is_active: true, lab_row: 1, lab_seat: 1 }, { headers: admin });
  await heartbeat();
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('acked start with no lobby presence is retried via heartbeat with a fresh command', async () => {
  const res = await axios.post(`${BASE}/api/exams/${examId}/start-kiosk`, {}, { headers: admin });
  assert.strictEqual(res.data.kioskLaunch.launched, 1, 'one PC sent launch command');

  // Agent pulls the command on heartbeat (socket path not used here)
  // and acks 'started' — spawn ack only, window never opens.
  const first = await heartbeat();
  assert.ok(first.command && first.command.type === 'start', 'heartbeat delivers start command');
  await axios.post(`${BASE}/api/kiosk/command-ack`,
    { commandId: first.command.commandId, status: 'started' }, { headers: devHeaders() });

  // No presence confirms. After the retry delay the next heartbeat
  // must carry a fresh START (new commandId) instead of nothing.
  await new Promise((r) => setTimeout(r, 1600));
  const retry = await heartbeat();
  assert.ok(retry.command && retry.command.type === 'start',
    `expected retry start command, got ${JSON.stringify(retry.command)}`);
  assert.notStrictEqual(retry.command.commandId, first.command.commandId,
    'retry uses a new commandId so agent dedupe cannot swallow it');
  assert.ok(retry.command.assignmentToken, 'retry carries a fresh assignment token');

  // This time the lobby opens: student login with the retry token
  // confirms presence, and heartbeats stop re-delivering.
  const login = await axios.post(`${BASE}/api/auth/student/login`,
    { assignmentToken: retry.command.assignmentToken });
  const stu = { Authorization: `Bearer ${login.data.token}` };
  const avail = await axios.get(`${BASE}/api/exam-session/available`, { headers: stu });
  assert.strictEqual(avail.data.exams[0].identity_status, 'confirmed');
  await axios.post(`${BASE}/api/kiosk/command-ack`,
    { commandId: retry.command.commandId, status: 'started' }, { headers: devHeaders() });
  await new Promise((r) => setTimeout(r, 1600));
  const settled = await heartbeat();
  assert.strictEqual(settled.command, null, 'no retry once presence is confirmed');
});
