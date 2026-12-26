const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join(os.tmpdir(), 'cbt-seating-classmatch-' + Date.now());
const PORT = 3099;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let adminHeaders;
let deviceId = 'cm-device-' + Date.now();
let deviceToken;
let examId;
let sameClassStudentId;
let otherClassStudentId;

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
  adminHeaders = { Authorization: `Bearer ${al.data.token}` };

  // Register + approve device
  const reg = await axios.post(`${BASE}/api/kiosk/register`, {
    device_id: deviceId, hostname: 'CMHost', device_label: 'CMHost',
    app_version: 'agent-1.0.0', os_info: 'win32 10',
  });
  deviceToken = reg.data.device_token;
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceToken}` } });
  const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: adminHeaders })).data.devices;
  const d = devices.find((x) => x.device_id === deviceId);
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${d.id}`, { approved: true, is_active: true }, { headers: adminHeaders });

  // Students in two different classes
  const sr1 = await axios.post(`${BASE}/api/students`, {
    admission_number: 'CM001', surname: 'Same', first_name: 'Class', class_id: 1,
  }, { headers: adminHeaders });
  sameClassStudentId = sr1.data.id;
  const sr2 = await axios.post(`${BASE}/api/students`, {
    admission_number: 'CM002', surname: 'Other', first_name: 'Class', class_id: 2,
  }, { headers: adminHeaders });
  otherClassStudentId = sr2.data.id;

  // Question + exam scoped to class 1
  const qr = await axios.post(`${BASE}/api/questions`, {
    subject_id: 1, question_text: 'CM Q', option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A', class_id: 1,
  }, { headers: adminHeaders });
  const er = await axios.post(`${BASE}/api/exams`, {
    title: 'Class Match Exam', subject_id: 1, class_id: 1,
    scheduled_date: '2026-12-01', scheduled_time: '09:00', duration_minutes: 30, num_questions: 1,
    question_ids: [qr.data.id],
  }, { headers: adminHeaders });
  examId = er.data.id;
  // Seating is prepared while Draft: once published/Live, seating
  // mutations are blocked (see audit-backend.test.js).
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('manual student/system selection is rejected', async () => {
  const res = await axios.post(`${BASE}/api/admin/seating/plans`, {
    exam_id: examId, mode: 'normal', student_ids: [otherClassStudentId], device_ids: [deviceId],
    assignments: [{ studentId: otherClassStudentId, deviceId }],
  }, { headers: adminHeaders, validateStatus: () => true });
  assert.strictEqual(res.status, 400);
});

test('automatic seating seats only the exam class', async () => {
  const res = await axios.post(`${BASE}/api/admin/seating/plans`, {
    exam_id: examId, mode: 'normal',
  }, { headers: adminHeaders });
  assert.strictEqual(res.status, 201);
  const detail = await axios.get(`${BASE}/api/admin/seating/plans/${res.data.planId}`, { headers: adminHeaders });
  assert.deepStrictEqual(detail.data.assignments.map((a) => a.student_id), [sameClassStudentId]);
});

test('regeneration is automatic and rejects manual lists', async () => {
  const res = await axios.post(`${BASE}/api/admin/seating/plans`, {
    exam_id: examId, mode: 'normal',
  }, { headers: adminHeaders });
  const planId = res.data.planId;
  const manual = await axios.post(`${BASE}/api/admin/seating/plans/${planId}/regenerate`, {
    student_ids: [otherClassStudentId], device_ids: [deviceId],
  }, { headers: adminHeaders, validateStatus: () => true });
  assert.strictEqual(manual.status, 400);
  const regen = await axios.post(`${BASE}/api/admin/seating/plans/${planId}/regenerate`, {}, { headers: adminHeaders });
  assert.strictEqual(regen.status, 200);
});

test('lock succeeds for automatic exam-class seating', async () => {
  const res = await axios.post(`${BASE}/api/admin/seating/plans`, {
    exam_id: examId, mode: 'normal',
  }, { headers: adminHeaders });
  const lock = await axios.post(`${BASE}/api/admin/seating/plans/${res.data.planId}/lock`, {}, { headers: adminHeaders });
  assert.strictEqual(lock.status, 200);
});
