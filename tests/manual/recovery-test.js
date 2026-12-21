const axios = require('axios');
const fs = require('fs');
const BASE = 'http://127.0.0.1:3000';

async function main() {
  const data = JSON.parse(fs.readFileSync('load-test-data.json', 'utf8'));
  const student = data.students[0];
  const examId = data.examId;

  // Login
  let loginRes = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: student.admission_number,
    password: student.tempPassword,
  });
  let token = loginRes.data.token;

  // Change password if needed
  if (loginRes.data.password_reset) {
    await axios.post(`${BASE}/api/auth/student/change-password`, {
      newPassword: 'Test123!',
    }, { headers: { Authorization: `Bearer ${token}` } });
    loginRes = await axios.post(`${BASE}/api/auth/student/login`, {
      admissionNumber: student.admission_number,
      password: 'Test123!',
    });
    token = loginRes.data.token;
  }

  const headers = { Authorization: `Bearer ${token}` };

  // Start exam
  const startRes = await axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers });
  const attemptId = startRes.data.attemptId;
  const qid = startRes.data.questions[0].id;
  console.log('Started exam, attempt:', attemptId, 'question:', qid);

  // Save answer
  await axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/answer`, {
    questionId: qid,
    selectedOption: 'B',
    clientUpdatedAt: Date.now(),
  }, { headers });
  console.log('Answer saved: B');

  // Verify answer in DB
  const db = require('./backend/src/db/db');
  const ans = db.prepare('SELECT selected_option FROM attempt_answers WHERE attempt_id = ? AND question_id = ?').get(attemptId, qid);
  console.log('DB answer before restart:', ans.selected_option);

  // Save token and attempt info for post-restart verification
  fs.writeFileSync('recovery-test-state.json', JSON.stringify({ token, attemptId, qid, examId, admission: student.admission_number }));

  console.log('\n=== Server restart required ===');
  console.log('Stop the server, restart it, then run: node recovery-verify.js');
  console.log('State saved to recovery-test-state.json');
}

main().catch(err => {
  console.error('Error:', err.response ? err.response.data : err.message);
  process.exit(1);
});