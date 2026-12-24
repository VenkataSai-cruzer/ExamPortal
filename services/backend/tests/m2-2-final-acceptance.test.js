'use strict';

/**
 * M2.2 final remediation regression suite.
 *
 * Covers ACC-1 (exact frontend API paths), ACC-2 (real cancellation),
 * ACC-7 (failed-attempt audit history), ACC-5 (exam/import mutual exclusion)
 * and the staging run-table migration that makes the audit history possible.
 */

const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const express = require('express');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'm2-2-final-acceptance-secret-32!!';

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-m2-2-final-'));
const STAGING_DIR = path.join(TEMP_DIR, 'staging');
process.env.CBT_IMPORT_STAGING_DIR = STAGING_DIR;

const SCHEMA_SQL = fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'schema.sql'), 'utf8');
const testDb = new Database(path.join(TEMP_DIR, 'cbt.db'));
testDb.pragma('journal_mode = WAL');
testDb.pragma('foreign_keys = ON');
testDb.exec(SCHEMA_SQL);
testDb.exec('ALTER TABLE students ADD COLUMN section_id INTEGER REFERENCES sections(id)');
const previewSchema = require('../src/db/previewSchema');
previewSchema.ensurePreviewTables(testDb);

testDb.prepare(
  "INSERT INTO admin (username, password_hash, role, active, full_name, school_name) VALUES ('final-a', '$2a$10$abcdefghijklmnopqrstuv', 'admin', 1, 'Faculty A', 'School')"
).run();
testDb.prepare(
  "INSERT INTO admin (username, password_hash, role, active, full_name, school_name) VALUES ('final-b', '$2a$10$abcdefghijklmnopqrstuv', 'teacher', 1, 'Faculty B', 'School')"
).run();
const adminAId = testDb.prepare("SELECT id FROM admin WHERE username = 'final-a'").get().id;
const adminBId = testDb.prepare("SELECT id FROM admin WHERE username = 'final-b'").get().id;

testDb.prepare("INSERT INTO classes (name) VALUES ('Form 1')").run();
const form1 = testDb.prepare("SELECT id FROM classes WHERE name = 'Form 1'").get().id;
const existingSubject = testDb.prepare('SELECT id FROM subjects ORDER BY id LIMIT 1').get();
const subjectId = existingSubject
  ? existingSubject.id
  : testDb.prepare("INSERT INTO subjects (name) VALUES ('Mathematics')").run().lastInsertRowid;

const auth = require('../src/middleware/auth');
auth.setDb(testDb);
const router = require('../src/routes/admin/studentImportPreview');
router.setDb(testDb);
const importActivity = require('../src/services/importActivity');

const app = express();
app.use(express.json());
app.use('/api/admin/students/import', router);

const tokenA = auth.signToken({ id: adminAId, role: 'admin' });
const tokenB = auth.signToken({ id: adminBId, role: 'teacher' });
const H = (t) => ({ Authorization: `Bearer ${t}` });

let server;
before(() => {
  server = http.createServer(app);
  return new Promise((resolve) => server.listen(0, resolve));
});

beforeEach(() => {
  importActivity.endImport(1);
  testDb.prepare('DELETE FROM student_import_runs').run();
  testDb.prepare('DELETE FROM student_import_preview_rows').run();
  testDb.prepare('DELETE FROM student_import_preview_columns').run();
  testDb.prepare('DELETE FROM student_import_previews').run();
  testDb.prepare('DELETE FROM exam_attempts').run();
  testDb.prepare('DELETE FROM device_sessions').run();
  testDb.prepare('DELETE FROM students').run();
  fs.rmSync(STAGING_DIR, { recursive: true, force: true });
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
const HEADER = 'admission_number,surname,first_name,class,section';

async function createPreview(token = tokenA) {
  const res = await request(base()).post('/api/admin/students/import/preview').set(H(token)).send({ filename: 'students.csv', source_format: 'csv' });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  return res.body.preview_id;
}
async function upload(id, lines, token = tokenA) {
  const res = await request(base()).post(`/api/admin/students/import/preview/${id}/source`).set(H(token)).attach('file', csv(lines), 'students.csv');
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  return res.body;
}
async function validate(id, token = tokenA) {
  const res = await request(base()).post(`/api/admin/students/import/preview/${id}/validate`).set(H(token)).send({});
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body;
}
async function openPreview(lines = ['NEW1,Doe,Jane,Form 1,'], token = tokenA) {
  const id = await createPreview(token);
  await upload(id, [HEADER, ...lines], token);
  await validate(id, token);
  return id;
}
function confirm(id, key, mode = 'add_only', token = tokenA) {
  return request(base()).post(`/api/admin/students/import/preview/${id}/confirm`).set(H(token)).send({ confirm: true, mode, idempotency_key: key });
}
function cancel(id, token = tokenA) {
  return request(base()).post(`/api/admin/students/import/preview/${id}/cancel`).set(H(token)).send({});
}
function runsFor(previewId) {
  return testDb.prepare('SELECT * FROM student_import_runs WHERE preview_id = ? ORDER BY id').all(previewId);
}

// ---------------------------------------------------------------------------
// ACC-1 — exact, centralized frontend API paths
// ---------------------------------------------------------------------------
describe('ACC-1 frontend import API paths', () => {
  const helperPath = path.join(__dirname, '..', '..', '..', 'apps', 'teacher', 'src', 'api', 'studentImport.ts');
  const pagePath = path.join(__dirname, '..', '..', '..', 'apps', 'teacher', 'src', 'pages', 'admin', 'StudentImport.tsx');

  it('declares the single correct base path', () => {
    const src = fs.readFileSync(helperPath, 'utf8');
    assert.match(src, /export const STUDENT_IMPORT_BASE = '\/admin\/students\/import';/);
    assert.match(src, /const DOUBLED_ADMIN_PREFIX = '\/admin\/admin';/);
    assert.strictEqual(src.includes("'/admin/admin/students"), false, 'no doubled path may be defined');
  });

  it('builds exact request paths and refuses the doubled admin prefix', () => {
    const src = fs.readFileSync(helperPath, 'utf8');
    const basePath = src.match(/export const STUDENT_IMPORT_BASE = '([^']+)'/)[1];
    const doubled = src.match(/const DOUBLED_ADMIN_PREFIX = '([^']+)'/)[1];
    const fnSource = src.match(/export function importPath[\s\S]*?\n}/)[0]
      .replace('export ', '')
      .replace(/: string/g, '');
    // eslint-disable-next-line no-new-func
    const importPath = new Function('STUDENT_IMPORT_BASE', 'DOUBLED_ADMIN_PREFIX', `${fnSource}\n return importPath;`)(basePath, doubled);

    assert.strictEqual(importPath(), '/admin/students/import');
    assert.strictEqual(importPath('/preview'), '/admin/students/import/preview');
    assert.strictEqual(importPath('/preview/7/source'), '/admin/students/import/preview/7/source');
    assert.throws(() => importPath('/admin/students/import/preview'), /invalid student import path/i);
    assert.throws(() => importPath('/preview/x/admin/admin'), /invalid student import path/i);
  });

  it('the wizard never builds an API path itself', () => {
    const src = fs.readFileSync(pagePath, 'utf8');
    assert.strictEqual(src.includes('/students/import'), false, 'literal import paths are not allowed in the page');
    assert.strictEqual(src.includes('admin/admin'), false);
    assert.strictEqual(/api\.(get|post|put|delete)\(/.test(src), false, 'the page must call the helper, not axios directly');
    assert.ok(src.includes('studentImportApi.cancel'), 'cancellation must go through the shared client');
    assert.ok(src.includes('data-testid="cancel-import"'), 'an accessible cancel control must exist');
  });

  it('no frontend source file contains a doubled admin path', () => {
    const root = path.join(__dirname, '..', '..', '..', 'apps', 'teacher', 'src');
    const offenders = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|js|jsx)$/.test(entry.name) && fs.readFileSync(full, 'utf8').includes('/admin/admin/')) offenders.push(full);
      }
    };
    walk(root);
    assert.deepStrictEqual(offenders, []);
  });
});

// ---------------------------------------------------------------------------
// ACC-7 — failed attempts stay auditable
// ---------------------------------------------------------------------------
describe('ACC-7 failed-import audit history', () => {
  it('keeps the failed attempt and appends a completed attempt on same-key retry', async () => {
    const id = await openPreview(['RB1,Roll,Back,Form 1,', 'RB2,Roll,Back2,Form 1,']);
    testDb.exec("CREATE TRIGGER t_block BEFORE INSERT ON students WHEN NEW.admission_number='RB2' BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    let failed;
    try { failed = await confirm(id, 'key-retry'); } finally { testDb.exec('DROP TRIGGER t_block'); }
    assert.strictEqual(failed.status, 500, JSON.stringify(failed.body));

    const afterFailure = runsFor(id);
    assert.strictEqual(afterFailure.length, 1);
    assert.strictEqual(afterFailure[0].status, 'failed');
    assert.strictEqual(afterFailure[0].attempt_number, 1);
    assert.strictEqual(afterFailure[0].confirmation_key, 'key-retry');

    const retry = await confirm(id, 'key-retry');
    assert.strictEqual(retry.status, 200, JSON.stringify(retry.body));
    assert.strictEqual(retry.body.replayed, false);
    assert.strictEqual(retry.body.inserted, 2);

    const history = runsFor(id);
    assert.strictEqual(history.length, 2, 'the failed attempt must remain in history');
    assert.strictEqual(history[0].status, 'failed');
    assert.strictEqual(history[0].attempt_number, 1);
    assert.strictEqual(history[1].status, 'completed');
    assert.strictEqual(history[1].attempt_number, 2);

    const replay = await confirm(id, 'key-retry');
    assert.strictEqual(replay.status, 200);
    assert.strictEqual(replay.body.replayed, true);
    assert.strictEqual(replay.body.run_id, history[1].id, 'replay must return the completed attempt');
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) n FROM students').get().n, 3);
  });

  it('the result endpoint reports the completed attempt, not the failed one', async () => {
    const id = await openPreview(['RB3,Roll,Back3,Form 1,']);
    testDb.exec("CREATE TRIGGER t_block3 BEFORE INSERT ON students WHEN NEW.admission_number='RB3' BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    try { await confirm(id, 'key-result'); } finally { testDb.exec('DROP TRIGGER t_block3'); }
    await confirm(id, 'key-result');
    const res = await request(base()).get(`/api/admin/students/import/preview/${id}/result`).set(H(tokenA));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.result.status, 'completed');
    assert.strictEqual(res.body.result.inserted, 1);
    assert.strictEqual(res.body.result.attempt_number, 2);
  });

  it('concurrent same-key confirmations both succeed with one write and one completed run', async () => {
    const id = await openPreview(['RACE,One,Row,Form 1,']);
    const [a, b] = await Promise.all([confirm(id, 'key-race'), confirm(id, 'key-race')]);
    assert.deepStrictEqual([a.status, b.status], [200, 200], JSON.stringify([a.body, b.body]));
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) n FROM students WHERE admission_number='RACE'").get().n, 1);
    const completed = runsFor(id).filter((r) => r.status === 'completed');
    assert.strictEqual(completed.length, 1);
  });

  it('run history is durable across a new database connection', async () => {
    const id = await openPreview(['DUR1,Durable,Row,Form 1,']);
    const done = await confirm(id, 'key-durable');
    assert.strictEqual(done.status, 200, JSON.stringify(done.body));
    const other = new Database(path.join(TEMP_DIR, 'cbt.db'), { readonly: true });
    try {
      const rows = other.prepare('SELECT COUNT(*) n FROM student_import_runs').get().n;
      assert.ok(rows >= 1);
      const uniqueIndexes = other.prepare("SELECT name FROM pragma_index_list('student_import_runs') WHERE \"unique\" = 1").all().map((r) => r.name);
      assert.ok(uniqueIndexes.includes('idx_import_runs_completed_key'), JSON.stringify(uniqueIndexes));
    } finally {
      other.close();
    }
  });
});

describe('ACC-7 run-table migration from the legacy UNIQUE schema', () => {
  it('rebuilds the legacy unique constraint into a completed-only reservation', () => {
    const legacy = new Database(path.join(TEMP_DIR, 'legacy-runs.db'));
    try {
      legacy.pragma('foreign_keys = ON');
      legacy.exec(SCHEMA_SQL);
      previewSchema.ensurePreviewTables(legacy);
      legacy.prepare("INSERT INTO admin (id, username, password_hash, role, active) VALUES (1, 'legacy', '$2a$10$x', 'admin', 1)").run();
      legacy.prepare("INSERT INTO student_import_previews (creator_id, filename, source_format, status, mode, expires_at) VALUES (1, 'legacy.csv', 'csv', 'validated', 'import', '2099-01-01T00:00:00.000Z')").run();
      // Recreate the pre-remediation table shape.
      legacy.exec('DROP TABLE student_import_runs');
      legacy.exec(`
CREATE TABLE student_import_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  preview_id INTEGER NOT NULL REFERENCES student_import_previews(id) ON DELETE CASCADE,
  faculty_id INTEGER NOT NULL REFERENCES admin(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  confirmation_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('completed','failed')),
  inserted_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  excluded_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  error_message TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);`);
      legacy.prepare("INSERT INTO student_import_runs (preview_id, faculty_id, mode, confirmation_key, status, failed_count, error_message) VALUES (1, 1, 'add_only', 'legacy-key', 'failed', 3, 'IMPORT_FAILED: import rolled back')").run();

      previewSchema.ensurePreviewTables(legacy);

      const attempts = legacy.prepare("SELECT attempt_number, status FROM student_import_runs WHERE confirmation_key = 'legacy-key' ORDER BY id").all();
      assert.deepStrictEqual(attempts.map((r) => r.status), ['failed']);
      assert.strictEqual(attempts[0].attempt_number, 1);

      // A completed row may share the key with the preserved failed attempt.
      legacy.prepare("INSERT INTO student_import_runs (preview_id, faculty_id, mode, confirmation_key, attempt_number, status, inserted_count) VALUES (1, 1, 'add_only', 'legacy-key', 2, 'completed', 3)").run();
      const all = legacy.prepare("SELECT status, attempt_number FROM student_import_runs WHERE confirmation_key = 'legacy-key' ORDER BY id").all();
      assert.deepStrictEqual(all.map((r) => `${r.status}:${r.attempt_number}`), ['failed:1', 'completed:2']);
      assert.throws(
        () => legacy.prepare("INSERT INTO student_import_runs (preview_id, faculty_id, mode, confirmation_key, attempt_number, status) VALUES (1, 1, 'add_only', 'legacy-key', 3, 'completed')").run(),
        /UNIQUE/
      );
    } finally {
      legacy.close();
    }
  });
});

// ---------------------------------------------------------------------------
// ACC-2 / D — cancellation and preview lifecycle
// ---------------------------------------------------------------------------
describe('ACC-2 cancellation and preview lifecycle', () => {
  it('cancels, removes the staged file and frees the single-active-preview slot', async () => {
    const id = await openPreview(['CN1,Cancel,Me,Form 1,']);
    const staged = testDb.prepare('SELECT staged_file_name FROM student_import_previews WHERE id = ?').get(id).staged_file_name;
    assert.ok(staged);
    const stagedFiles = () => {
      const out = [];
      const walk = (dir) => {
        if (!fs.existsSync(dir)) return;
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, e.name);
          if (e.isDirectory()) walk(full); else out.push(full);
        }
      };
      walk(STAGING_DIR);
      return out;
    };
    assert.strictEqual(stagedFiles().length, 1);

    const res = await cancel(id);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.status, 'cancelled');
    assert.strictEqual(testDb.prepare('SELECT status FROM student_import_previews WHERE id = ?').get(id).status, 'cancelled');
    assert.strictEqual(stagedFiles().length, 0);

    const next = await request(base()).post('/api/admin/students/import/preview').set(H(tokenA)).send({ filename: 'next.csv', source_format: 'csv' });
    assert.strictEqual(next.status, 201, JSON.stringify(next.body));

    const again = await cancel(id);
    assert.strictEqual(again.status, 200);
    assert.strictEqual(again.body.replayed, true);
  });

  it('refuses cancellation by another faculty member and after confirmation', async () => {
    const id = await openPreview(['CN2,Cancel,Other,Form 1,']);
    const other = await cancel(id, tokenB);
    assert.strictEqual(other.status, 403);
    assert.strictEqual(testDb.prepare('SELECT status FROM student_import_previews WHERE id = ?').get(id).status, 'validated');

    const done = await confirm(id, 'key-cancel-after');
    assert.strictEqual(done.status, 200);
    const after = await cancel(id);
    assert.strictEqual(after.status, 409);
    assert.strictEqual(after.body.code, 'ALREADY_CONFIRMED');
  });

  it('cancellation is refused while a confirmation is in flight and the import completes once', async () => {
    const id = await openPreview(Array.from({ length: 40 }, (_, i) => `CB${i},Busy,Row${i},Form 1,`));
    importActivity.beginImport(id);
    const during = await cancel(id);
    assert.strictEqual(during.status, 409);
    assert.strictEqual(during.body.code, 'CONFIRM_IN_PROGRESS');
    importActivity.endImport(id);
    const done = await confirm(id, 'key-during');
    assert.strictEqual(done.status, 200);
    assert.strictEqual(done.body.inserted, 40);
    assert.strictEqual(testDb.prepare('SELECT status FROM student_import_previews WHERE id = ?').get(id).status, 'confirmed');
  });

  it('a cancelled preview cannot be validated or confirmed', async () => {
    const id = await openPreview(['CN3,Cancel,Me3,Form 1,']);
    await cancel(id);
    const conf = await confirm(id, 'key-cancelled');
    assert.strictEqual(conf.status, 409);
    assert.strictEqual(conf.body.code, 'PREVIEW_CANCELLED');
    const val = await request(base()).post(`/api/admin/students/import/preview/${id}/validate`).set(H(tokenA)).send({});
    assert.ok([404, 409, 410].includes(val.status), String(val.status));
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) n FROM students WHERE admission_number='CN3'").get().n, 0);
    assert.strictEqual(runsFor(id).length, 0);
  });
});

// ---------------------------------------------------------------------------
// ACC-5 — imports and live examinations are mutually excluded
// ---------------------------------------------------------------------------
describe('ACC-5 exam and import mutual exclusion', () => {
  const examId = () => {
    const existing = testDb.prepare('SELECT id FROM exams ORDER BY id LIMIT 1').get();
    if (existing) return existing.id;
    return testDb.prepare(
      "INSERT INTO exams (title, subject_id, class_id, scheduled_date, scheduled_time) VALUES ('Guard Exam', ?, ?, '2026-01-01', '09:00')"
    ).run(subjectId, form1).lastInsertRowid;
  };

  it('refuses confirmation while an exam attempt is in progress', async () => {
    const id = await openPreview(['EXG1,Exam,Guard,Form 1,']);
    testDb.prepare(
      "INSERT INTO exam_attempts (exam_id, student_id, question_order, expires_at, status) VALUES (?, ?, '[]', '2099-01-01T00:00:00.000Z', 'in_progress')"
    ).run(examId(), testDb.prepare("SELECT id FROM students WHERE admission_number='EX001'").get().id);

    const blocked = await confirm(id, 'key-exam');
    assert.strictEqual(blocked.status, 409, JSON.stringify(blocked.body));
    assert.strictEqual(blocked.body.code, 'EXAM_IN_PROGRESS');
    assert.strictEqual(testDb.prepare("SELECT COUNT(*) n FROM students WHERE admission_number='EXG1'").get().n, 0);
    assert.strictEqual(testDb.prepare('SELECT status FROM student_import_previews WHERE id = ?').get(id).status, 'validated');
    assert.strictEqual(runsFor(id).length, 0);

    testDb.prepare("UPDATE exam_attempts SET status = 'submitted'").run();
    const allowed = await confirm(id, 'key-exam');
    assert.strictEqual(allowed.status, 200, JSON.stringify(allowed.body));
    assert.strictEqual(allowed.body.inserted, 1);
  });

  it('exposes a shared import-activity signal for the exam routes', () => {
    assert.strictEqual(importActivity.isImportRunning(), false);
    importActivity.beginImport(42);
    assert.strictEqual(importActivity.isImportRunning(), true);
    assert.strictEqual(importActivity.isPreviewConfirming(42), true);
    assert.strictEqual(importActivity.isPreviewConfirming(41), false);
    importActivity.endImport(42);
    assert.strictEqual(importActivity.isImportRunning(), false);
  });
});
