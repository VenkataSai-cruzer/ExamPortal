const testSpawnEnv = require('./helpers/spawnEnv');
'use strict';
// M2.2.2 remediation verification: PDF page boundaries/ambiguity, safe API
// errors, staged-file cleanup, malformed CSV, early limits and archive guards.
// Disposable database + temporary staging directory only.

const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const express = require('express');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'm2-2-2-remediation-secret-long-enough-32!!';

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-m2-2-2-fix-'));
const STAGING_DIR = path.join(TEMP_DIR, 'staging');
const TEMP_DB = path.join(TEMP_DIR, 'cbt.db');
process.env.CBT_IMPORT_STAGING_DIR = STAGING_DIR;

const testDb = new Database(TEMP_DB);
testDb.pragma('journal_mode = WAL');
testDb.pragma('foreign_keys = ON');
testDb.exec(fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'schema.sql'), 'utf8'));
require('../src/db/previewSchema').ensurePreviewTables(testDb);

const insertFaculty = testDb.prepare(
  "INSERT INTO admin (username, password_hash, role, active, full_name, school_name) VALUES (?, '$2a$10$abcdefghijklmnopqrstuv', 'admin', 1, ?, 'School')"
);
insertFaculty.run('fix-a', 'Fix A');
insertFaculty.run('fix-b', 'Fix B');
const adminAId = testDb.prepare("SELECT id FROM admin WHERE username = 'fix-a'").get().id;
const adminBId = testDb.prepare("SELECT id FROM admin WHERE username = 'fix-b'").get().id;

const auth = require('../src/middleware/auth');
auth.setDb(testDb);
const router = require('../src/routes/admin/studentImportPreview');
router.setDb(testDb);
const { sweepImportStaging, stagingRoot } = require('../src/services/importStaging');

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
  testDb.prepare('DELETE FROM student_import_preview_rows').run();
  testDb.prepare('DELETE FROM student_import_preview_columns').run();
  testDb.prepare('DELETE FROM student_import_previews').run();
  fs.rmSync(STAGING_DIR, { recursive: true, force: true });
});

after(() => {
  testDb.close();
  try { fs.rmSync(TEMP_DIR, { recursive: true, force: true }); } catch (_) {}
  if (server) server.close();
});

const base = () => `http://127.0.0.1:${server.address().port}`;
const csv = (lines) => Buffer.from(lines.join('\n'), 'utf8');

async function createPreview(token = tokenA) {
  const res = await request(base())
    .post('/api/admin/students/import/preview')
    .set(H(token))
    .send({ filename: 'pending.csv', source_format: 'csv' });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  return res.body.preview_id;
}

// The product allows one active preview per faculty member; tests that need more
// than one preview resolve the previous one first.
async function freshPreview(token = tokenA) {
  testDb.prepare('DELETE FROM student_import_previews WHERE creator_id = ?').run(token === tokenB ? adminBId : adminAId);
  fs.rmSync(STAGING_DIR, { recursive: true, force: true });
  return createPreview(token);
}

function upload(previewId, buffer, name, { token = tokenA, sheet } = {}) {
  let req = request(base())
    .post(`/api/admin/students/import/preview/${previewId}/source`)
    .set(H(token))
    .attach('file', buffer, name);
  if (sheet) req = req.field('sheet', String(sheet));
  return req;
}

function pdf(pages) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 20 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    pages.forEach((lines, index) => {
      if (index > 0) doc.addPage();
      lines.forEach((line) => doc.text(line, { lineGap: 2 }));
    });
    doc.end();
  });
}

function stagedFiles() {
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : [full];
    });
  };
  return walk(STAGING_DIR);
}

function assertSafeErrorBody(res) {
  const text = String(res.text || '');
  assert.strictEqual(res.status, 500);
  assert.match(res.headers['content-type'] || '', /application\/json/);
  assert.ok(['INTERNAL_ERROR', 'STAGING_FAILED'].includes(res.body.code), `unexpected error code ${res.body.code}`);
  assert.ok(res.body.error && !/select|sqlite|stack|at\s+\w+\s+\(/i.test(res.body.error));
  for (const leak of ['node_modules', 'SqliteError', 'E:\\', 'C:\\', '.js:', 'SELECT ', 'INSERT ', 'UPDATE ']) {
    assert.ok(!text.includes(leak), `response leaked "${leak}": ${text.slice(0, 300)}`);
  }
}

describe('M2.2.2 remediation', () => {
  // ---------------- FAIL-1 / FAIL-2: PDF page boundaries and ambiguity ----------------
  it('skips repeated page headers and reports them', async () => {
    const buffer = await pdf([
      ['admission_number,surname,first_name', 'P001,Alpha,Ava'],
      ['admission_number,surname,first_name', 'P002,Beta,Ben'],
    ]);
    const id = await createPreview();
    const res = await upload(id, buffer, 'two-pages.pdf');
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    assert.strictEqual(res.body.source.total_rows, 2, 'repeated header must not become a data row');
    const rows = testDb.prepare('SELECT source_values FROM student_import_preview_rows WHERE preview_id = ? ORDER BY row_number').all(id)
      .map((r) => JSON.parse(r.source_values));
    assert.deepStrictEqual(rows.map((r) => r[0]), ['P001', 'P002']);
    const warning = res.body.warnings.find((w) => w.code === 'REPEATED_HEADER_SKIPPED');
    assert.ok(warning, `expected REPEATED_HEADER_SKIPPED, got ${JSON.stringify(res.body.warnings)}`);
    assert.deepStrictEqual(warning.pages, [2]);
  });

  it('handles multiple page breaks with repeated headers', async () => {
    const header = 'admission_number,surname,first_name';
    const buffer = await pdf([
      [header, 'A1,One,Ann'],
      [header, 'A2,Two,Ben'],
      [header, 'A3,Three,Cid'],
    ]);
    const id = await createPreview();
    const res = await upload(id, buffer, 'three-pages.pdf');
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    assert.strictEqual(res.body.source.total_rows, 3);
    const warning = res.body.warnings.find((w) => w.code === 'REPEATED_HEADER_SKIPPED');
    assert.deepStrictEqual(warning.pages, [2, 3]);
  });

  it('keeps a legitimate student row that resembles the header', async () => {
    const buffer = await pdf([
      ['admission_number,surname,first_name', 'ID,LAST,FIRST'],
      ['admission_number,surname,first_name', 'P002,Beta,Ben'],
    ]);
    const id = await createPreview();
    const res = await upload(id, buffer, 'resembling.pdf');
    assert.strictEqual(res.status, 201);
    const rows = testDb.prepare('SELECT source_values FROM student_import_preview_rows WHERE preview_id = ? ORDER BY row_number').all(id)
      .map((r) => JSON.parse(r.source_values));
    // Page 2 starts with a header and is skipped; the page-1 data row survives
    // even though its values resemble header text.
    assert.deepStrictEqual(rows.map((r) => r[0]), ['ID', 'P002']);
  });

  it('preserves rows from a page with a missing or different header', async () => {
    const buffer = await pdf([
      ['admission_number,surname,first_name', 'P001,Alpha,Ava'],
      ['P002,Beta,Ben'],
    ]);
    const id = await createPreview();
    const res = await upload(id, buffer, 'no-header.pdf');
    assert.strictEqual(res.status, 201);
    const rows = testDb.prepare('SELECT source_values FROM student_import_preview_rows WHERE preview_id = ? ORDER BY row_number').all(id)
      .map((r) => JSON.parse(r.source_values));
    assert.deepStrictEqual(rows.map((r) => r[0]), ['P001', 'P002'], 'rows under a missing header must not be dropped');
  });

  it('flags ambiguous multi-column layouts and keeps the source text', async () => {
    const buffer = await pdf([['Admission Surname First'], ['P001 Alpha Ava'], ['P002 Beta Ben']]);
    const id = await createPreview();
    const res = await upload(id, buffer, 'ambiguous.pdf');
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    const ambiguous = res.body.warnings.find((w) => w.code === 'AMBIGUOUS_COLUMNS');
    assert.ok(ambiguous, `expected AMBIGUOUS_COLUMNS, got ${JSON.stringify(res.body.warnings)}`);
    assert.match(ambiguous.message, /CSV or XLSX/i);
    assert.ok(res.body.source.text_preview && res.body.source.text_preview.length > 0, 'source text must be preserved');
    const persisted = testDb.prepare('SELECT extraction_warnings, source_text_preview FROM student_import_previews WHERE id = ?').get(id);
    assert.match(persisted.extraction_warnings, /AMBIGUOUS_COLUMNS/);
    assert.ok(persisted.source_text_preview.length > 0);

    const reopened = await request(base())
      .get(`/api/admin/students/import/preview/${id}/source`)
      .set(H(tokenA));
    assert.strictEqual(reopened.status, 200);
    assert.ok(reopened.body.warnings.some((w) => w.code === 'AMBIGUOUS_COLUMNS'));
  });

  it('does not flag a clearly tabular PDF', async () => {
    const buffer = await pdf([['admission_number,surname,first_name', 'P001,Alpha,Ava']]);
    const id = await createPreview();
    const res = await upload(id, buffer, 'tabular.pdf');
    assert.strictEqual(res.status, 201);
    assert.deepStrictEqual(res.body.warnings, []);
  });

  // ---------------- RISK-1: malformed CSV ----------------
  it('rejects unterminated quoted fields', async () => {
    const id = await createPreview();
    const res = await upload(id, Buffer.from('admission_number,surname\n"A1,Doe\n'), 'bad.csv');
    assert.strictEqual(res.status, 400);
    assert.strictEqual(res.body.code, 'MALFORMED_CSV');
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ?').get(id).c, 0);
  });

  it('still parses escaped quotes, embedded newlines and quoted delimiters', async () => {
    const id = await createPreview();
    const res = await upload(id, csv([
      'admission_number,surname,first_name',
      '"A1","Ann ""A"" Lee","May, Jr."',
      'A2,"Multi\nLine",Kim',
    ]), 'valid.csv');
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    const rows = testDb.prepare('SELECT source_values FROM student_import_preview_rows WHERE preview_id = ? ORDER BY row_number').all(id)
      .map((r) => JSON.parse(r.source_values));
    assert.strictEqual(rows[0][1], 'Ann "A" Lee');
    assert.strictEqual(rows[0][2], 'May, Jr.');
    assert.strictEqual(rows[1][1], 'Multi\nLine');
  });

  // ---------------- RISK-2: limits enforced during parsing ----------------
  it('accepts exactly the row and column limits and rejects one over', async () => {
    const columns = Array.from({ length: 100 }, (_, i) => `h${i}`);
    const okColumns = await createPreview();
    const atLimit = await upload(okColumns, csv([columns.join(','), 'x']), 'cols-ok.csv');
    assert.strictEqual(atLimit.status, 201, JSON.stringify(atLimit.body));

    const overColumns = await freshPreview();
    const tooManyColumns = await upload(overColumns, csv([[...columns, 'h100'].join(','), 'x']), 'cols-over.csv');
    assert.strictEqual(tooManyColumns.status, 400);
    assert.strictEqual(tooManyColumns.body.code, 'TOO_MANY_COLUMNS');

    const rowLines = ['a,b'];
    for (let i = 0; i < 5000; i += 1) rowLines.push(`${i},x`);
    const rowsOk = await freshPreview();
    const rowsAtLimit = await upload(rowsOk, csv(rowLines), 'rows-ok.csv');
    assert.strictEqual(rowsAtLimit.status, 201);
    assert.strictEqual(rowsAtLimit.body.source.total_rows, 5000);

    const rowsOver = await freshPreview();
    rowLines.push('5000,x');
    const tooManyRows = await upload(rowsOver, csv(rowLines), 'rows-over.csv');
    assert.strictEqual(tooManyRows.status, 400);
    assert.strictEqual(tooManyRows.body.code, 'TOO_MANY_ROWS');
  });

  // ---------------- RISK-3: archive / PDF resource guards ----------------
  it('rejects an XLSX archive with an unsafe compression ratio', async () => {
    // Minimal ZIP whose central directory declares a 500 MB expansion from 1 byte.
    const name = Buffer.from('xl/worksheets/sheet1.xml');
    const data = Buffer.from('x');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(0xffffffff, 14); // crc (irrelevant for the guard)
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(500 * 1024 * 1024, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(500 * 1024 * 1024, 24);
    central.writeUInt16LE(name.length, 28);

    const centralOffset = local.length + name.length + data.length;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(46 + name.length, 12);
    eocd.writeUInt32LE(centralOffset, 16);

    const buffer = Buffer.concat([local, name, data, central, name, eocd]);
    const id = await createPreview();
    const res = await upload(id, buffer, 'bomb.xlsx');
    assert.strictEqual(res.status, 400, JSON.stringify(res.body));
    assert.strictEqual(res.body.code, 'SUSPICIOUS_ARCHIVE');
    assert.strictEqual(stagedFiles().length, 0);
  });

  it('rejects a PDF over the page limit', async () => {
    const pages = [];
    for (let i = 0; i < 101; i += 1) pages.push([`page ${i + 1} admission_number,surname`]);
    const buffer = await pdf(pages);
    const id = await createPreview();
    const res = await upload(id, buffer, 'many-pages.pdf');
    assert.strictEqual(res.status, 400, JSON.stringify(res.body));
    assert.strictEqual(res.body.code, 'PDF_TOO_MANY_PAGES');
  });

  // ---------------- FAIL-3: safe error boundary ----------------
  it('returns safe JSON when preview creation fails', async () => {
    testDb.exec("CREATE TRIGGER fix_block_insert BEFORE INSERT ON student_import_previews BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    try {
      const res = await request(base())
        .post('/api/admin/students/import/preview')
        .set(H(tokenA))
        .send({ filename: 'x.csv', source_format: 'csv' });
      assertSafeErrorBody(res);
    } finally {
      testDb.exec('DROP TRIGGER fix_block_insert');
    }
  });

  it('returns safe JSON when source extraction storage fails and leaves no partial state', async () => {
    const id = await createPreview();
    testDb.exec("CREATE TRIGGER fix_block_update BEFORE UPDATE ON student_import_previews WHEN NEW.source_checksum IS NOT NULL BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    try {
      const res = await upload(id, csv(['admission_number,surname', 'A1,Doe']), 'students.csv');
      assertSafeErrorBody(res);
    } finally {
      testDb.exec('DROP TRIGGER fix_block_update');
    }
    assert.strictEqual(stagedFiles().length, 0, 'failed upload must not leave a staged file');
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ?').get(id).c, 0);
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS c FROM student_import_preview_columns WHERE preview_id = ?').get(id).c, 0);
  });

  it('returns safe JSON when reading the source fails', async () => {
    const id = await createPreview();
    await upload(id, csv(['admission_number,surname', 'A1,Doe']), 'students.csv');
    testDb.exec('ALTER TABLE student_import_preview_columns RENAME TO tmp_columns_backup');
    try {
      const res = await request(base())
        .get(`/api/admin/students/import/preview/${id}/source`)
        .set(H(tokenA));
      assertSafeErrorBody(res);
    } finally {
      testDb.exec('ALTER TABLE tmp_columns_backup RENAME TO student_import_preview_columns');
    }
  });

  it('returns safe JSON for mapping failures and rolls back completely', async () => {
    const id = await createPreview();
    await upload(id, csv(['admission_number,surname,first_name', 'A1,Doe,Jane']), 'students.csv');
    testDb.exec("CREATE TRIGGER fix_block_map BEFORE UPDATE OF destination_field ON student_import_preview_columns WHEN NEW.destination_field = 'other_name' BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    try {
      const res = await request(base())
        .put(`/api/admin/students/import/preview/${id}/mapping`)
        .set(H(tokenA))
        .send({ columns: [
          { ordinal: 0, destination_field: 'surname' },
          { ordinal: 1, destination_field: 'other_name' },
        ] });
      assertSafeErrorBody(res);
    } finally {
      testDb.exec('DROP TRIGGER fix_block_map');
    }
    const stored = testDb.prepare('SELECT destination_field FROM student_import_preview_columns WHERE preview_id = ? ORDER BY ordinal').all(id)
      .map((c) => c.destination_field);
    assert.deepStrictEqual(stored, ['admission_number', 'surname', 'first_name'], 'partial mapping write detected');
  });

  it('returns safe JSON when validation fails', async () => {
    const id = await createPreview();
    await upload(id, csv(['admission_number,surname', 'A1,Doe']), 'students.csv');
    testDb.exec("CREATE TRIGGER fix_block_validate BEFORE UPDATE OF status ON student_import_previews BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    try {
      const res = await request(base())
        .post(`/api/admin/students/import/preview/${id}/validate`)
        .set(H(tokenA));
      assertSafeErrorBody(res);
    } finally {
      testDb.exec('DROP TRIGGER fix_block_validate');
    }
    assert.strictEqual(testDb.prepare('SELECT status FROM student_import_previews WHERE id = ?').get(id).status, 'pending');
  });

  // ---------------- FAIL-4: staged-file cleanup ----------------
  describe('staging sweep', () => {
    const root = () => stagingRoot(testDb);
    const seedPreview = (id, { status = 'pending', expiresAt, staged = null } = {}) => {
      testDb.prepare(
        `INSERT INTO student_import_previews (id, creator_id, filename, source_format, status, mode, expires_at, staged_file_name)
         VALUES (?, ?, 'f.csv', 'csv', ?, 'import', ?, ?)`
      ).run(id, adminAId, status, expiresAt || new Date(Date.now() + 3600000).toISOString(), staged);
      const dir = path.join(root(), String(id));
      fs.mkdirSync(dir, { recursive: true });
      if (staged) fs.writeFileSync(path.join(root(), staged), 'data');
      return dir;
    };

    it('keeps active previews and removes only their unreferenced old files', async () => {
      const dir = seedPreview(1, { staged: '1/current.csv' });
      const old = path.join(dir, 'leftover.csv');
      fs.writeFileSync(old, 'x');
      const past = new Date(Date.now() - 2 * 3600 * 1000);
      fs.utimesSync(old, past, past);

      const result = sweepImportStaging({ db: testDb, logger: { warn() {} } });
      assert.strictEqual(result.removedFiles, 1);
      assert.ok(fs.existsSync(path.join(root(), '1/current.csv')), 'referenced file must survive');
      assert.ok(!fs.existsSync(old), 'stale unreferenced file should be removed');
      assert.strictEqual(testDb.prepare('SELECT status FROM student_import_previews WHERE id = 1').get().status, 'pending');
    });

    it('removes expired preview files, marks expiry and is idempotent', async () => {
      seedPreview(2, { expiresAt: '2000-01-01T00:00:00.000Z', staged: '2/old.csv' });
      const first = sweepImportStaging({ db: testDb, logger: { warn() {} } });
      assert.strictEqual(first.removedFiles, 1);
      assert.strictEqual(first.markedExpired, 1);
      assert.strictEqual(testDb.prepare('SELECT status FROM student_import_previews WHERE id = 2').get().status, 'expired');
      assert.ok(!fs.existsSync(path.join(root(), '2')), 'expired directory removed');
      const second = sweepImportStaging({ db: testDb, logger: { warn() {} } });
      assert.strictEqual(second.removedFiles, 0);
      assert.strictEqual(second.removedDirectories, 0);
    });

    it('removes orphaned and malformed directories without touching outside data', async () => {
      const orphanDir = path.join(root(), '99');
      fs.mkdirSync(orphanDir, { recursive: true });
      fs.writeFileSync(path.join(orphanDir, 'file.csv'), 'x');
      const malformed = path.join(root(), 'not-a-preview');
      fs.mkdirSync(malformed, { recursive: true });
      fs.writeFileSync(path.join(malformed, 'file.csv'), 'x');
      const outside = path.join(TEMP_DIR, 'outside.csv');
      fs.writeFileSync(outside, 'keep me');

      sweepImportStaging({ db: testDb, logger: { warn() {} } });
      assert.ok(!fs.existsSync(orphanDir));
      assert.ok(!fs.existsSync(malformed));
      assert.ok(fs.existsSync(outside), 'files outside the staging root must never be touched');
    });

    it('refuses to follow a tampered staged path outside the root', async () => {
      const outside = path.join(TEMP_DIR, 'outside-2.csv');
      fs.writeFileSync(outside, 'keep me');
      seedPreview(3, { expiresAt: '2000-01-01T00:00:00.000Z', staged: '../outside-2.csv' });
      sweepImportStaging({ db: testDb, logger: { warn() {} } });
      assert.ok(fs.existsSync(outside), 'traversal target must survive');
      assert.strictEqual(testDb.prepare('SELECT staged_file_name FROM student_import_previews WHERE id = 3').get().staged_file_name, null);
    });

    it('sweeps orphaned staged files during server startup', async () => {
      const { spawn } = require('child_process');
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-startup-sweep-'));
      const strayDir = path.join(dataDir, 'import-previews', '999');
      fs.mkdirSync(strayDir, { recursive: true });
      fs.writeFileSync(path.join(strayDir, 'stale.csv'), 'stale');
      const port = 3192;
      const proc = spawn('node', ['src/server.js'], {
        cwd: path.join(__dirname, '..'),
        env: { ...testSpawnEnv(), CBT_DATA_DIR: dataDir, CBT_IMPORT_STAGING_DIR: '', PORT: String(port), CBT_ADMIN_PASSWORD: 'audit12345' },
        stdio: 'ignore',
      });
      try {
        let healthy = false;
        for (let i = 0; i < 60; i += 1) {
          try {
            await request(`http://127.0.0.1:${port}`).get('/api/health');
            healthy = true;
            break;
          } catch (err) {
            await new Promise((r) => setTimeout(r, 250));
          }
        }
        assert.ok(healthy, 'server did not start');
        assert.strictEqual(fs.existsSync(strayDir), false, 'startup sweep must remove orphaned staged data');
      } finally {
        proc.kill();
        await new Promise((r) => setTimeout(r, 500));
        try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
      }
    });

    it('is safe when the staging root is missing', async () => {
      fs.rmSync(root(), { recursive: true, force: true });
      const result = sweepImportStaging({ db: testDb, logger: { warn() {} } });
      assert.strictEqual(result.skipped, true);
      assert.strictEqual(result.removedFiles, 0);
    });
  });

  // ---------------- Data preservation + ownership ----------------
  it('never writes to student records', async () => {
    testDb.prepare("INSERT INTO classes (name) VALUES ('JSS1')").run();
    const classId = testDb.prepare("SELECT id FROM classes WHERE name='JSS1'").get().id;
    testDb.prepare("INSERT INTO students (admission_number, surname, first_name, class_id, password_hash) VALUES ('SEED','Seed','Student',?,'x')").run(classId);
    const snapshot = () => JSON.stringify(testDb.prepare('SELECT * FROM students ORDER BY id').all());
    const before = snapshot();

    const id = await createPreview();
    await upload(id, csv(['admission_number,surname,first_name', 'SEED,Changed,Student', 'NEW1,New,Student']), 'students.csv');
    await request(base()).get(`/api/admin/students/import/preview/${id}/source`).set(H(tokenA));
    await request(base()).put(`/api/admin/students/import/preview/${id}/mapping`).set(H(tokenA))
      .send({ columns: [{ ordinal: 0, destination_field: 'admission_number' }] });
    assert.strictEqual(snapshot(), before);
  });

  it('keeps ownership enforcement for the new endpoints', async () => {
    const id = await createPreview();
    await upload(id, csv(['admission_number,surname', 'A1,Doe']), 'students.csv');
    const strangerRead = await request(base()).get(`/api/admin/students/import/preview/${id}/source`).set(H(tokenB));
    assert.strictEqual(strangerRead.status, 403);
    const strangerMap = await request(base()).put(`/api/admin/students/import/preview/${id}/mapping`).set(H(tokenB)).send({ columns: [] });
    assert.strictEqual(strangerMap.status, 403);
  });
});
