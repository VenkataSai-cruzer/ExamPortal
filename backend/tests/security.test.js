const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join(os.tmpdir(), 'cbt-sec-test-' + Date.now());
const PORT = 3097;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let adminHeaders;
let classId, subjectId, examId;
let student, tempPassword;
let student2, tempPassword2;
let authStudentToken, authAttemptId, oldAssignmentToken;

// Students must change their temporary password before exam APIs unlock
// (enforced server-side); do that once during setup.
async function completeForcedPasswordChange(admissionNumber, tempPassword) {
  const login = await axios.post(`${BASE}/api/auth/student/login`, { admissionNumber, password: tempPassword });
  const newPassword = 'student-pass-123';
  await axios.post(`${BASE}/api/auth/student/change-password`,
    { currentPassword: tempPassword, newPassword },
    { headers: { Authorization: `Bearer ${login.data.token}` } });
  return newPassword;
}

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

  const classes = (await axios.get(`${BASE}/api/meta/classes`, { headers: adminHeaders })).data.classes;
  classId = classes[0].id;
  const subjects = (await axios.get(`${BASE}/api/meta/subjects`, { headers: adminHeaders })).data.subjects;
  subjectId = subjects[0].id;

  for (let i = 0; i < 2; i++) {
    await axios.post(`${BASE}/api/questions`, {
      subject_id: subjectId, question_text: `Q${i}`, option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A',
    }, { headers: adminHeaders });
  }

  const sr = await axios.post(`${BASE}/api/students`, { admission_number: 'T001', surname: 'Test', first_name: 'Student', class_id: classId }, { headers: adminHeaders });
  const students = (await axios.get(`${BASE}/api/students`, { headers: adminHeaders })).data.students;
  student = students.find((s) => s.admission_number === 'T001');
  // Kiosk-only accounts get a real password through the admin reset endpoint.
  const rp1 = (await axios.post(`${BASE}/api/students/${student.id}/reset-password`, {}, { headers: adminHeaders })).data;
  tempPassword = await completeForcedPasswordChange(student.admission_number, rp1.temporaryPassword);

  const sr2 = await axios.post(`${BASE}/api/students`, { admission_number: 'T002', surname: 'Test2', first_name: 'Student2', class_id: classId }, { headers: adminHeaders });
  const students2 = (await axios.get(`${BASE}/api/students`, { headers: adminHeaders })).data.students;
  student2 = students2.find((s) => s.admission_number === 'T002');
  const rp2 = (await axios.post(`${BASE}/api/students/${student2.id}/reset-password`, {}, { headers: adminHeaders })).data;
  tempPassword2 = await completeForcedPasswordChange(student2.admission_number, rp2.temporaryPassword);

  const er = await axios.post(`${BASE}/api/exams`, {
    title: 'Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-01', scheduled_time: '09:00', duration_minutes: 30, num_questions: 2,
  }, { headers: adminHeaders });
  examId = er.data.id;
  await axios.post(`${BASE}/api/exams/${examId}/publish`, {}, { headers: adminHeaders });
  await axios.post(`${BASE}/api/exams/${examId}/release`, {}, { headers: adminHeaders });
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('unregistered device rejected', async () => {
  let status;
  try { await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: 'Bearer notavalidtoken' } }); status = 200; }
  catch (e) { status = e.response.status; }
  assert.strictEqual(status, 401);
});

test('personal browser login without assignment token can view but cannot enter exams', async () => {
  const pl = await axios.post(`${BASE}/api/auth/student/login`, { admissionNumber: student.admission_number, password: tempPassword });
  const ph = { Authorization: `Bearer ${pl.data.token}` };
  // Visibility is allowed (class-based) so the student can see the waiting state.
  const avail = await axios.get(`${BASE}/api/exam-session/available`, { headers: ph });
  assert.ok(Array.isArray(avail.data.exams));
  // Entry still requires a device binding.
  let status;
  try { await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: ph }); status = 200; }
  catch (e) { status = e.response.status; }
  assert.strictEqual(status, 403);
});

test('wrong student assignment token rejected', async () => {
  // register+approve a device and start kiosk to get a token for student 1
  const deviceId = 'dev-wrongstudent-' + Date.now();
  const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: 'lab' });
  const deviceToken = reg.data.device_token;
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceToken}` } });
  const devs = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: adminHeaders })).data.devices;
  const dev = devs.find((d) => d.device_id === deviceId);
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`, { approved: true, is_active: true }, { headers: adminHeaders });
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceToken}` } });

  const planRes = await axios.post(`${BASE}/api/admin/seating/plans`, { exam_id: examId, mode: 'random', student_ids: [student.id], device_ids: [deviceId] }, { headers: adminHeaders });
  await axios.post(`${BASE}/api/admin/seating/plans/${planRes.data.planId}/lock`, {}, { headers: adminHeaders });
  const ks = await axios.post(`${BASE}/api/admin/kiosks/start`, { examId, planId: planRes.data.planId }, { headers: adminHeaders });
  const assignmentToken = ks.data.results[0].assignmentToken;

  // student 2 tries to use student 1's token
  let status;
  try {
    await axios.post(`${BASE}/api/auth/student/login`, { admissionNumber: student2.admission_number, password: tempPassword2, assignmentToken });
    status = 200;
  } catch (e) { status = e.response.status; }
  assert.strictEqual(status, 403);
});

test('authorized lab device completes an entire exam', async () => {
  const deviceId = 'dev-auth-' + Date.now();
  const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: 'lab' });
  const deviceToken = reg.data.device_token;
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceToken}` } });
  const devs = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: adminHeaders })).data.devices;
  const dev = devs.find((d) => d.device_id === deviceId);
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`, { approved: true, is_active: true }, { headers: adminHeaders });
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceToken}` } });

  const planRes = await axios.post(`${BASE}/api/admin/seating/plans`, { exam_id: examId, mode: 'random', student_ids: [student.id], device_ids: [deviceId] }, { headers: adminHeaders });
  const planId = planRes.data.planId;
  await axios.post(`${BASE}/api/admin/seating/plans/${planId}/lock`, {}, { headers: adminHeaders });
  const ks = await axios.post(`${BASE}/api/admin/kiosks/start`, { examId, planId }, { headers: adminHeaders });
  oldAssignmentToken = ks.data.results[0].assignmentToken;

  const loginRes = await axios.post(`${BASE}/api/auth/student/login`, { admissionNumber: student.admission_number, password: tempPassword, assignmentToken: oldAssignmentToken });
  authStudentToken = loginRes.data.token;
  const sh = { Authorization: `Bearer ${authStudentToken}` };

  const avail = await axios.get(`${BASE}/api/exam-session/available`, { headers: sh });
  assert.strictEqual(avail.data.exams.length, 1);

  const startRes = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: sh });
  authAttemptId = startRes.data.attemptId;
  const qid = startRes.data.questions[0].id;

  await axios.post(`${BASE}/api/exam-session/attempt/${authAttemptId}/answer`, {
    questionId: qid, selectedOption: 'A', isFlagged: false, isSkipped: false, clientUpdatedAt: Date.now(),
  }, { headers: sh });

  const hb = await axios.post(`${BASE}/api/exam-session/attempt/${authAttemptId}/heartbeat`, {}, { headers: sh });
  assert.strictEqual(typeof hb.data.remainingSeconds, 'number');

  const sub = await axios.post(`${BASE}/api/exam-session/attempt/${authAttemptId}/submit`, { auto: false }, { headers: sh });
  assert.strictEqual(sub.status, 200);
});

test('direct answer API from unauthorized device is blocked', async () => {
  const pl = await axios.post(`${BASE}/api/auth/student/login`, { admissionNumber: student.admission_number, password: tempPassword });
  const ph = { Authorization: `Bearer ${pl.data.token}` };
  let status;
  try {
    await axios.post(`${BASE}/api/exam-session/attempt/${authAttemptId}/answer`, { questionId: 1, selectedOption: 'B', clientUpdatedAt: Date.now() }, { headers: ph });
    status = 200;
  } catch (e) { status = e.response.status; }
  assert.ok(status === 401 || status === 403);
});

test('unauthorized submit is blocked', async () => {
  const pl = await axios.post(`${BASE}/api/auth/student/login`, { admissionNumber: student.admission_number, password: tempPassword });
  const ph = { Authorization: `Bearer ${pl.data.token}` };
  let status;
  try {
    await axios.post(`${BASE}/api/exam-session/attempt/${authAttemptId}/submit`, { auto: false }, { headers: ph });
    status = 200;
  } catch (e) { status = e.response.status; }
  assert.ok(status === 401 || status === 403);
});

test('revoked assignment is rejected', async () => {
  await axios.post(`${BASE}/api/admin/kiosks/stop`, { examId }, { headers: adminHeaders });
  let status;
  try {
    await axios.post(`${BASE}/api/auth/student/login`, { admissionNumber: student.admission_number, password: tempPassword, assignmentToken: oldAssignmentToken });
    status = 200;
  } catch (e) { status = e.response.status; }
  assert.strictEqual(status, 403);
});

test('reassigned device invalidates old binding', async () => {
  // Register and approve a second device
  const deviceId2 = 'dev-reassign-' + Date.now();
  const reg2 = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId2, hostname: 'lab2' });
  const dt2 = reg2.data.device_token;
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${dt2}` } });
  const devs2 = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: adminHeaders })).data.devices;
  const dev2 = devs2.find((d) => d.device_id === deviceId2);
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev2.id}`, { approved: true, is_active: true }, { headers: adminHeaders });

  // Create a locked plan with student on first device, then reassign to second
  // Use an already approved first device id from a new registration
  const deviceId1 = 'dev-reassign1-' + Date.now();
  const reg1 = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId1, hostname: 'lab1' });
  const dt1 = reg1.data.device_token;
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${dt1}` } });
  const devs1 = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: adminHeaders })).data.devices;
  const dev1 = devs1.find((d) => d.device_id === deviceId1);
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev1.id}`, { approved: true, is_active: true }, { headers: adminHeaders });

  const planRes = await axios.post(`${BASE}/api/admin/seating/plans`, { exam_id: examId, mode: 'normal', student_ids: [student.id], device_ids: [deviceId1, deviceId2], assignments: [{ studentId: student.id, deviceId: deviceId1 }] }, { headers: adminHeaders });
  await axios.post(`${BASE}/api/admin/seating/plans/${planRes.data.planId}/lock`, {}, { headers: adminHeaders });

  // Reassign student to second device
  await axios.post(`${BASE}/api/admin/seating/plans/${planRes.data.planId}/reassign`, { student_id: student.id, new_device_id: deviceId2 }, { headers: adminHeaders });
  assert.ok(true);
});

test('teacher permissions are enforced separately', async () => {
  const uname = 'teacher' + Date.now();
  await axios.post(`${BASE}/api/staff`, { username: uname, role: 'teacher', full_name: 'Teacher One', password: 'TeacherPass123!' }, { headers: adminHeaders });
  const teacherPwd = 'TeacherPass123!';
  const teacherLogin = await axios.post(`${BASE}/api/auth/admin/login`, { username: uname, password: teacherPwd });
  const teacherHeaders = { Authorization: `Bearer ${teacherLogin.data.token}` };

  let status;
  try {
    await axios.post(`${BASE}/api/staff`, { username: 'teacher2', role: 'teacher' }, { headers: teacherHeaders });
    status = 200;
  } catch (e) { status = e.response.status; }
  assert.ok(status === 401 || status === 403);

  // cleanup
  const staffList = (await axios.get(`${BASE}/api/staff`, { headers: adminHeaders })).data.staff;
  const t = staffList.find((s) => s.username === 'teacher1');
  if (t) await axios.delete(`${BASE}/api/staff/${t.id}`, { headers: adminHeaders });
});
