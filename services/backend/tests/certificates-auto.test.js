const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// End Exam auto-generates certificates for submitted + passed attempts
// (practice excluded), idempotently; Results carries Assigned System.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-cert-auto-test-' + Date.now());
const PORT = 3127;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let admin; let classId; let subjectId; let questionId;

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
  subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: admin })).data.subjects[0].id;
  const q = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Cert Q', option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: admin });
  questionId = q.data.id;
  for (const n of [1, 2]) {
    await axios.post(`${BASE}/api/students`, {
      admission_number: `CERT00${n}`, surname: 'Cert', first_name: `Student${n}`, class_id: classId,
    }, { headers: admin });
    const deviceId = `cert-pc-${n}`;
    const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: `CERTLAB-${n}` });
    await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
    const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
    const dev = devices.find((d) => d.device_id === deviceId);
    await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`,
      { approved: true, is_active: true, lab_row: 1, lab_seat: n }, { headers: admin });
    await axios.post(`${BASE}/api/kiosk/heartbeat`, {}, { headers: { Authorization: `Bearer ${reg.data.device_token}` } });
  }
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

async function runExam(title, isPractice, answersByRoll) {
  const exam = await axios.post(`${BASE}/api/exams`, {
    title, subject_id: subjectId, class_id: classId, scheduled_date: '2026-12-31',
    scheduled_time: '09:00', duration_minutes: 30, num_questions: 1,
    question_ids: [questionId], is_practice: isPractice,
  }, { headers: admin });
  const examId = exam.data.id;
  const plan = await axios.post(`${BASE}/api/admin/seating/plans`, { exam_id: examId, mode: 'normal' }, { headers: admin });
  await axios.post(`${BASE}/api/admin/seating/plans/${plan.data.planId}/lock`, {}, { headers: admin });
  await axios.post(`${BASE}/api/exams/${examId}/publish-seating`, {}, { headers: admin });
  await axios.post(`${BASE}/api/exams/${examId}/start-kiosk`, {}, { headers: admin });
  await axios.post(`${BASE}/api/exams/${examId}/start-exam`, { confirmOverride: true }, { headers: admin });
  const live = (await axios.get(`${BASE}/api/admin/live/exams/${examId}`, { headers: admin })).data;
  const launch = (await axios.post(`${BASE}/api/admin/kiosks/start`, { examId, planId: live.planId }, { headers: admin })).data;
  for (const stu of live.students) {
    const token = launch.results.find((r) => r.studentId === stu.student_id).assignmentToken;
    const stuLogin = await axios.post(`${BASE}/api/auth/student/login`, { assignmentToken: token });
    const headers = { Authorization: `Bearer ${stuLogin.data.token}` };
    const start = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers });
    await axios.post(`${BASE}/api/exam-session/attempt/${start.data.attemptId}/answer`, {
      questionId: start.data.questions[0].id,
      selectedOption: answersByRoll[stu.admission_number],
      clientUpdatedAt: Date.now(),
    }, { headers });
    await axios.post(`${BASE}/api/exam-session/attempt/${start.data.attemptId}/submit`, {}, { headers });
  }
  return examId;
}

test('End Exam auto-generates certificate for passed only, idempotent, Results has system', async () => {
  const examId = await runExam('Cert Auto Exam', false, { CERT001: 'A', CERT002: 'B' });
  let certs = (await axios.get(`${BASE}/api/certificates`, { headers: admin, params: { examId } })).data.certificates;
  assert.strictEqual(certs.length, 0, 'no certificates before End Exam');

  const end = await axios.post(`${BASE}/api/exams/${examId}/end-exam`, {}, { headers: admin });
  assert.strictEqual(end.data.flow_state, 'ended');
  assert.strictEqual(end.data.certificates.generated, 1, 'one certificate auto-generated on End');

  certs = (await axios.get(`${BASE}/api/certificates`, { headers: admin, params: { examId } })).data.certificates;
  assert.strictEqual(certs.length, 1, 'only passed student gets a certificate');
  assert.strictEqual(certs[0].admission_number, 'CERT001');
  assert.ok(certs[0].qr_payload, 'certificate carries QR verify payload');
  const pdf = await axios.get(`${BASE}/api/certificates/${certs[0].id}/download`,
    { headers: admin, responseType: 'arraybuffer' });
  assert.strictEqual(Buffer.from(pdf.data).subarray(0, 4).toString(), '%PDF', 'certificate PDF downloads');

  const endAgain = await axios.post(`${BASE}/api/exams/${examId}/end-exam`, {}, { headers: admin });
  assert.strictEqual(endAgain.data.certificates.generated, 0, 'second End generates nothing new');
  assert.strictEqual(endAgain.data.certificates.skipped, 1, 'already-issued skipped');
  certs = (await axios.get(`${BASE}/api/certificates`, { headers: admin, params: { examId } })).data.certificates;
  assert.strictEqual(certs.filter((c) => c.status === 'issued').length, 1, 'no duplicate certificate');

  const results = (await axios.get(`${BASE}/api/results/exam/${examId}`, { headers: admin })).data.results;
  assert.strictEqual(results.length, 2);
  assert.ok(results.every((r) => /^PC-\d{3}$/.test(r.system_number || '')), 'Results rows carry Assigned System');
});

test('practice exam End generates no certificates', async () => {
  const examId = await runExam('Cert Practice Exam', true, { CERT001: 'A', CERT002: 'A' });
  const end = await axios.post(`${BASE}/api/exams/${examId}/end-exam`, {}, { headers: admin });
  assert.strictEqual(end.data.certificates.generated, 0, 'practice excluded from auto-certificates');
  const certs = (await axios.get(`${BASE}/api/certificates`, { headers: admin, params: { examId } })).data.certificates;
  assert.strictEqual(certs.length, 0);
});
