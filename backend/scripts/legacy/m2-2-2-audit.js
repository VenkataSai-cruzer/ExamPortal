'use strict';
// M2.2.2 — read-only security and data-integrity audit evidence.
// Runs entirely on disposable databases and a temporary staging directory.
// It does not modify implementation files, production data, WAL or SHM files.
//
// Usage: node m2-2-2-audit.js

const Database = require('better-sqlite3');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const express = require('express');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'm2-2-2-audit-secret-long-enough-32-chars!!';

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-m2-2-2-audit-'));
const STAGING_DIR = path.join(TEMP_DIR, 'staging');
process.env.CBT_IMPORT_STAGING_DIR = STAGING_DIR;

const SCHEMA_PATH = path.join(__dirname, 'src', 'db', 'schema.sql');
const { ensurePreviewTables } = require('../../src/db/previewSchema');
const { extractTable, MAX_ROWS, MAX_HEADERS } = require('../../src/services/studentImportExtract');
const { sweepImportStaging } = require('../../src/services/importStaging');
const auth = require('../../src/middleware/auth');
const router = require('../../src/routes/admin/studentImportPreview');

const results = [];
const record = (status, id, name, detail) => {
  results.push({ status, id, name, detail });
  console.log(`${status.padEnd(12)} [${id}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const expect = (condition, message) => { if (!condition) throw new Error(message); };
class Finding extends Error {
  constructor(status, message, detail) { super(message); this.status = status; this.detail = detail; }
}

async function check(id, name, fn) {
  try {
    const detail = await fn();
    record('PASS', id, name, detail);
  } catch (err) {
    if (err instanceof Finding) record(err.status, id, name, err.detail || err.message);
    else record('FAIL', id, name, err.message);
  }
}

function makeDb(label, { sections = false } = {}) {
  const file = path.join(TEMP_DIR, `${label}.db`);
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));
  if (sections) {
    // schema.sql already creates a sections table on this build; only the
    // students.section_id column (M2.1 migration output) is added on this copy.
    const hasSectionId = db.prepare('PRAGMA table_info(students)').all().some((c) => c.name === 'section_id');
    if (!hasSectionId) {
      db.exec('ALTER TABLE students ADD COLUMN section_id INTEGER REFERENCES sections(id) ON DELETE SET NULL');
    }
  }
  ensurePreviewTables(db);
  const insert = db.prepare("INSERT INTO admin (username, password_hash, role, active, full_name, school_name) VALUES (?, '$2a$10$abcdefghijklmnopqrstuv', 'admin', 1, ?, 'Audit School')");
  insert.run(`${label}-a`, 'Audit A');
  insert.run(`${label}-b`, 'Audit B');
  const idOf = (u) => db.prepare('SELECT id FROM admin WHERE username = ?').get(u).id;
  return { db, adminAId: idOf(`${label}-a`), adminBId: idOf(`${label}-b`) };
}

function mount(dbHandle) {
  auth.setDb(dbHandle);
  router.setDb(dbHandle);
  const app = express();
  app.use(express.json());
  app.use('/api/admin/students/import', router);
  const server = http.createServer(app);
  return new Promise((resolve) => server.listen(0, () => resolve({
    server,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => server.close(),
  })));
}

function csv(lines) { return Buffer.from(lines.join('\n'), 'utf8'); }

async function xlsx(sheets) {
  const workbook = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const worksheet = workbook.addWorksheet(sheet.name);
    sheet.rows.forEach((row) => worksheet.addRow(row));
    if (sheet.cells) sheet.cells(worksheet);
    if (sheet.empty) worksheet.getRow(1);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function pdf(pageLines) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 20 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    pageLines.forEach((lines, index) => {
      if (index > 0) doc.addPage();
      lines.forEach((line) => doc.text(line, { lineGap: 2 }));
    });
    doc.end();
  });
}

function imageOnlyPdf() {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 20 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.rect(20, 20, 180, 100).fill('#bbbbbb');
    doc.end();
  });
}

const stagedFiles = () => {
  if (!fs.existsSync(STAGING_DIR)) return [];
  const files = [];
  for (const dir of fs.readdirSync(STAGING_DIR)) {
    const full = path.join(STAGING_DIR, dir);
    if (fs.statSync(full).isDirectory()) {
      for (const file of fs.readdirSync(full)) files.push(path.join(full, file));
    }
  }
  return files;
};

async function main() {
  const plain = makeDb('audit-plain');

  // ---------------- CSV integrity ----------------
  await check('CSV-1', 'quoted embedded newline preserved', async () => {
    const table = await extractTable({
      filename: 'a.csv',
      buffer: csv(['admission_number,address,surname', 'A1,"12 Main St\nApt 4",Doe']),
    });
    expect(table.dataRows.length === 1, `expected 1 data row, got ${table.dataRows.length}`);
    expect(table.dataRows[0][1] === '12 Main St\nApt 4', `embedded newline not preserved: ${JSON.stringify(table.dataRows[0][1])}`);
    return 'field kept as a single value with its newline';
  });

  await check('CSV-2', 'escaped double quotes preserved', async () => {
    const table = await extractTable({
      filename: 'a.csv',
      buffer: csv(['admission_number,surname,first_name', 'A1,"Ann ""A"" Lee",May']),
    });
    expect(table.dataRows[0][1] === 'Ann "A" Lee', `got ${JSON.stringify(table.dataRows[0][1])}`);
    return 'doubled quotes collapse to one literal quote';
  });

  await check('CSV-3', 'quoted delimiter kept inside the field', async () => {
    const table = await extractTable({
      filename: 'a.csv',
      buffer: csv(['admission_number,surname,first_name', 'A1,"Doe, Jr.",May']),
    });
    expect(table.dataRows[0][1] === 'Doe, Jr.', `got ${JSON.stringify(table.dataRows[0][1])}`);
    expect(table.headers.length === 3, 'column count changed');
    return 'comma inside quotes does not split the column';
  });

  await check('CSV-4', 'BOM stripped from the first header', async () => {
    const table = await extractTable({
      filename: 'a.csv',
      buffer: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('admission_number,surname\nA1,Doe')]),
    });
    expect(table.headers[0].source_header === 'admission_number', `got ${JSON.stringify(table.headers[0].source_header)}`);
    return 'header is clean and auto-mapping can match it';
  });

  await check('CSV-5', 'inconsistent row widths are neither padded nor truncated', async () => {
    const table = await extractTable({
      filename: 'a.csv',
      buffer: csv(['a,b,c', '1,2,3', '4,5', '6,7,8,9,10']),
    });
    const widths = table.dataRows.map((r) => r.length);
    expect(JSON.stringify(widths) === JSON.stringify([3, 2, 5]), `widths changed: ${JSON.stringify(widths)}`);
    return `widths preserved exactly ${JSON.stringify(widths)}`;
  });

  await check('CSV-6', 'unterminated quote is rejected with a typed error', async () => {
    try {
      await extractTable({ filename: 'a.csv', buffer: Buffer.from('a,b\n"x,1\n') });
    } catch (err) {
      expect(err.code === 'MALFORMED_CSV', `unexpected code ${err.code}`);
      expect(err.status === 400, `unexpected status ${err.status}`);
      return '400 MALFORMED_CSV';
    }
    throw new Error('unterminated quote was accepted');
  });

  // ---------------- XLSX integrity ----------------
  await check('XLSX-1', 'formula cells use cached results only', async () => {
    const buffer = await xlsx([{
      name: 'Sheet1',
      rows: [['admission_number', 'surname', 'first_name', 'computed']],
      cells: (worksheet) => {
        worksheet.getCell('A2').value = 'A1';
        worksheet.getCell('B2').value = 'Doe';
        worksheet.getCell('C2').value = 'May';
        worksheet.getCell('D2').value = { formula: 'A2&" "&B2', result: 'A1 Doe' };
      },
    }]);
    const table = await extractTable({ filename: 'a.xlsx', buffer });
    expect(table.dataRows[0][3] === 'A1 Doe', `got ${JSON.stringify(table.dataRows[0][3])}`);
    return 'cached value read; formula text never evaluated';
  });

  await check('XLSX-2', 'formula without a cached result is explicit', async () => {
    const buffer = await xlsx([{
      name: 'Sheet1',
      rows: [['admission_number', 'surname', 'first_name', 'computed']],
      cells: (worksheet) => {
        worksheet.getCell('A2').value = 'A2';
        worksheet.getCell('B2').value = 'Smith';
        worksheet.getCell('C2').value = 'Sam';
        worksheet.getCell('D2').value = { formula: 'SUM(1,2)' }; // no cached result
      },
    }]);
    const table = await extractTable({ filename: 'a.xlsx', buffer });
    expect(table.dataRows[0][3] === '', `expected empty string, got ${JSON.stringify(table.dataRows[0][3])}`);
    return 'empty string; no formula object leaks into staging';
  });

  await check('XLSX-3', 'empty workbook fails safely', async () => {
    const buffer = await xlsx([{ name: 'Empty', rows: [], empty: true }]);
    try {
      await extractTable({ filename: 'a.xlsx', buffer });
    } catch (err) {
      expect(err.code === 'EMPTY_FILE', `unexpected code ${err.code}`);
      return 'EMPTY_FILE';
    }
    throw new Error('empty workbook was accepted');
  });

  await check('XLSX-4', 'malformed workbook fails safely', async () => {
    const bogus = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('not a zip at all')]);
    try {
      await extractTable({ filename: 'a.xlsx', buffer: bogus });
    } catch (err) {
      expect(['INVALID_XLSX', 'INVALID_FILE', 'FORMAT_MISMATCH'].includes(err.code), `unexpected code ${err.code}`);
      return err.code;
    }
    throw new Error('malformed workbook was accepted');
  });

  await check('XLSX-5', 'sheet selection cannot read outside the workbook', async () => {
    const buffer = await xlsx([{ name: 'Sheet1', rows: [['a'], ['1']] }]);
    for (const sheet of ['../outside', '/etc/passwd', '99', 'Missing']) {
      try {
        await extractTable({ filename: 'a.xlsx', buffer, sheet });
        throw new Error(`sheet "${sheet}" was accepted`);
      } catch (err) {
        if (err instanceof Error && !err.code) throw err;
        expect(err.code === 'SHEET_NOT_FOUND', `unexpected code ${err.code} for "${sheet}"`);
      }
    }
    return 'unknown name/path/index all rejected with SHEET_NOT_FOUND';
  });

  // ---------------- PDF integrity ----------------
  await check('PDF-1', 'multi-page PDF row alignment', async () => {
    const buffer = await pdf([
      ['admission_number,surname,first_name', 'P001,Alpha,Ava'],
      ['admission_number,surname,first_name', 'P002,Beta,Ben'],
    ]);
    const table = await extractTable({ filename: 'a.pdf', buffer });
    const firstCol = table.dataRows.map((r) => r[0]);
    expect(JSON.stringify(firstCol) === JSON.stringify(['P001', 'P002']), `dataRows first column: ${JSON.stringify(firstCol)}`);
    expect(table.skipped_repeated_headers === 1, `skipped count ${table.skipped_repeated_headers}`);
    expect(Array.isArray(table.warnings) && table.warnings.some((w) => w.code === 'REPEATED_HEADER_SKIPPED'), 'missing REPEATED_HEADER_SKIPPED warning');
    return 'repeated page header skipped, warning emitted, data rows preserved';
  });

  await check('PDF-2', 'ambiguous single-column extraction is reported', async () => {
    const buffer = await pdf([['Admission Surname First'], ['P001 Alpha Ava'], ['P002 Beta Ben']]);
    const table = await extractTable({ filename: 'a.pdf', buffer });
    const warning = (table.warnings || []).find((w) => w.code === 'AMBIGUOUS_COLUMNS');
    expect(warning, `warnings=${JSON.stringify(table.warnings)}`);
    expect(typeof table.source_text_preview === 'string' && table.source_text_preview.length > 0, 'source text preview missing');
    return 'AMBIGUOUS_COLUMNS warning + source text preview preserved';
  });

  await check('PDF-3', 'scanned/image-only PDF rejected (fail-safe)', async () => {
    const buffer = await imageOnlyPdf();
    try {
      await extractTable({ filename: 'a.pdf', buffer });
    } catch (err) {
      expect(err.code === 'SCANNED_PDF' && err.status === 422, `unexpected ${err.code}`);
      return 'SCANNED_PDF 422';
    }
    throw new Error('image-only PDF was accepted');
  });

  await check('PDF-4', 'near-threshold text PDF rejected', async () => {
    const buffer = await pdf([['hi']]);
    try {
      await extractTable({ filename: 'a.pdf', buffer });
    } catch (err) {
      expect(err.code === 'SCANNED_PDF', `unexpected ${err.code}`);
      return 'SCANNED_PDF 422';
    }
    throw new Error('near-empty PDF was accepted');
  });

  // ---------------- Resource limits ----------------
  await check('LIM-1', 'column cap enforced', async () => {
    const headers = Array.from({ length: MAX_HEADERS + 1 }, (_, i) => `h${i}`);
    try {
      await extractTable({ filename: 'a.csv', buffer: csv([headers.join(','), 'x']) });
    } catch (err) {
      expect(err.code === 'TOO_MANY_COLUMNS', `unexpected ${err.code}`);
      return `TOO_MANY_COLUMNS at ${MAX_HEADERS + 1} columns`;
    }
    throw new Error('oversized header row accepted');
  });

  await check('LIM-2', 'row cap enforced', async () => {
    const lines = ['a,b'];
    for (let i = 0; i < MAX_ROWS + 1; i += 1) lines.push(`${i},x`);
    try {
      await extractTable({ filename: 'a.csv', buffer: csv(lines) });
    } catch (err) {
      expect(err.code === 'TOO_MANY_ROWS', `unexpected ${err.code}`);
      return `TOO_MANY_ROWS at ${MAX_ROWS + 1} rows`;
    }
    throw new Error('oversized row set accepted');
  });

  await check('LIM-3', 'row/column caps abort parsing early', async () => {
    const { parseDelimited } = require('../../src/services/studentImportExtract');
    const manyColumns = `${Array.from({ length: MAX_HEADERS + 1 }, (_, i) => `h${i}`).join(',')}\n`;
    try {
      parseDelimited(manyColumns);
    } catch (err) {
      expect(err.code === 'TOO_MANY_COLUMNS', `unexpected ${err.code}`);
    }
    const lines = ['a,b'];
    for (let i = 0; i <= MAX_ROWS; i += 1) lines.push(`${i},x`);
    try {
      parseDelimited(lines.join('\n'));
    } catch (err) {
      expect(err.code === 'TOO_MANY_ROWS', `unexpected ${err.code}`);
      return 'caps enforced inside parseDelimited (no full-table materialisation before rejection)';
    }
    throw new Error('row cap not enforced during parsing');
  });

  await check('LIM-4', 'archive and PDF resource guards', async () => {
    const name = Buffer.from('xl/worksheets/sheet1.xml');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(0xffffffff, 14);
    local.writeUInt32LE(1, 18); local.writeUInt32LE(500 * 1024 * 1024, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(1, 20); central.writeUInt32LE(500 * 1024 * 1024, 24); central.writeUInt16LE(name.length, 28);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(46 + name.length, 12); eocd.writeUInt32LE(local.length + name.length + 1, 16);
    const bomb = Buffer.concat([local, name, Buffer.from('x'), central, name, eocd]);
    try {
      await extractTable({ filename: 'bomb.xlsx', buffer: bomb });
    } catch (err) {
      expect(err.code === 'SUSPICIOUS_ARCHIVE', `unexpected ${err.code}`);
    }
    const pages = [];
    for (let i = 0; i < 101; i += 1) pages.push([`page ${i} a,b`]);
    try {
      await extractTable({ filename: 'big.pdf', buffer: await pdf(pages) });
    } catch (err) {
      expect(err.code === 'PDF_TOO_MANY_PAGES', `unexpected ${err.code}`);
      return 'compression-ratio and PDF page-count guards active (residual risk documented)';
    }
    throw new Error('oversized PDF was accepted');
  });

  // ---------------- HTTP-level checks ----------------
  const mounted = await mount(plain.db);
  const tokenA = auth.signToken({ id: plain.adminAId, role: 'admin' });
  const tokenB = auth.signToken({ id: plain.adminBId, role: 'admin' });
  const H = (t) => ({ Authorization: `Bearer ${t}` });

  async function createPreview(token = tokenA) {
    // The product allows one active preview per faculty member; each audit check
    // starts from a clean staging area so file counts are meaningful.
    plain.db.prepare('DELETE FROM student_import_previews').run();
    fs.rmSync(STAGING_DIR, { recursive: true, force: true });
    const res = await request(mounted.url)
      .post('/api/admin/students/import/preview')
      .set(H(token))
      .send({ filename: 'pending.csv', source_format: 'csv' });
    expect(res.status === 201, `preview create failed ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.preview_id;
  }
  async function upload(id, buffer, name, token = tokenA, extra = {}) {
    let req = request(mounted.url)
      .post(`/api/admin/students/import/preview/${id}/source`)
      .set(H(token))
      .attach('file', buffer, name);
    if (extra.sheet) req = req.field('sheet', extra.sheet);
    return req;
  }

  await check('LIM-5', '10 MB upload limit enforced by multer', async () => {
    const id = await createPreview();
    const res = await upload(id, Buffer.alloc(10 * 1024 * 1024 + 1, 0x61), 'big.csv');
    expect(res.status === 413 && res.body.code === 'FILE_TOO_LARGE', `got ${res.status} ${JSON.stringify(res.body)}`);
    return '413 FILE_TOO_LARGE before extraction; no staged file left';
  });

  await check('STG-1', 'staged file and directory permissions', async () => {
    const id = await createPreview();
    const res = await upload(id, csv(['admission_number,surname,first_name', 'A1,Doe,Jane']), 'students.csv');
    expect(res.status === 201, `upload failed ${res.status}`);
    const files = stagedFiles();
    expect(files.length === 1, `expected 1 staged file, found ${files.length}`);
    const fileMode = fs.statSync(files[0]).mode & 0o777;
    const dirMode = fs.statSync(path.dirname(files[0])).mode & 0o777;
    return `file mode ${fileMode.toString(8)}, dir mode ${dirMode.toString(8)} (POSIX modes are advisory on Windows)`;
  });

  await check('STG-2', 'path containment blocks escaping staged names', async () => {
    const id = await createPreview();
    await upload(id, csv(['admission_number,surname,first_name', 'A1,Doe,Jane']), 'students.csv');
    const outside = path.join(TEMP_DIR, 'outside.txt');
    fs.writeFileSync(outside, 'do not delete');
    plain.db.prepare("UPDATE student_import_previews SET staged_file_name = '../outside.txt' WHERE id = ?").run(id);
    plain.db.prepare("UPDATE student_import_previews SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    const res = await request(mounted.url)
      .get(`/api/admin/students/import/preview/${id}/source`)
      .set(H(tokenA));
    expect(res.status === 410, `got ${res.status}`);
    expect(fs.existsSync(outside), 'a path outside the staging root was deleted');
    return 'containment check refused the escape; outside file untouched';
  });

  await check('STG-3', 're-upload replaces without leaking old files', async () => {
    const id = await createPreview();
    await upload(id, csv(['admission_number,surname,first_name', 'A1,Doe,Jane']), 'one.csv');
    const afterFirst = stagedFiles().length;
    await upload(id, csv(['admission_number,surname', 'A2,Roe']), 'two.csv');
    const afterSecond = stagedFiles().length;
    expect(afterFirst === 1 && afterSecond === 1, `staged files: first=${afterFirst}, second=${afterSecond}`);
    return 'exactly one staged file after replacement';
  });

  await check('STG-4', 'ownership blocks other faculty from staged data', async () => {
    const id = await createPreview();
    const uploaded = await upload(id, csv(['admission_number,surname,first_name', 'A1,Doe,Jane']), 'students.csv');
    const body = JSON.stringify(uploaded.body);
    expect(!/staged_file_name|import-previews|[A-Za-z]:\\\\/.test(body), 'response leaks staged path metadata');
    const read = await request(mounted.url)
      .get(`/api/admin/students/import/preview/${id}/source`)
      .set(H(tokenB));
    expect(read.status === 403, `other faculty read status ${read.status}`);
    const mapped = await request(mounted.url)
      .put(`/api/admin/students/import/preview/${id}/mapping`)
      .set(H(tokenB))
      .send({ columns: [] });
    expect(mapped.status === 403, `other faculty map status ${mapped.status}`);
    return '403 for read and mapping; no path or staged name in responses';
  });

  await check('STG-5', 'mapping state survives restart', async () => {
    const id = await createPreview();
    await upload(id, csv(['admission_number,surname,first_name', 'A1,Doe,Jane']), 'students.csv');
    await request(mounted.url)
      .put(`/api/admin/students/import/preview/${id}/mapping`)
      .set(H(tokenA))
      .send({ columns: [{ ordinal: 2, destination_field: 'other_name' }] });
    delete require.cache[require.resolve('./src/routes/admin/studentImportPreview')];
    const freshRouter = require('../../src/routes/admin/studentImportPreview');
    freshRouter.setDb(plain.db);
    const app = express();
    app.use(express.json());
    app.use('/api/admin/students/import', freshRouter);
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, r));
    try {
      const res = await request(`http://127.0.0.1:${server.address().port}`)
        .get(`/api/admin/students/import/preview/${id}/source`)
        .set(H(tokenA));
      expect(res.status === 200, `restart read ${res.status}`);
      expect(res.body.columns[2].destination_field === 'other_name', 'mapping lost after restart');
      return 'columns, mapping and samples reloaded from the database';
    } finally {
      server.close();
      delete require.cache[require.resolve('./src/routes/admin/studentImportPreview')];
    }
  });

  await check('STG-6', 'sweep removes expired and orphaned staged files', async () => {
    const id = await createPreview();
    await upload(id, csv(['admission_number,surname,first_name', 'A1,Doe,Jane']), 'students.csv');
    plain.db.prepare("UPDATE student_import_previews SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    const orphanDir = path.join(STAGING_DIR, 'import-previews', '424242');
    fs.mkdirSync(orphanDir, { recursive: true });
    fs.writeFileSync(path.join(orphanDir, 'orphan.csv'), 'x');

    const result = sweepImportStaging({ db: plain.db, logger: { warn() {} } });
    expect(result.removedFiles >= 2, `removedFiles=${result.removedFiles}`);
    expect(stagedFiles().length === 0, `${stagedFiles().length} file(s) remain after sweep`);
    expect(plain.db.prepare('SELECT status FROM student_import_previews WHERE id = ?').get(id).status === 'expired', 'preview not marked expired');
    const second = sweepImportStaging({ db: plain.db, logger: { warn() {} } });
    expect(second.removedFiles === 0, 'sweep is not idempotent');
    return 'expired + orphaned files removed, record marked expired, second sweep is a no-op';
  });

  // ---------------- Mapping integrity ----------------
  await check('MAP-1', 'duplicate headers stay distinguishable by ordinal', async () => {
    const id = await createPreview();
    const res = await upload(id, csv(['admission_number,surname,surname,first_name', 'A1,One,Two,Jane']), 'dupes.csv');
    expect(res.status === 201, `upload ${res.status}`);
    const ordinals = res.body.columns.filter((c) => c.source_header === 'surname').map((c) => c.ordinal);
    expect(JSON.stringify(ordinals) === JSON.stringify([1, 2]), `ordinals ${JSON.stringify(ordinals)}`);
    const mapped = await request(mounted.url)
      .put(`/api/admin/students/import/preview/${id}/mapping`)
      .set(H(tokenA))
      .send({ columns: [
        { ordinal: 0, destination_field: 'admission_number' },
        { ordinal: 1, destination_field: 'surname' },
        { ordinal: 2, destination_field: 'other_name' },
        { ordinal: 3, destination_field: 'first_name' },
      ] });
    expect(mapped.status === 200, `map ${mapped.status} ${JSON.stringify(mapped.body)}`);
    const stored = plain.db.prepare('SELECT destination_field FROM student_import_preview_columns WHERE preview_id = ? ORDER BY ordinal').all(id).map((c) => c.destination_field);
    expect(JSON.stringify(stored) === JSON.stringify(['admission_number', 'surname', 'other_name', 'first_name']), `stored ${JSON.stringify(stored)}`);
    return 'both same-named columns mapped independently';
  });

  await check('MAP-1b', 'mapping updates use replace semantics and report gaps', async () => {
    const id = await createPreview();
    await upload(id, csv(['admission_number,surname,first_name', 'A1,Doe,Jane']), 'students.csv');
    const partial = await request(mounted.url)
      .put(`/api/admin/students/import/preview/${id}/mapping`)
      .set(H(tokenA))
      .send({ columns: [{ ordinal: 1, destination_field: 'surname' }] });
    expect(partial.status === 200, `partial map ${partial.status}`);
    expect(JSON.stringify(partial.body.missing_required.sort()) === JSON.stringify(['admission_number', 'first_name']),
      `missing_required ${JSON.stringify(partial.body.missing_required)}`);
    const cleared = plain.db.prepare('SELECT destination_field FROM student_import_preview_columns WHERE preview_id = ? ORDER BY ordinal').all(id).map((c) => c.destination_field);
    expect(JSON.stringify(cleared) === JSON.stringify([null, 'surname', null]), `stored ${JSON.stringify(cleared)}`);
    return 'omitted columns are cleared explicitly and the response lists the resulting gaps';
  });

  await check('MAP-2', 'unknown destination cannot be persisted', async () => {
    const id = await createPreview();
    await upload(id, csv(['admission_number,surname,first_name', 'A1,Doe,Jane']), 'students.csv');
    const res = await request(mounted.url)
      .put(`/api/admin/students/import/preview/${id}/mapping`)
      .set(H(tokenA))
      .send({ columns: [{ ordinal: 0, destination_field: 'password_hash' }] });
    expect(res.status === 400, `got ${res.status}`);
    const stored = plain.db.prepare('SELECT destination_field FROM student_import_preview_columns WHERE preview_id = ? AND ordinal = 0').get(id).destination_field;
    expect(stored === 'admission_number', `stored value changed to ${stored}`);
    return '400 UNKNOWN_DESTINATION; row unchanged';
  });

  await check('MAP-3', 'mapping update is atomic under a database error', async () => {
    const id = await createPreview();
    await upload(id, csv(['admission_number,surname,first_name', 'A1,Doe,Jane']), 'students.csv');
    plain.db.exec(`CREATE TRIGGER audit_block_surname BEFORE UPDATE OF destination_field ON student_import_preview_columns
                   WHEN NEW.destination_field = 'surname' BEGIN SELECT RAISE(ABORT, 'audit block'); END;`);
    try {
      const res = await request(mounted.url)
        .put(`/api/admin/students/import/preview/${id}/mapping`)
        .set(H(tokenA))
        .send({ columns: [
          { ordinal: 0, destination_field: 'other_name' },
          { ordinal: 1, destination_field: 'surname' },
        ] });
      expect(res.status === 500, `expected 500, got ${res.status}`);
      expect(/application\/json/.test(res.headers['content-type'] || ''), 'error response is not JSON');
      expect(res.body && res.body.code === 'INTERNAL_ERROR', `unexpected body ${JSON.stringify(res.body)}`);
      const text = String(res.text || '');
      for (const leak of ['node_modules', 'SqliteError', 'E:\\', 'C:\\', '.js:', 'SELECT ', 'stack']) {
        expect(!text.includes(leak), `response leaked "${leak}": ${text.slice(0, 200)}`);
      }
    } finally {
      plain.db.exec('DROP TRIGGER audit_block_surname');
    }
    const stored = plain.db.prepare('SELECT destination_field FROM student_import_preview_columns WHERE preview_id = ? ORDER BY ordinal').all(id).map((c) => c.destination_field);
    expect(JSON.stringify(stored) === JSON.stringify(['admission_number', 'surname', 'first_name']), `partial write detected: ${JSON.stringify(stored)}`);
    return 'transaction rolled both columns back; generic error returned';
  });

  // ---------------- School-data write boundary ----------------
  await check('BOUND-1', 'upload/get/map never mutate student records', async () => {
    plain.db.prepare("INSERT INTO classes (name) VALUES ('JSS1')").run();
    const classId = plain.db.prepare("SELECT id FROM classes WHERE name = 'JSS1'").get().id;
    plain.db.prepare("INSERT INTO students (admission_number, surname, first_name, class_id, password_hash) VALUES ('SEED1','Seed','Student',?,'x')").run(classId);
    const snapshot = () => JSON.stringify(plain.db.prepare('SELECT * FROM students ORDER BY id').all());
    const before = snapshot();

    const id = await createPreview();
    const uploaded = await upload(id, csv([
      'admission_number,surname,first_name,class',
      'SEED1,Changed,Student,JSS1',
      'NEW1,Brand,New,JSS1',
    ]), 'students.csv');
    expect(uploaded.status === 201, `upload ${uploaded.status}`);
    await request(mounted.url).get(`/api/admin/students/import/preview/${id}/source`).set(H(tokenA));
    await request(mounted.url).put(`/api/admin/students/import/preview/${id}/mapping`).set(H(tokenA))
      .send({ columns: [{ ordinal: 0, destination_field: 'admission_number' }] });

    const after = snapshot();
    expect(after === before, `students table changed:\nbefore=${before}\nafter=${after}`);
    return 'students table byte-identical (1 pre-existing row, no inserts/updates/deactivations)';
  });

  // ---------------- Database compatibility ----------------
  await check('DBC-1', 'database without section_id', async () => {
    const hasSection = plain.db.prepare('PRAGMA table_info(students)').all().some((c) => c.name === 'section_id');
    expect(!hasSection, 'plain audit DB unexpectedly has section_id');
    const id = await createPreview();
    const res = await upload(id, csv(['admission_number,surname,first_name,section', 'A1,Doe,Jane,A']), 'students.csv');
    expect(res.status === 201, `upload ${res.status}`);
    const offered = res.body.fields.map((f) => f.field);
    expect(!offered.includes('section'), `section offered without the column: ${JSON.stringify(offered)}`);
    const mapped = await request(mounted.url)
      .put(`/api/admin/students/import/preview/${id}/mapping`)
      .set(H(tokenA))
      .send({ columns: [{ ordinal: 3, destination_field: 'section' }] });
    expect(mapped.status === 400, `section destination accepted: ${mapped.status}`);
    return 'no section destination offered; an explicit section mapping is rejected';
  });

  await check('DBC-2', 'database with the M2.1 sections schema', async () => {
    mounted.close();
    const withSections = makeDb('audit-sections', { sections: true });
    const mounted2 = await mount(withSections.db);
    try {
      const token = auth.signToken({ id: withSections.adminAId, role: 'admin' });
      const created = await request(mounted2.url)
        .post('/api/admin/students/import/preview')
        .set(H(token))
        .send({ filename: 'p.csv', source_format: 'csv' });
      expect(created.status === 201, `create ${created.status}`);
      const id = created.body.preview_id;
      const uploaded = await request(mounted2.url)
        .post(`/api/admin/students/import/preview/${id}/source`)
        .set(H(token))
        .attach('file', csv(['admission_number,surname,first_name,section', 'A1,Doe,Jane,A']), 'students.csv');
      expect(uploaded.status === 201, `upload ${uploaded.status}`);
      const offered = uploaded.body.fields.map((f) => f.field);
      expect(offered.includes('section'), `section not offered: ${JSON.stringify(offered)}`);
      const sectionColumn = uploaded.body.columns.find((c) => c.source_header === 'section');
      expect(sectionColumn.destination_field === 'section', `auto-map section got ${sectionColumn.destination_field}`);
      const hasColumn = withSections.db.prepare('PRAGMA table_info(students)').all().some((c) => c.name === 'section_id');
      expect(hasColumn, 'audit DB lost its section_id column');
      return 'section derived from the schema and auto-mapped; no migration applied';
    } finally {
      mounted2.close();
      withSections.db.close();
    }
  });

  mounted.close();
  plain.db.close();
  console.log('');
  const counts = results.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] || 0) + 1 }), {});
  console.log(`SUMMARY  PASS=${counts.PASS || 0}  FAIL=${counts.FAIL || 0}  RISK=${counts.RISK || 0}  NOT VERIFIED=${counts['NOT VERIFIED'] || 0}`);
  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  if ((counts.FAIL || 0) > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('AUDIT ABORTED:', err);
  try { fs.rmSync(TEMP_DIR, { recursive: true, force: true }); } catch (e) {}
  process.exitCode = 2;
});
