const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Two gates that must never interrupt / strand a student:
// 1. Teacher update RESTART is blocked while an exam is live (check
//    stays allowed); health reports the live state for the shell gate.
// 2. Completing manual marking on an ended exam auto-generates the
//    certificate (End Exam could not while marking was pending) —
//    partial marking, a failed student, and re-marking after issue
//    generate nothing.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-marking-cert-test-' + Date.now());
const PORT = 3157;
const BASE = `http://127.0.0.1:${PORT}`;
const COMMAND_FILE = path.join(DATA_DIR, 'updater-command.json');
let serverProc; let admin; let examId; let descIds;
const attempts = {}; // admission_number -> attemptId

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123', CBT_UPDATER_COMMAND_FILE: COMMAND_FILE },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const login = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  admin = { Authorization: `Bearer ${login.data.token}` };
  const classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: admin })).data.classes[0].id;
  const subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: admin })).data.subjects[0].id;
  descIds = [];
  for (const text of ['Explain normalisation.', 'Explain indexing.']) {
    const q = await axios.post(`${BASE}/api/questions`, {
      subject_id: subjectId, class_id: classId, question_type: 'descriptive',
      question_text: text, model_answer: 'teacher only',
    }, { headers: admin });
    descIds.push(q.data.id);
  }
  for (const n of [1, 2]) {
    await axios.post(`${BASE}/api/students`, {
      admission_number: `MARK00${n}`, surname: 'Mark', first_name: `Student${n}`, class_id: classId,
    }, { headers: admin });
    const deviceId = `mark-pc-${n}`;
    const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: `MARKLAB-${n}` });
    await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
    const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
    const dev = devices.find((d) => d.device_id === deviceId);
    await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`,
      { approved: true, is_active: true, lab_row: 1, lab_seat: n }, { headers: admin });
    await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
  }
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Marking Cert Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 2, pass_mark_percent: 40, question_ids: descIds,
    question_marks: { [descIds[0]]: 3, [descIds[1]]: 4 },
  }, { headers: admin });
  examId = exam.data.id;
  const plan = await axios.post(`${BASE}/api/admin/seating/plans`, { exam_id: examId, mode: 'normal' }, { headers: admin });
  await axios.post(`${BASE}/api/admin/seating/plans/${plan.data.planId}/lock`, {}, { headers: admin });
  await axios.post(`${BASE}/api/exams/${examId}/publish-seating`, {}, { headers: admin });
  await axios.post(`${BASE}/api/exams/${examId}/start-kiosk`, {}, { headers: admin });
  await axios.post(`${BASE}/api/exams/${examId}/start-exam`, { confirmOverride: true }, { headers: admin });
  const live = (await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: admin })).data;
  const launch = (await axios.post(`${BASE}/api/admin/kiosks/start`, { examId, planId: live.planId }, { headers: admin })).data;
  for (const stu of live.students) {
    const token = launch.results.find((r) => r.studentId === stu.student_id).assignmentToken;
    const stuLogin = await axios.post(`${BASE}/api/auth/student/login`, { assignmentToken: token });
    const headers = { Authorization: `Bearer ${stuLogin.data.token}` };
    const start = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers });
    attempts[stu.admission_number] = start.data.attemptId;
    for (const qid of descIds) {
      await axios.post(`${BASE}/api/exam-session/attempt/${start.data.attemptId}/answer`, {
        questionId: qid, textAnswer: 'A written answer.', clientUpdatedAt: Date.now(),
      }, { headers });
    }
    const submit = await axios.post(`${BASE}/api/exam-session/attempt/${start.data.attemptId}/submit`, {}, { headers });
    assert.strictEqual(submit.data.markingPending, true);
  }
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('teacher update restart blocked while exam live; check allowed; health reports live', async () => {
  const health = (await axios.get(`${BASE}/api/health`)).data;
  assert.strictEqual(health.liveExam.active, true, 'health reports live exam for the shell gate');
  assert.strictEqual(health.liveExam.flowState, 'live');

  const check = await axios.post(`${BASE}/api/admin/releases/updater-command`,
    { action: 'check' }, { headers: admin });
  assert.match(check.data.message, /Checking/);

  const restart = await axios.post(`${BASE}/api/admin/releases/updater-command`,
    { action: 'restart' }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(restart.status, 409, 'restart must not take the lab server down mid-exam');
  assert.strictEqual(restart.data.liveExam, true);
  assert.match(restart.data.error, /exam is live/i);
  // The blocked restart never reached the shell command file.
  assert.strictEqual(JSON.parse(fs.readFileSync(COMMAND_FILE, 'utf8')).action, 'check');
});

test('marking complete after End Exam auto-generates certificate exactly once', async () => {
  const end = await axios.post(`${BASE}/api/exams/${examId}/end-exam`, {}, { headers: admin });
  assert.strictEqual(end.data.certificates.generated, 0, 'pending marking: nothing at End Exam');
  assert.strictEqual(end.data.certificates.pendingMarking, 2);
  assert.match(end.data.message, /generated automatically when marking is complete/);

  const health = (await axios.get(`${BASE}/api/health`)).data;
  assert.strictEqual(health.liveExam.active, false, 'ended exam no longer blocks restart');
  const restart = await axios.post(`${BASE}/api/admin/releases/updater-command`,
    { action: 'restart' }, { headers: admin });
  assert.match(restart.data.message, /Restarting/);
  assert.strictEqual(JSON.parse(fs.readFileSync(COMMAND_FILE, 'utf8')).action, 'restart');

  let certs = (await axios.get(`${BASE}/api/certificates`, { headers: admin, params: { examId } })).data.certificates;
  assert.strictEqual(certs.length, 0);

  // Partial marking: still pending, no certificate.
  const partial = await axios.post(`${BASE}/api/results/attempt/${attempts.MARK001}/mark`,
    { marks: [{ questionId: descIds[0], marks: 3 }] }, { headers: admin });
  assert.strictEqual(partial.data.markingStatus, 'pending');
  assert.strictEqual(partial.data.certificateGenerated, false);
  certs = (await axios.get(`${BASE}/api/certificates`, { headers: admin, params: { examId } })).data.certificates;
  assert.strictEqual(certs.length, 0, 'no certificate while marking pending');

  // Completing marking (6/7, pass): certificate appears with no
  // separate Certificates-page action.
  const complete = await axios.post(`${BASE}/api/results/attempt/${attempts.MARK001}/mark`,
    { marks: [{ questionId: descIds[0], marks: 3 }, { questionId: descIds[1], marks: 3 }] },
    { headers: admin });
  assert.strictEqual(complete.data.markingStatus, 'complete');
  assert.strictEqual(complete.data.passed, true);
  assert.strictEqual(complete.data.certificateGenerated, true);
  assert.ok(complete.data.certificateNumber);
  assert.match(complete.data.message, /Certificate generated automatically/);
  certs = (await axios.get(`${BASE}/api/certificates`, { headers: admin, params: { examId } })).data.certificates;
  assert.strictEqual(certs.length, 1);
  assert.strictEqual(certs[0].admission_number, 'MARK001');
  assert.strictEqual(certs[0].certificate_number, complete.data.certificateNumber);
  assert.strictEqual(Number(certs[0].score), 6);

  // Re-marking after issue: signed certificate untouched, no duplicate.
  const remark = await axios.post(`${BASE}/api/results/attempt/${attempts.MARK001}/mark`,
    { marks: [{ questionId: descIds[0], marks: 3 }, { questionId: descIds[1], marks: 4 }] },
    { headers: admin });
  assert.strictEqual(remark.data.certificateAlreadyIssued, true);
  assert.strictEqual(remark.data.certificateGenerated, false);
  certs = (await axios.get(`${BASE}/api/certificates`, { headers: admin, params: { examId } })).data.certificates;
  assert.strictEqual(certs.filter((c) => c.status === 'issued').length, 1, 'no duplicate on re-mark');
  assert.strictEqual(Number(certs[0].score), 6, 'issued certificate keeps its signed score');

  // Failed student: marking completes, no certificate.
  const failed = await axios.post(`${BASE}/api/results/attempt/${attempts.MARK002}/mark`,
    { marks: [{ questionId: descIds[0], marks: 0 }, { questionId: descIds[1], marks: 1 }] },
    { headers: admin });
  assert.strictEqual(failed.data.markingStatus, 'complete');
  assert.strictEqual(failed.data.passed, false);
  assert.strictEqual(failed.data.certificateGenerated, false);
  assert.match(failed.data.message, /did not pass/);
  certs = (await axios.get(`${BASE}/api/certificates`, { headers: admin, params: { examId } })).data.certificates;
  assert.strictEqual(certs.length, 1, 'failed student gets no certificate');
});
