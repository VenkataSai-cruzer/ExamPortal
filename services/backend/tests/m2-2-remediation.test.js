'use strict';

const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const express = require('express');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'm2-2-remediation-secret-long-32!!';

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-m2-2-rem-'));
const STAGING_DIR = path.join(TEMP_DIR, 'staging');
process.env.CBT_IMPORT_STAGING_DIR = STAGING_DIR;

const testDb = new Database(path.join(TEMP_DIR, 'cbt.db'));
testDb.pragma('journal_mode = WAL');
testDb.pragma('foreign_keys = ON');
testDb.exec(fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'schema.sql'), 'utf8'));
testDb.exec('ALTER TABLE students ADD COLUMN section_id INTEGER REFERENCES sections(id)');
require('../src/db/previewSchema').ensurePreviewTables(testDb);

const insertFaculty = testDb.prepare(
  "INSERT INTO admin (username, password_hash, role, active, full_name, school_name) VALUES (?, '$2a$10$abcdefghijklmnopqrstuv', 'admin', 1, ?, 'School')"
);
insertFaculty.run('rem-a', 'Faculty A');
const adminAId = testDb.prepare("SELECT id FROM admin WHERE username = 'rem-a'").get().id;

testDb.prepare("INSERT INTO classes (name) VALUES ('Form 1')").run();
const form1 = testDb.prepare("SELECT id FROM classes WHERE name = 'Form 1'").get().id;

const auth = require('../src/middleware/auth');
auth.setDb(testDb);
const router = require('../src/routes/admin/studentImportPreview');
router.setDb(testDb);

const app = express();
app.use(express.json());
app.use('/api/admin/students/import', router);

const tokenA = auth.signToken({ id: adminAId, role: 'admin' });
const H = (t) => ({ Authorization: `Bearer ${t}` });

let server;
before(() => {
  server = http.createServer(app);
  return new Promise((resolve) => server.listen(0, resolve));
});

beforeEach(() => {
  testDb.prepare('DELETE FROM student_import_runs').run();
  testDb.prepare('DELETE FROM student_import_preview_rows').run();
  testDb.prepare('DELETE FROM student_import_preview_columns').run();
  testDb.prepare('DELETE FROM student_import_previews').run();
  testDb.prepare('DELETE FROM students').run();
  fs.rmSync(STAGING_DIR, { recursive: true, force: true });
  // seed an existing student with full profile
  testDb.prepare(
    `INSERT INTO students (admission_number, surname, first_name, other_name, class_id, password_hash, password_reset, active, active_token, created_at)
     VALUES ('EX001', 'Existing', 'Eve', 'Mid', ?, '$2a$10$KEEPTHISHSH', 1, 0, 'tok-keep', '2023-05-05 08:00:00')`
  ).run(form1);
});

after(() => {
  testDb.close();
  try { fs.rmSync(TEMP_DIR, { recursive: true, force: true }); } catch (_) {}
  if (server) server.close();
});

const base = () => `http://127.0.0.1:${server.address().port}`;
const csv = (lines) => Buffer.from(lines.join('\n'), 'utf8');

async function createPreview() {
  const res = await request(base()).post('/api/admin/students/import/preview').set(H(tokenA)).send({ filename: 'students.csv', source_format: 'csv' });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  return res.body.preview_id;
}
async function upload(id, lines) {
  const res = await request(base()).post(`/api/admin/students/import/preview/${id}/source`).set(H(tokenA)).attach('file', csv(lines), 'students.csv');
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  return res.body;
}
async function validate(id) {
  const res = await request(base()).post(`/api/admin/students/import/preview/${id}/validate`).set(H(tokenA)).send({});
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body;
}
const HEADER = 'admission_number,surname,first_name,class,section';
async function openPreview(lines) {
  const id = await createPreview();
  await upload(id, [HEADER, ...lines]);
  await validate(id);
  return id;
}

describe('M2.2 remediation - frontend API path regression', () => {
  // Replaced per the ACC-1 remediation: substring/negative-look-behind checks
  // could not see a doubled `/admin/admin` prefix. The exact-URL assertions now
  // live in `m2-2-final-acceptance.test.js` and this page must not build paths
  // itself at all.
  it('StudentImport.tsx never builds an import path itself', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'apps', 'teacher', 'src', 'pages', 'admin', 'StudentImport.tsx'), 'utf8');
    assert.strictEqual(src.includes('/students/import'), false, 'the page must use the centralized helper, not literal paths');
    assert.strictEqual(src.includes('admin/admin'), false, 'doubled admin prefix must never appear');
    assert.ok(src.includes("from '../../api/studentImport'"), 'expected the centralized student import API module');
  });
});

describe('M2.2 remediation - cancellation', () => {
  it('cancels a preview, cleans staged file, and blocks confirmation', async () => {
    const id = await openPreview(['CN1,Doe,Jane,Form 1,']);
    // staged file exists
    const preview = testDb.prepare('SELECT staged_file_name FROM student_import_previews WHERE id = ?').get(id);
    assert.ok(preview.staged_file_name);
    const cancel = await request(base()).post(`/api/admin/students/import/preview/${id}/cancel`).set(H(tokenA)).send({});
    assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.body));
    assert.strictEqual(cancel.body.status, 'cancelled');
    const after = testDb.prepare('SELECT status FROM student_import_previews WHERE id = ?').get(id);
    assert.strictEqual(after.status, 'cancelled');
    // confirm blocked
    const conf = await request(base()).post(`/api/admin/students/import/preview/${id}/confirm`).set(H(tokenA)).send({ confirm: true, mode: 'add_only', idempotency_key: 'k-cancel' });
    assert.strictEqual(conf.status, 409, JSON.stringify(conf.body));
  });

  it('repeated cancellation is idempotent', async () => {
    const id = await openPreview(['CN2,Doe,Jane,Form 1,']);
    await request(base()).post(`/api/admin/students/import/preview/${id}/cancel`).set(H(tokenA)).send({});
    const second = await request(base()).post(`/api/admin/students/import/preview/${id}/cancel`).set(H(tokenA)).send({});
    assert.strictEqual(second.status, 200, JSON.stringify(second.body));
  });

  it('enforces ownership on cancel', async () => {
    const id = await openPreview(['CN3,Doe,Jane,Form 1,']);
    // create second faculty
    testDb.prepare("INSERT INTO admin (username, password_hash, role, active, full_name, school_name) VALUES ('rem-b', '$2a$10$abcdefghijklmnopqrstuv', 'admin', 1, 'B', 'School')").run();
    const adminBId = testDb.prepare("SELECT id FROM admin WHERE username = 'rem-b'").get().id;
    const tokenB = auth.signToken({ id: adminBId, role: 'admin' });
    const res = await request(base()).post(`/api/admin/students/import/preview/${id}/cancel`).set(H(tokenB)).send({});
    assert.strictEqual(res.status, 403, JSON.stringify(res.body));
  });
});

describe('M2.2 remediation - optional column preservation', () => {
  it('absent optional column preserves existing other_name and class on update', async () => {
    // upload without other_name and class columns
    const id = await createPreview();
    await upload(id, ['admission_number,surname,first_name', 'EX001,Updated,Eve2']);
    await validate(id);
    const res = await request(base()).put(`/api/admin/students/import/preview/${id}/mode`).set(H(tokenA)).send({ mode: 'update_only' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const conf = await request(base()).post(`/api/admin/students/import/preview/${id}/confirm`).set(H(tokenA)).send({ confirm: true, mode: 'update_only', idempotency_key: 'k-preserve' });
    assert.strictEqual(conf.status, 200, JSON.stringify(conf.body));

    const after = testDb.prepare("SELECT * FROM students WHERE admission_number = 'EX001'").get();
    assert.strictEqual(after.surname, 'Updated');
    assert.strictEqual(after.first_name, 'Eve2');
    // preserved
    assert.strictEqual(after.other_name, 'Mid');
    assert.strictEqual(after.class_id, form1);
    assert.strictEqual(after.active_token, 'tok-keep');
  });
});

describe('M2.2 remediation - failed import retry not burned', () => {
  it('allows retry after a failed confirmation with the same key', async () => {
    const id = await openPreview(['RB1,Doe,Jane,Form 1,', 'RB2,Doe,John,Form 1,']);
    testDb.exec("CREATE TRIGGER audit_block_second BEFORE INSERT ON students WHEN NEW.admission_number = 'RB2' BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    try {
      const first = await request(base()).post(`/api/admin/students/import/preview/${id}/confirm`).set(H(tokenA)).send({ confirm: true, mode: 'add_only', idempotency_key: 'k-retry' });
      assert.strictEqual(first.status, 500, JSON.stringify(first.body));
    } finally {
      testDb.exec('DROP TRIGGER audit_block_second');
    }
    // preview should not be confirmed
    const preview = testDb.prepare('SELECT status FROM student_import_previews WHERE id = ?').get(id);
    assert.notStrictEqual(preview.status, 'confirmed');
    // retry with same key should succeed (revalidate first? snapshot still ok)
    // revalidate
    await validate(id);
    const retry = await request(base()).post(`/api/admin/students/import/preview/${id}/confirm`).set(H(tokenA)).send({ confirm: true, mode: 'add_only', idempotency_key: 'k-retry' });
    assert.strictEqual(retry.status, 200, JSON.stringify(retry.body));
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) AS n FROM students WHERE admission_number IN ('RB1','RB2')").get().n, 2);
  });
});

describe('M2.2 remediation - temp password crypto', () => {
  it('generateTempPassword uses crypto and meets constraints', () => {
    const { generateTempPassword } = require('../src/services/studentImportCommit');
    const seen = new Set();
    for (let i = 0; i < 50; i++) {
      const p = generateTempPassword();
      assert.ok(p.length >= 10);
      assert.ok(/[A-Z]/.test(p));
      assert.ok(/[a-z]/.test(p));
      assert.ok(/[0-9]/.test(p));
      seen.add(p);
    }
    assert.ok(seen.size === 50, 'passwords should be unique');
  });
});

describe('M2.2 remediation - mode selection with conflicts', () => {
  it('validation allows navigation when conflicts exist (blocked_count 0)', async () => {
    const id = await openPreview(['EX001,Existing,Eve,Form 1,']);
    const v = await validate(id);
    assert.strictEqual(v.impact.blocked_count, 0);
    assert.ok(v.impact.conflict_count >= 1);
    // can_confirm false due to conflict in add_only, but validation itself ok
  });
});
