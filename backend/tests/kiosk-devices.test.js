const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join(os.tmpdir(), 'cbt-kiosk-device-test-' + Date.now());
const PORT = 3095;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let H;
let deviceId = 'device-approval-' + Date.now();
let deviceToken;

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT), CBT_ADMIN_PASSWORD: 'admin123' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const al = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  H = { Authorization: `Bearer ${al.data.token}` };

  const reg = await axios.post(`${BASE}/api/kiosk/register`, {
    device_id: deviceId, hostname: 'VenkatSai', device_label: 'VenkatSai',
    app_version: 'agent-1.0.0', os_info: 'win32 10',
  });
  deviceToken = reg.data.device_token;
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceToken}` } });
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('registered device is pending even when online', async () => {
  const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: H })).data.devices;
  const d = devices.find((x) => x.device_id === deviceId);
  assert.ok(d, 'device should be listed');
  assert.strictEqual(d.approved, 0, 'newly registered device must not be auto-approved');
  assert.strictEqual(d.online, true, 'heartbeat should make device online');
});

test('administrator can approve a pending device while preserving identity', async () => {
  const beforeDevices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: H })).data.devices;
  const before = beforeDevices.find((x) => x.device_id === deviceId);

  const res = await axios.patch(`${BASE}/api/admin/kiosks/devices/${before.id}`, { approved: true }, { headers: H });
  assert.strictEqual(res.status, 200);

  const afterDevices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: H })).data.devices;
  const after = afterDevices.find((x) => x.device_id === deviceId);
  assert.strictEqual(after.approved, 1);
  assert.strictEqual(after.id, before.id);
  assert.strictEqual(after.device_id, deviceId);
  assert.strictEqual(after.hostname, 'VenkatSai');
});

test('manual seating is rejected and automatic seating excludes unapproved devices', async () => {
  // Create a second unapproved device and verify seating rejects it.
  const secondId = deviceId + '-second';
  await axios.post(`${BASE}/api/kiosk/register`, {
    device_id: secondId, hostname: 'TV', device_label: 'TV',
    app_version: 'agent-1.0.0', os_info: 'win32 10',
  });

  // Need a subject/class/exam/student to create seating; use seeded defaults.
  const classes = (await axios.get(`${BASE}/api/meta/classes`, { headers: H })).data.classes;
  const subjects = (await axios.get(`${BASE}/api/meta/subjects`, { headers: H })).data.subjects;
  const classId = classes[0].id;
  const subjectId = subjects[0].id;

  await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Q', option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: H });

  const er = await axios.post(`${BASE}/api/exams`, {
    title: 'Approval Test Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-01', scheduled_time: '09:00', duration_minutes: 30, num_questions: 1,
  }, { headers: H });
  const examId = er.data.id;

  const sr = await axios.post(`${BASE}/api/students`, { admission_number: 'APR001', surname: 'Test', first_name: 'Student', class_id: classId }, { headers: H });
  const students = (await axios.get(`${BASE}/api/students`, { headers: H })).data.students;
  const student = students.find((s) => s.admission_number === 'APR001');

  const manual = await axios.post(`${BASE}/api/admin/seating/plans`, {
    exam_id: examId, mode: 'normal', student_ids: [student.id], device_ids: [secondId],
    assignments: [{ studentId: student.id, deviceId: secondId }],
  }, { headers: H, validateStatus: () => true });
  assert.strictEqual(manual.status, 400, 'manual system selection removed');
  const auto = await axios.post(`${BASE}/api/admin/seating/plans`, {
    exam_id: examId, mode: 'normal',
  }, { headers: H });
  const detail = await axios.get(`${BASE}/api/admin/seating/plans/${auto.data.planId}`, { headers: H });
  assert.strictEqual(detail.data.assignments.length, 1);
  assert.notStrictEqual(detail.data.assignments[0].device_id, secondId, 'unapproved PC is never auto-seated');
});
