'use strict';
// M2.2.3–M2.2.5 verification: row validation/correction, import modes,
// transactional confirmation, idempotency and student preservation.
// Disposable database only; no production data is touched.

const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const express = require('express');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'm2-2-3-import-workflow-secret-long-32!!';

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-m2-2-3-'));
const STAGING_DIR = path.join(TEMP_DIR, 'staging');
process.env.CBT_IMPORT_STAGING_DIR = STAGING_DIR;

const testDb = new Database(path.join(TEMP_DIR, 'cbt.db'));
testDb.pragma('journal_mode = WAL');
testDb.pragma('foreign_keys = ON');
testDb.exec(fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'schema.sql'), 'utf8'));
// M2.1 sections support is optional in production; this disposable copy opts in.
testDb.exec('ALTER TABLE students ADD COLUMN section_id INTEGER REFERENCES sections(id)');
require('../src/db/previewSchema').ensurePreviewTables(testDb);

const insertFaculty = testDb.prepare(
  "INSERT INTO admin (username, password_hash, role, active, full_name, school_name) VALUES (?, '$2a$10$abcdefghijklmnopqrstuv', 'admin', 1, ?, 'School')"
);
insertFaculty.run('wf-a', 'Faculty A');
insertFaculty.run('wf-b', 'Faculty B');
const adminAId = testDb.prepare("SELECT id FROM admin WHERE username = 'wf-a'").get().id;
const adminBId = testDb.prepare("SELECT id FROM admin WHERE username = 'wf-b'").get().id;

testDb.prepare("INSERT INTO classes (name) VALUES ('Form 1')").run();
testDb.prepare("INSERT INTO classes (name) VALUES ('Form 2')").run();
const form1 = testDb.prepare("SELECT id FROM classes WHERE name = 'Form 1'").get().id;
const form2 = testDb.prepare("SELECT id FROM classes WHERE name = 'Form 2'").get().id;
testDb.prepare('INSERT INTO sections (class_id, name) VALUES (?, ?)').run(form1, 'A');
testDb.prepare('INSERT INTO sections (class_id, name) VALUES (?, ?)').run(form2, 'B');
const form1A = testDb.prepare('SELECT id FROM sections WHERE class_id = ? AND name = ?').get(form1, 'A').id;

function seedExisting() {
  testDb.prepare(
    `INSERT INTO students (admission_number, surname, first_name, other_name, class_id, section_id, password_hash, password_reset, active, active_token, active_login_at, created_at)
     VALUES ('EX001', 'Existing', 'Eve', NULL, ?, NULL, '$2a$10$KEEPTHISHSH', 1, 0, 'tok-keep', '2024-01-01 00:00:00', '2023-05-05 08:00:00')`
  ).run(form1);
}

const auth = require('../src/middleware/auth');
auth.setDb(testDb);
const router = require('../src/routes/admin/studentImportPreview');
router.setDb(testDb);

const app = express();
app.use(express.json());
app.use('/api/admin/students/import', router);

const tokenA = auth.signToken({ id: adminAId, role: 'admin' });
const tokenB = auth.signToken({ id: adminBId, role: 'admin' });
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
  testDb.prepare("DELETE FROM students WHERE admission_number != 'SEEDKEEP'").run();
  testDb.prepare("DELETE FROM students WHERE admission_number = 'SEEDKEEP'").run();
  seedExisting();
  fs.rmSync(STAGING_DIR, { recursive: true, force: true });
});

after(() => {
  testDb.close();
  try { fs.rmSync(TEMP_DIR, { recursive: true, force: true }); } catch (_) {}
  if (server) server.close();
});

const base = () => `http://127.0.0.1:${server.address().port}`;
const csv = (lines) => Buffer.from(lines.join('\n'), 'utf8');
const HEADER = 'admission_number,surname,first_name,class,section';

async function createPreview(token = tokenA) {
  const res = await request(base())
    .post('/api/admin/students/import/preview')
    .set(H(token))
    .send({ filename: 'students.csv', source_format: 'csv' });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  return res.body.preview_id;
}

async function upload(previewId, lines, token = tokenA) {
  const res = await request(base())
    .post(`/api/admin/students/import/preview/${previewId}/source`)
    .set(H(token))
    .attach('file', csv(lines), 'students.csv');
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

async function validate(previewId, token = tokenA) {
  const res = await request(base()).post(`/api/admin/students/import/preview/${previewId}/validate`).set(H(token)).send({});
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

async function openPreview(lines, { token = tokenA, doValidate = true } = {}) {
  const id = await createPreview(token);
  await upload(id, [HEADER, ...lines], token);
  if (doValidate) await validate(id, token);
  return id;
}

async function rows(previewId, token = tokenA) {
  const res = await request(base()).get(`/api/admin/students/import/preview/${previewId}/rows`).set(H(token));
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body.rows;
}

function rowValues(rowsList, admission) {
  return rowsList.find((r) => r.values && r.values.admission_number === admission);
}

async function setMode(previewId, mode) {
  const res = await request(base()).put(`/api/admin/students/import/preview/${previewId}/mode`).set(H(tokenA)).send({ mode });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

async function confirm(previewId, mode, key, token = tokenA) {
  return request(base())
    .post(`/api/admin/students/import/preview/${previewId}/confirm`)
    .set(H(token))
    .send({ confirm: true, mode, idempotency_key: key });
}

describe('M2.2.3 row validation and correction', () => {
  it('flags missing required values and resolves valid classes', async () => {
    const id = await openPreview([',Doe,Jane,Form 1,', 'ADM2,,John,Form 1,']);
    const list = await rows(id);
    const r1 = rowValues(list, null) || list[0];
    assert.ok(r1.errors.some((e) => e.code === 'REQUIRED_FIELD_MISSING' && e.field === 'admission_number'));
    assert.ok(list[1].errors.some((e) => e.code === 'REQUIRED_FIELD_MISSING' && e.field === 'surname'));
    const summary = await validate(id);
    assert.strictEqual(summary.summary.invalid_rows, 2);
    assert.strictEqual(summary.summary.valid_rows, 0);
  });

  it('rejects malformed admission numbers and over-long values', async () => {
    const long = 'A'.repeat(40);
    const id = await openPreview([`BAD NUMBER!,Doe,Jane,Form 1,`, `${long},Doe,John,Form 1,`]);
    const list = await rows(id);
    assert.ok(list.some((r) => r.errors.some((e) => e.code === 'INVALID_ADMISSION_NUMBER')));
    assert.ok(list.some((r) => r.errors.some((e) => e.code === 'FIELD_TOO_LONG')));
  });

  it('flags duplicate admission numbers inside the file', async () => {
    const id = await openPreview(['DUP1,Doe,Jane,Form 1,', 'DUP1,Doe,Janet,Form 1,']);
    const list = await rows(id);
    assert.strictEqual(list.length, 2);
    for (const row of list) {
      assert.ok(row.errors.some((e) => e.code === 'DUPLICATE_ADMISSION_IN_FILE'), JSON.stringify(row.errors));
    }
    const summary = await validate(id);
    assert.strictEqual(summary.impact.conflict_count + summary.impact.blocked_count, 2);
    assert.strictEqual(summary.impact.can_confirm, false);
  });

  it('warns about existing students and records the match', async () => {
    const id = await openPreview(['EX001,Existing,Eve,Form 1,A']);
    const list = await rows(id);
    assert.ok(list[0].warnings.some((w) => w.code === 'EXISTING_STUDENT'));
    assert.ok(list[0].matched_student_id > 0);
  });

  it('resolves sections and rejects a section from another class', async () => {
    const id = await openPreview(['SEC1,Doe,Jane,Form 2,A', 'SEC2,Doe,John,Form 1,A', 'SEC3,Doe,Jim,Form 1,Z']);
    const list = await rows(id);
    const byAdm = (adm) => list.find((r) => r.values.admission_number === adm);
    assert.ok(byAdm('SEC1').errors.some((e) => e.code === 'SECTION_NOT_IN_CLASS'));
    assert.ok(byAdm('SEC2').errors.length === 0, JSON.stringify(byAdm('SEC2').errors));
    assert.strictEqual(byAdm('SEC2').values.section_id, form1A);
    assert.ok(byAdm('SEC3').errors.some((e) => e.code === 'SECTION_NOT_IN_CLASS'));
  });

  it('keeps source values and applies faculty corrections with history', async () => {
    const id = await openPreview(['COR1,Doe,Jane,Form 9,']);
    let list = await rows(id);
    assert.ok(list[0].errors.some((e) => e.code === 'UNKNOWN_CLASS'));

    const res = await request(base())
      .put(`/api/admin/students/import/preview/${id}/rows/2`)
      .set(H(tokenA))
      .send({ values: { class: 'Form 1', section: 'A' } });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.row.errors.length, 0, JSON.stringify(res.body.row.errors));
    assert.strictEqual(res.body.row.values.class_id, form1);
    assert.deepStrictEqual(res.body.row.source_values, ['COR1', 'Doe', 'Jane', 'Form 9', '']);
    assert.strictEqual(res.body.row.corrections.length, 1);
    assert.strictEqual(res.body.row.corrections[0].values.class, 'Form 1');

    const persisted = testDb.prepare('SELECT source_values, corrections FROM student_import_preview_rows WHERE preview_id = ? AND row_number = 2').get(id);
    assert.ok(persisted.corrections.includes('Form 1'));
    assert.ok(persisted.source_values.includes('Form 9'));
  });

  it('excludes and restores rows, updating the counts', async () => {
    const id = await openPreview(['EXC1,Doe,Jane,Form 9,', 'OK1,Doe,John,Form 1,A']);
    let excl = await request(base()).post(`/api/admin/students/import/preview/${id}/rows/2/exclude`).set(H(tokenA)).send({});
    assert.strictEqual(excl.status, 200, JSON.stringify(excl.body));
    assert.strictEqual(excl.body.impact.excluded_count, 1);
    assert.strictEqual(excl.body.impact.blocked_count, 0);
    assert.strictEqual(excl.body.impact.can_confirm, true);

    const again = await request(base()).post(`/api/admin/students/import/preview/${id}/rows/2/include`).set(H(tokenA)).send({});
    assert.strictEqual(again.body.impact.blocked_count, 1);
    assert.strictEqual(again.body.impact.can_confirm, false);
  });

  it('revalidation reflects the latest database state', async () => {
    const id = await openPreview(['NEW1,Doe,Jane,Form 1,']);
    let list = await rows(id);
    assert.strictEqual(list[0].warnings.some((w) => w.code === 'EXISTING_STUDENT'), false);

    testDb.prepare("INSERT INTO students (admission_number, surname, first_name, class_id, password_hash) VALUES ('NEW1', 'Doe', 'Jane', ?, '$2a$10$x')").run(form1);
    await validate(id);
    list = await rows(id);
    assert.ok(list[0].warnings.some((w) => w.code === 'EXISTING_STUDENT'));
    assert.ok(list[0].matched_student_id > 0);
  });
});

describe('M2.2.4 import modes and student preservation', () => {
  it('add only inserts new students and never overwrites existing ones', async () => {
    const id = await openPreview(['ADD1,Doe,Jane,Form 1,A', 'ADD2,Doe,John,Form 1,A']);
    await setMode(id, 'add_only');
    const res = await confirm(id, 'add_only', 'key-add-1');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.inserted, 2);
    assert.strictEqual(res.body.updated, 0);
    assert.strictEqual(res.body.temporary_passwords.length, 2);
    const inserted = testDb.prepare("SELECT * FROM students WHERE admission_number = 'ADD1'").get();
    assert.strictEqual(inserted.password_reset, 1);
    assert.strictEqual(inserted.section_id, form1A);
  });

  it('add only treats existing admission numbers as conflicts and writes nothing', async () => {
    const before = testDb.prepare('SELECT COUNT(*) AS n FROM students').get().n;
    const id = await openPreview(['EX001,Changed,Name,Form 2,B']);
    await setMode(id, 'add_only');
    const res = await confirm(id, 'add_only', 'key-conflict');
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    assert.strictEqual(res.body.code, 'CONFLICTS_PRESENT');
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS n FROM students').get().n, before);
    assert.strictEqual(testDb.prepare("SELECT surname, class_id FROM students WHERE admission_number = 'EX001'").get().surname, 'Existing');
  });

  it('update only preserves identity, auth state and history while updating profile fields', async () => {
    const before = testDb.prepare("SELECT * FROM students WHERE admission_number = 'EX001'").get();
    const id = await openPreview(['EX001,Updated,Evie,Form 2,B', 'NEWIN,New,Person,Form 1,']);
    const res = await confirm(id, 'update_only', 'key-update');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.updated, 1);
    assert.strictEqual(res.body.inserted, 0);
    assert.strictEqual(res.body.skipped, 1);
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) AS n FROM students WHERE admission_number = 'NEWIN'").get().n, 0);

    const after = testDb.prepare("SELECT * FROM students WHERE admission_number = 'EX001'").get();
    assert.strictEqual(after.id, before.id);
    assert.strictEqual(after.password_hash, before.password_hash);
    assert.strictEqual(after.password_reset, before.password_reset);
    assert.strictEqual(after.active, before.active);
    assert.strictEqual(after.active_token, before.active_token);
    assert.strictEqual(after.active_login_at, before.active_login_at);
    assert.strictEqual(after.created_at, before.created_at);
    assert.strictEqual(after.surname, 'Updated');
    assert.strictEqual(after.first_name, 'Evie');
    assert.strictEqual(after.class_id, form2);
  });

  it('add and update inserts unmatched and updates matched admission numbers', async () => {
    const id = await openPreview(['EX001,Mixed,Eve,Form 1,A', 'MIX1,Mixed,New,Form 1,A']);
    const res = await confirm(id, 'add_update', 'key-mixed');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.inserted, 1);
    assert.strictEqual(res.body.updated, 1);
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) AS n FROM students WHERE admission_number = 'MIX1'").get().n, 1);
    assert.strictEqual(testDb.prepare("SELECT surname FROM students WHERE admission_number = 'EX001'").get().surname, 'Mixed');
  });

  it('reports the impact summary for each mode before confirmation', async () => {
    const id = await openPreview(['EX001,Existing,Eve,Form 1,A', 'IMP1,New,Person,Form 1,A']);
    for (const [mode, expected] of [['add_only', { insert_count: 1, update_count: 0, conflict_count: 1 }], ['update_only', { insert_count: 0, update_count: 1, skipped_count: 1 }], ['add_update', { insert_count: 1, update_count: 1 }]]) {
      const res = await request(base()).get(`/api/admin/students/import/preview/${id}/summary`).set(H(tokenA)).query({ mode });
      assert.strictEqual(res.status, 200, JSON.stringify(res.body));
      for (const [key, value] of Object.entries(expected)) assert.strictEqual(res.body.impact[key], value, `${mode}.${key}`);
    }
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) AS n FROM students WHERE admission_number = 'IMP1'").get().n, 0);
  });
});

describe('M2.2.5 confirmation, transactions and idempotency', () => {
  it('requires an explicit confirmation flag, a key and prior validation', async () => {
    const raw = await createPreview();
    await upload(raw, ['admission_number,surname,first_name', 'CF2,Doe,John']);
    const notValidated = await confirm(raw, 'add_only', 'k2');
    assert.strictEqual(notValidated.status, 409);
    assert.strictEqual(notValidated.body.code, 'NOT_VALIDATED');

    testDb.prepare('DELETE FROM student_import_preview_rows WHERE preview_id = ?').run(raw);
    testDb.prepare('DELETE FROM student_import_preview_columns WHERE preview_id = ?').run(raw);
    testDb.prepare('DELETE FROM student_import_previews WHERE id = ?').run(raw);

    const id = await openPreview(['CF1,Doe,Jane,Form 1,A']);
    const noFlag = await request(base()).post(`/api/admin/students/import/preview/${id}/confirm`).set(H(tokenA)).send({ idempotency_key: 'k1', mode: 'add_only' });
    assert.strictEqual(noFlag.status, 400);
    assert.strictEqual(noFlag.body.code, 'CONFIRMATION_REQUIRED');

    const noKey = await request(base()).post(`/api/admin/students/import/preview/${id}/confirm`).set(H(tokenA)).send({ confirm: true, mode: 'add_only' });
    assert.strictEqual(noKey.status, 400);
    assert.strictEqual(noKey.body.code, 'IDEMPOTENCY_KEY_REQUIRED');
  });

  it('enforces ownership and expiry', async () => {
    const id = await openPreview(['OWN1,Doe,Jane,Form 1,A']);
    const other = await confirm(id, 'add_only', 'key-other', tokenB);
    assert.strictEqual(other.status, 403);

    testDb.prepare("UPDATE student_import_previews SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    const expired = await confirm(id, 'add_only', 'key-expired');
    assert.strictEqual(expired.status, 410);
    assert.strictEqual(expired.body.code, 'PREVIEW_EXPIRED');
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) AS n FROM students WHERE admission_number = 'OWN1'").get().n, 0);
  });

  it('rejects stale validation without writing', async () => {
    const id = await openPreview(['ST1,Doe,Jane,Form 1,A']);
    setMode(id, 'add_update');
    testDb.prepare("INSERT INTO students (admission_number, surname, first_name, class_id, password_hash) VALUES ('ST1', 'Other', 'Student', ?, '$2a$10$y')").run(form1);
    const res = await confirm(id, 'add_update', 'key-stale');
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    assert.strictEqual(res.body.code, 'STALE_PREVIEW');
    assert.strictEqual(testDb.prepare("SELECT surname FROM students WHERE admission_number = 'ST1'").get().surname, 'Other');
  });

  it('replays a repeated confirmation key without duplicating students', async () => {
    const id = await openPreview(['IDEM1,Doe,Jane,Form 1,A']);
    const first = await confirm(id, 'add_only', 'key-idem');
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));
    const second = await confirm(id, 'add_only', 'key-idem');
    assert.strictEqual(second.status, 200, JSON.stringify(second.body));
    assert.strictEqual(second.body.replayed, true);
    assert.strictEqual(second.body.import_id, first.body.import_id);
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) AS n FROM students WHERE admission_number = 'IDEM1'").get().n, 1);
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS n FROM student_import_runs WHERE preview_id = ?').get(id).n, 1);

    const differentKey = await confirm(id, 'add_only', 'key-idem-2');
    assert.strictEqual(differentKey.status, 409);
    assert.strictEqual(differentKey.body.code, 'ALREADY_CONFIRMED');
  });

  it('does not allow the same key to confirm a different preview', async () => {
    const first = await openPreview(['KEYA,Doe,Jane,Form 1,A']);
    const a = await confirm(first, 'add_only', 'shared-key');
    assert.strictEqual(a.status, 200, JSON.stringify(a.body));
    const second = await openPreview(['KEYB,Doe,John,Form 1,A']);
    const b = await confirm(second, 'add_only', 'shared-key');
    assert.strictEqual(b.status, 409);
    assert.strictEqual(b.body.code, 'IDEMPOTENCY_KEY_REUSED');
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) AS n FROM students WHERE admission_number = 'KEYB'").get().n, 0);
  });

  it('rolls back the whole import on a database failure and records the failure', async () => {
    const id = await openPreview(['RB1,Doe,Jane,Form 1,A', 'RB2,Doe,John,Form 1,A']);
    const before = testDb.prepare('SELECT COUNT(*) AS n FROM students').get().n;
    testDb.exec("CREATE TRIGGER audit_block_second BEFORE INSERT ON students WHEN NEW.admission_number = 'RB2' BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    try {
      const res = await confirm(id, 'add_only', 'key-rollback');
      assert.strictEqual(res.status, 500, JSON.stringify(res.body));
      assert.strictEqual(res.body.code, 'IMPORT_FAILED');
    } finally {
      testDb.exec('DROP TRIGGER audit_block_second');
    }
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS n FROM students').get().n, before);
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) AS n FROM students WHERE admission_number = 'RB1'").get().n, 0);
    const preview = testDb.prepare('SELECT status, confirmed_at FROM student_import_previews WHERE id = ?').get(id);
    assert.notStrictEqual(preview.status, 'confirmed');
    assert.strictEqual(preview.confirmed_at, null);
    const run = testDb.prepare('SELECT status, error_message FROM student_import_runs WHERE preview_id = ?').get(id);
    assert.strictEqual(run.status, 'failed');
    assert.ok(!/SqliteError|RAISE|node_modules/.test(run.error_message));
  });

  it('serialises duplicate concurrent confirmations into a single import', async () => {
    const id = await openPreview(['RACE1,Doe,Jane,Form 1,A']);
    const [first, second] = await Promise.all([confirm(id, 'add_only', 'key-race'), confirm(id, 'add_only', 'key-race')]);
    const statuses = [first.status, second.status].sort();
    assert.deepStrictEqual(statuses, [200, 200]);
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) AS n FROM students WHERE admission_number = 'RACE1'").get().n, 1);
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS n FROM student_import_runs WHERE preview_id = ?').get(id).n, 1);
    const ids = new Set([first.body.import_id, second.body.import_id]);
    assert.strictEqual(ids.size, 1);
  });

  it('implements a large import within the supported limits', async () => {
    const lines = [];
    for (let i = 1; i <= 250; i += 1) lines.push(`PERF${String(i).padStart(4, '0')},Perf,Student${i},Form 1,A`);
    const uploadStart = Date.now();
    const id = await openPreview(lines);
    const validateMs = Date.now() - uploadStart;
    const confirmStart = Date.now();
    const res = await confirm(id, 'add_only', 'key-perf');
    const confirmMs = Date.now() - confirmStart;
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.inserted, 250);
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) AS n FROM students WHERE admission_number LIKE 'PERF%'").get().n, 250);
    // Generous ceiling: this measures real throughput, not a micro-benchmark.
    assert.ok(validateMs < 30000, `validation took ${validateMs}ms`);
    assert.ok(confirmMs < 120000, `confirmation took ${confirmMs}ms`);
    console.log(`      perf: rows=250 upload+validate=${validateMs}ms confirm=${confirmMs}ms (${Math.round(confirmMs / 250)}ms/row)`);
  });

  it('exposes the completed result for review and audits counts', async () => {
    const id = await openPreview(['RES1,Doe,Jane,Form 1,A']);
    const res = await confirm(id, 'add_only', 'key-review');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const review = await request(base()).get(`/api/admin/students/import/preview/${id}/result`).set(H(tokenA));
    assert.strictEqual(review.status, 200, JSON.stringify(review.body));
    assert.strictEqual(review.body.preview.status, 'confirmed');
    assert.strictEqual(review.body.result.inserted, 1);
    assert.strictEqual(review.body.summary.inserted, 1);
    const run = testDb.prepare('SELECT * FROM student_import_runs WHERE preview_id = ?').get(id);
    assert.strictEqual(run.faculty_id, adminAId);
    assert.strictEqual(run.mode, 'add_only');
    assert.strictEqual(run.status, 'completed');
    assert.strictEqual(run.inserted_count, 1);
    assert.ok(run.completed_at);
    assert.ok(!/password|token|jwt/i.test(run.summary || ''));
  });
});
