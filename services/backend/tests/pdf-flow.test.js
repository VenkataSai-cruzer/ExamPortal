const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// PDF-spec flow (adopted 2026-12-23): Laboratory layout -> Normal/Toast
// seating -> Publish Seating -> Start Kiosk (lobby) -> Start Exam -> End.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-pdf-flow-test-' + Date.now());
const PORT = 3123;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let admin; let examId; let studentIds = []; let deviceIds = [];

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
  const classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: admin })).data.classes[0].id;
  const subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: admin })).data.subjects[0].id;
  const q = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Q', option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: admin });
  for (const n of [3, 1, 2]) {
    const st = await axios.post(`${BASE}/api/students`, {
      admission_number: `ROLL00${n}`, surname: 'Pdf', first_name: `Student${n}`, class_id: classId,
    }, { headers: admin });
    studentIds.push(st.data.id);
  }
  // Register PCs out of physical order; layout decides Normal seating.
  const layout = { 1: [1, 2], 2: [1, 1], 3: [2, 1], 4: [3, 1], 5: [3, 2] };
  for (const n of [1, 2, 3, 4, 5]) {
    const deviceId = `pdf-pc-${n}`; deviceIds.push(deviceId);
    const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: `LAB-${n}` });
    await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
    const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
    const dev = devices.find((d) => d.device_id === deviceId);
    const patched = await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`,
      { approved: true, is_active: true, lab_row: layout[n][0], lab_seat: layout[n][1] }, { headers: admin });
    assert.match(patched.data.device.system_number, /^PC-\d{3}$/, 'approval assigns permanent system number');
    await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
  }
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'PDF Flow Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 1, question_ids: [q.data.id],
  }, { headers: admin });
  examId = exam.data.id;
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('Normal seating: roll order follows physical PC order', async () => {
  const manual = await axios.post(`${BASE}/api/admin/seating/plans`, {
    exam_id: examId, mode: 'normal', assignments: [{ studentId: studentIds[0], deviceId: 'pdf-pc-5' }],
  }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(manual.status, 400, 'manual per-student system selection removed');
  const res = await axios.post(`${BASE}/api/admin/seating/plans`, {
    exam_id: examId, mode: 'normal',
  }, { headers: admin });
  const detail = await axios.get(`${BASE}/api/admin/seating/plans/${res.data.planId}`, { headers: admin });
  const byRoll = Object.fromEntries(detail.data.assignments.map((a) => [a.admission_number, a.device_id]));
  // Physical order: pdf-pc-2 (R1S1), pdf-pc-1 (R1S2), pdf-pc-3 (R2S1)
  assert.strictEqual(byRoll.ROLL001, 'pdf-pc-2');
  assert.strictEqual(byRoll.ROLL002, 'pdf-pc-1');
  assert.strictEqual(byRoll.ROLL003, 'pdf-pc-3');
  assert.ok(detail.data.assignments.every((a) => a.system_number), 'assignments carry system numbers');
  await axios.post(`${BASE}/api/admin/seating/plans/${res.data.planId}/lock`, {}, { headers: admin });
});

test('Toast seating + faculty PDF', async () => {
  const res = await axios.post(`${BASE}/api/admin/seating/plans`, {
    exam_id: examId, mode: 'toast',
  }, { headers: admin });
  assert.strictEqual(res.data.mode_label, 'Toast (random)');
  const detail = await axios.get(`${BASE}/api/admin/seating/plans/${res.data.planId}`, { headers: admin });
  assert.strictEqual(new Set(detail.data.assignments.map((a) => a.device_id)).size, 3, 'unique systems');
  const pdf = await axios.get(`${BASE}/api/admin/seating/plans/${res.data.planId}/pdf`,
    { headers: admin, responseType: 'arraybuffer' });
  assert.strictEqual(Buffer.from(pdf.data).subarray(0, 4).toString(), '%PDF');
});

test('lifecycle: publish seating -> start kiosk lobby -> start exam -> end', async () => {
  const early = await axios.post(`${BASE}/api/exams/${examId}/start-exam`, {}, { headers: admin, validateStatus: () => true });
  assert.strictEqual(early.status, 409, 'cannot start exam before kiosk lobby');
  const pub = await axios.post(`${BASE}/api/exams/${examId}/publish-seating`, {}, { headers: admin });
  assert.strictEqual(pub.data.flow_state, 'seating_published');
  // Back action: Unpublish Seating -> Draft -> Publish again.
  const unpub = await axios.post(`${BASE}/api/exams/${examId}/unpublish-seating`, {}, { headers: admin });
  assert.strictEqual(unpub.data.flow_state, 'draft');
  const repub = await axios.post(`${BASE}/api/exams/${examId}/publish-seating`, {}, { headers: admin });
  assert.strictEqual(repub.data.flow_state, 'seating_published');
  const lobby = await axios.post(`${BASE}/api/exams/${examId}/start-kiosk`, {}, { headers: admin });
  assert.strictEqual(lobby.data.flow_state, 'kiosk_lobby');
  assert.strictEqual(lobby.data.kioskLaunch.launched, 3, 'kiosk opened on all systems');
  let exam = (await axios.get(`${BASE}/api/exams/${examId}`, { headers: admin })).data.exam;
  assert.strictEqual(exam.is_released, false, 'lobby does not release questions');
  // Stop Kiosk: lobby -> seating_published, sessions cleared, restart works.
  const stop = await axios.post(`${BASE}/api/exams/${examId}/stop-kiosk`, {}, { headers: admin });
  assert.strictEqual(stop.data.flow_state, 'seating_published');
  assert.strictEqual(stop.data.stopped, 3, 'stop sent to all systems');
  const badUnpub = await axios.post(`${BASE}/api/exams/${examId}/unpublish-seating`, {}, { headers: admin });
  assert.strictEqual(badUnpub.data.flow_state, 'draft', 'unpublish allowed after stop');
  await axios.post(`${BASE}/api/exams/${examId}/publish-seating`, {}, { headers: admin });
  const lobby2 = await axios.post(`${BASE}/api/exams/${examId}/start-kiosk`, {}, { headers: admin });
  assert.strictEqual(lobby2.data.flow_state, 'kiosk_lobby', 'kiosk restarts after stop');
  // Lobby fallback: stuck system -> spare, student sees lobby on new PC.
  let live = (await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: admin })).data;
  assert.strictEqual(live.summary.waiting, 3, 'lobby students visible before attempts');
  assert.strictEqual(live.summary.spare_systems, 2, 'extra approved online PCs are spares');
  const roll002 = live.students.find((x) => x.admission_number === 'ROLL002');
  const lobbyMove = await axios.post(`${BASE}/api/admin/live/exams/${examId}/reassign-system`, {
    student_id: roll002.student_id, new_device_id: 'pdf-pc-4', reason: 'system stuck in lobby',
  }, { headers: admin });
  assert.strictEqual(lobbyMove.data.newDeviceId, 'pdf-pc-4');
  live = (await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: admin })).data;
  assert.strictEqual(live.students.find((x) => x.admission_number === 'ROLL002').device_id, 'pdf-pc-4');
  assert.strictEqual(live.summary.spare_systems, 1);
  // One shared lab = one exam in lobby/live at a time.
  const exam2 = await axios.post(`${BASE}/api/exams`, {
    title: 'Second Exam', subject_id: (await axios.get(`${BASE}/api/meta/subjects`, { headers: admin })).data.subjects[0].id,
    class_id: (await axios.get(`${BASE}/api/meta/classes`, { headers: admin })).data.classes[0].id,
    scheduled_date: '2026-12-31', scheduled_time: '11:00', duration_minutes: 30, num_questions: 1,
  }, { headers: admin });
  // Reuse the same question pool via a fresh question for exam2.
  const q2 = await axios.post(`${BASE}/api/questions`, {
    subject_id: (await axios.get(`${BASE}/api/meta/subjects`, { headers: admin })).data.subjects[0].id,
    question_text: 'Q2', option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: admin });
  await axios.put(`${BASE}/api/exams/${exam2.data.id}`, { question_ids: [q2.data.id] }, { headers: admin }).catch(() => {});
  const pub2 = await axios.post(`${BASE}/api/exams/${exam2.data.id}/publish-seating`, {}, { headers: admin, validateStatus: () => true });
  if (pub2.status === 200) {
    const busy = await axios.post(`${BASE}/api/exams/${exam2.data.id}/start-kiosk`, {}, { headers: admin, validateStatus: () => true });
    assert.strictEqual(busy.status, 409, 'second exam cannot open kiosks while lab is in lobby');
    assert.match(busy.data.error, /Lab is busy/);
  }
  const start = await axios.post(`${BASE}/api/exams/${examId}/start-exam`, {}, { headers: admin });
  assert.strictEqual(start.data.flow_state, 'live');
  const liveStop = await axios.post(`${BASE}/api/exams/${examId}/stop-kiosk`, {}, { headers: admin, validateStatus: () => true });
  assert.strictEqual(liveStop.status, 409, 'live exam cannot merely stop kiosk; must End');
  // Live fallback preserves attempt, answers and expiry.
  live = (await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: admin })).data;
  const planId = live.planId;
  let launch = (await axios.post(`${BASE}/api/admin/kiosks/start`, { examId, planId }, { headers: admin })).data;
  const roll001Id = live.students.find((x) => x.admission_number === 'ROLL001').student_id;
  const oldToken = launch.results.find((r) => r.studentId === roll001Id).assignmentToken;
  const stuLogin = await axios.post(`${BASE}/api/auth/student/login`, { assignmentToken: oldToken });
  const stu = { Authorization: `Bearer ${stuLogin.data.token}` };
  const attemptStart = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers: stu });
  const attemptId = attemptStart.data.attemptId;
  const expiresAt = attemptStart.data.expiresAt;
  await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/answer`, {
    questionId: attemptStart.data.questions[0].id, selectedOption: 'A', clientUpdatedAt: Date.now(),
  }, { headers: stu });
  const liveMove = await axios.post(`${BASE}/api/admin/live/exams/${examId}/reassign-system`, {
    student_id: roll001Id, new_device_id: 'pdf-pc-5', reason: 'system stuck during exam',
  }, { headers: admin });
  assert.strictEqual(liveMove.data.attemptId, attemptId);
  assert.strictEqual(liveMove.data.expiresAt, expiresAt, 'expiry preserved');
  const oldLogin = await axios.post(`${BASE}/api/auth/student/login`, { assignmentToken: oldToken }, { validateStatus: () => true });
  assert.strictEqual(oldLogin.status, 403, 'old system assignment cancelled');
  launch = (await axios.post(`${BASE}/api/admin/kiosks/start`, { examId, planId }, { headers: admin })).data;
  const newToken = launch.results.find((r) => r.studentId === roll001Id).assignmentToken;
  const newLogin = await axios.post(`${BASE}/api/auth/student/login`, { assignmentToken: newToken });
  const resumed = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {},
    { headers: { Authorization: `Bearer ${newLogin.data.token}` } });
  assert.strictEqual(resumed.data.attemptId, attemptId, 'same attempt resumes on spare');
  assert.strictEqual(resumed.data.expiresAt, expiresAt);
  assert.strictEqual(resumed.data.questions[0].selected_option, 'A', 'answer preserved');
  const roll003Id = live.students.find((x) => x.admission_number === 'ROLL003').student_id;
  const noSpare = await axios.post(`${BASE}/api/admin/live/exams/${examId}/reassign-system`, {
    student_id: roll003Id, reason: 'another stuck system',
  }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(noSpare.status, 409);
  assert.match(noSpare.data.error, /No spare approved online system/);
  const end = await axios.post(`${BASE}/api/exams/${examId}/end-exam`, {}, { headers: admin });
  assert.strictEqual(end.data.flow_state, 'ended');
  exam = (await axios.get(`${BASE}/api/exams/${examId}`, { headers: admin })).data.exam;
  assert.strictEqual(exam.flow_state, 'ended');
  const xlsx = await axios.get(`${BASE}/api/results/exam/${examId}/export/excel`,
    { headers: admin, responseType: 'arraybuffer' });
  assert.strictEqual(Buffer.from(xlsx.data).subarray(0, 2).toString(), 'PK', 'real xlsx');
  const pdf = await axios.get(`${BASE}/api/results/exam/${examId}/export/pdf`,
    { headers: admin, responseType: 'arraybuffer' });
  assert.strictEqual(Buffer.from(pdf.data).subarray(0, 4).toString(), '%PDF');
});
