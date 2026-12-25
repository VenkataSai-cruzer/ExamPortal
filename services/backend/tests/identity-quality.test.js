const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const jwt = require('jsonwebtoken');
const {
  questionSimilarity, analyzeQuestions, difficultyWarnings,
} = require('../src/utils/questionQuality');

// Automatic lobby presence (no student tap) + faculty absent
// marking, and non-blocking
// question duplicate/difficulty warnings.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-identity-test-' + Date.now());
const PORT = 3147;
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = 'identity-test-secret-at-least-32-chars-long';
let serverProc;
let admin;
let examId;
let subjectId;
let s1; let s2;
let stu1; let stu2;

function db() {
  const Database = require('better-sqlite3');
  return new Database(path.join(DATA_DIR, 'cbt.db'));
}
function studentHeaders(student, deviceId, sessionId) {
  const token = jwt.sign({
    id: student.id, role: 'student', admissionNumber: student.admission_number,
    deviceId, examId, deviceSessionId: sessionId,
  }, SECRET, { expiresIn: '1h' });
  const d = db();
  d.prepare('UPDATE students SET active_token = ? WHERE id = ?')
    .run(crypto.createHash('sha256').update(token).digest('hex'), student.id);
  d.close();
  return { Authorization: `Bearer ${token}` };
}

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin12345', JWT_SECRET: SECRET,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const al = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin12345' });
  admin = { Authorization: `Bearer ${al.data.token}` };

  const classId = (await axios.post(`${BASE}/api/meta/classes`, { name: 'Identity Class' }, { headers: admin })).data.id;
  subjectId = (await axios.post(`${BASE}/api/meta/subjects`, { name: 'Identity Subject' }, { headers: admin })).data.id;

  // Six easy questions, two of them near-duplicates.
  const texts = [
    'What is the time complexity of binary search on a sorted array?',
    'What is the time complexity of binary search in a sorted array',
    'Which data structure uses first in first out ordering?',
    'Which sorting algorithm repeatedly swaps adjacent elements?',
    'What does a stack push operation do to the top pointer?',
    'Which traversal visits the root before its children?',
  ];
  const questionIds = [];
  for (const text of texts) {
    const q = await axios.post(`${BASE}/api/questions`, {
      subject_id: subjectId, question_text: text,
      option_a: 'A1', option_b: 'B1', option_c: 'C1', option_d: 'D1',
      correct_option: 'A', difficulty: 'easy',
    }, { headers: admin });
    questionIds.push(q.data.id);
    if (text === texts[1]) {
      assert.ok(q.data.duplicate_warnings.length >= 1, 'near-duplicate warning on question create');
    }
  }

  for (const [adm, first] of [['IDN001', 'Present'], ['IDN002', 'Absent']]) {
    await axios.post(`${BASE}/api/students`, {
      admission_number: adm, surname: 'Identity', first_name: first, class_id: classId,
    }, { headers: admin });
  }
  const students = (await axios.get(`${BASE}/api/students`, { headers: admin })).data.students;
  s1 = students.find((s) => s.admission_number === 'IDN001');
  s2 = students.find((s) => s.admission_number === 'IDN002');

  const er = await axios.post(`${BASE}/api/exams`, {
    title: 'Identity Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 6, question_ids: questionIds,
  }, { headers: admin });
  examId = er.data.id;
  assert.ok(er.data.quality_warnings.some((w) => /near-duplicate/i.test(w)), 'exam create warns on duplicates');
  assert.ok(er.data.quality_warnings.some((w) => /no hard/i.test(w)), 'exam create warns on no hard questions');
  assert.ok(er.data.quality_warnings.some((w) => /skewed/i.test(w)), 'exam create warns on skewed difficulty');

  // Seat both students; s2's PC is offline (absent PC must not flag).
  const d = db();
  d.prepare(`UPDATE exams SET is_published = 1, flow_state = 'kiosk_lobby', is_released = 0 WHERE id = ?`).run(examId);
  const planId = d.prepare(
    `INSERT INTO seating_plans (exam_id, mode, status) VALUES (?, 'normal', 'locked')`
  ).run(examId).lastInsertRowid;
  const sessions = {};
  for (const [student, deviceId, system, heartbeat] of [
    [s1, 'dev-idn-1', 'PC-01', "datetime('now')"],
    [s2, 'dev-idn-2', 'PC-02', "datetime('now','-1 hour')"],
  ]) {
    d.prepare(
      `INSERT INTO kiosk_devices (device_id, hostname, system_number, lab_row, lab_seat, approved, is_active, last_heartbeat)
       VALUES (?, ?, ?, 1, ?, 1, 1, ${heartbeat})`
    ).run(deviceId, system, system, system === 'PC-01' ? 1 : 2);
    d.prepare('INSERT INTO seating_assignments (plan_id, student_id, device_id) VALUES (?, ?, ?)')
      .run(planId, student.id, deviceId);
    sessions[student.id] = d.prepare(
      `INSERT INTO device_sessions (device_id, exam_id, student_id, assignment_token, status, expires_at)
       VALUES (?, ?, ?, ?, 'active', datetime('now','+2 hours'))`
    ).run(deviceId, examId, student.id, 'hash-' + deviceId).lastInsertRowid;
  }
  d.close();
  stu1 = studentHeaders(s1, 'dev-idn-1', sessions[s1.id]);
  stu2 = studentHeaders(s2, 'dev-idn-2', sessions[s2.id]);
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('quality util: similarity, duplicates, difficulty balance', () => {
  assert.strictEqual(questionSimilarity('Q1. What is TCP?', 'what is tcp'), 1);
  assert.ok(questionSimilarity(
    'What is the time complexity of binary search on a sorted array?',
    'What is the time complexity of binary search in a sorted array',
  ) >= 0.8);
  assert.strictEqual(questionSimilarity('What is TCP?', 'What is UDP?'), 0);
  const balanced = analyzeQuestions([
    { id: 1, question_text: 'Alpha question about linked lists and nodes', difficulty: 'easy' },
    { id: 2, question_text: 'Beta question about graph traversal order', difficulty: 'medium' },
    { id: 3, question_text: 'Gamma question about dynamic programming states', difficulty: 'hard' },
    { id: 4, question_text: 'Delta question about hash table collisions', difficulty: 'easy' },
    { id: 5, question_text: 'Epsilon question about tree rotations balance', difficulty: 'medium' },
    { id: 6, question_text: 'Zeta question about amortised analysis bounds', difficulty: 'hard' },
  ]);
  assert.strictEqual(balanced.duplicate_count, 0);
  assert.deepStrictEqual(balanced.warnings, []);
  const adaptive = difficultyWarnings(
    Array.from({ length: 6 }, (_, i) => ({ id: i, question_text: `q${i}`, difficulty: 'easy' })),
    { adaptive: true },
  );
  assert.ok(adaptive.warnings.some((w) => /no medium/i.test(w)));
  assert.ok(adaptive.warnings.some((w) => /no hard/i.test(w)));
});

test('quality-check API reports duplicates and difficulty, non-blocking', async () => {
  const res = await axios.post(`${BASE}/api/questions/quality-check`,
    { subject_id: subjectId }, { headers: admin });
  assert.strictEqual(res.data.total, 6);
  assert.ok(res.data.duplicate_count >= 1);
  assert.strictEqual(res.data.difficulty_counts.easy, 6);
  assert.ok(res.data.warnings.length >= 2);
  await assert.rejects(
    axios.post(`${BASE}/api/questions/quality-check`, {}, { headers: admin }),
    (err) => err.response.status === 400,
  );
});

test('lobby load confirms presence automatically; live monitor shows it', async () => {
  // No tap: the assigned PC loading the lobby is the presence proof.
  const before1 = await axios.get(`${BASE}/api/exam-session/available`, { headers: stu1 });
  const examRow = before1.data.exams.find((e) => e.id === examId);
  assert.strictEqual(examRow.identity_status, 'confirmed');
  assert.strictEqual(examRow.system_number, 'PC-01');
  assert.ok(examRow.identity_confirmed_at);

  const again = await axios.get(`${BASE}/api/exam-session/available`, { headers: stu1 });
  assert.strictEqual(
    again.data.exams.find((e) => e.id === examId).identity_confirmed_at,
    examRow.identity_confirmed_at, 'auto-presence is idempotent');
  // Legacy endpoint kept for older kiosk builds, also idempotent.
  const res = await axios.post(`${BASE}/api/exam-session/${examId}/confirm-presence`, {}, { headers: stu1 });
  assert.strictEqual(res.data.identity_status, 'confirmed');
  assert.strictEqual(res.data.system_number, 'PC-01');
  assert.strictEqual(res.data.admission_number, 'IDN001');

  const live = await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: admin });
  assert.strictEqual(live.data.summary.confirmed, 1);
  assert.strictEqual(live.data.summary.not_confirmed, 1);
  assert.strictEqual(live.data.summary.absent, 0);
  assert.strictEqual(live.data.summary.expected_present, 2);
  const row = live.data.students.find((s) => s.student_id === s1.id);
  assert.strictEqual(row.identity_status, 'confirmed');
});

test('confirm without assigned-PC binding is rejected', async () => {
  const token = jwt.sign(
    { id: s2.id, role: 'student', admissionNumber: s2.admission_number }, SECRET, { expiresIn: '1h' },
  );
  const d = db();
  d.prepare('UPDATE students SET active_token = ? WHERE id = ?')
    .run(crypto.createHash('sha256').update(token).digest('hex'), s2.id);
  const sessionId = d.prepare('SELECT id FROM device_sessions WHERE student_id = ?').get(s2.id).id;
  d.close();
  await assert.rejects(
    axios.post(`${BASE}/api/exam-session/${examId}/confirm-presence`, {},
      { headers: { Authorization: `Bearer ${token}` } }),
    (err) => err.response.status === 403,
  );
  stu2 = studentHeaders(s2, 'dev-idn-2', sessionId);
});

test('faculty marks absent: excluded from live, preflight and CCTV counts; undo restores', async () => {
  const marked = await axios.post(
    `${BASE}/api/admin/live/exams/${examId}/students/${s2.id}/absent`,
    { absent: true }, { headers: admin },
  );
  assert.strictEqual(marked.data.absent, true);

  const live = await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: admin });
  assert.strictEqual(live.data.summary.absent, 1);
  assert.strictEqual(live.data.summary.expected_present, 1);
  assert.strictEqual(live.data.summary.not_confirmed, 0);
  assert.strictEqual(live.data.summary.waiting, 1, 'absent not counted as waiting');
  const row = live.data.students.find((s) => s.student_id === s2.id);
  assert.strictEqual(row.presence_status, 'absent');
  assert.strictEqual(row.system_flagged, false, 'absent offline PC is not flagged');

  const pre = await axios.get(`${BASE}/api/exams/${examId}/preflight`, { headers: admin });
  assert.strictEqual(pre.data.absent, 1);
  assert.strictEqual(pre.data.expectedPresent, 1);
  assert.ok(pre.data.quality_warnings.length >= 1);
  assert.ok(!pre.data.warnings.some((w) => /quality|duplicate/i.test(w)), 'quality never blocks readiness');

  const cctv = await axios.get(`${BASE}/api/cctv/events?limit=1`, { headers: admin });
  assert.strictEqual(cctv.data.expectedPeople, 1, 'CCTV expected people excludes absentee');

  const undone = await axios.post(
    `${BASE}/api/admin/live/exams/${examId}/students/${s2.id}/absent`,
    { absent: false }, { headers: admin },
  );
  assert.strictEqual(undone.data.identity_status, 'not_confirmed');
  const live2 = await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: admin });
  assert.strictEqual(live2.data.summary.expected_present, 2);
  assert.strictEqual(live2.data.summary.not_confirmed, 1);
});

test('absent mark is never auto-overridden; undo lets lobby re-confirm', async () => {
  await axios.post(`${BASE}/api/admin/live/exams/${examId}/students/${s2.id}/absent`,
    { absent: true }, { headers: admin });
  // Lobby load and the legacy endpoint both leave the mark alone.
  const lobby = await axios.get(`${BASE}/api/exam-session/available`, { headers: stu2 });
  assert.strictEqual(lobby.data.exams.find((e) => e.id === examId).identity_status, 'absent');
  await assert.rejects(
    axios.post(`${BASE}/api/exam-session/${examId}/confirm-presence`, {}, { headers: stu2 }),
    (err) => err.response.status === 403 && err.response.data.code === 'MARKED_ABSENT',
  );
  // Teacher undoes the mark; next lobby load confirms automatically.
  const undone = await axios.post(`${BASE}/api/admin/live/exams/${examId}/students/${s2.id}/absent`,
    { absent: false }, { headers: admin });
  assert.strictEqual(undone.data.identity_status, 'not_confirmed');
  const lobby2 = await axios.get(`${BASE}/api/exam-session/available`, { headers: stu2 });
  assert.strictEqual(lobby2.data.exams.find((e) => e.id === examId).identity_status, 'confirmed');
  // Mark absent again and undo: prior lobby presence is restored.
  await axios.post(`${BASE}/api/admin/live/exams/${examId}/students/${s2.id}/absent`,
    { absent: true }, { headers: admin });
  const undone2 = await axios.post(`${BASE}/api/admin/live/exams/${examId}/students/${s2.id}/absent`,
    { absent: false }, { headers: admin });
  assert.strictEqual(undone2.data.identity_status, 'confirmed', 'undo restores prior presence');
});

test('marked-absent student cannot start until teacher undoes; writing student cannot be marked absent', async () => {
  await axios.post(`${BASE}/api/admin/live/exams/${examId}/students/${s1.id}/absent`,
    { absent: true }, { headers: admin });
  const d = db();
  d.prepare(`UPDATE exams SET flow_state = 'live', is_released = 1 WHERE id = ?`).run(examId);
  d.close();
  await assert.rejects(
    axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: stu1 }),
    (err) => err.response.status === 403 && err.response.data.code === 'MARKED_ABSENT',
  );
  await axios.post(`${BASE}/api/admin/live/exams/${examId}/students/${s1.id}/absent`,
    { absent: false }, { headers: admin });
  const start = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: stu1 });
  assert.ok(start.data.attemptId);
  await assert.rejects(
    axios.post(`${BASE}/api/admin/live/exams/${examId}/students/${s1.id}/absent`,
      { absent: true }, { headers: admin }),
    (err) => err.response.status === 409,
  );
  const live = await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: admin });
  assert.strictEqual(live.data.summary.confirmed, 2);
  assert.ok(live.data.events.some((e) => e.type === 'identity_confirmed'));
  assert.ok(live.data.events.some((e) => e.type === 'marked_absent'));
});
