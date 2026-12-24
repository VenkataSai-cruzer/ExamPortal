const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
process.env.CBT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-apps-'));
process.env.CBT_SYNC_PACKAGE_KEY = '22'.repeat(32);
const Database = require('better-sqlite3');
const db = new Database(':memory:');
db.exec(fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8'));
const svc = require('../src/services/hybridSync');
const appsScript = require('../src/services/appsScriptSync');

// Rebuild exactly what apps-script/Code.gs buildPackage() emits:
// HMAC-SHA256 signature + HMAC-stream encrypted answer key.
function appsScriptPackage() {
  const key = Buffer.from(process.env.CBT_SYNC_PACKAGE_KEY, 'hex');
  const answerKey = [{ external_id: 'sheet-q1', correct_option: 'B', model_answer: null }];
  const iv = crypto.randomBytes(12);
  const plain = Buffer.from(svc.canonical(answerKey), 'utf8');
  const cipher = Buffer.alloc(plain.length);
  for (let off = 0, counter = 0; off < plain.length; off += 32, counter++) {
    const block = crypto.createHmac('sha256', key)
      .update(Buffer.concat([Buffer.from('proctify-stream:'), iv, Buffer.from(String(counter))])).digest();
    for (let i = 0; i < 32 && off + i < plain.length; i++) cipher[off + i] = plain[off + i] ^ block[i];
  }
  const tag = crypto.createHmac('sha256', key)
    .update(Buffer.concat([Buffer.from('proctify-tag:'), iv, cipher])).digest('base64url');
  const payload = {
    format: 'proctify-sync-v1', kind: 'exam', package_id: crypto.randomUUID(),
    created_at: new Date().toISOString(), source: 'apps-script-faculty-drive',
    online_student_mode: false,
    registry: {
      classes: [{ canonical_code: 'III-CSE-A', code: 'III-CSE-A', name: 'III CSE-A', aliases: ['3 CSE A'] }],
      subjects: [{ canonical_code: 'DATA-STRUCTURES', code: 'DATA-STRUCTURES', name: 'Data Structures', aliases: ['DSA'] }],
    },
    exam: {
      external_ref: 'apps-script-III-CSE-A-DATA-STRUCTURES', title: 'DSA — III CSE-A',
      subject_name: 'Data Structures', subject_code: 'DATA-STRUCTURES',
      subject_canonical_code: 'DATA-STRUCTURES', subject_aliases: ['DSA'],
      class_name: 'III CSE-A', class_code: 'III-CSE-A',
      class_canonical_code: 'III-CSE-A', class_aliases: ['3 CSE A'],
      duration_minutes: 60, num_questions: 1, pass_mark_percent: 40,
      shuffle_questions: 1, shuffle_options: 1, instructions: null, description: null,
      negative_marking: 0, adaptive: 0, question_delivery: 'same',
      is_practice: 0, results_visibility: 'manual',
    },
    questions: [{
      external_id: 'sheet-q1', question_text: 'LIFO?', option_a: 'Queue', option_b: 'Stack',
      option_c: 'Tree', option_d: 'Graph', question_type: 'mcq', difficulty: 'easy',
      image_path: null, marks: 1, subject_name: 'Data Structures',
      subject_code: 'DATA-STRUCTURES', subject_aliases: ['DSA'],
      class_name: 'III CSE-A', class_code: 'III-CSE-A', class_aliases: ['3 CSE A'],
    }],
    answer_key_encrypted: {
      alg: 'HMAC-STREAM-V1',
      key_id: crypto.createHash('sha256').update(key).digest('hex').slice(0, 16),
      iv: iv.toString('base64url'), tag, data: cipher.toString('base64url'),
    },
    students: [{
      admission_number: 'TEST001', surname: 'Student', first_name: 'Test', other_name: null,
      active: 1, class_name: 'III CSE-A', class_code: 'III-CSE-A', class_aliases: ['3 CSE A'],
    }],
    seating: { mode: 'normal', mode_label: 'Normal (roll-number order)', lab_agnostic: true, prefer_assignments: false, assignments: [] },
    summary: { questions: 1, students: 1, expected_students: 1, seating_mode: 'normal', lab_agnostic: true, subject_code: 'DATA-STRUCTURES', class_code: 'III-CSE-A', registry: { classes: 1, subjects: 1 } },
  };
  const checksum = svc.sha(payload);
  const signature = crypto.createHmac('sha256', key)
    .update(svc.canonical({ ...payload, checksum })).digest('base64url');
  return { ...payload, checksum, signature_alg: 'HMAC-SHA256', signature };
}

test('Apps Script package verifies, decrypts, imports, auto-seats', () => {
  db.prepare("INSERT INTO kiosk_devices(device_id,system_number,approved,is_active,last_heartbeat)VALUES('dev1','PC-001',1,1,datetime('now'))").run();
  const pkg = appsScriptPackage();
  assert.equal(JSON.stringify(pkg).includes('"correct_option":"B"'), false);
  assert.equal(svc.verifyPackage(pkg), true);
  const tampered = structuredClone(pkg); tampered.exam.title = 'Hacked';
  assert.throws(() => svc.verifyPackage(tampered), /checksum/);
  const result = svc.importExamPackage(db, pkg);
  assert.equal(result.questions, 1);
  assert.equal(result.seated, 1);
  assert.equal(result.class_code, 'III-CSE-A');
  const q = db.prepare('SELECT correct_option FROM questions LIMIT 1').get();
  assert.equal(q.correct_option, 'B');
});

test('lab pull/push via Apps Script web app with pairing key', async () => {
  process.env.CBT_APPS_SCRIPT_URL = 'https://script.google.com/macros/s/test/exec';
  process.env.CBT_APPS_SCRIPT_PAIRING_KEY = 'pairing-secret';
  const calls = [];
  const fakeFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body);
    assert.equal(body.pairing_key, 'pairing-secret');
    const data = body.action === 'pull'
      ? { ok: true, package: appsScriptPackage() }
      : { ok: true, result: { written_rows: 0 } };
    return { ok: true, status: 200, text: async () => JSON.stringify(data) };
  };
  const pulled = await appsScript.pullAndImport(db, null, fakeFetch);
  assert.equal(pulled.seated, 1);
  const pushed = await appsScript.pushResults(db, pulled.exam_id, fakeFetch);
  assert.ok(pushed.package_id);
  assert.deepEqual(calls.map((c) => c.action), ['pull', 'results']);
  assert.equal(appsScript.status().online_student_mode, false);
});

test('Code.gs and template generator carry the contract', async () => {
  const code = fs.readFileSync(path.join(__dirname, '../../../apps/apps-script/Code.gs'), 'utf8');
  for (const fn of ['setupWorkbook', 'validateDraft', 'publishPackage', 'doPost', 'receiveResults_']) {
    assert.ok(code.includes(`function ${fn}`), fn);
  }
  assert.ok(code.includes('online_student_mode: false'));
  assert.ok(code.includes('PROCTIFY_PAIRING_KEY'));
  const { generate } = require('../../../scripts/generate-apps-script-template');
  const out = path.join(process.env.CBT_DATA_DIR, 'template.xlsx');
  await generate(out);
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(out);
  assert.deepEqual(wb.worksheets.map((w) => w.name),
    ['Registry_Classes', 'Registry_Subjects', 'Students', 'Questions', 'Exam_Draft', 'Results', 'Instructions']);
  const validation = wb.getWorksheet('Students').getCell('C2').dataValidation;
  assert.equal(validation.type, 'list');
});
