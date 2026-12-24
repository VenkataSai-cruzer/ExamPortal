const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Certificate default eligibility counts + Generate guards, and
// Hybrid Sync step numbering (1 Receive -> 2 Check -> 3 Conduct).
const DATA_DIR = path.join(os.tmpdir(), 'cbt-cert-hybrid-' + Date.now());
const PORT = 3161;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let H; let classId; let subjectId; let studentId;
let emptyExamId; let eligibleExamId; let practiceExamId;

async function makeExam(title, extra = {}) {
  const q = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: `${title} question?`,
    option_a: '1', option_b: '2', option_c: '3', option_d: '4', correct_option: 'A',
  }, { headers: H });
  const exam = await axios.post(`${BASE}/api/exams`, {
    title, subject_id: subjectId, class_id: classId,
    duration_minutes: 30, num_questions: 1, question_ids: [q.data.id], ...extra,
  }, { headers: H });
  return exam.data.id;
}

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
  await axios.post(`${BASE}/api/students`, { admission_number: 'CH001', surname: 'Cert', first_name: 'Test', class_id: classId }, { headers: H });
  studentId = (await axios.get(`${BASE}/api/students`, { headers: H })).data.students
    .find((s) => s.admission_number === 'CH001').id;

  eligibleExamId = await makeExam('Eligible Exam');
  emptyExamId = await makeExam('Empty Ended Exam');
  practiceExamId = await makeExam('Practice Exam', { is_practice: true });

  const Database = require('better-sqlite3');
  const db = new Database(path.join(DATA_DIR, 'cbt.db'));
  // Empty exam ended most recently; eligible exam ended earlier.
  db.prepare("UPDATE exams SET flow_state='ended', released_at='2026-12-20 10:00:00' WHERE id=?").run(eligibleExamId);
  db.prepare("UPDATE exams SET flow_state='ended', released_at='2026-12-24 10:00:00' WHERE id=?").run(emptyExamId);
  db.prepare("UPDATE exams SET flow_state='ended', released_at='2026-12-24 11:00:00' WHERE id=?").run(practiceExamId);
  db.prepare(`INSERT INTO exam_attempts
    (exam_id, student_id, question_order, expires_at, submitted_at, status, score, total_questions, percentage, passed)
    VALUES (?, ?, '[]', datetime('now'), datetime('now'), 'submitted', 1, 1, 100, 1)`)
    .run(eligibleExamId, studentId);
  db.close();
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('exam list carries certificate eligible/missing counts for the default', async () => {
  const exams = (await axios.get(`${BASE}/api/exams`, { headers: H })).data.exams;
  const eligible = exams.find((e) => e.id === eligibleExamId);
  const empty = exams.find((e) => e.id === emptyExamId);
  assert.strictEqual(eligible.certificate_eligible_count, 1);
  assert.strictEqual(eligible.certificate_missing_count, 1);
  assert.strictEqual(empty.certificate_eligible_count, 0);
  assert.strictEqual(empty.submitted_attempt_count, 0);
});

test('generate is refused with a clear reason when nobody is eligible', async () => {
  await assert.rejects(
    axios.post(`${BASE}/api/certificates/generate`, { examId: emptyExamId }, { headers: H }),
    (err) => err.response.status === 409 && /No submitted attempts/.test(err.response.data.error),
  );
  await assert.rejects(
    axios.post(`${BASE}/api/certificates/generate`, { examId: practiceExamId }, { headers: H }),
    (err) => err.response.status === 409 && /Practice exams/.test(err.response.data.error),
  );
});

test('generate works once for eligible, then refuses as already issued', async () => {
  const res = await axios.post(`${BASE}/api/certificates/generate`, { examId: eligibleExamId }, { headers: H });
  assert.strictEqual(res.data.generated.length, 1);
  const exams = (await axios.get(`${BASE}/api/exams`, { headers: H })).data.exams;
  assert.strictEqual(exams.find((e) => e.id === eligibleExamId).certificate_missing_count, 0);
  await assert.rejects(
    axios.post(`${BASE}/api/certificates/generate`, { examId: eligibleExamId }, { headers: H }),
    (err) => err.response.status === 409 && /already have certificates/.test(err.response.data.error),
  );
});

test('certificates default prefers eligible; hybrid steps always numbered 1-2-3', () => {
  const selection = fs.readFileSync(path.join(__dirname, '../../../apps/teacher/src/utils/examSelection.ts'), 'utf8');
  assert.match(selection, /certificate_eligible_count \?\? 0\) > 0/);
  const certs = fs.readFileSync(path.join(__dirname, '../../../apps/teacher/src/pages/admin/Certificates.tsx'), 'utf8');
  assert.match(certs, /cert-generate-reason/);
  assert.match(certs, /No submitted attempts yet/);
  const sync = fs.readFileSync(path.join(__dirname, '../../../apps/teacher/src/pages/admin/Sync.tsx'), 'utf8');
  // Step 2 card renders even with no preview, so numbering never jumps 1 -> 3.
  assert.match(sync, /!\(preview && ready\)/);
  assert.match(sync, /1\. Receive exam/);
  assert.match(sync, /2\. Check preview/);
  assert.match(sync, /3\. Conduct exam/);
  assert.match(sync, /3\.\{i \+ 1\}/);
});
