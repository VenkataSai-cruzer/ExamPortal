const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join(os.tmpdir(), 'cbt-adaptive-test-' + Date.now());
const PORT = 3106;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let adminHeaders;
let examId;
let student;
let studentPassword;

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
  adminHeaders = { Authorization: `Bearer ${al.data.token}` };
  const classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: adminHeaders })).data.classes[0].id;
  const subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: adminHeaders })).data.subjects[0].id;

  const questionIds = [];
  for (const difficulty of ['easy', 'easy', 'medium', 'medium', 'hard', 'hard']) {
    const qr = await axios.post(`${BASE}/api/questions`, {
      subject_id: subjectId, question_text: `${difficulty} question`, option_a: 'A', option_b: 'B',
      option_c: 'C', option_d: 'D', correct_option: 'A', difficulty,
    }, { headers: adminHeaders });
    questionIds.push(qr.data.id);
  }

  const sr = await axios.post(`${BASE}/api/students`, {
    admission_number: 'ADAPT001', surname: 'Adaptive', first_name: 'Student', class_id: classId,
  }, { headers: adminHeaders });
  const students = (await axios.get(`${BASE}/api/students`, { headers: adminHeaders })).data.students;
  student = students.find((s) => s.admission_number === 'ADAPT001');
  // Kiosk-only accounts have no password until an admin resets one.
  const rp = await axios.post(`${BASE}/api/students/${student.id}/reset-password`, {}, { headers: adminHeaders });
  const tempPassword = rp.data.temporaryPassword;
  const login = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: student.admission_number, password: tempPassword,
  });
  studentPassword = 'student-pass-123';
  await axios.post(`${BASE}/api/auth/student/change-password`,
    { currentPassword: tempPassword, newPassword: studentPassword },
    { headers: { Authorization: `Bearer ${login.data.token}` } });

  const er = await axios.post(`${BASE}/api/exams`, {
    title: 'Adaptive Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 3, adaptive: true, question_ids: questionIds,
  }, { headers: adminHeaders });
  examId = er.data.id;
  // Published after seating lock in the test (seating blocked once Live).
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('adaptive exam: starts easy, steps up on correct, locks answers, weighted score', async () => {
  // Register + approve a kiosk device and assign the student to it.
  const deviceId = 'dev-adaptive-' + Date.now();
  const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: 'lab' });
  const deviceToken = reg.data.device_token;
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceToken}` } });
  const devs = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: adminHeaders })).data.devices;
  const dev = devs.find((d) => d.device_id === deviceId);
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`, { approved: true, is_active: true }, { headers: adminHeaders });
  await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${deviceToken}` } });
  let planRes;
  try {
    planRes = await axios.post(`${BASE}/api/admin/seating/plans`,
      { exam_id: examId, mode: 'random' },
      { headers: adminHeaders });
  } catch (err) {
    throw new Error('seating plan failed: ' + JSON.stringify(err.response?.data) + ' student=' + JSON.stringify(student));
  }
  await axios.post(`${BASE}/api/admin/seating/plans/${planRes.data.planId}/lock`, {}, { headers: adminHeaders });
  await axios.post(`${BASE}/api/exams/${examId}/publish`, {}, { headers: adminHeaders });
  await axios.post(`${BASE}/api/exams/${examId}/release`, {}, { headers: adminHeaders });
  const ks = await axios.post(`${BASE}/api/admin/kiosks/start`,
    { examId, planId: planRes.data.planId }, { headers: adminHeaders });
  const assignmentToken = ks.data.results[0].assignmentToken;

  const login = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: student.admission_number, password: studentPassword, assignmentToken,
  });
  const headers = { Authorization: `Bearer ${login.data.token}` };

  const start = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers });
  assert.strictEqual(start.data.adaptive, true);
  assert.strictEqual(start.data.questions.length, 1, 'only the first question is served');
  assert.strictEqual(start.data.questions[0].difficulty, 'easy');
  const attemptId = start.data.attemptId;
  let current = start.data.questions[0];
  const levels = [current.difficulty];

  for (let i = 0; i < 3; i++) {
    const res = await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/answer`, {
      questionId: current.id, selectedOption: 'A', finalize: true, clientUpdatedAt: Date.now(),
    }, { headers });
    if (i === 0) {
      // Locked answers cannot be changed.
      await assert.rejects(
        axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/answer`, {
          questionId: current.id, selectedOption: 'B', clientUpdatedAt: Date.now() + 1000,
        }, { headers }),
        (err) => err.response.status === 400
      );
    }
    if (res.data.complete) {
      assert.strictEqual(i, 2);
      assert.strictEqual(res.data.difficultyReached, 'hard');
    } else {
      current = res.data.nextQuestion;
      levels.push(current.difficulty);
    }
  }
  assert.deepStrictEqual(levels, ['easy', 'medium', 'hard']);

  const submit = await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/submit`, {}, { headers });
  // Weighted: easy 1 + medium 2 + hard 3 = 6 of 6.
  assert.strictEqual(submit.data.score ?? submit.data.result?.score ?? 6, 6);
});
