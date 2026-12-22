#!/usr/bin/env node
// Seed a realistic demo dataset through the public API, so a fresh
// install (or a college demo) is not an empty shell.
//
//   node scripts/seed-demo.js
//   EXAMPORTAL_URL=http://127.0.0.1:3000 ADMIN_USER=admin ADMIN_PASS=... node scripts/seed-demo.js
//
// Creates: III CSE-A section, Data Structures subject, 30 students, 18 DSA questions across
// easy/medium/hard, one normal exam and one adaptive exam (published).
// Safe to re-run: existing demo records are detected and skipped where
// the API allows; student temporary passwords are printed once.

const BASE = (process.env.EXAMPORTAL_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || process.env.CBT_ADMIN_PASSWORD || 'admin123';

async function api(method, path, body, token) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${data.error || ''}`);
  return data;
}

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
  const login = await api('POST', '/api/auth/admin/login', { username: ADMIN_USER, password: ADMIN_PASS });
  const token = login.token;
  console.log(`Connected to ${BASE} as ${ADMIN_USER}`);

  let classes = (await api('GET', '/api/meta/classes', null, token)).classes;
  let demoClass = classes.find((c) => c.name === 'III CSE-A');
  if (!demoClass) {
    const created = await api('POST', '/api/meta/classes', { name: 'III CSE-A' }, token);
    demoClass = { id: created.id, name: 'III CSE-A' };
  }
  let subjects = (await api('GET', '/api/meta/subjects', null, token)).subjects;
  let subject = subjects.find((s) => s.name === 'Data Structures');
  if (!subject) {
    const created = await api('POST', '/api/meta/subjects', { name: 'Data Structures' }, token);
    subject = { id: created.id, name: 'Data Structures' };
  }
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
    passwords.push([admission, created.temporaryPassword]);
  }
  console.log(`Students: ${passwords.length} created, ${30 - passwords.length} already existed`);

  const questionIds = [];
  for (const [difficulty, text, options, correct] of QUESTIONS) {
    const created = await api('POST', '/api/questions', {
      subject_id: subject.id, class_id: demoClass.id, question_text: text,
      option_a: options[0], option_b: options[1], option_c: options[2], option_d: options[3],
      correct_option: correct, difficulty,
    }, token);
    questionIds.push(created.id);
  }
  console.log(`Questions: ${questionIds.length} created (easy/medium/hard)`);

  const today = new Date().toISOString().slice(0, 10);
  const normal = await api('POST', '/api/exams', {
    title: 'DSA Mid-1 — III CSE', subject_id: subject.id, class_id: demoClass.id,
    scheduled_date: today, scheduled_time: '10:00', duration_minutes: 30, num_questions: 10,
    question_ids: questionIds,
  }, token);
  await api('POST', `/api/exams/${normal.id}/publish`, {}, token);

  const adaptive = await api('POST', '/api/exams', {
    title: 'DSA Adaptive Practice — III CSE', subject_id: subject.id, class_id: demoClass.id,
    scheduled_date: today, scheduled_time: '11:00', duration_minutes: 20, num_questions: 9,
    adaptive: true, question_ids: questionIds,
  }, token);
  await api('POST', `/api/exams/${adaptive.id}/publish`, {}, token);
  console.log(`Exams published: normal #${normal.id}, adaptive #${adaptive.id}`);

  if (passwords.length) {
    console.log('\nStudent temporary passwords (first login forces a change):');
    for (const [admission, pw] of passwords) console.log(`  ${admission}  ${pw}`);
  }
  console.log('\nDemo ready. Exams are published; kiosk mode opens on student systems.');
}

main().catch((err) => {
  console.error('Seed failed:', err.message);
  console.error('Is the server running? Start it first, then re-run this script.');
  process.exit(1);
});
