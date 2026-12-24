const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Live-remaining fixes: has_session gating, mock-alert exclusion,
// question pool guard, absentees active-only, meta total counts.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-live-remaining-' + Date.now());
const PORT = 3157;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let H; let classId; let subjectId; let examId; let studentId;

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT), CBT_ADMIN_PASSWORD: 'admin12345', JWT_SECRET: 'test-secret-at-least-32-characters-long' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const al = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin12345' });
  H = { Authorization: `Bearer ${al.data.token}` };
  classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: H })).data.classes[0].id;
  subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: H })).data.subjects[0].id;
  await axios.post(`${BASE}/api/students`, { admission_number: 'LR001', surname: 'Alpha', first_name: 'Test', class_id: classId }, { headers: H });
  await axios.post(`${BASE}/api/students`, { admission_number: 'LR002', surname: 'Beta', first_name: 'Test', class_id: classId }, { headers: H });
  const students = (await axios.get(`${BASE}/api/students`, { headers: H })).data.students;
  studentId = students.find((s) => s.admission_number === 'LR001').id;
  const inactiveId = students.find((s) => s.admission_number === 'LR002').id;
  // Deactivate LR002 directly (no public toggle needed for this check).
  const Database = require('better-sqlite3');
  const db = new Database(path.join(DATA_DIR, 'cbt.db'));
  db.prepare('UPDATE students SET active = 0 WHERE id = ?').run(inactiveId);
  db.prepare("INSERT INTO cctv_events (camera, label, alert_type, source) VALUES ('lab_cam_1','cell phone','phone','mock'), ('lab_cam_1','cell phone','phone','native')").run();
  db.close();

  const qids = [];
  for (let i = 0; i < 3; i++) {
    const q = await axios.post(`${BASE}/api/questions`, {
      subject_id: subjectId, question_text: `LR question ${i}?`,
      option_a: '1', option_b: '2', option_c: '3', option_d: '4', correct_option: 'A',
    }, { headers: H });
    qids.push(q.data.id);
  }
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'LR Exam (Draft)', subject_id: subjectId, class_id: classId,
    duration_minutes: 30, num_questions: 3, question_ids: qids,
  }, { headers: H });
  examId = exam.data.id;
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('students list exposes has_session=false when nothing to revoke', async () => {
  const students = (await axios.get(`${BASE}/api/students`, { headers: H })).data.students;
  assert.ok(students.length >= 2);
  assert.ok(students.every((s) => s.has_session === false));
});

test('meta classes carry total_student_count including inactive', async () => {
  const classes = (await axios.get(`${BASE}/api/meta/classes`, { headers: H })).data.classes;
  const c = classes.find((x) => x.id === classId);
  assert.strictEqual(c.total_student_count, 2);
  assert.strictEqual(c.student_count, 1);
});

test('cctv events exclude_mock hides TEST alerts only when asked', async () => {
  const all = (await axios.get(`${BASE}/api/cctv/events`, { headers: H })).data.events;
  assert.strictEqual(all.filter((e) => e.source === 'mock').length, 1);
  const real = (await axios.get(`${BASE}/api/cctv/events?exclude_mock=1`, { headers: H })).data.events;
  assert.strictEqual(real.filter((e) => e.source === 'mock').length, 0);
  assert.strictEqual(real.length, all.length - 1);
});

test('exam list carries pool_size and seating_locked; PUT pool guard', async () => {
  const exams = (await axios.get(`${BASE}/api/exams`, { headers: H })).data.exams;
  const e = exams.find((x) => x.id === examId);
  assert.strictEqual(e.pool_size, 3);
  assert.strictEqual(e.num_questions, 3);
  assert.strictEqual(e.seating_locked, false);
  await assert.rejects(
    axios.put(`${BASE}/api/exams/${examId}`, { num_questions: 2 }, { headers: H }),
    (err) => err.response.status === 400 && /whole pool/.test(err.response.data.error),
  );
  await assert.rejects(
    axios.put(`${BASE}/api/exams/${examId}`, { num_questions: 9 }, { headers: H }),
    (err) => err.response.status === 400 && /exceed the selected pool/.test(err.response.data.error),
  );
});

test('results absentees are active section students only', async () => {
  const data = (await axios.get(`${BASE}/api/results/exam/${examId}`, { headers: H })).data;
  assert.deepStrictEqual(data.absentees.map((a) => a.admission_number), ['LR001']);
  assert.strictEqual(data.stats.totalAttempts, 0);
});
