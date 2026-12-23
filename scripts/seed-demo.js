#!/usr/bin/env node
// Seed a realistic demo dataset through the public API, so a fresh
// install (or a college demo) is not an empty shell.
//
//   node scripts/seed-demo.js
//   EXAMPORTAL_URL=http://127.0.0.1:3000 ADMIN_USER=admin ADMIN_PASS=... node scripts/seed-demo.js
//
// Creates: III CSE-A section, Data Structures subject, 30 students, 18 DSA questions across
// easy/medium/hard, one normal exam and one adaptive exam — both DRAFTS only.
// Never publishes: teacher flow is Seating -> Publish Seating -> Start Kiosk -> Start Exam.
// Admin password: ADMIN_PASS env, else backend/.env CBT_ADMIN_PASSWORD automatically.
// Safe to re-run: students/questions/exams are reused, not duplicated.
// For 1-PC home testing use scripts/seed-test-exam.js instead (1 student).

const { makeApi, login, ensureClass, ensureSubject, ensureQuestions } = require('./seed-common');
const BASE = (process.env.EXAMPORTAL_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const api = makeApi(BASE);

const FIRST = ['Aarav', 'Priya', 'Rohan', 'Sneha', 'Kiran', 'Ananya', 'Vikram', 'Divya', 'Arjun', 'Meera',
  'Rahul', 'Kavya', 'Nikhil', 'Pooja', 'Sanjay', 'Ritu', 'Manoj', 'Ishita', 'Varun', 'Naina',
  'Aditya', 'Shreya', 'Karthik', 'Lakshmi', 'Deepak', 'Aishwarya', 'Ramesh', 'Tanvi', 'Suresh', 'Harini'];
const LAST = ['Sharma', 'Reddy', 'Kumar', 'Patel', 'Nair', 'Iyer', 'Singh', 'Rao', 'Verma', 'Pillai'];

const QUESTIONS = [
  ['easy', 'Which data structure uses FIFO order?', ['Stack', 'Queue', 'Tree', 'Graph'], 'B'],
  ['easy', 'Which data structure uses LIFO order?', ['Queue', 'Stack', 'Heap', 'Hash table'], 'B'],
  ['easy', 'What is the time complexity of accessing an array element by index?', ['O(n)', 'O(log n)', 'O(1)', 'O(n log n)'], 'C'],
  ['easy', 'A binary tree node has at most how many children?', ['1', '2', '3', 'Unlimited'], 'B'],
  ['easy', 'Which traversal visits root, then left, then right?', ['Inorder', 'Preorder', 'Postorder', 'Level order'], 'B'],
  ['easy', 'In a singly linked list, each node stores data and:', ['Previous address', 'Next address', 'Index', 'Parent'], 'B'],
  ['medium', 'Worst-case time complexity of binary search?', ['O(n)', 'O(log n)', 'O(1)', 'O(n^2)'], 'B'],
  ['medium', 'Which sorting algorithm is stable and O(n log n) in all cases?', ['Quick sort', 'Merge sort', 'Bubble sort', 'Selection sort'], 'B'],
  ['medium', 'In a BST, inorder traversal gives:', ['Random order', 'Sorted order', 'Reverse order', 'Level order'], 'B'],
  ['medium', 'Hash table average search complexity is:', ['O(n)', 'O(log n)', 'O(1)', 'O(n log n)'], 'C'],
  ['medium', 'Which graph traversal uses a queue?', ['DFS', 'BFS', 'Dijkstra only', 'Topological'], 'B'],
  ['medium', 'Height of a complete binary tree with 15 nodes?', ['3', '4', '5', '15'], 'B'],
  ['hard', 'Which sorting algorithm has average O(n log n) and worst O(n^2)?', ['Merge sort', 'Quick sort', 'Heap sort', 'Bubble sort'], 'B'],
  ['hard', 'AVL tree balance factor of every node is in range:', ['-2 to 2', '-1 to 1', '0 to 1', '-3 to 3'], 'B'],
  ['hard', 'Dijkstra algorithm fails when graph has:', ['Cycles', 'Negative edge weights', 'Multiple components', 'Self loops'], 'B'],
  ['hard', 'Space complexity of adjacency matrix for V vertices?', ['O(V)', 'O(V+E)', 'O(V^2)', 'O(E^2)'], 'C'],
  ['hard', 'Which is the best case of quick sort recurrence?', ['T(n)=T(n-1)+n', 'T(n)=2T(n/2)+n', 'T(n)=T(n/2)+1', 'T(n)=2T(n-1)+1'], 'B'],
  ['hard', 'In a min-heap, the smallest element is at:', ['Last leaf', 'Root', 'Middle', 'Any leaf'], 'B'],
];

async function main() {
  const token = await login(api);
  console.log(`Connected to ${BASE} as admin`);
  const demoClass = await ensureClass(api, token, 'III CSE-A');
  const subject = await ensureSubject(api, token, 'Data Structures');
  console.log(`Class #${demoClass.id}, Subject #${subject.id}`);

  const existing = (await api('GET', '/api/students', null, token)).students || [];
  const have = new Set(existing.map((s) => s.admission_number));
  const passwords = [];
  for (let i = 0; i < 30; i++) {
    const admission = `22B91A05${String(i + 1).padStart(2, '0')}`;
    if (have.has(admission)) continue;
    const created = await api('POST', '/api/students', {
      admission_number: admission,
      surname: LAST[i % LAST.length],
      first_name: FIRST[i],
      class_id: demoClass.id,
    }, token);
    passwords.push(admission);
  }
  console.log(`Students: ${passwords.length} created, ${30 - passwords.length} already existed`);

  const { ids: questionIds, created: qCreated, reused: qReused } =
    await ensureQuestions(api, token, subject.id, demoClass.id, QUESTIONS);
  console.log(`Questions: ${qCreated} created, ${qReused} reused (easy/medium/hard)`);

  const today = new Date().toISOString().slice(0, 10);
  const { exams } = await api('GET', '/api/exams', null, token);
  async function ensureDraft(title, extra) {
    const found = exams.find((e) => e.title === title && (e.flow_state === 'draft' || !e.flow_state));
    if (found) { console.log(`Draft reused: ${title} #${found.id}`); return found; }
    const created = await api('POST', '/api/exams', {
      title, subject_id: subject.id, class_id: demoClass.id,
      scheduled_date: today, question_ids: questionIds, ...extra,
    }, token);
    console.log(`Draft created: ${title} #${created.id}`);
    return created;
  }
  await ensureDraft('DSA Mid-1 — III CSE', { scheduled_time: '10:00', duration_minutes: 30, num_questions: 10 });
  await ensureDraft('DSA Adaptive Practice — III CSE', { scheduled_time: '11:00', duration_minutes: 20, num_questions: 9, adaptive: true, is_practice: true });

  console.log('Student logins: kiosk-only, no passwords — seating assigns identity to each PC.');
  console.log('\nDemo ready (drafts only). Teacher flow: Seating Plans -> Normal/Toast -> Exams: Publish Seating -> Start Kiosk -> Start Exam.');
  console.log('Note: 30 students need 30 approved PCs. For 1-PC testing run: node scripts/seed-test-exam.js');
}

main().catch((err) => {
  console.error('Seed failed:', err.message);
  console.error('Is the server running? Start it first, then re-run this script.');
  process.exit(1);
});
