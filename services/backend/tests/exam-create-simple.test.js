const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Simple exam creation: class chosen directly, subject typed by name
// (created on save), Same vs Random questions per student.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-exam-create-simple-' + Date.now());
const PORT = 3129;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let admin; let classId; let subjectId; let pool = [];

async function runExam(examId) {
  const plan = await axios.post(`${BASE}/api/admin/seating/plans`, { exam_id: examId, mode: 'normal' }, { headers: admin });
  await axios.post(`${BASE}/api/admin/seating/plans/${plan.data.planId}/lock`, {}, { headers: admin });
  await axios.post(`${BASE}/api/exams/${examId}/publish-seating`, {}, { headers: admin });
  await axios.post(`${BASE}/api/exams/${examId}/start-kiosk`, {}, { headers: admin });
  await axios.post(`${BASE}/api/exams/${examId}/start-exam`, { confirmOverride: true }, { headers: admin });
  const launch = (await axios.post(`${BASE}/api/admin/kiosks/start`, { examId, planId: plan.data.planId }, { headers: admin })).data;
  const sets = [];
  for (const r of launch.results) {
    const login = await axios.post(`${BASE}/api/auth/student/login`, { assignmentToken: r.assignmentToken });
    const stu = { Authorization: `Bearer ${login.data.token}` };
    const start = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: stu });
    sets.push(start.data.questions.map((q) => q.id));
    for (const q of start.data.questions) {
      await axios.post(`${BASE}/api/exam-session/attempt/${start.data.attemptId}/answer`,
        { questionId: q.id, selectedOption: 'A', clientUpdatedAt: Date.now() }, { headers: stu });
    }
    await axios.post(`${BASE}/api/exam-session/attempt/${start.data.attemptId}/submit`, {}, { headers: stu });
  }
  await axios.post(`${BASE}/api/exams/${examId}/end-exam`, {}, { headers: admin });
  return sets;
}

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
  classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: admin })).data.classes[0].id;
  for (const n of [1, 2, 3]) {
    await axios.post(`${BASE}/api/students`, {
      admission_number: `SIM00${n}`, surname: 'Simple', first_name: `Student${n}`, class_id: classId,
    }, { headers: admin });
    const deviceId = `sim-pc-${n}`;
    const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: `SIM-${n}` });
    await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
    const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
    const dev = devices.find((d) => d.device_id === deviceId);
    await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`, { approved: true, is_active: true }, { headers: admin });
    await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
  }
});
after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('subject typed by name is created on save and reused case-insensitively', async () => {
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Typed Subject Exam', subject_name: 'Compiler Design', class_id: classId,
    duration_minutes: 30, num_questions: 1,
  }, { headers: admin });
  subjectId = exam.data.subject_id;
  assert.ok(subjectId, 'new subject created');
  const again = await axios.post(`${BASE}/api/exams`, {
    title: 'Typed Subject Exam 2', subject_name: 'compiler design', class_id: classId,
    duration_minutes: 30, num_questions: 1,
  }, { headers: admin });
  assert.strictEqual(again.data.subject_id, subjectId, 'existing subject reused');
  for (let i = 1; i <= 6; i++) {
    const q = await axios.post(`${BASE}/api/questions`, {
      subject_id: subjectId, question_text: `CD Q${i}`, option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A',
    }, { headers: admin });
    pool.push(q.data.id);
  }
});

test('random delivery validation: adaptive combo and unequal marks rejected', async () => {
  const adaptive = await axios.post(`${BASE}/api/exams`, {
    title: 'Bad Combo', subject_id: subjectId, class_id: classId, duration_minutes: 30,
    num_questions: 3, question_ids: pool, question_delivery: 'random', adaptive: true,
  }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(adaptive.status, 400);
  assert.match(adaptive.data.error, /Adaptive/);
  const unequal = await axios.post(`${BASE}/api/exams`, {
    title: 'Unequal Marks', subject_id: subjectId, class_id: classId, duration_minutes: 30,
    num_questions: 3, question_ids: pool, question_delivery: 'random',
    question_marks: { [pool[0]]: 2 },
  }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(unequal.status, 400);
  assert.match(unequal.data.error, /equal marks/);
  const tooMany = await axios.post(`${BASE}/api/exams`, {
    title: 'Too Many', subject_id: subjectId, class_id: classId, duration_minutes: 30,
    num_questions: 7, question_ids: pool, question_delivery: 'random',
  }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(tooMany.status, 400);
});

test('random per student: unique subset of pool, consistent totals, results work', async () => {
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Random Exam', subject_id: subjectId, class_id: classId, duration_minutes: 30,
    num_questions: 3, question_ids: pool, question_delivery: 'random',
  }, { headers: admin });
  const sets = await runExam(exam.data.id);
  assert.strictEqual(sets.length, 3);
  for (const set of sets) {
    assert.strictEqual(set.length, 3, 'per-student count');
    assert.strictEqual(new Set(set).size, 3, 'no repeats');
    assert.ok(set.every((id) => pool.includes(id)), 'subset of pool');
  }
  const results = (await axios.get(`${BASE}/api/results/exam/${exam.data.id}`, { headers: admin })).data;
  const rows = results.results || results.attempts || [];
  assert.strictEqual(rows.length, 3);
  assert.ok(rows.every((r) => Number(r.total_questions) === 3 && Number(r.score) === 3), 'consistent totals');
  const analysis = (await axios.get(`${BASE}/api/results/exam/${exam.data.id}/item-analysis`, { headers: admin })).data;
  assert.ok(analysis.items.length >= 3, 'item analysis over pool questions served');
});

test('same delivery: identical set for every student', async () => {
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Same Exam', subject_id: subjectId, class_id: classId, duration_minutes: 30,
    num_questions: 3, question_ids: pool, question_delivery: 'same',
  }, { headers: admin });
  const sets = await runExam(exam.data.id);
  const sorted = sets.map((s) => [...s].sort((a, b) => a - b).join(','));
  assert.ok(sorted.every((s) => s === sorted[0]), 'identical question set for all');
  assert.deepStrictEqual(sets[0].slice().sort((a, b) => a - b), pool.slice(0, 3).sort((a, b) => a - b));
});
