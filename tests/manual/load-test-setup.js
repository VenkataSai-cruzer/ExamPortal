const axios = require('axios');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3000';

async function main() {
  // Admin login
  const loginRes = await axios.post(`${BASE}/api/auth/admin/login`, {
    username: 'admin',
    password: 'admin123',
  });
  const token = loginRes.data.token;
  const headers = { Authorization: `Bearer ${token}` };
  console.log('Admin logged in');

  // Create 20 questions for Mathematics, JSS1
  const questionIds = [];
  for (let i = 1; i <= 20; i++) {
    const res = await axios.post(`${BASE}/api/questions`, {
      subject_id: 1,
      class_id: 1,
      question_text: `Question ${i}: What is ${i} + ${i}?`,
      option_a: `${i + i}`,
      option_b: `${i + i + 1}`,
      option_c: `${i + i - 1}`,
      option_d: `${i * 2 + 1}`,
      correct_option: 'A',
      difficulty: 'easy',
    }, { headers });
    questionIds.push(res.data.id);
  }
  console.log(`Created ${questionIds.length} questions`);

  // Create exam
  const now = new Date();
  const examRes = await axios.post(`${BASE}/api/exams`, {
    title: 'Load Test Exam',
    subject_id: 1,
    class_id: 1,
    scheduled_date: now.toISOString().split('T')[0],
    scheduled_time: '00:00',
    duration_minutes: 60,
    num_questions: 10,
    pass_mark_percent: 50,
    shuffle_questions: true,
    shuffle_options: true,
    instructions: 'Load test exam',
  }, { headers });
  const examId = examRes.data.id;
  console.log('Created exam:', examId);

  // Publish exam
  await axios.post(`${BASE}/api/exams/${examId}/publish`, {}, { headers });
  console.log('Published exam');

  // Create 100 students
  const students = [];
  for (let i = 1; i <= 100; i++) {
    const admNum = `LOAD${String(i).padStart(3, '0')}`;
    try {
      const res = await axios.post(`${BASE}/api/students`, {
        admission_number: admNum,
        surname: `Student${i}`,
        first_name: `Test`,
        class_id: 1,
      }, { headers });
      students.push({ admission_number: admNum, tempPassword: res.data.temporaryPassword });
    } catch (err) {
      if (err.response && err.response.status === 409) {
        // Already exists, skip
        console.log(`Student ${admNum} already exists, skipping`);
      } else {
        console.error(`Failed to create ${admNum}:`, err.message);
      }
    }
  }
  console.log(`Created ${students.length} students`);

  // Save test data
  const fs = require('fs');
  fs.writeFileSync('load-test-data.json', JSON.stringify({ examId, students }, null, 2));
  console.log('Saved load-test-data.json');
  console.log('Setup complete!');
}

main().catch(err => {
  console.error('Setup failed:', err.response ? err.response.data : err.message);
  process.exit(1);
});