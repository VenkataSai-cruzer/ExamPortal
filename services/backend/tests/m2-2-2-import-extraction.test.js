'use strict';
// M2.2.2 — Student import file extraction, column mapping and staging.
// Runs entirely on a disposable database and a temporary upload directory.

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

process.env.JWT_SECRET = process.env.JWT_SECRET || 'm2-2-2-test-secret-long-enough-32-chars!!';

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-m2-2-2-'));
const STAGING_DIR = path.join(TEMP_DIR, 'staging');
const TEMP_DB = path.join(TEMP_DIR, 'cbt-m2-2-2.db');
process.env.CBT_IMPORT_STAGING_DIR = STAGING_DIR;

const testDb = new Database(TEMP_DB);
testDb.pragma('journal_mode = WAL');
testDb.pragma('foreign_keys = ON');
testDb.exec(fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'schema.sql'), 'utf8'));
require('../src/db/previewSchema').ensurePreviewTables(testDb);

const insertFaculty = testDb.prepare(
  "INSERT INTO admin (username, password_hash, role, active, full_name, school_name) VALUES (?, '$2a$10$abcdefghijklmnopqrstuv', 'admin', 1, ?, 'My School')"
);
insertFaculty.run('faculty-a', 'Faculty A');
insertFaculty.run('faculty-b', 'Faculty B');
const adminAId = testDb.prepare('SELECT id FROM admin WHERE username = ?').get('faculty-a').id;
const adminBId = testDb.prepare('SELECT id FROM admin WHERE username = ?').get('faculty-b').id;

const auth = require('../src/middleware/auth');
auth.setDb(testDb);
const router = require('../src/routes/admin/studentImportPreview');
router.setDb(testDb);

const app = express();
app.use(express.json());
app.use('/api/admin/students/import', router);

const tokenA = auth.signToken({ id: adminAId, role: 'admin' });
const tokenB = auth.signToken({ id: adminBId, role: 'admin' });
const authHeaders = (token) => ({ Authorization: `Bearer ${token}` });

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

async function createPreview(token = tokenA) {
  const res = await request(base())
    .post('/api/admin/students/import/preview')
    .set(authHeaders(token))
    .send({ filename: 'pending-upload.csv', source_format: 'csv' });
  assert.strictEqual(res.status, 201, `preview creation failed: ${JSON.stringify(res.body)}`);
  return res.body.preview_id;
}

function uploadSource(previewId, buffer, filename, extra = {}, token = tokenA) {
  let req = request(base())
    .post(`/api/admin/students/import/preview/${previewId}/source`)
    .set(authHeaders(token))
    .attach('file', buffer, filename);
  if (extra.sheet !== undefined) req = req.field('sheet', String(extra.sheet));
  return req;
}

const CSV_BASIC = [
  'admission_number,surname,first_name,other_name,class',
  'ADM001,Doe,Jane,Ann,JSS1',
  'ADM002,Smith,John,,JSS2',
  'ADM003,Lee,Kim,,JSS1',
].join('\r\n');

function csvBuffer(lines) {
  return Buffer.from(lines.join('\n'), 'utf8');
}

async function xlsxBuffer(sheets) {
  const workbook = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const worksheet = workbook.addWorksheet(sheet.name);
    sheet.rows.forEach((row) => worksheet.addRow(row));
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function pdfBuffer(lines) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 20 });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    lines.forEach((line) => doc.text(line, { lineGap: 2 }));
    doc.end();
  });
}

function imageOnlyPdfBuffer() {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 20 });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.rect(20, 20, 200, 120).fill('#cccccc');
    doc.end();
  });
}

function stagedFilesOnDisk() {
  if (!fs.existsSync(STAGING_DIR)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(STAGING_DIR)) {
    const full = path.join(STAGING_DIR, entry);
    if (fs.statSync(full).isDirectory()) count += fs.readdirSync(full).length;
  }
  return count;
}

describe('M2.2.2 — extraction, mapping and staging', () => {
  it('extracts a CSV and proposes an automatic mapping', async () => {
    const previewId = await createPreview();
    const res = await uploadSource(previewId, Buffer.from(CSV_BASIC, 'utf8'), 'students.csv');

    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    assert.strictEqual(res.body.source.format, 'csv');
    assert.strictEqual(res.body.source.total_rows, 3);
    assert.strictEqual(res.body.source.file_name, 'students.csv');
    assert.strictEqual(res.body.source.has_staged_file, true);

    const byHeader = Object.fromEntries(res.body.columns.map((c) => [c.source_header, c.destination_field]));
    assert.deepStrictEqual(byHeader, {
      admission_number: 'admission_number',
      surname: 'surname',
      first_name: 'first_name',
      other_name: 'other_name',
      class: 'class',
    });
    assert.deepStrictEqual(res.body.missing_required, []);
    assert.deepStrictEqual(res.body.duplicate_destinations, []);

    const stored = testDb.prepare('SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ?').get(previewId).c;
    assert.strictEqual(stored, 3);
    const firstRow = testDb.prepare('SELECT source_values FROM student_import_preview_rows WHERE preview_id = ? AND row_number = 2').get(previewId);
    assert.deepStrictEqual(JSON.parse(firstRow.source_values), ['ADM001', 'Doe', 'Jane', 'Ann', 'JSS1']);

    // Staging must never touch student records.
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS c FROM students').get().c, 0);
  });

  it('extracts XLSX and applies a defined sheet-selection policy', async () => {
    const previewId = await createPreview();
    const workbook = await xlsxBuffer([
      { name: 'Instructions', rows: [] },
      { name: 'Students', rows: [
        ['admission_number', 'surname', 'first_name'],
        ['X001', 'Alpha', 'Ava'],
        ['X002', 'Beta', 'Ben'],
      ] },
      { name: 'Extras', rows: [['admission_number', 'surname', 'first_name'], ['Y001', 'Gamma', 'Gus']] },
    ]);

    const res = await uploadSource(previewId, workbook, 'students.xlsx');
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    assert.strictEqual(res.body.source.format, 'xlsx');
    assert.deepStrictEqual(res.body.source.sheets, ['Instructions', 'Students', 'Extras']);
    assert.strictEqual(res.body.source.sheet, 'Students', 'first sheet with data must be selected by default');
    assert.strictEqual(res.body.source.total_rows, 2);

    const selected = await uploadSource(previewId, workbook, 'students.xlsx', { sheet: 'Extras' });
    assert.strictEqual(selected.status, 201);
    assert.strictEqual(selected.body.source.sheet, 'Extras');
    assert.strictEqual(selected.body.source.total_rows, 1);

    const missingSheet = await uploadSource(previewId, workbook, 'students.xlsx', { sheet: 'Nope' });
    assert.strictEqual(missingSheet.status, 400);
    assert.strictEqual(missingSheet.body.code, 'SHEET_NOT_FOUND');
  });

  it('extracts a text-based PDF', async () => {
    const previewId = await createPreview();
    const pdf = await pdfBuffer([
      'admission_number,surname,first_name',
      'P001,Paper,Paul',
      'P002,Pdf,Pam',
    ]);
    const res = await uploadSource(previewId, pdf, 'students.pdf');
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    assert.strictEqual(res.body.source.format, 'pdf');
    assert.strictEqual(res.body.source.total_rows, 2);
    const mapping = Object.fromEntries(res.body.columns.map((c) => [c.source_header, c.destination_field]));
    assert.strictEqual(mapping.admission_number, 'admission_number');
  });

  it('rejects a scanned/image-only PDF with an actionable error', async () => {
    const previewId = await createPreview();
    const pdf = await imageOnlyPdfBuffer();
    const res = await uploadSource(previewId, pdf, 'scan.pdf');
    assert.strictEqual(res.status, 422);
    assert.strictEqual(res.body.code, 'SCANNED_PDF');
    assert.match(res.body.error, /scanned|image-only/i);
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ?').get(previewId).c, 0);
    assert.strictEqual(stagedFilesOnDisk(), 0, 'no staged file is kept for a rejected upload');
  });

  it('rejects malformed, mismatched, empty and unsupported uploads', async () => {
    const previewId = await createPreview();

    const unsupported = await uploadSource(previewId, Buffer.from('a,b\n1,2'), 'students.docx');
    assert.strictEqual(unsupported.status, 415);
    assert.strictEqual(unsupported.body.code, 'UNSUPPORTED_FORMAT');

    const legacy = await uploadSource(previewId, Buffer.from('a,b\n1,2'), 'students.xls');
    assert.strictEqual(legacy.status, 415);
    assert.strictEqual(legacy.body.code, 'UNSUPPORTED_FORMAT');

    const empty = await uploadSource(previewId, Buffer.alloc(0), 'empty.csv');
    assert.strictEqual(empty.status, 400);
    assert.strictEqual(empty.body.code, 'EMPTY_FILE');

    const emptyHeaders = await uploadSource(previewId, csvBuffer([',,', '1,2,3']), 'headers.csv');
    assert.strictEqual(emptyHeaders.status, 400);
    assert.strictEqual(emptyHeaders.body.code, 'EMPTY_HEADERS');

    const mismatched = await uploadSource(previewId, Buffer.from('this is not a workbook'), 'broken.xlsx');
    assert.strictEqual(mismatched.status, 400);
    assert.ok(['FORMAT_MISMATCH', 'INVALID_FILE', 'INVALID_XLSX'].includes(mismatched.body.code));

    const corruptPdf = await uploadSource(previewId, Buffer.from('%PDF-1.4 not really a pdf'), 'corrupt.pdf');
    assert.strictEqual(corruptPdf.status, 400);
    assert.ok(['INVALID_PDF', 'SCANNED_PDF'].includes(corruptPdf.body.code));
    assert.strictEqual(stagedFilesOnDisk(), 0);
  });

  it('preserves duplicate source headers without discarding either column', async () => {
    const previewId = await createPreview();
    const csv = csvBuffer([
      'admission_number,surname,surname,first_name',
      'D001,One,Two,Ann',
    ]);
    const res = await uploadSource(previewId, csv, 'dupes.csv');
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));

    const surnames = res.body.columns.filter((c) => c.source_header === 'surname');
    assert.strictEqual(surnames.length, 2, 'both duplicate headers must be staged');
    assert.strictEqual(surnames[1].duplicate_header, true);
    assert.strictEqual(surnames[1].destination_field, null, 'the duplicate must not silently claim the same destination');
    assert.strictEqual(res.body.unmapped_columns.length, 1);

    const row = testDb.prepare('SELECT source_values FROM student_import_preview_rows WHERE preview_id = ?').get(previewId);
    assert.deepStrictEqual(JSON.parse(row.source_values), ['D001', 'One', 'Two', 'Ann']);
  });

  it('supports manual mapping updates and persists them', async () => {
    const previewId = await createPreview();
    const csv = csvBuffer([
      'alpha,beta,gamma,notes',
      'M001,Manual,May,keep me',
    ]);
    const uploaded = await uploadSource(previewId, csv, 'manual.csv');
    assert.strictEqual(uploaded.status, 201);
    assert.deepStrictEqual(uploaded.body.missing_required, ['admission_number', 'surname', 'first_name'], 'unrecognized headers stay unmapped');
    assert.strictEqual(uploaded.body.unmapped_columns.length, 4);

    const shown = await request(base())
      .get(`/api/admin/students/import/preview/${previewId}/source`)
      .set(authHeaders(tokenA));
    assert.strictEqual(shown.status, 200);
    assert.strictEqual(shown.body.columns.length, 4);
    assert.ok(shown.body.sample_rows.length >= 1);

    const mapped = await request(base())
      .put(`/api/admin/students/import/preview/${previewId}/mapping`)
      .set(authHeaders(tokenA))
      .send({ columns: [
        { ordinal: 0, destination_field: 'admission_number' },
        { ordinal: 1, destination_field: 'surname' },
        { ordinal: 2, destination_field: 'first_name' },
      ] });
    assert.strictEqual(mapped.status, 200, JSON.stringify(mapped.body));
    assert.deepStrictEqual(mapped.body.missing_required, []);
    assert.strictEqual(mapped.body.unmapped_columns.length, 1);
    assert.strictEqual(mapped.body.unmapped_columns[0].source_header, 'notes');

    const persisted = testDb.prepare(
      'SELECT source_header, destination_field FROM student_import_preview_columns WHERE preview_id = ? ORDER BY ordinal'
    ).all(previewId);
    assert.deepStrictEqual(persisted.map((c) => c.destination_field), ['admission_number', 'surname', 'first_name', null]);

    const reread = await request(base())
      .get(`/api/admin/students/import/preview/${previewId}/source`)
      .set(authHeaders(tokenA));
    assert.strictEqual(reread.status, 200);
    assert.deepStrictEqual(reread.body.missing_required, []);
  });

  it('rejects duplicate destination mappings and unknown destinations', async () => {
    const previewId = await createPreview();
    await uploadSource(previewId, Buffer.from(CSV_BASIC, 'utf8'), 'students.csv');

    const duplicate = await request(base())
      .put(`/api/admin/students/import/preview/${previewId}/mapping`)
      .set(authHeaders(tokenA))
      .send({ columns: [
        { ordinal: 0, destination_field: 'surname' },
        { ordinal: 1, destination_field: 'surname' },
      ] });
    assert.strictEqual(duplicate.status, 400);
    assert.strictEqual(duplicate.body.code, 'INVALID_MAPPING');
    assert.ok(duplicate.body.details.some((d) => d.code === 'DUPLICATE_DESTINATION'));

    const unknown = await request(base())
      .put(`/api/admin/students/import/preview/${previewId}/mapping`)
      .set(authHeaders(tokenA))
      .send({ columns: [{ ordinal: 0, destination_field: 'password_hash' }] });
    assert.strictEqual(unknown.status, 400);
    assert.ok(unknown.body.details.some((d) => d.code === 'UNKNOWN_DESTINATION'));

    // A rejected update must not partially apply.
    const unchanged = testDb.prepare(
      'SELECT destination_field FROM student_import_preview_columns WHERE preview_id = ? ORDER BY ordinal'
    ).all(previewId).map((c) => c.destination_field);
    assert.deepStrictEqual(unchanged, ['admission_number', 'surname', 'first_name', 'other_name', 'class']);
  });

  it('reports missing required fields when a column is absent from the file', async () => {
    const previewId = await createPreview();
    const csv = csvBuffer(['surname,first_name', 'Only,Name']);
    const res = await uploadSource(previewId, csv, 'partial.csv');
    assert.strictEqual(res.status, 201);
    assert.deepStrictEqual(res.body.missing_required, ['admission_number']);
  });

  it('enforces authentication and preview ownership on every source operation', async () => {
    const previewId = await createPreview(tokenA);

    const anonymous = await request(base())
      .post(`/api/admin/students/import/preview/${previewId}/source`)
      .attach('file', Buffer.from(CSV_BASIC, 'utf8'), 'students.csv');
    assert.strictEqual(anonymous.status, 401);

    const stranger = await uploadSource(previewId, Buffer.from(CSV_BASIC, 'utf8'), 'students.csv', {}, tokenB);
    assert.strictEqual(stranger.status, 403);

    await uploadSource(previewId, Buffer.from(CSV_BASIC, 'utf8'), 'students.csv');
    const strangerRead = await request(base())
      .get(`/api/admin/students/import/preview/${previewId}/source`)
      .set(authHeaders(tokenB));
    assert.strictEqual(strangerRead.status, 403);

    const strangerMapping = await request(base())
      .put(`/api/admin/students/import/preview/${previewId}/mapping`)
      .set(authHeaders(tokenB))
      .send({ columns: [{ ordinal: 0, destination_field: 'surname' }] });
    assert.strictEqual(strangerMapping.status, 403);
  });

  it('enforces the upload size limit', async () => {
    const previewId = await createPreview();
    const oversized = Buffer.alloc(11 * 1024 * 1024, 0x61); // 11 MB of 'a'
    const res = await uploadSource(previewId, oversized, 'huge.csv');
    assert.strictEqual(res.status, 413);
    assert.strictEqual(res.body.code, 'FILE_TOO_LARGE');
    assert.strictEqual(stagedFilesOnDisk(), 0);
  });

  it('keeps an unfinished preview readable after a server restart', async () => {
    const previewId = await createPreview();
    await uploadSource(previewId, Buffer.from(CSV_BASIC, 'utf8'), 'students.csv');
    await request(base())
      .put(`/api/admin/students/import/preview/${previewId}/mapping`)
      .set(authHeaders(tokenA))
      .send({ columns: [{ ordinal: 4, destination_field: null }] });

    // Simulate a restart: rebuild the router module and the HTTP app.
    delete require.cache[require.resolve('../src/routes/admin/studentImportPreview')];
    const freshRouter = require('../src/routes/admin/studentImportPreview');
    freshRouter.setDb(testDb);
    const freshApp = express();
    freshApp.use(express.json());
    freshApp.use('/api/admin/students/import', freshRouter);
    const freshServer = http.createServer(freshApp);
    await new Promise((resolve) => freshServer.listen(0, resolve));
    try {
      const res = await request(`http://127.0.0.1:${freshServer.address().port}`)
        .get(`/api/admin/students/import/preview/${previewId}/source`)
        .set(authHeaders(tokenA));
      assert.strictEqual(res.status, 200, JSON.stringify(res.body));
      assert.strictEqual(res.body.source.total_rows, 3);
      assert.strictEqual(res.body.columns.length, 5);
      assert.strictEqual(res.body.columns[4].destination_field, null);
      assert.ok(res.body.sample_rows.length > 0);
    } finally {
      freshServer.close();
      delete require.cache[require.resolve('../src/routes/admin/studentImportPreview')];
    }
  });

  it('expires previews and cleans up staged files', async () => {
    const previewId = await createPreview();
    const res = await uploadSource(previewId, Buffer.from(CSV_BASIC, 'utf8'), 'students.csv');
    assert.strictEqual(res.status, 201);
    assert.strictEqual(stagedFilesOnDisk(), 1);

    const staged = testDb.prepare('SELECT staged_file_name FROM student_import_previews WHERE id = ?').get(previewId).staged_file_name;
    const stagedPath = path.join(STAGING_DIR, staged);

    testDb.prepare("UPDATE student_import_previews SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(previewId);

    const expired = await request(base())
      .get(`/api/admin/students/import/preview/${previewId}/source`)
      .set(authHeaders(tokenA));
    assert.strictEqual(expired.status, 410);
    assert.strictEqual(fs.existsSync(stagedPath), false, 'staged file must be removed on expiry');
    assert.strictEqual(testDb.prepare('SELECT status FROM student_import_previews WHERE id = ?').get(previewId).status, 'expired');

    const locked = await request(base())
      .put(`/api/admin/students/import/preview/${previewId}/mapping`)
      .set(authHeaders(tokenA))
      .send({ columns: [] });
    assert.strictEqual(locked.status, 410);
  });

  it('keeps the M2.2.1 preview lifecycle working', async () => {
    const previewId = await createPreview();
    await uploadSource(previewId, Buffer.from(CSV_BASIC, 'utf8'), 'students.csv');

    const read = await request(base())
      .get(`/api/admin/students/import/preview/${previewId}`)
      .set(authHeaders(tokenA));
    assert.strictEqual(read.status, 200);
    assert.strictEqual(read.body.preview.preview_id, previewId);
    assert.strictEqual(read.body.preview.status, 'pending');

    const validated = await request(base())
      .post(`/api/admin/students/import/preview/${previewId}/validate`)
      .set(authHeaders(tokenA));
    assert.strictEqual(validated.status, 200);
    assert.strictEqual(validated.body.preview.status, 'validated');
    assert.strictEqual(validated.body.preview.summary.total_rows, 3);
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS c FROM students').get().c, 0);
  });
});
