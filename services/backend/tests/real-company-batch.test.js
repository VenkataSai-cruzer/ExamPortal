const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { generateTotpSecret, totpCode, verifyTotp } = require('../src/utils/totp');

test('TOTP codes verify and wrong codes fail', () => {
  const secret = generateTotpSecret();
  const code = totpCode(secret);
  assert.match(code, /^\d{6}$/);
  assert.strictEqual(verifyTotp(secret, code), true);
  assert.strictEqual(verifyTotp(secret, '000000' === code ? '111111' : '000000'), false);
  assert.strictEqual(verifyTotp(secret, 'abc'), false);
});

const DATA_DIR = path.join(os.tmpdir(), 'cbt-batch-test-' + Date.now());
const PORT = 3109;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let adminHeaders;
let examId;
let attemptId;
let questionId;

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
  const al = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  adminHeaders = { Authorization: `Bearer ${al.data.token}` };

  const classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: adminHeaders })).data.classes[0].id;
  const subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: adminHeaders })).data.subjects[0].id;
  const qr = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Q', option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D',
    correct_option: 'A',
  }, { headers: adminHeaders });
  questionId = qr.data.id;
  await axios.post(`${BASE}/api/students`, {
    admission_number: 'BATCH001', surname: 'Batch', first_name: 'Student', class_id: classId,
  }, { headers: adminHeaders });
  const students = (await axios.get(`${BASE}/api/students`, { headers: adminHeaders })).data.students;
  const student = students.find((s) => s.admission_number === 'BATCH001');

  const er = await axios.post(`${BASE}/api/exams`, {
    title: 'Batch Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30, num_questions: 1,
    question_ids: [questionId],
  }, { headers: adminHeaders });
  examId = er.data.id;
  await axios.post(`${BASE}/api/exams/${examId}/publish`, {}, { headers: adminHeaders });

  const Database = require('better-sqlite3');
  const db = new Database(path.join(DATA_DIR, 'cbt.db'));
  const expires = new Date(Date.now() + 25 * 60000).toISOString();
  const attempt = db.prepare(
    `INSERT INTO exam_attempts (exam_id, student_id, question_order, expires_at, status, total_questions)
     VALUES (?, ?, ?, ?, 'in_progress', 1)`
  ).run(examId, student.id, JSON.stringify([questionId]), expires);
  attemptId = attempt.lastInsertRowid;
  db.prepare('INSERT INTO attempt_answers (attempt_id, question_id, selected_option) VALUES (?, ?, ?)')
    .run(attemptId, questionId, 'B');
  db.close();
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('teacher controls require a reason and work', async () => {
  await assert.rejects(
    axios.post(`${BASE}/api/admin/live/attempts/${attemptId}/warn`, { message: 'Focus' }, { headers: adminHeaders }),
    (err) => err.response.status === 400
  );
  const warn = await axios.post(`${BASE}/api/admin/live/attempts/${attemptId}/warn`,
    { message: 'Eyes on your screen', reason: 'Looking around' }, { headers: adminHeaders });
  assert.strictEqual(warn.data.ok, true);
  const extend = await axios.post(`${BASE}/api/admin/live/attempts/${attemptId}/extend`,
    { minutes: 5, reason: 'Power cut' }, { headers: adminHeaders });
  assert.strictEqual(extend.data.ok, true);
  const force = await axios.post(`${BASE}/api/admin/live/attempts/${attemptId}/force-submit`,
    { reason: 'Repeated warnings' }, { headers: adminHeaders });
  assert.strictEqual(force.data.ok, true);
});

test('item analysis and answer-key regrade', async () => {
  const analysis = await axios.get(`${BASE}/api/results/exam/${examId}/item-analysis`, { headers: adminHeaders });
  assert.strictEqual(analysis.data.items.length, 1);
  assert.strictEqual(analysis.data.items[0].facility_percent, 0);
  // Student answered B; correct the key to B and regrade.
  const regrade = await axios.post(`${BASE}/api/results/exam/${examId}/regrade`,
    { questionId, correctOption: 'B', reason: 'Key was wrong' }, { headers: adminHeaders });
  assert.strictEqual(regrade.data.ok, true);
  assert.strictEqual(regrade.data.changed, 1);
  const afterAnalysis = await axios.get(`${BASE}/api/results/exam/${examId}/item-analysis`, { headers: adminHeaders });
  assert.strictEqual(afterAnalysis.data.items[0].facility_percent, 100);
});

test('audit log hash chain verifies and detects tampering', async () => {
  const verify = await axios.get(`${BASE}/api/admin/activity-log/verify`, { headers: adminHeaders });
  assert.strictEqual(verify.data.valid, true);
  assert.ok(verify.data.checked > 0);
  const Database = require('better-sqlite3');
  const db = new Database(path.join(DATA_DIR, 'cbt.db'));
  db.prepare("UPDATE activity_log SET details = 'tampered' WHERE entry_hash IS NOT NULL ORDER BY id ASC LIMIT 1").run();
  db.close();
  const verify2 = await axios.get(`${BASE}/api/admin/activity-log/verify`, { headers: adminHeaders });
  assert.strictEqual(verify2.data.valid, false);
});

test('admin 2FA enrolment and login step', async () => {
  const setup = await axios.post(`${BASE}/api/auth/admin/totp/setup`, {}, { headers: adminHeaders });
  const secret = setup.data.secret;
  assert.ok(secret);
  const enable = await axios.post(`${BASE}/api/auth/admin/totp/enable`,
    { code: totpCode(secret) }, { headers: adminHeaders });
  assert.strictEqual(enable.data.enabled, true);

  const step1 = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  assert.strictEqual(step1.data.requiresTotp, true);
  assert.strictEqual(step1.data.token, undefined);

  await assert.rejects(
    axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123', totpCode: '000000' }),
    (err) => err.response.status === 401
  );
  const step2 = await axios.post(`${BASE}/api/auth/admin/login`,
    { username: 'admin', password: 'admin123', totpCode: totpCode(secret) });
  assert.ok(step2.data.token);

  const disable = await axios.post(`${BASE}/api/auth/admin/totp/disable`,
    { password: 'admin123' }, { headers: { Authorization: `Bearer ${step2.data.token}` } });
  assert.strictEqual(disable.data.enabled, false);
});
