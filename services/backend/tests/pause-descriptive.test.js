const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Pause/resume + descriptive manual marking, end to end:
// descriptive question (no options) -> mixed MCQ+descriptive exam ->
// student writes -> teacher pauses (answers/timer/submit frozen) ->
// resume extends expiry by the paused duration -> submit lands in
// marking-pending (no publish, no certificate) -> teacher marks ->
// final score, publish and certificate unlock.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-pause-desc-test-' + Date.now());
const PORT = 3141;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let admin; let examId; let mcqId; let descId; let stu; let attemptId;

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
  const login = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  admin = { Authorization: `Bearer ${login.data.token}` };
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('descriptive question creation + adaptive guard', async () => {
  const classId = (await axios.post(`${BASE}/api/meta/classes`, { name: 'PD Class' }, { headers: admin })).data.id;
  const subjectId = (await axios.post(`${BASE}/api/meta/subjects`, { name: 'PD Subject' }, { headers: admin })).data.id;

  const desc = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, class_id: classId, question_type: 'descriptive',
    question_text: 'Explain normalisation with an example.',
    model_answer: '1NF/2NF/3NF definitions + example (teacher only)',
  }, { headers: admin });
  descId = desc.data.id;
  const mcq = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, class_id: classId, question_text: '2+2?',
    option_a: '4', option_b: '3', option_c: '5', option_d: '6', correct_option: 'A',
  }, { headers: admin });
  mcqId = mcq.data.id;

  // MCQ still requires options; unknown type rejected.
  const badMcq = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'No options',
  }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(badMcq.status, 400);
  const badType = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Essay?', question_type: 'essay',
  }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(badType.status, 400);

  // Adaptive + descriptive cannot combine.
  const badExam = await axios.post(`${BASE}/api/exams`, {
    title: 'Bad adaptive', subject_id: subjectId, class_id: classId,
    duration_minutes: 30, num_questions: 2, adaptive: true,
    question_ids: [mcqId, descId],
  }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(badExam.status, 400);
  assert.match(badExam.data.error, /Adaptive/);

  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Mixed Exam', subject_id: subjectId, class_id: classId,
    duration_minutes: 30, num_questions: 2, pass_mark_percent: 40,
    question_ids: [mcqId, descId],
    question_marks: { [mcqId]: 2, [descId]: 5 },
  }, { headers: admin });
  examId = exam.data.id;

  // Pause before live is rejected.
  const earlyPause = await axios.post(`${BASE}/api/exams/${examId}/pause`, {},
    { headers: admin, validateStatus: () => true });
  assert.strictEqual(earlyPause.status, 409);

  // Student + kiosk binding (same path as e2e-flow). Seating is
  // prepared in Draft and published after lock (blocked once Live).
  const studentRes = await axios.post(`${BASE}/api/students`, {
    admission_number: 'PD001', surname: 'Pause', first_name: 'Student', class_id: classId,
  }, { headers: admin });
  const tempPassword = (await axios.post(
    `${BASE}/api/students/${studentRes.data.id}/reset-password`, {}, { headers: admin }
  )).data.temporaryPassword;
  const deviceId = 'dev-pd-' + Date.now();
  const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: 'LAB-PD' });
  const deviceHeaders = { Authorization: `Bearer ${reg.data.device_token}` };
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: deviceHeaders });
  const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
  const device = devices.find((d) => d.device_id === deviceId);
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${device.id}`,
    { approved: true, is_active: true }, { headers: admin });
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: deviceHeaders });
  const plan = await axios.post(`${BASE}/api/admin/seating/plans`,
    { exam_id: examId, mode: 'random' }, { headers: admin });
  await axios.post(`${BASE}/api/admin/seating/plans/${plan.data.planId}/lock`, {}, { headers: admin });
  await axios.post(`${BASE}/api/exams/${examId}/publish`, {}, { headers: admin });
  const kioskStart = await axios.post(`${BASE}/api/admin/kiosks/start`,
    { examId, planId: plan.data.planId }, { headers: admin });
  const assignmentToken = kioskStart.data.results[0].assignmentToken;
  const firstLogin = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: 'PD001', password: tempPassword, assignmentToken,
  });
  await axios.post(`${BASE}/api/auth/student/change-password`,
    { currentPassword: tempPassword, newPassword: 'student-pass-123' },
    { headers: { Authorization: `Bearer ${firstLogin.data.token}` } });
  const studentLogin = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: 'PD001', password: 'student-pass-123', assignmentToken,
  });
  stu = { Authorization: `Bearer ${studentLogin.data.token}` };
});

test('pause freezes answers, submit and timer; resume restores time', async () => {
  const start = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: stu });
  attemptId = start.data.attemptId;
  assert.strictEqual(start.data.paused, false);
  const descQ = start.data.questions.find((q) => q.id === descId);
  assert.strictEqual(descQ.question_type, 'descriptive');
  assert.deepStrictEqual(descQ.options, []);
  assert.ok(!JSON.stringify(start.data).includes('model_answer'), 'model answer leaked');
  assert.ok(!JSON.stringify(start.data).includes('teacher only'), 'model answer text leaked');
  const expiryBefore = new Date(start.data.expiresAt).getTime();

  await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/answer`,
    { questionId: mcqId, selectedOption: 'A', clientUpdatedAt: Date.now() }, { headers: stu });
  await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/answer`,
    { questionId: descId, textAnswer: 'Normalisation removes redundancy…', clientUpdatedAt: Date.now() },
    { headers: stu });

  const pause = await axios.post(`${BASE}/api/exams/${examId}/pause`,
    { reason: 'Power flicker' }, { headers: admin });
  assert.strictEqual(pause.data.is_paused, true);
  // Idempotent: pausing again does not move paused_at.
  const pause2 = await axios.post(`${BASE}/api/exams/${examId}/pause`, {}, { headers: admin });
  assert.strictEqual(pause2.data.paused_at, pause.data.paused_at);

  const blockedAnswer = await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/answer`,
    { questionId: descId, textAnswer: 'changed while paused', clientUpdatedAt: Date.now() },
    { headers: stu, validateStatus: () => true });
  assert.strictEqual(blockedAnswer.status, 409);
  assert.strictEqual(blockedAnswer.data.code, 'EXAM_PAUSED');

  const blockedSubmit = await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/submit`,
    {}, { headers: stu, validateStatus: () => true });
  assert.strictEqual(blockedSubmit.status, 409);
  assert.strictEqual(blockedSubmit.data.code, 'EXAM_PAUSED');

  const hb1 = await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/heartbeat`, {}, { headers: stu });
  assert.strictEqual(hb1.data.paused, true);
  assert.strictEqual(hb1.data.timeExpired, false);
  await new Promise((r) => setTimeout(r, 1200));
  const hb2 = await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/heartbeat`, {}, { headers: stu });
  assert.strictEqual(hb2.data.remainingSeconds, hb1.data.remainingSeconds, 'timer must freeze while paused');

  // Resume into the paused screen payload.
  const resumedPayload = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: stu });
  assert.strictEqual(resumedPayload.data.paused, true);
  assert.strictEqual(
    resumedPayload.data.questions.find((q) => q.id === descId).text_answer,
    'Normalisation removes redundancy…', 'text answer preserved, paused edit rejected');

  const live = (await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: admin })).data;
  assert.strictEqual(live.exam.is_paused, true);
  assert.strictEqual(live.students[0].presence_status, 'paused');
  assert.strictEqual(live.students[0].answered_count, 2, 'text answer counts as answered');

  const resume = await axios.post(`${BASE}/api/exams/${examId}/resume`, {}, { headers: admin });
  assert.strictEqual(resume.data.is_paused, false);
  assert.ok(resume.data.pausedSeconds >= 1, `pausedSeconds=${resume.data.pausedSeconds}`);
  assert.strictEqual(resume.data.extended, 1);

  const after = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: stu });
  const extendedBy = new Date(after.data.expiresAt).getTime() - expiryBefore;
  assert.ok(extendedBy >= 1000, `expiry extended by ${extendedBy}ms`);
  assert.ok(Math.abs(extendedBy - resume.data.pausedSeconds * 1000) < 2000,
    'extension matches paused duration');

  // Answers work again after resume.
  await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/answer`,
    { questionId: descId, textAnswer: 'Normalisation removes redundancy. 1NF, 2NF, 3NF with example.', clientUpdatedAt: Date.now() },
    { headers: stu });

  const log = (await axios.get(`${BASE}/api/admin/activity-log`, { headers: admin })).data;
  const actions = JSON.stringify(log);
  assert.ok(actions.includes('EXAM_PAUSED'), 'pause audit-logged');
  assert.ok(actions.includes('EXAM_RESUMED'), 'resume audit-logged');
});

test('marking pending blocks publish/certificates; marking finalises score', async () => {
  const submit = await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/submit`, {}, { headers: stu });
  assert.strictEqual(submit.data.markingPending, true);
  assert.strictEqual(submit.data.resultAvailable, false);

  const results = (await axios.get(`${BASE}/api/results/exam/${examId}`, { headers: admin })).data;
  const row = results.results[0];
  assert.strictEqual(row.marking_status, 'pending');
  assert.strictEqual(Number(row.score), 2, 'MCQ marks only until descriptive is marked');
  assert.strictEqual(Number(row.total_marks), 7);

  const publish = await axios.post(`${BASE}/api/exams/${examId}/publish-results`, {},
    { headers: admin, validateStatus: () => true });
  assert.strictEqual(publish.status, 409);
  assert.strictEqual(publish.data.pendingMarking, 1);

  const certsBefore = await axios.post(`${BASE}/api/certificates/generate`, { examId }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(certsBefore.status, 409);
  assert.match(certsBefore.data.error, /Manual marking is pending/);

  // Validation: over-max marks and MCQ marking are rejected.
  const overMax = await axios.post(`${BASE}/api/results/attempt/${attemptId}/mark`,
    { marks: [{ questionId: descId, marks: 6 }] }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(overMax.status, 400);
  const markMcq = await axios.post(`${BASE}/api/results/attempt/${attemptId}/mark`,
    { marks: [{ questionId: mcqId, marks: 2 }] }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(markMcq.status, 400);

  const marked = await axios.post(`${BASE}/api/results/attempt/${attemptId}/mark`,
    { marks: [{ questionId: descId, marks: 4, feedback: 'Good example; add 3NF detail.' }] },
    { headers: admin });
  assert.strictEqual(marked.data.markingStatus, 'complete');
  assert.strictEqual(marked.data.score, 6);
  assert.strictEqual(marked.data.totalMarks, 7);
  assert.strictEqual(marked.data.percentage, 85.71);
  assert.strictEqual(marked.data.passed, true);

  await axios.post(`${BASE}/api/exams/${examId}/end-exam`, {}, { headers: admin });
  const publish2 = await axios.post(`${BASE}/api/exams/${examId}/publish-results`, {}, { headers: admin });
  assert.match(publish2.data.message, /published/i);

  const certsAfter = await axios.get(`${BASE}/api/certificates`, { headers: admin, params: { examId } });
  assert.strictEqual(certsAfter.data.certificates.length, 1);

  // Student review shows marked descriptive + feedback, never model answer.
  const review = (await axios.get(
    `${BASE}/api/exam-session/attempt/${attemptId}/review`, { headers: stu })).data;
  const descReview = review.questions.find((q) => q.question_id === descId);
  assert.strictEqual(descReview.status, 'marked');
  assert.strictEqual(descReview.awarded_marks, 4);
  assert.match(descReview.manual_feedback, /Good example/);
  assert.ok(!JSON.stringify(review).includes('model_answer'));
  assert.strictEqual(review.attempt.marking_status, 'complete');

  // Teacher review does carry the marking guide.
  const teacherReview = (await axios.get(
    `${BASE}/api/results/attempt/${attemptId}/review`, { headers: admin })).data;
  assert.match(
    teacherReview.questions.find((q) => q.question_id === descId).model_answer, /teacher only/);

  const log = (await axios.get(`${BASE}/api/admin/activity-log`, { headers: admin })).data;
  assert.ok(JSON.stringify(log).includes('MANUAL_MARKING'), 'marking audit-logged');
});
