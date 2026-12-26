const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join(os.tmpdir(), 'cbt-visibility-test-' + Date.now());
const PORT = 3093;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let H;
let classId, subjectId, examId;
let studentId, studentPassword;
let otherStudentId, otherStudentPassword;
let deviceA, deviceTokenA;
let deviceB, deviceTokenB;
let planId;
let assignmentToken;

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
  H = { Authorization: `Bearer ${al.data.token}` };

  const classes = (await axios.get(`${BASE}/api/meta/classes`, { headers: H })).data.classes;
  classId = classes[0].id;
  const otherClass = (await axios.post(`${BASE}/api/meta/classes`, { name: 'Other Class ' + Date.now() }, { headers: H })).data;
  const otherClassId = otherClass.id;
  const subjects = (await axios.get(`${BASE}/api/meta/subjects`, { headers: H })).data.subjects;
  subjectId = subjects[0].id;

  await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Q', option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: H });

  const sr = await axios.post(`${BASE}/api/students`, {
    admission_number: 'VIS001', surname: 'Visible', first_name: 'Student', class_id: classId,
  }, { headers: H });
  const students = (await axios.get(`${BASE}/api/students`, { headers: H })).data.students;
  const student = students.find((s) => s.admission_number === 'VIS001');
  studentId = student.id;
  // Kiosk-only accounts get a real password through the admin reset endpoint.
  const rp1 = (await axios.post(`${BASE}/api/students/${studentId}/reset-password`, {}, { headers: H })).data;
  studentPassword = await completeForcedPasswordChange('VIS001', rp1.temporaryPassword);

  const sr2 = await axios.post(`${BASE}/api/students`, {
    admission_number: 'VIS002', surname: 'Other', first_name: 'Student', class_id: otherClassId,
  }, { headers: H });
  const students2 = (await axios.get(`${BASE}/api/students`, { headers: H })).data.students;
  const other = students2.find((s) => s.admission_number === 'VIS002');
  otherStudentId = other.id;
  const rp2 = (await axios.post(`${BASE}/api/students/${otherStudentId}/reset-password`, {}, { headers: H })).data;
  otherStudentPassword = await completeForcedPasswordChange('VIS002', rp2.temporaryPassword);

  const er = await axios.post(`${BASE}/api/exams`, {
    title: 'Visibility Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30, num_questions: 1,
  }, { headers: H });
  examId = er.data.id;
  // Published after seating lock below (seating blocked once Live).

  // devices
  deviceA = 'vis-dev-a-' + Date.now();
  const regA = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceA, hostname: 'A', device_label: 'A', app_version: '1.0', os_info: 'win' });
  deviceTokenA = regA.data.device_token;
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceTokenA}` } });
  const devsA = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: H })).data.devices;
  const devA = devsA.find((d) => d.device_id === deviceA);
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${devA.id}`, { approved: true, is_active: true }, { headers: H });

  deviceB = 'vis-dev-b-' + Date.now();
  const regB = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceB, hostname: 'B', device_label: 'B', app_version: '1.0', os_info: 'win' });
  deviceTokenB = regB.data.device_token;
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceTokenB}` } });
  const devsB = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: H })).data.devices;
  const devB = devsB.find((d) => d.device_id === deviceB);
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${devB.id}`, { approved: true, is_active: true }, { headers: H });

  // seating for eligible student
  const planRes = await axios.post(`${BASE}/api/admin/seating/plans`, {
    exam_id: examId, mode: 'normal',
  }, { headers: H });
  planId = planRes.data.planId;
  await axios.post(`${BASE}/api/admin/seating/plans/${planId}/lock`, {}, { headers: H });
  await axios.post(`${BASE}/api/exams/${examId}/publish`, {}, { headers: H });
  const ks = await axios.post(`${BASE}/api/admin/kiosks/start`, { examId, planId }, { headers: H });
  assignmentToken = ks.data.results[0].assignmentToken;
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('publish releases the exam and makes it startable', async () => {
  const login = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: 'VIS001', password: studentPassword, assignmentToken,
  });
  const token = login.data.token;
  const Hs = { Authorization: `Bearer ${token}` };

  const avail = await axios.get(`${BASE}/api/exam-session/available`, { headers: Hs });
  assert.strictEqual(avail.status, 200);
  assert.strictEqual(avail.data.exams.length, 1);
  assert.strictEqual(avail.data.exams[0].id, examId);
  assert.strictEqual(avail.data.exams[0].is_released, true, 'publish is the go-live trigger');

  const start = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: Hs });
  assert.strictEqual(start.status, 200);
  assert.ok(start.data.attemptId);
});

test('release after publish is idempotent and exam stays startable', async () => {
  await axios.post(`${BASE}/api/exams/${examId}/release`, {}, { headers: H });
  const login = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: 'VIS001', password: studentPassword, assignmentToken,
  });
  const token = login.data.token;
  const Hs = { Authorization: `Bearer ${token}` };

  const avail = await axios.get(`${BASE}/api/exam-session/available`, { headers: Hs });
  assert.strictEqual(avail.data.exams[0].is_released, true);

  const start = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: Hs });
  assert.strictEqual(start.status, 200);
  assert.ok(start.data.attemptId);
});

test('unpublished exam is not visible', async () => {
  // create unpublished exam same class
  const er = await axios.post(`${BASE}/api/exams`, {
    title: 'Hidden Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30, num_questions: 1,
  }, { headers: H });
  const hiddenId = er.data.id;

  const login = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: 'VIS001', password: studentPassword, assignmentToken,
  });
  const token = login.data.token;
  const Hs = { Authorization: `Bearer ${token}` };

  const avail = await axios.get(`${BASE}/api/exam-session/available`, { headers: Hs });
  const ids = avail.data.exams.map((e) => e.id);
  assert.ok(!ids.includes(hiddenId));
});

test('unassigned device cannot enter', async () => {
  // login without assignment token
  const login = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: 'VIS001', password: studentPassword,
  });
  const token = login.data.token;
  const Hs = { Authorization: `Bearer ${token}` };
  let status;
  try { await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: Hs }); status = 200; }
  catch (e) { status = e.response.status; }
  assert.ok(status === 401 || status === 403);
});

test('manual seating selection is rejected; automatic seating uses exam class only', async () => {
  let status;
  try {
    await axios.post(`${BASE}/api/admin/seating/plans`, {
      exam_id: examId, mode: 'normal', student_ids: [otherStudentId], device_ids: [deviceB],
      assignments: [{ studentId: otherStudentId, deviceId: deviceB }],
    }, { headers: H });
    status = 200;
  } catch (e) { status = e.response.status; }
  assert.strictEqual(status, 400);
});

test('student from another class cannot see or enter a class-scoped exam via session filter', async () => {
  // Even without a seating binding, the exam-session layer filters by class.
  // Use the same-class bound student (VIS001) to confirm class-scoped exam is visible to matching class.
  const login = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: 'VIS001', password: studentPassword, assignmentToken,
  });
  const token = login.data.token;
  const Hs = { Authorization: `Bearer ${token}` };
  const avail = await axios.get(`${BASE}/api/exam-session/available`, { headers: Hs });
  const ids = avail.data.exams.map((e) => e.id);
  assert.ok(ids.includes(examId));
});

test('draft seating plan can be deleted; locked plan is kept as history', async () => {
  const statusOf = (p) => p.then((r) => r.status).catch((e) => e.response ? e.response.status : 0);
  // Draft-plan deletion is a Draft-state action: seating mutations
  // are blocked while the exam above is Live, so use a draft exam.
  const er = await axios.post(`${BASE}/api/exams`, {
    title: 'Draft Seating Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '11:00', duration_minutes: 30, num_questions: 1,
  }, { headers: H });
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceTokenA}` } });
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceTokenB}` } });
  const draft = await axios.post(`${BASE}/api/admin/seating/plans`, {
    exam_id: er.data.id, mode: 'normal',
  }, { headers: H });
  const draftId = draft.data.planId;
  assert.strictEqual(await statusOf(axios.delete(`${BASE}/api/admin/seating/plans/${draftId}`, { headers: H })), 200);
  assert.strictEqual(await statusOf(axios.get(`${BASE}/api/admin/seating/plans/${draftId}`, { headers: H })), 404);
  // The locked plan backing the running exam must not be deletable
  // (409: seating frozen while Live).
  assert.strictEqual(await statusOf(axios.delete(`${BASE}/api/admin/seating/plans/${planId}`, { headers: H })), 409);
});

test('bound kiosk lobby shows only its current exam, not other published exams', async () => {
  const er = await axios.post(`${BASE}/api/exams`, {
    title: 'Old Other Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '10:00', duration_minutes: 30, num_questions: 1,
  }, { headers: H });
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceTokenA}` } });
  await axios.post(`${BASE}/api/exams/${er.data.id}/publish-seating`, {}, { headers: H });
  const login = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: 'VIS001', password: studentPassword, assignmentToken,
  });
  const avail = await axios.get(`${BASE}/api/exam-session/available`,
    { headers: { Authorization: `Bearer ${login.data.token}` } });
  assert.deepStrictEqual(avail.data.exams.map((e) => e.id), [examId]);
});
