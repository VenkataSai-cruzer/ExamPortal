#!/usr/bin/env node
// 1-PC home test seed: class with ONE student so seating works with one
// approved PC (demo class has 30 students and needs 30 PCs).
//
//   node scripts/seed-test-exam.js
//
// Creates/reuses: class 'III CSE-A (Test)', student TEST001, subject
// Data Structures, 5 questions, and a DRAFT exam 'Proctify Test Exam — 1 PC'
// (new dated draft each run if previous test exam is no longer draft).
// Never publishes. Admin password from ADMIN_PASS or backend/.env.

const { makeApi, login, ensureClass, ensureSubject, ensureQuestions } = require('./seed-common');
const BASE = (process.env.EXAMPORTAL_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const api = makeApi(BASE);

const QUESTIONS = [
  ['easy', '[Test] Which data structure uses FIFO order?', ['Stack', 'Queue', 'Tree', 'Graph'], 'B'],
  ['easy', '[Test] Which data structure uses LIFO order?', ['Queue', 'Stack', 'Heap', 'Hash table'], 'B'],
  ['medium', '[Test] Worst-case time complexity of binary search?', ['O(n)', 'O(log n)', 'O(1)', 'O(n^2)'], 'B'],
  ['medium', '[Test] Which graph traversal uses a queue?', ['DFS', 'BFS', 'Dijkstra only', 'Topological'], 'B'],
  ['hard', '[Test] In a min-heap, the smallest element is at:', ['Last leaf', 'Root', 'Middle', 'Any leaf'], 'B'],
];

async function main() {
  const token = await login(api);
  console.log(`Connected to ${BASE} as admin`);
  const cls = await ensureClass(api, token, 'III CSE-A (Test)');
  const subject = await ensureSubject(api, token, 'Data Structures');

  const { students } = await api('GET', '/api/students', null, token);
  let student = students.find((s) => s.admission_number === 'TEST001');
  if (!student) {
    const created = await api('POST', '/api/students', {
      admission_number: 'TEST001', surname: 'Test', first_name: 'Student', class_id: cls.id,
    }, token);
    student = { id: created.id, admission_number: 'TEST001' };
  } else if (student.class_id !== cls.id) {
    console.log('Note: TEST001 exists in another class; seating uses exam class students, check Students page.');
  }
  console.log(`Class #${cls.id} (1 student), Subject #${subject.id}, Student TEST001 #${student.id}`);

  const { ids, created, reused } = await ensureQuestions(api, token, subject.id, cls.id, QUESTIONS);
  console.log(`Questions: ${created} created, ${reused} reused`);

  const { exams } = await api('GET', '/api/exams', null, token);
  const baseTitle = 'Proctify Test Exam — 1 PC';
  let exam = exams.find((e) => e.title.startsWith(baseTitle) && e.flow_state === 'draft');
  if (exam) {
    console.log(`Draft reused: ${exam.title} #${exam.id}`);
  } else {
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    exam = await api('POST', '/api/exams', {
      title: `${baseTitle} (${stamp})`, subject_id: subject.id, class_id: cls.id,
      scheduled_date: new Date().toISOString().slice(0, 10), scheduled_time: '10:00',
      duration_minutes: 15, num_questions: 5, question_ids: ids, is_practice: true,
    }, token);
    console.log(`Draft created: ${exam.title || baseTitle} #${exam.id}`);
  }

  console.log('\n--- Test login ---');
  console.log('Student admission: TEST001');
  console.log('No student password needed: kiosk shows assigned identity from seating; student verifies and starts.');

  console.log('\n--- Next steps (1 PC) ---');
  console.log('1. Agent terminal: $env:CBT_AGENT_SERVER_URL="http://localhost:3000"; $env:CBT_KIOSK_WINDOWED="1"; npm start  (in kiosk-agent)');
  console.log('2. Admin -> Laboratory: approve this PC, set Row 1 Seat 1');
  console.log('3. Admin -> Seating Plans: select test exam -> Normal -> Generate -> Lock');
  console.log('4. Admin -> Exams: Publish Seating -> Start Kiosk (lobby opens)');
  console.log('5. Alt+Tab to admin -> Start Exam -> answer in kiosk -> Submit');
  console.log('6. Admin -> End Exam -> Results PDF/Excel');
}

main().catch((err) => {
  console.error('Seed failed:', err.message);
  console.error('Is the server running on http://localhost:3000? Start it first (npm start), then re-run.');
  process.exit(1);
});
