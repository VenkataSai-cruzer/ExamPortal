const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join(os.tmpdir(), 'cbt-live-test-' + Date.now());
const PORT = 3102;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let adminHeaders;
let examId;
let studentId;

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...testSpawnEnv(),
      CBT_DATA_DIR: DATA_DIR,
      PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin12345',
      JWT_SECRET: process.env.JWT_SECRET || 'test-secret-at-least-32-characters-long',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const al = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin12345' });
  adminHeaders = { Authorization: `Bearer ${al.data.token}` };

  const classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: adminHeaders })).data.classes[0].id;
  const subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: adminHeaders })).data.subjects[0].id;
  await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Q', option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: adminHeaders });
  await axios.post(`${BASE}/api/students`, {
    admission_number: 'LIVE001', surname: 'Live', first_name: 'Student', class_id: classId,
  }, { headers: adminHeaders });
  const students = (await axios.get(`${BASE}/api/students`, { headers: adminHeaders })).data.students;
  studentId = students.find((s) => s.admission_number === 'LIVE001').id;

  const er = await axios.post(`${BASE}/api/exams`, {
    title: 'Live Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30, num_questions: 1,
  }, { headers: adminHeaders });
  examId = er.data.id;
  await axios.post(`${BASE}/api/exams/${examId}/publish`, {}, { headers: adminHeaders });

  // Simulate an in-progress attempt with a tab-switch flag and events,
  // as the exam-session routes would record them.
  const Database = require('better-sqlite3');
  const db = new Database(path.join(DATA_DIR, 'cbt.db'));
  const expires = new Date(Date.now() + 25 * 60000).toISOString();
  const attempt = db.prepare(
    `INSERT INTO exam_attempts (exam_id, student_id, question_order, expires_at, status, tab_switch_count, last_seen_at, total_questions)
     VALUES (?, ?, '[]', ?, 'in_progress', 2, datetime('now'), 1)`
  ).run(examId, studentId, expires);
  db.prepare(
    `INSERT INTO exam_events (exam_id, attempt_id, student_id, type, detail) VALUES (?, ?, ?, 'exam_started', '')`
  ).run(examId, attempt.lastInsertRowid, studentId);
  db.prepare(
    `INSERT INTO exam_events (exam_id, attempt_id, student_id, type, detail) VALUES (?, ?, ?, 'tab_switch', 'Student left the exam window')`
  ).run(examId, attempt.lastInsertRowid, studentId);
  db.close();
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('live exams list includes published exam with counts', async () => {
  const res = await axios.get(`${BASE}/api/admin/live/exams`, { headers: adminHeaders });
  const exam = res.data.exams.find((e) => e.id === examId);
  assert.ok(exam);
  assert.strictEqual(exam.in_progress_count, 1);
});

test('live snapshot shows student progress, flags and event feed', async () => {
  const res = await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: adminHeaders });
  assert.strictEqual(res.data.summary.in_progress, 1);
  assert.strictEqual(res.data.summary.flagged, 1);
  assert.strictEqual(res.data.students.length, 1);
  assert.strictEqual(res.data.students[0].admission_number, 'LIVE001');
  assert.strictEqual(res.data.students[0].tab_switch_count, 2);
  assert.ok(res.data.students[0].remaining_seconds > 0);
  assert.strictEqual(res.data.events.length, 2);
  assert.strictEqual(res.data.events[0].type, 'tab_switch');
});

test('live monitoring requires faculty login', async () => {
  let status;
  try { await axios.get(`${BASE}/api/admin/live/exams`); status = 200; }
  catch (e) { status = e.response.status; }
  assert.strictEqual(status, 401);
});
