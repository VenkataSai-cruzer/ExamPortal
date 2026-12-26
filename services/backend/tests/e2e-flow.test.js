const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// ONE FLOW, start to finish, the way a real lab runs an exam:
// health -> admin login -> teacher (RBAC) -> class/subject/students ->
// questions -> exam -> publish -> release -> kiosk register/approve ->
// seating -> kiosk start -> student login (forced password change) ->
// start -> autosave -> tab-switch flag -> live monitoring -> teacher
// warn + extend -> CCTV phone alert -> submit -> results hidden ->
// publish results -> item analysis -> signed certificate -> public
// verification -> audit chain -> backup.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-e2e-test-' + Date.now());
const PORT = 3110;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
const step = (name) => console.log(`  E2E ✓ ${name}`);

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123', CBT_DISCOVERY: '0',
      CBT_CCTV_WEBHOOK_SECRET: 'e2e-secret',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('complete exam flow, one connected journey', async () => {
  // 1. Health + admin login
  const health = (await axios.get(`${BASE}/api/health`)).data;
  assert.strictEqual(health.status, 'ok');
  assert.ok(health.version);
  const adminLogin = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  const admin = { Authorization: `Bearer ${adminLogin.data.token}` };
  step('server healthy, admin signed in');

  // 2. Teacher account + RBAC (teacher cannot backup)
  await axios.post(`${BASE}/api/staff`, {
    username: 'teacher1', password: 'teacher123', role: 'teacher', full_name: 'Teacher One',
  }, { headers: admin }).catch(async (err) => {
    // Fallback field names if the staff API differs
    if (err.response && err.response.status === 400) {
      await axios.post(`${BASE}/api/staff`, {
        username: 'teacher1', password: 'teacher123', role: 'teacher',
      }, { headers: admin });
    } else throw err;
  });
  const teacherLogin = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'teacher1', password: 'teacher123' });
  const teacher = { Authorization: `Bearer ${teacherLogin.data.token}` };
  await assert.rejects(axios.post(`${BASE}/api/admin/backup`, {}, { headers: teacher }),
    (err) => err.response.status === 403);
  step('teacher created; teacher blocked from admin-only backup');

  // 3. Class, subject, students, questions (teacher does day-to-day work)
  const classId = (await axios.post(`${BASE}/api/meta/classes`, { name: 'E2E Class' }, { headers: teacher })).data.id;
  const subjectId = (await axios.post(`${BASE}/api/meta/subjects`, { name: 'E2E Subject' }, { headers: teacher })).data.id;
  const studentRes = await axios.post(`${BASE}/api/students`, {
    admission_number: 'E2E001', surname: 'Flow', first_name: 'Student', class_id: classId,
  }, { headers: teacher });
  const students = (await axios.get(`${BASE}/api/students`, { headers: teacher })).data.students;
  const student = students.find((s) => s.admission_number === 'E2E001');
  // Kiosk-only accounts get a real password through the admin reset endpoint.
  const studentTempPassword = (await axios.post(`${BASE}/api/students/${student.id}/reset-password`, {}, { headers: admin })).data.temporaryPassword;
  const questionIds = [];
  for (let i = 0; i < 4; i++) {
    const q = await axios.post(`${BASE}/api/questions`, {
      subject_id: subjectId, question_text: `E2E question ${i + 1}`,
      option_a: 'Right', option_b: 'Wrong', option_c: 'Wrong', option_d: 'Wrong',
      correct_option: 'A', difficulty: ['easy', 'medium', 'hard', 'medium'][i],
    }, { headers: teacher });
    questionIds.push(q.data.id);
  }
  step('class, subject, student, 4 questions created by teacher');

  // 4. Exam -> publish -> release
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'E2E Final Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 4, question_ids: questionIds,
  }, { headers: teacher });
  const examId = exam.data.id;
  step('exam created (seating first; publish after lock — seating is blocked once Live)');

  // 5. Kiosk device register -> approve -> seating -> start
  const deviceId = 'dev-e2e-' + Date.now();
  const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: 'LAB-PC-01' });
  const deviceHeaders = { Authorization: `Bearer ${reg.data.device_token}` };
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: deviceHeaders });
  const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
  const device = devices.find((d) => d.device_id === deviceId);
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${device.id}`,
    { approved: true, is_active: true }, { headers: admin });
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: deviceHeaders });
  const plan = await axios.post(`${BASE}/api/admin/seating/plans`,
    { exam_id: examId, mode: 'random' },
    { headers: teacher });
  await axios.post(`${BASE}/api/admin/seating/plans/${plan.data.planId}/lock`, {}, { headers: teacher });
  await axios.post(`${BASE}/api/exams/${examId}/publish`, {}, { headers: teacher });
  await axios.post(`${BASE}/api/exams/${examId}/release`, {}, { headers: teacher });
  const kioskStart = await axios.post(`${BASE}/api/admin/kiosks/start`,
    { examId, planId: plan.data.planId }, { headers: teacher });
  const assignmentToken = kioskStart.data.results[0].assignmentToken;
  assert.ok(assignmentToken);
  step('kiosk approved, seating locked, exam pushed to the PC');

  // 6. Student login + forced password change
  const firstLogin = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: 'E2E001', password: studentTempPassword, assignmentToken,
  });
  const firstHeaders = { Authorization: `Bearer ${firstLogin.data.token}` };
  await assert.rejects(axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: firstHeaders }),
    (err) => err.response.status === 403, 'forced password change must block exam start');
  await axios.post(`${BASE}/api/auth/student/change-password`,
    { currentPassword: studentTempPassword, newPassword: 'student-pass-123' },
    { headers: firstHeaders });
  const studentLogin = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: 'E2E001', password: 'student-pass-123', assignmentToken,
  });
  const stu = { Authorization: `Bearer ${studentLogin.data.token}` };
  step('student login; forced password change enforced before exam');

  // 7. Start exam, answer key must not leak, autosave answers
  const start = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: stu });
  const attemptId = start.data.attemptId;
  assert.strictEqual(start.data.questions.length, 4);
  assert.ok(!JSON.stringify(start.data).includes('correct_option'), 'answer key leaked to student');
  for (const q of start.data.questions) {
    await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/answer`, {
      questionId: q.id, selectedOption: 'A', clientUpdatedAt: Date.now(),
    }, { headers: stu });
  }
  step('exam started, no answer key on device, answers autosaved');

  // 8. Tab-switch flag + live monitoring sees the student
  await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/heartbeat`,
    { tabSwitch: true }, { headers: stu });
  const live = (await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: teacher })).data;
  assert.strictEqual(live.summary.in_progress, 1);
  assert.strictEqual(live.students[0].answered_count, 4);
  assert.ok(live.students[0].tab_switch_count >= 1);
  assert.ok(live.events.some((e) => e.type === 'tab_switch'));
  step('tab-switch flagged; teacher live grid shows progress + flag');

  // 9. Teacher warn + extend; CCTV phone alert lands in the same feed
  await axios.post(`${BASE}/api/admin/live/attempts/${attemptId}/warn`,
    { message: 'Eyes on your screen', reason: 'Tab switch' }, { headers: teacher });
  await axios.post(`${BASE}/api/admin/live/attempts/${attemptId}/extend`,
    { minutes: 5, reason: 'Lab power flicker' }, { headers: teacher });
  await axios.post(`${BASE}/api/cctv/events/webhook`,
    { after: { id: 'e2e-frigate-1', camera: 'lab_cam_1', label: 'cell phone', top_score: 0.91 } },
    { headers: { 'x-cctv-secret': 'e2e-secret' } });
  const live2 = (await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: teacher })).data;
  assert.ok(live2.events.some((e) => e.type === 'teacher_warning'));
  assert.ok(live2.events.some((e) => e.type === 'time_extended'));
  assert.ok(live2.events.some((e) => e.type === 'cctv_phone'));
  step('warn + extra time + CCTV phone alert in one live feed');

  // 10. Submit; results hidden until teacher publishes
  const submit = await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/submit`, {}, { headers: stu });
  assert.ok(submit.data);
  const results = (await axios.get(`${BASE}/api/results/exam/${examId}`, { headers: teacher })).data;
  const resultRow = (results.results || results.attempts || [])[0];
  assert.ok(resultRow, 'result row exists for teacher');
  assert.strictEqual(Number(resultRow.score), 4);
  await axios.post(`${BASE}/api/exams/${examId}/end-exam`, {}, { headers: teacher });
  await axios.post(`${BASE}/api/exams/${examId}/publish-results`, {}, { headers: teacher });
  step('submitted, scored 4/4 server-side, results published by teacher');

  // 11. Item analysis
  const analysis = (await axios.get(`${BASE}/api/results/exam/${examId}/item-analysis`, { headers: teacher })).data;
  assert.strictEqual(analysis.items.length, 4);
  assert.ok(analysis.items.every((i) => i.facility_percent === 100));
  step('item analysis computed');

  // 12. Signed certificate + public verification
  const certList = await axios.get(`${BASE}/api/certificates`, { headers: teacher, params: { examId } });
  assert.ok((certList.data.certificates || []).length >= 1, 'certificate auto-generated on End Exam');
  const certs = (await axios.get(`${BASE}/api/certificates`, { headers: teacher })).data.certificates;
  assert.strictEqual(certs.length, 1);
  const verify = (await axios.get(`${BASE}/api/verify/${certs[0].certificate_number}`)).data;
  assert.strictEqual(verify.valid, true);
  assert.strictEqual(verify.signature_valid, true);
  step('certificate issued and publicly verified (signature valid)');

  // 13. Audit chain + backup
  const chain = (await axios.get(`${BASE}/api/admin/activity-log/verify`, { headers: admin })).data;
  assert.strictEqual(chain.valid, true);
  assert.ok(chain.checked > 5);
  const backup = await axios.post(`${BASE}/api/admin/backup`, {}, { headers: admin });
  assert.ok(backup.data);
  step('audit hash chain valid; backup created');

  console.log('  E2E ✓ COMPLETE FLOW PASSED');
});
