const assert = require('node:assert');
const { test, before, after } = require('node:test');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const testSpawnEnv = require('./helpers/spawnEnv');

// Release-time snapshots: once an exam is published, later edits to the
// question bank or exam config must not change what students are served or
// scored against. Attempts bind to a snapshot (exam_attempts.snapshot_id).

const DATA_DIR = path.join(os.tmpdir(), 'cbt-snap-test-' + Date.now());
const PORT = 3116;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let admin;
let examId;
let assignmentToken;
let attemptId;

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT), CBT_ADMIN_PASSWORD: 'admin123', CBT_DISCOVERY: '0' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const al = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  admin = { Authorization: `Bearer ${al.data.token}` };
  const classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: admin })).data.classes[0].id;
  const subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: admin })).data.subjects[0].id;

  const qIds = [];
  for (let i = 0; i < 2; i++) {
    const q = await axios.post(`${BASE}/api/questions`, {
      subject_id: subjectId, question_text: `Original text ${i + 1}`,
      option_a: 'Right', option_b: 'Wrong', option_c: 'Wrong', option_d: 'Wrong',
      correct_option: 'A', difficulty: 'easy',
    }, { headers: admin });
    qIds.push(q.data.id);
  }
  const er = await axios.post(`${BASE}/api/exams`, {
    title: 'Snapshot Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 2, question_ids: qIds,
  }, { headers: admin });
  examId = er.data.id;
  await axios.post(`${BASE}/api/exams/${examId}/publish`, {}, { headers: admin });
  await axios.post(`${BASE}/api/exams/${examId}/publish-results`, {}, { headers: admin });

  // Post-release edits: change text + key of question 1 through the API.
  await axios.put(`${BASE}/api/questions/${qIds[0]}`, {
    subject_id: subjectId, question_text: 'MUTATED after release',
    option_a: 'Right', option_b: 'Wrong', option_c: 'Wrong', option_d: 'Wrong',
    correct_option: 'B', difficulty: 'easy',
  }, { headers: admin }).catch(() => {/* freeze guard may 409; snapshot still protects */});

  // Kiosk device + seating + push, mirroring the real go-live path.
  const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: 'dev-snap-1', hostname: 'lab' });
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
  const devs = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
  const dev = devs.find((d) => d.device_id === 'dev-snap-1');
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`, { approved: true, is_active: true }, { headers: admin });
  const students = (await axios.get(`${BASE}/api/students`, { headers: admin })).data.students;
  let student = students[0];
  if (!student) {
    await axios.post(`${BASE}/api/students`, {
      admission_number: 'SNAP001', surname: 'Snap', first_name: 'Student', class_id: classId,
    }, { headers: admin });
    student = (await axios.get(`${BASE}/api/students`, { headers: admin })).data.students.find((s) => s.admission_number === 'SNAP001');
  }
  const plan = await axios.post(`${BASE}/api/admin/seating/plans`,
    { exam_id: examId, mode: 'random', student_ids: [student.id], device_ids: ['dev-snap-1'] }, { headers: admin });
  await axios.post(`${BASE}/api/admin/seating/plans/${plan.data.planId}/lock`, {}, { headers: admin });
  const ks = await axios.post(`${BASE}/api/admin/kiosks/start`, { examId, planId: plan.data.planId }, { headers: admin });
  assignmentToken = ks.data.results[0].assignmentToken;

  const login = await axios.post(`${BASE}/api/auth/student/login`, { assignmentToken });
  const stu = { Authorization: `Bearer ${login.data.token}` };
  const start = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: stu });
  attemptId = start.data.attemptId;
  for (const q of start.data.questions) {
    await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/answer`,
      { questionId: q.id, selectedOption: 'A', clientUpdatedAt: Date.now() }, { headers: stu });
  }
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('attempt is bound to a release snapshot', () => {
  const Database = require('better-sqlite3');
  const handle = new Database(path.join(DATA_DIR, 'cbt.db'), { readonly: true });
  const attempt = handle.prepare('SELECT snapshot_id FROM exam_attempts WHERE id = ?').get(attemptId);
  handle.close();
  assert.ok(attempt && attempt.snapshot_id, 'attempt should store snapshot_id');
});

test('served questions and scoring use the frozen pre-release content', async () => {
  const stuLogin = await axios.post(`${BASE}/api/auth/student/login`, { assignmentToken });
  const stu = { Authorization: `Bearer ${stuLogin.data.token}` };
  const submit = await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/submit`, {}, { headers: stu });
  assert.strictEqual(submit.data.correctAnswers, 2, 'answers keyed A must all score against the frozen key');
  assert.strictEqual(submit.data.percentage, 100);

  const review = (await axios.get(`${BASE}/api/results/attempt/${attemptId}/review`, { headers: admin })).data;
  const mutated = review.questions.filter((q) => /MUTATED/.test(q.question_text));
  assert.strictEqual(mutated.length, 0, 'review must show pre-release question text');
  assert.ok(review.questions.every((q) => q.correct_option === 'A' || q.status === 'correct'), 'review keys come from the snapshot');
});
