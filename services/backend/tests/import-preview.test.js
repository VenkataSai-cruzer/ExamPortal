const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');

// Universal import: preview extracts editable rows and saves NOTHING;
// only POST /api/import/save writes, after server-side re-validation.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-import-preview-test-' + Date.now());
const PORT = 3142;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let admin;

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
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 500));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

async function preview(kind, buffer, filename, headers = admin) {
  const form = new FormData();
  form.append('kind', kind);
  form.append('file', new Blob([buffer]), filename);
  return axios.post(`${BASE}/api/import/preview`, form, { headers, validateStatus: () => true });
}
async function save(kind, rows, headers = admin) {
  return axios.post(`${BASE}/api/import/save`, { kind, rows }, { headers, validateStatus: () => true });
}
function makePdf(lines) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument();
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    for (const line of lines) doc.text(line);
    doc.end();
  });
}
const studentCount = async () =>
  (await axios.get(`${BASE}/api/students`, { headers: admin })).data.students.length;
const questionCount = async () =>
  (await axios.get(`${BASE}/api/questions`, { headers: admin })).data.total;

test('students xlsx: title rows, shuffled synonym headers, multi-sheet, comments; preview saves nothing, save-after-edit writes', async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Instructions').addRow(['Fill the Students sheet']);
  const ws = wb.addWorksheet('Students');
  ws.mergeCells('A1:F1');
  ws.getCell('A1').value = 'MVGR College - Student List 2026';
  ws.addRow(['Prepared by CSE department']);
  ws.addRow(['S.No', 'Section', 'Roll No.', 'Student Name', 'Remarks', 'Phone']);
  ws.addRow([1, 'III CSE-A', '00123', 'Ch Venkata Sai', '', '999']);
  ws.addRow([2, 'III CSE-A', '22A91A0502', 'Ananya Rao', '', '888']);
  ws.addRow([3, 'III CSE-A', '00123', 'Duplicate Person', '', '777']);
  ws.addRow([4, 'III CSE-A', '22A91A0504', '', '', '666']);
  ws.getCell('D3').note = 'Full name';
  const buffer = await wb.xlsx.writeBuffer();

  const res = await preview('students', buffer, 'students.xlsx');
  assert.strictEqual(res.status, 200, JSON.stringify(res.data));
  assert.strictEqual(res.data.kind, 'students');
  assert.strictEqual(res.data.chosenSheet, 'Students');
  assert.deepStrictEqual(res.data.sheetNames, ['Instructions', 'Students']);
  assert.ok(res.data.headersFound.includes('Student Name'));
  assert.strictEqual(res.data.summary.total, 4);
  assert.strictEqual(res.data.summary.valid, 2);
  assert.strictEqual(res.data.summary.duplicates, 1);
  const [r1, , dup, invalid] = res.data.rows;
  assert.deepStrictEqual(
    { name: r1.name, reg: r1.registration_number, cls: r1.class_name, row: r1._row },
    { name: 'Ch Venkata Sai', reg: '00123', cls: 'III CSE-A', row: 4 });
  assert.strictEqual(dup._duplicate, true);
  assert.match(dup._errors.join(' '), /Duplicate registration_number/);
  assert.match(invalid._errors.join(' '), /name is missing/);
  assert.ok(res.data.warnings.some((w) => /Instructions/.test(w)));

  // Preview must not save.
  assert.strictEqual(await studentCount(), 0);

  // Teacher edits: fix the invalid row, delete the duplicate, rename one.
  const edited = res.data.rows.filter((r) => !r._duplicate)
    .map((r) => (r.registration_number === '22A91A0504' ? { ...r, name: 'Fixed Name' } : r));
  edited[0] = { ...edited[0], name: 'Ch Venkata Sai Durga' };
  const saved = await save('students', edited);
  assert.strictEqual(saved.status, 200, JSON.stringify(saved.data));
  assert.strictEqual(saved.data.created, 3);
  assert.strictEqual(saved.data.skipped, 0);
  assert.strictEqual(saved.data.createdIds.length, 3);
  assert.strictEqual(await studentCount(), 3);

  // Re-previewing the same file now flags DB duplicates; saving skips them.
  const again = await preview('students', buffer, 'students.xlsx');
  assert.ok(again.data.rows[0]._duplicate);
  assert.match(again.data.rows[0]._errors.join(' '), /already exists/);
  const resaved = await save('students', again.data.rows);
  assert.strictEqual(resaved.data.created, 0);
  assert.strictEqual(resaved.data.skipped, 4);
  assert.strictEqual(await studentCount(), 3);
});

test('questions xlsx: synonym headers any order, answer as text/number/letter, difficulty synonyms', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Bank');
  ws.addRow(['Question Bank - DBMS']);
  ws.addRow(['Answer', 'Difficulty Level', 'Option D', 'Option C', 'Option B', 'Option A', 'Question', 'Subject Name', 'Class', 'Topic']);
  ws.addRow(['Structured Query Language', 'Simple', 'None', 'Standard Query Language', 'Simple Query Language', 'Structured Query Language', 'What does SQL stand for?', 'DBMS', 'III CSE-A', 'Intro']);
  ws.addRow(['2', 'Moderate', 'DROP', 'DELETE', 'CREATE', 'SELECT', 'Which is a DDL command?', 'DBMS', 'III CSE-A', 'DDL']);
  ws.addRow(['(c)', 'Difficult', '4NF', 'BCNF', '2NF', '1NF', 'Highest normal form here?', 'DBMS', 'III CSE-A', 'NF']);
  ws.addRow(['Z', '', 'd', 'c', 'b', 'a', 'Bad answer row?', 'DBMS', 'III CSE-A', 'X']);
  ws.addRow(['A', 'easy', 'None', 'Standard Query Language', 'Simple Query Language', 'Structured Query Language', 'What does SQL stand for?', 'DBMS', 'III CSE-A', 'Intro']);
  const buffer = await wb.xlsx.writeBuffer();

  const beforeCount = await questionCount();
  const res = await preview('questions', buffer, 'questions.xlsx');
  assert.strictEqual(res.status, 200, JSON.stringify(res.data));
  assert.strictEqual(res.data.summary.total, 5);
  assert.deepStrictEqual(res.data.rows.slice(0, 3).map((r) => r.correct_answer), ['A', 'B', 'C']);
  assert.deepStrictEqual(res.data.rows.slice(0, 3).map((r) => r.difficulty), ['easy', 'medium', 'hard']);
  assert.strictEqual(res.data.rows[0].subject, 'DBMS');
  assert.strictEqual(res.data.rows[0].class_name, 'III CSE-A');
  assert.match(res.data.rows[3]._errors.join(' '), /correct_answer "Z"/);
  assert.strictEqual(res.data.rows[3].difficulty, 'medium'); // blank defaults
  assert.strictEqual(res.data.rows[4]._duplicate, true);
  assert.strictEqual(await questionCount(), beforeCount); // preview saved nothing

  const saved = await save('questions', res.data.rows);
  assert.strictEqual(saved.data.created, 3);
  assert.strictEqual(saved.data.skipped, 2);
  assert.strictEqual(saved.data.errors.length, 2);
  assert.strictEqual(await questionCount(), beforeCount + 3);

  // Same question+subject in DB is a duplicate on re-preview.
  const again = await preview('questions', buffer, 'questions.xlsx');
  assert.ok(again.data.rows[0]._duplicate);
  assert.match(again.data.rows[0]._errors.join(' '), /already exists/);
});

test('csv students: quoted fields and leading zeros preserved; .xls-named csv also parsed', async () => {
  const csv = 'Full Name,Hall Ticket,Branch-Section\n"Rao, Ananya",00042,III CSE-B\nKiran Kumar,22A91A0601,III CSE-B\n';
  const res = await preview('students', Buffer.from(csv), 'list.csv');
  assert.strictEqual(res.status, 200, JSON.stringify(res.data));
  assert.strictEqual(res.data.rows[0].name, 'Rao, Ananya');
  assert.strictEqual(res.data.rows[0].registration_number, '00042');
  assert.strictEqual(res.data.summary.valid, 2);

  const asXls = await preview('students', Buffer.from(csv), 'list.xls');
  assert.strictEqual(asXls.status, 200);
  assert.strictEqual(asXls.data.summary.total, 2);
});

test('students PDF: class context + reg/name lines; preview saves nothing', async () => {
  const buffer = await makePdf([
    'Student List',
    'Class: III CSE-A',
    '22A91A0701 Priya Sharma',
    '22A91A0702 Rahul Verma',
    '3 22A91A0703 Sneha Patel III CSE-A',
  ]);
  const beforeCount = await studentCount();
  const res = await preview('students', buffer, 'students.pdf');
  assert.strictEqual(res.status, 200, JSON.stringify(res.data));
  assert.strictEqual(res.data.format, 'pdf');
  assert.strictEqual(res.data.summary.total, 3, JSON.stringify(res.data.rows));
  assert.deepStrictEqual(res.data.rows.map((r) => r.registration_number),
    ['22A91A0701', '22A91A0702', '22A91A0703']);
  assert.strictEqual(res.data.rows[0].name, 'Priya Sharma');
  assert.strictEqual(res.data.rows[0].class_name, 'III CSE-A');
  assert.strictEqual(res.data.summary.valid, 3);
  assert.strictEqual(await studentCount(), beforeCount);

  const saved = await save('students', res.data.rows);
  assert.strictEqual(saved.data.created, 3);
});

test('questions PDF: MCQ blocks, inline options, full-text answer, answer key', async () => {
  const buffer = await makePdf([
    'Subject: Operating Systems',
    'Class: III CSE-A',
    'Q1. What is a deadlock?',
    'A) Circular wait',
    'B) Fast CPU',
    'C) Large memory',
    'D) None of these',
    'Answer: A',
    '2) Which scheduling is preemptive? A) FCFS B) SJF C) Round Robin D) Priority',
    'Ans: Round Robin',
    'Difficulty: Hard',
    '3. Page replacement that is optimal is?',
    'a. FIFO',
    'b. LRU',
    'c. OPT',
    'd. Random',
    'Answer Key',
    '3-C',
  ]);
  const beforeCount = await questionCount();
  const res = await preview('questions', buffer, 'mcqs.pdf');
  assert.strictEqual(res.status, 200, JSON.stringify(res.data));
  assert.strictEqual(res.data.summary.total, 3, JSON.stringify(res.data.rows));
  assert.strictEqual(res.data.rows[0].subject, 'Operating Systems');
  assert.strictEqual(res.data.rows[0].correct_answer, 'A');
  assert.strictEqual(res.data.rows[1].option_c, 'Round Robin');
  assert.strictEqual(res.data.rows[1].correct_answer, 'C');
  assert.strictEqual(res.data.rows[2].correct_answer, 'C');
  assert.strictEqual(res.data.rows[2].difficulty, 'hard');
  assert.strictEqual(res.data.summary.valid, 3, JSON.stringify(res.data.rows));
  assert.strictEqual(await questionCount(), beforeCount);

  const saved = await save('questions', res.data.rows);
  assert.strictEqual(saved.data.created, 3, JSON.stringify(saved.data));
});

test('scanned/image PDF: zero rows with a clear no-text warning, nothing faked', async () => {
  const buffer = await makePdf([]);
  const res = await preview('students', buffer, 'scan.pdf');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.data.rows, []);
  assert.match(res.data.warnings.join(' '), /scanned or image-only/);
  assert.match(res.data.warnings.join(' '), /OCR is not supported/);
});

test('bad requests: kind, missing file, unsupported type, legacy BIFF .xls, no auth', async () => {
  const badKind = await preview('teachers', Buffer.from('a,b\n1,2'), 'x.csv');
  assert.strictEqual(badKind.status, 400);
  assert.match(badKind.data.error, /kind/);

  const form = new FormData();
  form.append('kind', 'students');
  const noFile = await axios.post(`${BASE}/api/import/preview`, form,
    { headers: admin, validateStatus: () => true });
  assert.strictEqual(noFile.status, 400);

  const docx = await preview('students', Buffer.from('hello'), 'list.docx');
  assert.strictEqual(docx.status, 400);
  assert.match(docx.data.error, /Only Excel/);

  const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(64)]);
  const legacy = await preview('students', ole, 'old.xls');
  assert.strictEqual(legacy.status, 400);
  assert.match(legacy.data.error, /Save As \.xlsx or CSV/);

  const noAuth = await preview('students', Buffer.from('Name,Roll No,Class\nA,1,C'), 'x.csv', {});
  assert.strictEqual(noAuth.status, 401);
});

test('restricted faculty cannot import unassigned subjects; assigned subject works', async () => {
  const mathsId = (await axios.post(`${BASE}/api/meta/subjects`, { name: 'Maths-Import' }, { headers: admin })).data.id;
  const staff = await axios.post(`${BASE}/api/staff`,
    { username: 'import.teacher', full_name: 'Import Teacher', role: 'teacher', password: 'teacher123' },
    { headers: admin });
  await axios.put(`${BASE}/api/staff/${staff.data.id}/subjects`, { subjectIds: [mathsId] }, { headers: admin });
  const login = await axios.post(`${BASE}/api/auth/admin/login`,
    { username: 'import.teacher', password: 'teacher123' });
  const teacher = { Authorization: `Bearer ${login.data.token}` };

  const csv = 'subject,class,question_text,option_a,option_b,option_c,option_d,correct_answer\n'
    + 'SecretSubject,III CSE-A,Secret q?,a,b,c,d,A\n'
    + 'Maths-Import,III CSE-A,Maths q?,a,b,c,d,B\n';
  const res = await preview('questions', Buffer.from(csv), 'q.csv', teacher);
  assert.strictEqual(res.status, 200, JSON.stringify(res.data));
  assert.match(res.data.rows[0]._errors.join(' '), /not assigned to you/);
  assert.deepStrictEqual(res.data.rows[1]._errors, []);

  const saved = await save('questions', res.data.rows, teacher);
  assert.strictEqual(saved.data.created, 1);
  assert.strictEqual(saved.data.skipped, 1);
  const subjects = (await axios.get(`${BASE}/api/meta/subjects`, { headers: admin })).data.subjects;
  assert.ok(!subjects.some((s) => s.name === 'SecretSubject'), 'unassigned subject must not be created');
});

test('split surname/year-branch-section columns and headerless positional csv', async () => {
  const split = 'Surname;First Name;Admission Number;Year;Branch;Section\n'
    + 'Ch;Venkata Sai;SPLIT001;III;CSE;A\nRao;Ananya;SPLIT002;III;CSE;B\n';
  const res = await preview('students', Buffer.from(split), 'split.csv');
  assert.strictEqual(res.data.rows[0].name, 'Ch Venkata Sai');
  assert.strictEqual(res.data.rows[0].class_name, 'III CSE-A');
  assert.strictEqual(res.data.rows[1].class_name, 'III CSE-B');
  assert.strictEqual(res.data.summary.valid, 2);

  const headerless = 'Alice Smith,POS001,III CSE-A\nBob Jones,POS002,III CSE-A\n';
  const pos = await preview('students', Buffer.from(headerless), 'headerless.csv');
  assert.strictEqual(pos.data.summary.valid, 2);
  assert.match(pos.data.warnings.join(' '), /mapped in order/);
});

test('legacy direct import endpoints still work with their old response shape', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Students');
  ws.addRow(['admission_number', 'surname', 'first_name', 'class']);
  ws.addRow(['LEGACY001', 'Legacy', 'Student', 'III CSE-A']);
  const buffer = await wb.xlsx.writeBuffer();
  const form = new FormData();
  form.append('file', new Blob([buffer]), 'legacy.xlsx');
  const res = await axios.post(`${BASE}/api/students/import`, form, { headers: admin });
  assert.strictEqual(res.data.created, 1);
  assert.strictEqual(res.data.sheet, 'Students');
});
