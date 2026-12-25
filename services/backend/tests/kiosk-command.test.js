const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Regression: Teacher Start Kiosk must reach the PC even when the
// agent socket never connects (same-PC install, duplicate identity,
// firewall). Commands are pulled on the agent heartbeat; manual Open
// gets its assignment token from /api/kiosk/assignment; Stop Kiosk
// is delivered the same way.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-kiosk-command-test-' + Date.now());
const PORT = 3127;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let admin; let examId; let deviceToken;
const dev = () => ({ Authorization: `Bearer ${deviceToken}` });
const heartbeat = (agent) => axios.post(`${BASE}/api/kiosk/heartbeat`,
  agent ? { agent: true } : {}, { headers: dev() }).then((r) => r.data);

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; }
    catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const login = await axios.post(`${BASE}/api/auth/admin/login`,
    { username: 'admin', password: 'admin123' });
  admin = { Authorization: `Bearer ${login.data.token}` };
  const classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: admin })).data.classes[0].id;
  const subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: admin })).data.subjects[0].id;
  await axios.post(`${BASE}/api/students`, {
    admission_number: 'CMD001', surname: 'Cmd', first_name: 'Student', class_id: classId,
  }, { headers: admin });
  const q = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Q', option_a: 'A', option_b: 'B',
    option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: admin });
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Command Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 1, question_ids: [q.data.id],
  }, { headers: admin });
  examId = exam.data.id;
  const reg = await axios.post(`${BASE}/api/kiosk/register`,
    { device_id: 'cmd-pc-1', hostname: 'LAB-CMD' });
  deviceToken = reg.data.device_token;
  await heartbeat(true);
  const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
  const d = devices.find((x) => x.device_id === 'cmd-pc-1');
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${d.id}`,
    { approved: true, is_active: true, system_number: 'PC-001', lab_row: 1, lab_seat: 1 },
    { headers: admin });
  await heartbeat(true);
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('start/stop commands pull via heartbeat; manual open gets assignment', async () => {
  const start = await axios.post(`${BASE}/api/exams/${examId}/start-kiosk`, {}, { headers: admin });
  assert.strictEqual(start.data.kioskLaunch.launched, 1);

  // Kiosk window heartbeat must not steal the command.
  assert.strictEqual((await heartbeat(false)).command, null);

  const hb = await heartbeat(true);
  assert.ok(hb.command, 'start command delivered on heartbeat');
  assert.strictEqual(hb.command.type, 'start');
  assert.strictEqual(hb.command.examId, examId);
  assert.ok(hb.command.assignmentToken, 'assignment token minted');
  assert.ok(hb.command.serverUrl, 'server url present');

  // Manual Open: assignment endpoint hands a usable token.
  const asg = (await axios.get(`${BASE}/api/kiosk/assignment`, { headers: dev() })).data;
  assert.ok(asg.assignment && asg.assignment.assignmentToken, 'manual open assignment');

  await axios.post(`${BASE}/api/kiosk/command-ack`,
    { commandId: hb.command.commandId, status: 'started' }, { headers: dev() });
  assert.strictEqual((await heartbeat(true)).command, null, 'acked command not redelivered');

  await axios.post(`${BASE}/api/exams/${examId}/stop-kiosk`, {}, { headers: admin });
  const hb2 = await heartbeat(true);
  assert.ok(hb2.command && hb2.command.type === 'stop', 'stop command delivered');
  const asg2 = (await axios.get(`${BASE}/api/kiosk/assignment`, { headers: dev() })).data;
  assert.strictEqual(asg2.assignment, null, 'no assignment after stop');
});

test('kiosk window keeps launch token and stop destroys window', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'apps', 'student-kiosk', 'main.js'), 'utf8');
  assert.ok(main.includes('createKioskWindow(newToken)'), 'second-instance token passed to window');
  assert.ok(main.includes('assignmentTokenOverride'), 'window uses launch token, not host argv');
  assert.ok(main.includes('mainWindow.destroy()'), 'stop destroys kiosk window');
  assert.ok(main.includes('/api/kiosk/assignment'), 'manual open fetches assignment');
  const agent = fs.readFileSync(path.join(__dirname, '..', '..', 'kiosk-agent', 'agent.js'), 'utf8');
  assert.ok(agent.includes('agent: true'), 'agent heartbeat pulls commands');
  assert.ok(agent.includes('handledCommands'), 'socket+heartbeat dedupe');
});
