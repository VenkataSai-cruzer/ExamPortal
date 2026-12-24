'use strict';
// M2.2.2 — Student import file ingestion and tabular extraction.
//
// Supported: CSV, XLSX and text-based PDF. Scanned/image-only PDFs are rejected
// with an actionable error; no OCR is performed. Nothing in this module executes
// uploaded content: spreadsheet formulas are never evaluated (only cached results
// or display text are read) and PDF bytes are only tokenised for text.
//
// Resource guards (see audit RISK-2/RISK-3):
//  - CSV/limits are enforced while parsing, so oversized inputs stop early.
//  - XLSX archives are inspected (entry count, expanded size, compression ratio)
//    before ExcelJS inflates the workbook.
//  - PDFs are capped by page count and extracted text size.

const path = require('path');
const crypto = require('crypto');

const MAX_ROWS = 5000;
const MAX_HEADERS = 100;
const MAX_PDF_PAGES = 100;
const MAX_PDF_TEXT_CHARS = 5 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2000;
const MAX_ZIP_UNCOMPRESSED = 200 * 1024 * 1024;
const MAX_ZIP_RATIO = 200;
const SOURCE_TEXT_PREVIEW_CHARS = 4000;

class ExtractionError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ExtractionError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function normalizeExtension(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return ext.startsWith('.') ? ext.slice(1) : ext;
}

// Content sniffing; the supplied name/extension alone is never trusted.
function sniffFormat(kind, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ExtractionError(400, 'EMPTY_FILE', 'The uploaded file is empty.');
  }
  if (buffer.length >= 5 && buffer.toString('ascii', 0, 5) === '%PDF-') return 'pdf';
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)) return 'xlsx';
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return 'csv';
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return 'csv';
  const probe = buffer.subarray(0, Math.min(buffer.length, 4096));
  if (probe.includes(0x00)) {
    if (kind === 'pdf') return 'pdf';
    if (kind === 'xlsx') return 'xlsx';
    return null;
  }
  return 'csv';
}

// RFC4180-ish CSV reader. Limits are enforced as rows and fields are produced,
// so a hostile file stops being materialised as soon as a cap is exceeded.
// An unterminated quoted field is a malformed file, not a valid single cell.
function parseDelimited(text, limits) {
  const maxRows = (limits && limits.maxRows) || MAX_ROWS;
  const maxColumns = (limits && limits.maxColumns) || MAX_HEADERS;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const endRow = () => {
    row.push(field);
    field = '';
    if (row.length > maxColumns) {
      throw new ExtractionError(400, 'TOO_MANY_COLUMNS', `The file has more than ${maxColumns} columns.`);
    }
    rows.push(row);
    row = [];
    if (rows.length > maxRows + 1) {
      throw new ExtractionError(400, 'TOO_MANY_ROWS', `The file has more than ${maxRows} data rows. Split it into smaller files.`);
    }
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else { inQuotes = false; }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === ',') {
      row.push(field);
      field = '';
      if (row.length > maxColumns) {
        throw new ExtractionError(400, 'TOO_MANY_COLUMNS', `The file has more than ${maxColumns} columns.`);
      }
      continue;
    }
    if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      endRow();
      continue;
    }
    if (ch === '\n') { endRow(); continue; }
    field += ch;
  }
  if (inQuotes) {
    throw new ExtractionError(400, 'MALFORMED_CSV', 'The CSV file has an unterminated quoted field. Fix the quoting and upload it again.');
  }
  endRow();
  return rows;
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// A single column with no delimiter is still a valid table; the mapping layer
// then reports the missing required destinations.
function csvTable(buffer) {
  const text = stripBom(buffer.toString('utf8'));
  if (!text.trim()) {
    throw new ExtractionError(400, 'EMPTY_FILE', 'The uploaded CSV file contains no data.');
  }
  return parseDelimited(text);
}

function cellText(cell) {
  const value = cell && cell.value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    // Formula cells: use the cached result only. The formula text is never evaluated.
    if ('result' in value) return value.result === null || value.result === undefined ? '' : String(value.result);
    if ('richText' in value && Array.isArray(value.richText)) return value.richText.map((r) => r.text || '').join('');
    if ('text' in value) return String(value.text || '');
    if ('error' in value) return '';
    if ('hyperlink' in value) return String(value.text || value.hyperlink || '');
    return '';
  }
  return String(value);
}

// Reads the ZIP central directory to bound expanded size before inflating.
// This is a pragmatic guard, not a full archive validator.
function inspectZip(buffer) {
  const eocdSignature = 0x06054b50;
  const centralSignature = 0x02014b50;
  let eocd = -1;
  const lowest = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= lowest; i -= 1) {
    if (buffer.readUInt32LE(i) === eocdSignature) { eocd = i; break; }
  }
  if (eocd < 0 || eocd + 22 > buffer.length) {
    throw new ExtractionError(400, 'INVALID_XLSX', 'The uploaded file could not be read as an XLSX workbook.');
  }
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new ExtractionError(400, 'SUSPICIOUS_ARCHIVE', `The workbook contains more than ${MAX_ZIP_ENTRIES} archive entries, so it was refused.`);
  }
  if (directoryOffset + directorySize > buffer.length) {
    throw new ExtractionError(400, 'INVALID_XLSX', 'The uploaded file could not be read as an XLSX workbook.');
  }
  let offset = directoryOffset;
  let entries = 0;
  let uncompressed = 0;
  let compressed = 0;
  const end = directoryOffset + directorySize;
  while (offset + 46 <= end) {
    if (buffer.readUInt32LE(offset) !== centralSignature) break;
    compressed += buffer.readUInt32LE(offset + 20);
    uncompressed += buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    entries += 1;
    offset += 46 + nameLength + extraLength + commentLength;
  }
  if (uncompressed > MAX_ZIP_UNCOMPRESSED) {
    throw new ExtractionError(400, 'SUSPICIOUS_ARCHIVE', 'The workbook expands beyond the supported size limit and was refused.');
  }
  if (compressed > 0 && uncompressed / compressed > MAX_ZIP_RATIO) {
    throw new ExtractionError(400, 'SUSPICIOUS_ARCHIVE', 'The workbook has an unsafe compression ratio and was refused.');
  }
  return { entries, uncompressed, compressed };
}

async function xlsxWorkbook(buffer) {
  inspectZip(buffer);
  const ExcelJS = require('exceljs');
  const { sanitizeXlsx } = require('./spreadsheetImport');
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(await sanitizeXlsx(buffer));
  } catch (err) {
    throw new ExtractionError(400, 'INVALID_XLSX', 'The uploaded file could not be read as an XLSX workbook. It may be corrupted or a legacy .xls file.');
  }
  return workbook;
}

function sheetTable(worksheet) {
  if (typeof worksheet.rowCount === 'number' && worksheet.rowCount > MAX_ROWS + 2) {
    throw new ExtractionError(400, 'TOO_MANY_ROWS', `The sheet has more than ${MAX_ROWS} data rows. Split it into smaller files.`);
  }
  const rows = [];
  worksheet.eachRow({ includeEmpty: true }, (row) => {
    const declared = Math.max(row.cellCount || 0, row.values ? row.values.length - 1 : 0);
    if (declared > MAX_HEADERS) {
      throw new ExtractionError(400, 'TOO_MANY_COLUMNS', `The sheet has more than ${MAX_HEADERS} columns.`);
    }
    const values = [];
    for (let c = 1; c <= declared; c += 1) values.push(cellText(row.getCell(c)));
    rows.push(values);
    if (rows.length > MAX_ROWS + 2) {
      throw new ExtractionError(400, 'TOO_MANY_ROWS', `The sheet has more than ${MAX_ROWS} data rows. Split it into smaller files.`);
    }
  });
  return rows;
}

function isBlankRow(row) {
  return !row || row.every((v) => String(v === null || v === undefined ? '' : v).trim() === '');
}

function pickSheet(workbook, requestedSheet) {
  const names = workbook.worksheets.map((w) => w.name);
  if (requestedSheet !== undefined && requestedSheet !== null && String(requestedSheet).trim() !== '') {
    const wanted = String(requestedSheet).trim();
    const byName = workbook.worksheets.find((w) => w.name === wanted);
    if (byName) return { sheet: byName, names };
    const index = Number(wanted);
    if (Number.isInteger(index) && index >= 0 && index < workbook.worksheets.length) {
      return { sheet: workbook.worksheets[index], names, selectedIndex: index };
    }
    throw new ExtractionError(400, 'SHEET_NOT_FOUND', `Sheet "${wanted}" was not found. Available sheets: ${names.join(', ') || '(none)'}.`);
  }
  const withData = workbook.worksheets.find((w) => sheetTable(w).some((r) => !isBlankRow(r)));
  if (!withData) {
    throw new ExtractionError(400, 'EMPTY_FILE', 'The workbook does not contain any data in its sheets.');
  }
  return { sheet: withData, names };
}

async function extractXlsx(buffer, options) {
  const workbook = await xlsxWorkbook(buffer);
  const { sheet, names } = pickSheet(workbook, options && options.sheet);
  const rows = sheetTable(sheet);
  return {
    format: 'xlsx',
    sheets: names,
    selected_sheet: sheet.name,
    selected_sheet_index: workbook.worksheets.indexOf(sheet),
    rows,
  };
}

// ---------------- PDF ----------------

function pdfLines(text) {
  return text
    .replace(/-- \d+ of \d+ --/g, '')
    .replace(/-- page \d+ of \d+ --/gi, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/, ''))
    .filter((line) => line.trim() !== '');
}

// Decide how a page's lines form columns. `mode` is recorded so ambiguous
// layouts can be reported instead of being presented as reliable structure.
function pdfPageRows(text) {
  const lines = pdfLines(text);
  if (lines.length === 0) return { rows: [], mode: 'empty' };
  const delimiters = ['\t', ',', ';', '|'];
  let best = null;
  let bestCount = 0;
  for (const d of delimiters) {
    const count = lines.reduce((acc, line) => acc + (line.includes(d) ? 1 : 0), 0);
    if (count > bestCount) { best = d; bestCount = count; }
  }
  if (best && bestCount >= Math.max(1, Math.ceil(lines.length / 2))) {
    return { rows: lines.map((line) => line.split(best).map((v) => v.trim())), mode: 'delimited' };
  }
  if (lines.some((line) => /\s{2,}/.test(line))) {
    return { rows: lines.map((line) => line.trim().split(/\s{2,}/).map((v) => v.trim())), mode: 'whitespace' };
  }
  return { rows: lines.map((line) => [line.trim()]), mode: 'single' };
}

function normalizeRow(row) {
  return row.map((v) => String(v === null || v === undefined ? '' : v).trim().toLowerCase());
}

function rowsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  const left = normalizeRow(a);
  const right = normalizeRow(b);
  return left.every((v, i) => v === right[i]);
}

async function extractPdf(buffer) {
  let result;
  try {
    const { PDFParse } = require('pdf-parse');
    const parser = new PDFParse({ data: buffer });
    result = await parser.getText();
    await parser.destroy();
  } catch (err) {
    throw new ExtractionError(400, 'INVALID_PDF', 'The PDF could not be read. It may be corrupted or password-protected.');
  }

  const total = (result && result.total) || 0;
  const fullText = (result && result.text) || '';
  if (total > MAX_PDF_PAGES) {
    throw new ExtractionError(400, 'PDF_TOO_MANY_PAGES', `The PDF has ${total} pages; the supported maximum is ${MAX_PDF_PAGES}.`);
  }
  if (fullText.length > MAX_PDF_TEXT_CHARS) {
    throw new ExtractionError(400, 'PDF_TOO_LARGE', 'The PDF contains more text than the supported limit.');
  }

  const pages = Array.isArray(result.pages) && result.pages.length > 0
    ? result.pages.map((p) => (p && typeof p.text === 'string' ? p.text : ''))
    : [fullText];

  const warnings = [];
  const rows = [];
  let headerRow = null;
  let skippedRepeatedHeaders = 0;
  const skippedPages = [];
  let sawSingleColumnPage = false;
  let sawWhitespacePage = false;
  const columnCounts = new Set();

  pages.forEach((pageText, pageIndex) => {
    const parsed = pdfPageRows(pageText);
    if (parsed.rows.length === 0) return;
    let pageRows = parsed.rows;

    if (parsed.mode === 'single') sawSingleColumnPage = true;
    if (parsed.mode === 'whitespace') sawWhitespacePage = true;

    if (pageIndex === 0) {
      headerRow = pageRows[0];
      rows.push(...pageRows);
    } else if (headerRow && rowsEqual(pageRows[0], headerRow)) {
      // A page that begins with the same header row is a page-break artifact,
      // not student data. Only the first row of a page is eligible for removal.
      pageRows = pageRows.slice(1);
      skippedRepeatedHeaders += 1;
      skippedPages.push(pageIndex + 1);
      rows.push(...pageRows);
    } else {
      // A different or missing header: keep the rows exactly as extracted.
      rows.push(...pageRows);
    }

    for (const r of pageRows) columnCounts.add(r.length);
  });

  if (rows.length === 0) {
    throw new ExtractionError(422, 'SCANNED_PDF', 'No readable table text was found in this PDF. It appears to be a scanned or image-only document. Upload a text-based PDF, CSV or XLSX file instead.');
  }

  const characters = fullText.replace(/\s/g, '').length;
  if (characters < 20 || rows.length < 2) {
    throw new ExtractionError(
      422,
      'SCANNED_PDF',
      'No readable table text was found in this PDF. It appears to be a scanned or image-only document. Upload a text-based PDF, CSV or XLSX file instead.'
    );
  }

  if (skippedRepeatedHeaders > 0) {
    warnings.push({
      code: 'REPEATED_HEADER_SKIPPED',
      message: `Repeated page headers were skipped on page(s) ${skippedPages.join(', ')} so they are not imported as student data.`,
      pages: skippedPages,
    });
  }
  if (sawSingleColumnPage) {
    warnings.push({
      code: 'AMBIGUOUS_COLUMNS',
      message: 'Column boundaries could not be established for at least one PDF page; the extracted text may not represent reliable student columns. Review the sample source text, or upload the data as CSV or XLSX for an exact layout.',
    });
  } else if (sawWhitespacePage) {
    warnings.push({
      code: 'HEURISTIC_COLUMNS',
      message: 'Column boundaries were inferred from spacing in at least one PDF page. Verify the mapping and sample values, or upload the data as CSV or XLSX for an exact layout.',
    });
  }
  if (columnCounts.size > 1) {
    warnings.push({
      code: 'INCONSISTENT_COLUMN_COUNTS',
      message: `Extracted rows contain different numbers of columns (${[...columnCounts].sort((a, b) => a - b).join(', ')}). Verify the mapping before continuing.`,
    });
  }

  return {
    format: 'pdf',
    pages: total,
    rows,
    warnings,
    skipped_repeated_headers: skippedRepeatedHeaders,
    source_text_preview: fullText.slice(0, SOURCE_TEXT_PREVIEW_CHARS),
  };
}

// ---------------- Table assembly ----------------

function buildTable(rows, format) {
  // The first row is always the header row: it is never skipped, so an empty
  // header row is an explicit error rather than a silently promoted data row.
  const cleaned = rows;
  if (cleaned.length === 0) {
    throw new ExtractionError(400, 'EMPTY_FILE', 'The uploaded file does not contain any rows.');
  }
  const rawHeaders = cleaned[0] || [];
  if (rawHeaders.length > MAX_HEADERS) {
    throw new ExtractionError(400, 'TOO_MANY_COLUMNS', `The file has more than ${MAX_HEADERS} columns.`);
  }
  if (rawHeaders.every((h) => String(h === null || h === undefined ? '' : h).trim() === '')) {
    throw new ExtractionError(400, 'EMPTY_HEADERS', 'The first row must contain column headers, but it is empty.');
  }
  const headers = rawHeaders.map((h, index) => ({
    ordinal: index,
    source_header: String(h === null || h === undefined ? '' : h).trim(),
  }));
  const seen = new Map();
  for (const header of headers) {
    const key = header.source_header.toLowerCase();
    if (!key) { header.duplicate_header = headers.some((h) => h !== header && !h.source_header); continue; }
    const count = (seen.get(key) || 0) + 1;
    seen.set(key, count);
    header.duplicate_header = count > 1;
  }
  const dataRows = cleaned.slice(1).filter((r) => !isBlankRow(r));
  if (dataRows.length > MAX_ROWS) {
    throw new ExtractionError(400, 'TOO_MANY_ROWS', `The file has more than ${MAX_ROWS} data rows. Split it into smaller files.`);
  }
  return { format, headers, dataRows };
}

/**
 * Extract a tabular region from an uploaded buffer.
 * @param {{ filename?: string, buffer: Buffer, sheet?: string|number }} input
 */
async function extractTable(input) {
  const { filename, buffer } = input || {};
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ExtractionError(400, 'EMPTY_FILE', 'The uploaded file is empty.');
  }
  const declared = normalizeExtension(filename);
  const kind = ['csv', 'xlsx', 'xls', 'pdf'].includes(declared) ? declared : null;
  if (!kind) {
    throw new ExtractionError(415, 'UNSUPPORTED_FORMAT', 'Unsupported file type. Upload a .csv, .xlsx or text-based .pdf file.');
  }
  if (kind === 'xls') {
    throw new ExtractionError(415, 'UNSUPPORTED_FORMAT', 'Legacy .xls files are not supported. Save the file as .xlsx or .csv and upload again.');
  }
  const sniffed = sniffFormat(kind, buffer);
  if (!sniffed) {
    throw new ExtractionError(400, 'INVALID_FILE', 'The file content does not match a supported format.');
  }
  if (sniffed !== kind) {
    throw new ExtractionError(
      400,
      'FORMAT_MISMATCH',
      `The file content is ${sniffed.toUpperCase()} but its name indicates ${kind.toUpperCase()}. Rename the file to match its actual format.`
    );
  }

  const checksum = crypto.createHash('sha256').update(buffer).digest('hex');

  if (kind === 'csv') {
    const table = buildTable(csvTable(buffer), 'csv');
    return { ...table, checksum, warnings: [] };
  }
  if (kind === 'xlsx') {
    const extracted = await extractXlsx(buffer, input);
    const table = buildTable(extracted.rows, 'xlsx');
    return { ...table, checksum, sheets: extracted.sheets, selected_sheet: extracted.selected_sheet, warnings: [] };
  }
  const extracted = await extractPdf(buffer);
  const table = buildTable(extracted.rows, 'pdf');
  return {
    ...table,
    checksum,
    pages: extracted.pages,
    warnings: extracted.warnings,
    skipped_repeated_headers: extracted.skipped_repeated_headers,
    source_text_preview: extracted.source_text_preview,
  };
}

module.exports = {
  extractTable,
  ExtractionError,
  MAX_ROWS,
  MAX_HEADERS,
  MAX_PDF_PAGES,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_UNCOMPRESSED,
  MAX_ZIP_RATIO,
  // exported for focused unit checks
  parseDelimited,
  sniffFormat,
  inspectZip,
  pdfPageRows,
};
