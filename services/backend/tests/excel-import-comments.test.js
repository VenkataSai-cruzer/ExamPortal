const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');

// Regression: valid .xlsx with comments + Instructions sheet crashed ExcelJS
// ("Cannot read properties of undefined (reading 'comments')") and import
// blindly used the first sheet.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-excel-import-test-' + Date.now());
const PORT = 3131;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let admin;

async function makeWorkbookBuffer() {
  const wb = new ExcelJS.Workbook();
  const info = wb.addWorksheet('Instructions');
  info.addRow(['Read me first']);
  const ws = wb.addWorksheet('Question Bank');
  ws.addRow(['subject', 'question_text', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_answer', 'class']);
  ws.addRow(['SEM', 'What is SE?', 'Software Engineering', 'B', 'C', 'D', 'A', 'III CSE-A']);
  ws.addRow(['DBMS', 'What is SQL?', 'Query language', 'B', 'C', 'D', 'A', 'III CSE-A']);
  ws.getCell('A1').note = 'Subject name';
  let buffer = await wb.xlsx.writeBuffer();
  // Reproduce the generator style that crashes ExcelJS: comment relationship
  // with a non-standard Id/target.
  const zip = await JSZip.loadAsync(buffer);
  for (const name of Object.keys(zip.files)) {
    if (/xl\/worksheets\/_rels\/.*\.rels$/.test(name)) {
      let xml = await zip.file(name).async('string');
      xml = xml.replace(/Id="[^"]*"/g, 'Id="comments"');
      zip.file(name, xml);
    }
  }
  buffer = await zip.generateAsync({ type: 'nodebuffer' });
  return buffer;
}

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

test('xlsx with comments + instructions sheet imports, returns ids/subjects', async () => {
  const buffer = await makeWorkbookBuffer();
  const form = new FormData();
  form.append('file', new Blob([buffer]), 'template.xlsx');
  const res = await axios.post(`${BASE}/api/questions/import`, form, { headers: admin });
  assert.strictEqual(res.data.created, 2);
  assert.strictEqual(res.data.createdIds.length, 2);
  assert.deepStrictEqual(res.data.subjects.sort(), ['DBMS', 'SEM']);
  assert.strictEqual(res.data.sheet, 'Question Bank');
});

test('students xlsx with comments imports from correct sheet', async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Instructions').addRow(['info']);
  const ws = wb.addWorksheet('Students');
  ws.addRow(['admission_number', 'surname', 'first_name', 'class']);
  ws.addRow(['EXCEL001', 'Test', 'Student', 'III CSE-A']);
  ws.getCell('A1').note = 'roll';
  const buffer = await wb.xlsx.writeBuffer();
  const form = new FormData();
  form.append('file', new Blob([buffer]), 'students.xlsx');
  const res = await axios.post(`${BASE}/api/students/import`, form, { headers: admin });
  assert.strictEqual(res.data.created, 1);
  assert.strictEqual(res.data.sheet, 'Students');
});

test('missing headers gives clear error naming sheets', async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Data').addRow(['foo', 'bar']);
  const buffer = await wb.xlsx.writeBuffer();
  const form = new FormData();
  form.append('file', new Blob([buffer]), 'bad.xlsx');
  const res = await axios.post(`${BASE}/api/questions/import`, form, { headers: admin, validateStatus: () => true });
  assert.strictEqual(res.status, 400);
  assert.match(res.data.error, /required columns/);
  assert.match(res.data.error, /Data/);
});
