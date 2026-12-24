const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join(os.tmpdir(), 'cbt-exam-test-' + Date.now());
const PORT = 3096;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let H;
let subjectId, classId;
let validQuestionIds = [];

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
  const subjects = (await axios.get(`${BASE}/api/meta/subjects`, { headers: H })).data.subjects;
  subjectId = subjects[0].id;

  for (let i = 0; i < 2; i++) {
    const qr = await axios.post(`${BASE}/api/questions`, {
      subject_id: subjectId,
      question_text: `Wizard Q${i}`,
      option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D',
      correct_option: 'A',
    }, { headers: H });
    validQuestionIds.push(qr.data.id);
  }
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('exam creation with valid database question IDs succeeds and stores them', async () => {
  const res = await axios.post(`${BASE}/api/exams`, {
    title: 'Valid DB IDs',
    subject_id: subjectId,
    class_id: classId,
    scheduled_date: '2026-12-01',
    scheduled_time: '09:00',
    duration_minutes: 30,
    num_questions: validQuestionIds.length,
    question_ids: validQuestionIds,
    question_marks: { [validQuestionIds[0]]: 2, [validQuestionIds[1]]: 1 },
  }, { headers: H });
  assert.strictEqual(res.status, 201);
  assert.ok(res.data.id);

  const exam = (await axios.get(`${BASE}/api/exams/${res.data.id}`, { headers: H })).data;
  assert.deepStrictEqual([...exam.questionIds].sort(), [...validQuestionIds].sort());
  assert.strictEqual(exam.questionMarks[validQuestionIds[0]], 2);
  assert.strictEqual(exam.questionMarks[validQuestionIds[1]], 1);
});

test('invalid question ID returns 400 and does not create partial exam', async () => {
  const before = (await axios.get(`${BASE}/api/exams`, { headers: H })).data.exams.length;
  let status;
  let body;
  try {
    await axios.post(`${BASE}/api/exams`, {
      title: 'Invalid ID Exam',
      subject_id: subjectId,
      class_id: classId,
      scheduled_date: '2026-12-02',
      scheduled_time: '09:00',
      duration_minutes: 30,
      num_questions: 1,
      question_ids: [999999],
    }, { headers: H });
    status = 200;
  } catch (e) {
    status = e.response.status;
    body = e.response.data;
  }
  assert.strictEqual(status, 400);
  assert.match(body.error, /does not exist/i);
  const after = (await axios.get(`${BASE}/api/exams`, { headers: H })).data.exams.length;
  assert.strictEqual(after, before);
});

test('question from another subject returns 400', async () => {
  const subjectRes = await axios.post(`${BASE}/api/meta/subjects`, { name: 'Other Subject ' + Date.now() }, { headers: H });
  const otherSubjectId = subjectRes.data.id;
  const questionRes = await axios.post(`${BASE}/api/questions`, {
    subject_id: otherSubjectId,
    question_text: 'Other subject question',
    option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D',
    correct_option: 'A',
  }, { headers: H });
  const otherQuestionId = questionRes.data.id;

  let status;
  let body;
  try {
    await axios.post(`${BASE}/api/exams`, {
      title: 'Wrong Subject Exam',
      subject_id: subjectId,
      class_id: classId,
      scheduled_date: '2026-12-03',
      scheduled_time: '09:00',
      duration_minutes: 30,
      num_questions: 1,
      question_ids: [otherQuestionId],
    }, { headers: H });
    status = 200;
  } catch (e) {
    status = e.response.status;
    body = e.response.data;
  }
  assert.strictEqual(status, 400);
  assert.match(body.error, /does not belong to the selected subject/i);
});

test('question from another class returns 400', async () => {
  const classRes = await axios.post(`${BASE}/api/meta/classes`, { name: 'Other Class ' + Date.now() }, { headers: H });
  const otherClassId = classRes.data.id;
  const questionRes = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId,
    class_id: otherClassId,
    question_text: 'Other class question',
    option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D',
    correct_option: 'A',
  }, { headers: H });
  const otherClassQuestionId = questionRes.data.id;

  let status;
  let body;
  try {
    await axios.post(`${BASE}/api/exams`, {
      title: 'Wrong Class Exam',
      subject_id: subjectId,
      class_id: classId,
      scheduled_date: '2026-12-04',
      scheduled_time: '09:00',
      duration_minutes: 30,
      num_questions: 1,
      question_ids: [otherClassQuestionId],
    }, { headers: H });
    status = 200;
  } catch (e) {
    status = e.response.status;
    body = e.response.data;
  }
  assert.strictEqual(status, 400);
  assert.match(body.error, /does not belong to the selected class/i);
});

test('wizard-selected question flow uses real database IDs', async () => {
  // Simulates the wizard payload built from selected questions.
  const wizardSelectedIds = validQuestionIds.slice(0, 1);
  const res = await axios.post(`${BASE}/api/exams`, {
    title: 'Wizard Draft',
    subject_id: subjectId,
    class_id: classId,
    scheduled_date: '2026-12-05',
    scheduled_time: '10:00',
    duration_minutes: 45,
    num_questions: wizardSelectedIds.length,
    pass_mark_percent: 60,
    question_ids: wizardSelectedIds,
    question_marks: { [wizardSelectedIds[0]]: 3 },
    negative_marking: 1,
    description: 'wizard draft',
  }, { headers: H });
  assert.strictEqual(res.status, 201);
  const exam = (await axios.get(`${BASE}/api/exams/${res.data.id}`, { headers: H })).data;
  assert.deepStrictEqual(exam.questionIds, wizardSelectedIds);
});
