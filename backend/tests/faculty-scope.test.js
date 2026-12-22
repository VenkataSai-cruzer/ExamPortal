const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Multi-faculty lab: a teacher assigned one subject must not see or
// touch another faculty's questions/exams. Admin sees everything.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-faculty-test-' + Date.now());
const PORT = 3114;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let admin;
let teacher;
let mathsId;
let physicsId;
let physicsExamId;

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123', CBT_DISCOVERY: '0',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const login = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  admin = { Authorization: `Bearer ${login.data.token}` };
  mathsId = (await axios.post(`${BASE}/api/meta/subjects`, { name: 'Maths-Faculty-Test' }, { headers: admin })).data.id;
  physicsId = (await axios.post(`${BASE}/api/meta/subjects`, { name: 'Physics-Faculty-Test' }, { headers: admin })).data.id;
  const classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: admin })).data.classes[0].id;
  const q = await axios.post(`${BASE}/api/questions`, {
    subject_id: physicsId, question_text: 'Physics Q', option_a: 'A', option_b: 'B',
    option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: admin });
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Physics Exam', subject_id: physicsId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 1, question_ids: [q.data.id],
  }, { headers: admin });
  physicsExamId = exam.data.id;

  const staff = await axios.post(`${BASE}/api/staff`,
    { username: 'maths.ravi', full_name: 'Ravi', role: 'teacher', password: 'teacher123' }, { headers: admin });
  await axios.put(`${BASE}/api/staff/${staff.data.id}/subjects`,
    { subjectIds: [mathsId] }, { headers: admin });
  const tLogin = await axios.post(`${BASE}/api/auth/admin/login`,
    { username: 'maths.ravi', password: 'teacher123' });
  teacher = { Authorization: `Bearer ${tLogin.data.token}` };
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('assigned teacher is scoped to their subject; admin is not', async () => {
  const subjects = (await axios.get(`${BASE}/api/meta/subjects`, { headers: teacher })).data.subjects;
  assert.deepStrictEqual(subjects.map((s) => s.name), ['Maths-Faculty-Test']);

  const exams = (await axios.get(`${BASE}/api/exams`, { headers: teacher })).data.exams;
  assert.strictEqual(exams.length, 0, 'Physics exam hidden from Maths teacher');

  const questions = (await axios.get(`${BASE}/api/questions`, { headers: teacher })).data.questions;
  assert.strictEqual(questions.length, 0, 'Physics questions hidden');

  await assert.rejects(
    axios.post(`${BASE}/api/exams/${physicsExamId}/publish`, {}, { headers: teacher }),
    (err) => err.response.status === 403
  );
  await assert.rejects(
    axios.post(`${BASE}/api/questions`, {
      subject_id: physicsId, question_text: 'X', option_a: 'A', option_b: 'B',
      option_c: 'C', option_d: 'D', correct_option: 'A',
    }, { headers: teacher }),
    (err) => err.response.status === 403
  );

  // Own subject works.
  const own = await axios.post(`${BASE}/api/questions`, {
    subject_id: mathsId, question_text: '2+2', option_a: '4', option_b: '3',
    option_c: '5', option_d: '6', correct_option: 'A',
  }, { headers: teacher });
  assert.ok(own.data.id);

  // Admin still sees everything.
  const adminExams = (await axios.get(`${BASE}/api/exams`, { headers: admin })).data.exams;
  assert.strictEqual(adminExams.length, 1);
});
