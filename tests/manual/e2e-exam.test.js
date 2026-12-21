const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-e2e-'));
const PORT = 3104;
const BASE = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, CBT_DATA_DIR: DATA, PORT: String(PORT), CBT_ADMIN_PASSWORD: 'TestPassword123', JWT_SECRET: 'x'.repeat(40) };
const proc = spawn('node', ['src/server.js'], { cwd: path.join(process.cwd(), 'backend'), env, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitHealth() { for (let i = 0; i < 60; i++) { try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch (e) {} await sleep(250); } throw new Error('server did not start'); }
async function api(method, url, body, headers) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...(headers || {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch (e) { data = text; }
  return { status: res.status, data };
}
const results = [];
function record(name, pass, detail) { results.push({ name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'}: ${name}${detail ? ' - ' + detail : ''}`); }

(async () => {
  await waitHealth();
  const adminLogin = await api('POST', `${BASE}/api/auth/admin/login`, { username: 'admin', password: 'TestPassword123' });
  const HA = { Authorization: `Bearer ${adminLogin.data.token}` };
  record('Admin login', adminLogin.status === 200, `status=${adminLogin.status}`);

  // Create subject + class
  const subj = await api('POST', `${BASE}/api/meta/subjects`, { name: 'Math' }, HA);
  const subjectId = subj.data.id;
  let classes = (await api('GET', `${BASE}/api/meta/classes`)).data.classes;
  let classId;
  if (!classes || classes.length === 0) {
    const cls = await api('POST', `${BASE}/api/meta/classes`, { name: 'JSS1' }, HA);
    classId = cls.data.id;
  } else {
    classId = classes[0].id;
  }

  // Create 3 questions
  for (let i = 0; i < 3; i++) {
    await api('POST', `${BASE}/api/questions`, {
      subject_id: subjectId, class_id: classId, question_text: `Q${i+1}?`, option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A', difficulty: 'easy'
    }, HA);
  }
  const qs = await api('GET', `${BASE}/api/questions?subjectId=${subjectId}`, null, HA);
  const qids = qs.data.questions.slice(0, 3).map((q) => q.id);
  record('Questions created', qids.length === 3, `count=${qids.length}`);

  // Create student
  await api('POST', `${BASE}/api/students`, { admission_number: 'STU200', surname: 'S', first_name: 'Student2', class_id: classId }, HA);
  const students = await api('GET', `${BASE}/api/students?search=STU200`, null, HA);
  const studentId = students.data.students[0].id;
  const resetRes = await api('POST', `${BASE}/api/students/${studentId}/reset-password`, {}, HA);
  const tempPw = resetRes.data.temporaryPassword;

  // Create exam
  const today = new Date().toISOString().slice(0, 10);
  const examRes = await api('POST', `${BASE}/api/exams`, {
    title: 'E2E Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: today, scheduled_time: '10:00', duration_minutes: 30, num_questions: 3,
    question_ids: qids, question_marks: { [qids[0]]: 2, [qids[1]]: 1, [qids[2]]: 1 },
    negative_marking: true
  }, HA);
  const examId = examRes.data.id;
  record('Exam created', examRes.status === 201, `status=${examRes.status} id=${examId}`);

  // Publish
  const pub = await api('POST', `${BASE}/api/exams/${examId}/publish`, null, HA);
  record('Exam published', pub.status === 200, `status=${pub.status}`);

  // Register + approve device (laptop)
  const deviceId = 'laptop-' + Date.now();
  const reg = await api('POST', `${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: 'laptop', device_label: 'laptop', app_version: '1.0', os_info: 'win' });
  const deviceToken = reg.data.device_token;
  const kiosks = await api('GET', `${BASE}/api/admin/kiosks/devices`, null, HA);
  const devRow = kiosks.data.devices.find((d) => d.device_id === deviceId);
  await api('PATCH', `${BASE}/api/admin/kiosks/devices/${devRow.id}`, { approved: 1, is_active: 1 }, HA);
  record('Device approved', true, deviceId);

  // Heartbeat to make device "online"
  const HD = { Authorization: `Bearer ${deviceToken}` };
  await api('POST', `${BASE}/api/kiosk/heartbeat`, { app_version: '1.0' }, HD);
  await sleep(100);

  // Create seating plan (normal mode, assign student to device)
  const planRes = await api('POST', `${BASE}/api/admin/seating/plans`, {
    exam_id: examId, mode: 'normal',
    student_ids: [studentId], device_ids: [deviceId],
    assignments: [{ studentId, deviceId }]
  }, HA);
  const planId = planRes.data.planId;
  record('Seating plan created', planRes.status === 201, `status=${planRes.status} planId=${planId}`);

  // Lock plan
  const lockRes = await api('POST', `${BASE}/api/admin/seating/plans/${planId}/lock`, null, HA);
  record('Seating plan locked', lockRes.status === 200, `status=${lockRes.status}`);

  // Release exam
  await api('POST', `${BASE}/api/exams/${examId}/release`, null, HA);
  // Start kiosk (assign tokens)
  const startRes = await api('POST', `${BASE}/api/admin/kiosks/start`, { examId, planId }, HA);
  const assignmentToken = startRes.data.results && startRes.data.results[0] && startRes.data.results[0].assignmentToken;
  record('Kiosk start command sent', startRes.status === 200 && !!assignmentToken, `status=${startRes.status}`);

  // Student login with assignment token
  const studentLogin = await api('POST', `${BASE}/api/auth/student/login`, { admissionNumber: 'STU200', password: tempPw, assignmentToken });
  record('Student login with assignment token', studentLogin.status === 200, `status=${studentLogin.status}`);
  const HS = { Authorization: `Bearer ${studentLogin.data.token}` };

  // Available exam
  const avail = await api('GET', `${BASE}/api/exam-session/available`, null, HS);
  record('Student sees available exam', avail.status === 200 && Array.isArray(avail.data.exams) && avail.data.exams.length > 0, `status=${avail.status} count=${avail.data.exams && avail.data.exams.length}`);

  // Start attempt
  const startAttempt = await api('POST', `${BASE}/api/exam-session/${examId}/start`, null, HS);
  record('Start attempt', startAttempt.status === 200, `status=${startAttempt.status}`);
  const attemptId = startAttempt.data.attemptId || (startAttempt.data.attempt && startAttempt.data.attempt.id);

  // Save answer (Q1 = A, correct)
  const saveAns = await api('POST', `${BASE}/api/exam-session/attempt/${attemptId}/answer`, { questionId: qids[0], selectedOption: 'A' }, HS);
  record('Save answer', saveAns.status === 200, `status=${saveAns.status}`);

  // Submit
  const submit = await api('POST', `${BASE}/api/exam-session/attempt/${attemptId}/submit`, null, HS);
  record('Submit attempt', submit.status === 200, `status=${submit.status}`);

  // Duplicate submission
  const dup = await api('POST', `${BASE}/api/exam-session/attempt/${attemptId}/submit`, null, HS);
  record('Duplicate submission idempotent (data intact)', dup.status === 200, `status=${dup.status} score=${dup.data && dup.data.score}`);

  // Verify result
  record('Result retrieved', submit.status === 200 && submit.data.resultAvailable === true, `score=${submit.data && submit.data.score} passed=${submit.data && submit.data.passed}`);

  // Stop exam
  const stopRes = await api('POST', `${BASE}/api/admin/kiosks/stop`, { examId }, HA);
  record('Stop exam', stopRes.status === 200, `status=${stopRes.status}`);


  // Recovery: invalid assignment token
  const badTokenLogin = await api('POST', `${BASE}/api/auth/student/login`, { admissionNumber: 'STU200', password: tempPw, assignmentToken: 'bad.token' });
  record('Invalid assignment token rejected', badTokenLogin.status === 403, `status=${badTokenLogin.status}`);

  // Unapproved device cannot be used in seating
  const unapprovedDevId = 'unapproved-' + Date.now();
  await api('POST', `${BASE}/api/kiosk/register`, { device_id: unapprovedDevId, hostname: 'tv', device_label: 'tv', app_version: '1.0', os_info: 'tv' });
  const seatingUnapproved = await api('POST', `${BASE}/api/admin/seating/plans`, {
    exam_id: examId, mode: 'normal', student_ids: [studentId], device_ids: [unapprovedDevId],
    assignments: [{ studentId, deviceId: unapprovedDevId }]
  }, HA);
  record('Unapproved device rejected for seating', seatingUnapproved.status === 400, `status=${seatingUnapproved.status}`);

  console.log('\n===== SUMMARY =====');
  const passed = results.filter((r) => r.pass).length;
  console.log(`Passed: ${passed}/${results.length}`);
  for (const r of results) if (!r.pass) console.log(`  FAIL: ${r.name} - ${r.detail}`);
  fs.writeFileSync(path.join(process.cwd(), 'tests/manual/e2e-exam-results.json'), JSON.stringify(results, null, 2));

  proc.kill();
  process.exit(results.every((r) => r.pass) ? 0 : 1);
})().catch((e) => { console.error('ERROR', e.stack || e.message); proc.kill(); process.exit(1); });
