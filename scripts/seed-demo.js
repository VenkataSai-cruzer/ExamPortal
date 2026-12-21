#!/usr/bin/env node
// Seed a realistic demo dataset through the public API, so a fresh
// install (or a college demo) is not an empty shell.
//
//   node scripts/seed-demo.js
//   EXAMPORTAL_URL=http://127.0.0.1:3000 ADMIN_USER=admin ADMIN_PASS=... node scripts/seed-demo.js
//
// Creates: a class, a subject, 30 students, 18 questions across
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
  ['easy', 'What is 15 + 27?', ['32', '42', '52', '41'], 'B'],
  ['easy', 'Which planet is known as the Red Planet?', ['Venus', 'Mars', 'Jupiter', 'Saturn'], 'B'],
  ['easy', 'Water is made of hydrogen and which element?', ['Carbon', 'Oxygen', 'Nitrogen', 'Helium'], 'B'],
  ['easy', 'How many sides does a hexagon have?', ['5', '6', '7', '8'], 'B'],
  ['easy', 'Which is the largest ocean on Earth?', ['Atlantic', 'Indian', 'Arctic', 'Pacific'], 'D'],
  ['easy', 'What is the past tense of "go"?', ['Goed', 'Went', 'Gone to', 'Going'], 'B'],
  ['medium', 'If x + 7 = 15, what is x?', ['6', '7', '8', '9'], 'C'],
  ['medium', 'Which gas do plants absorb for photosynthesis?', ['Oxygen', 'Carbon dioxide', 'Nitrogen', 'Hydrogen'], 'B'],
  ['medium', 'What is 12.5% of 200?', ['20', '25', '30', '15'], 'B'],
  ['medium', 'Which data structure uses FIFO order?', ['Stack', 'Queue', 'Tree', 'Graph'], 'B'],
  ['medium', 'The chemical symbol for gold is:', ['Gd', 'Go', 'Au', 'Ag'], 'C'],
  ['medium', 'Which organ pumps blood through the body?', ['Liver', 'Lung', 'Heart', 'Kidney'], 'C'],
  ['hard', 'What is the derivative of x^3?', ['x^2', '3x^2', '3x', 'x^3/3'], 'B'],
  ['hard', 'Which sorting algorithm has average O(n log n) and worst O(n^2)?', ['Merge sort', 'Quick sort', 'Heap sort', 'Bubble sort'], 'B'],
  ['hard', 'In a right triangle with legs 9 and 12, the hypotenuse is:', ['13', '15', '18', '21'], 'B'],
  ['hard', 'Which law states V = IR?', ['Newton', 'Ohm', 'Kirchhoff', 'Faraday'], 'B'],
  ['hard', 'What is log2(256)?', ['6', '7', '8', '9'], 'C'],
  ['hard', 'Which protocol resolves domain names to IP addresses?', ['DHCP', 'FTP', 'DNS', 'SMTP'], 'C'],
];

async function main() {
  const login = await api('POST', '/api/auth/admin/login', { username: ADMIN_USER, password: ADMIN_PASS });
  const token = login.token;
  console.log(`Connected to ${BASE} as ${ADMIN_USER}`);

  let classes = (await api('GET', '/api/meta/classes', null, token)).classes;
  let demoClass = classes.find((c) => c.name === 'Demo Class A');
  if (!demoClass) {
    const created = await api('POST', '/api/meta/classes', { name: 'Demo Class A' }, token);
    demoClass = { id: created.id, name: 'Demo Class A' };
  }
  let subjects = (await api('GET', '/api/meta/subjects', null, token)).subjects;
  let subject = subjects.find((s) => s.name === 'General Knowledge');
  if (!subject) {
    const created = await api('POST', '/api/meta/subjects', { name: 'General Knowledge' }, token);
    subject = { id: created.id, name: 'General Knowledge' };
  }
  console.log(`Class #${demoClass.id}, Subject #${subject.id}`);

  const existing = (await api('GET', '/api/students', null, token)).students || [];
  const have = new Set(existing.map((s) => s.admission_number));
  const passwords = [];
  for (let i = 0; i < 30; i++) {
    const admission = `DEMO${String(i + 1).padStart(3, '0')}`;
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
    title: 'Demo Midterm — General Knowledge', subject_id: subject.id, class_id: demoClass.id,
    scheduled_date: today, scheduled_time: '10:00', duration_minutes: 30, num_questions: 10,
    question_ids: questionIds,
  }, token);
  await api('POST', `/api/exams/${normal.id}/publish`, {}, token);

  const adaptive = await api('POST', '/api/exams', {
    title: 'Demo Adaptive Challenge', subject_id: subject.id, class_id: demoClass.id,
    scheduled_date: today, scheduled_time: '11:00', duration_minutes: 20, num_questions: 9,
    adaptive: true, question_ids: questionIds,
  }, token);
  await api('POST', `/api/exams/${adaptive.id}/publish`, {}, token);
  console.log(`Exams published: normal #${normal.id}, adaptive #${adaptive.id}`);

  if (passwords.length) {
    console.log('\nStudent temporary passwords (first login forces a change):');
    for (const [admission, pw] of passwords) console.log(`  ${admission}  ${pw}`);
  }
  console.log('\nDemo ready. Release an exam from the admin panel, assign seats, and start.');
}

main().catch((err) => {
  console.error('Seed failed:', err.message);
  console.error('Is the server running? Start it first, then re-run this script.');
  process.exit(1);
});
