'use strict';
// Robust spreadsheet import: real-world .xlsx files (Excel/Google Sheets/
// generators) often carry comments, threaded comments, drawings and extra
// instruction sheets. ExcelJS crashes on some comment relationships
// ("Cannot read properties of undefined (reading 'comments')"), so strip
// non-data parts before parsing, and pick the sheet that actually contains
// the required headers instead of blindly taking the first sheet.
const ExcelJS = require('exceljs');
const JSZip = require('jszip');

class SpreadsheetError extends Error {
  constructor(message) { super(message); this.name = 'SpreadsheetError'; this.status = 400; }
}

const STRIP_PREFIXES = [
  'xl/comments/', 'xl/threadedcomments/', 'xl/drawings/', 'xl/persons/',
  'xl/media/', 'xl/embeddings/', 'xl/activex/',
];
const STRIP_FILES = ['xl/calcchain.xml'];
const STRIP_REL_TYPES = /(comments|threadedcomments|vmldrawing|drawing|person|image|oleobject|activexcontrol)/i;

async function sanitizeXlsx(buffer) {
  let zip;
  try { zip = await JSZip.loadAsync(buffer); } catch (e) {
    throw new SpreadsheetError('File could not be read as an Excel (.xlsx) workbook. Save it as .xlsx or CSV and try again.');
  }
  const removed = [];
  for (const name of Object.keys(zip.files)) {
    const lower = name.toLowerCase();
    if (STRIP_PREFIXES.some((p) => lower.startsWith(p)) || STRIP_FILES.includes(lower)) {
      zip.remove(name); removed.push(lower);
    }
  }
  if (!removed.length) return buffer;
  // Remove relationships pointing at stripped parts.
  for (const name of Object.keys(zip.files)) {
    if (!name.toLowerCase().endsWith('.rels')) continue;
    let xml = await zip.file(name).async('string');
    xml = xml.replace(/<Relationship\b[^>]*\/>/g, (tag) => {
      const type = (tag.match(/Type="([^"]*)"/) || [])[1] || '';
      const target = (tag.match(/Target="([^"]*)"/) || [])[1] || '';
      return (STRIP_REL_TYPES.test(type) || /comments|drawings|persons|media/i.test(target)) ? '' : tag;
    });
    zip.file(name, xml);
  }
  // Remove content-type overrides for stripped parts.
  const ct = zip.file('[Content_Types].xml');
  if (ct) {
    let xml = await ct.async('string');
    xml = xml.replace(/<Override\b[^>]*\/>/g, (tag) =>
      /comments|threadedcomments|drawings|persons|calcchain/i.test(tag) ? '' : tag);
    zip.file('[Content_Types].xml', xml);
  }
  // Remove worksheet elements referencing stripped drawings/comments.
  for (const name of Object.keys(zip.files)) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/i.test(name)) continue;
    let xml = await zip.file(name).async('string');
    xml = xml
      .replace(/<legacyDrawing\b[^>]*\/>/g, '')
      .replace(/<drawing\b[^>]*\/>/g, '')
      .replace(/<oleObjects>[\s\S]*?<\/oleObjects>/g, '')
      .replace(/<controls>[\s\S]*?<\/controls>/g, '');
    zip.file(name, xml);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function loadWorkbook(buffer, filename) {
  const name = String(filename || '').toLowerCase();
  const workbook = new ExcelJS.Workbook();
  try {
    if (name.endsWith('.csv')) {
      await workbook.csv.read(require('stream').Readable.from(buffer));
    } else if (name.endsWith('.xls')) {
      throw new SpreadsheetError('Legacy .xls files are not supported. Open the file and Save As .xlsx or CSV, then import again.');
    } else {
      await workbook.xlsx.load(await sanitizeXlsx(buffer));
    }
  } catch (err) {
    if (err instanceof SpreadsheetError) throw err;
    throw new SpreadsheetError('File could not be read as Excel/CSV. Check the file opens in Excel, save as .xlsx or CSV, and try again.');
  }
  if (!workbook.worksheets.length) throw new SpreadsheetError('Workbook contains no sheets.');
  return workbook;
}

function normalizeHeader(v) {
  return String(v == null ? '' : v).trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function cellText(cell) {
  const value = cell && cell.value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    if ('result' in value) return value.result == null ? '' : String(value.result);
    if (Array.isArray(value.richText)) return value.richText.map((r) => r.text || '').join('');
    if ('text' in value) return String(value.text || '');
    if ('hyperlink' in value) return String(value.text || value.hyperlink || '');
    return '';
  }
  return String(value);
}

// Find the sheet + header row containing the required headers (searches the
// first 5 rows of every sheet, so instruction sheets / title rows are fine).
function pickWorksheet(workbook, requiredHeaders) {
  let best = null;
  for (const worksheet of workbook.worksheets) {
    for (let r = 1; r <= Math.min(5, worksheet.rowCount || 1); r++) {
      const row = worksheet.getRow(r);
      const headers = [];
      row.eachCell({ includeEmpty: true }, (cell, col) => { headers[col] = normalizeHeader(cellText(cell)); });
      const idx = {};
      let matched = 0;
      for (const h of requiredHeaders) {
        idx[h] = headers.findIndex((x) => x === h);
        if (idx[h] !== -1) matched++;
      }
      if (!best || matched > best.matched) best = { worksheet, headerRowNumber: r, idx, matched };
      if (matched === requiredHeaders.length) return best;
    }
  }
  const sheets = workbook.worksheets.map((w) => w.name).join(', ');
  throw new SpreadsheetError(
    `No sheet contains the required columns: ${requiredHeaders.join(', ')}. Sheets found: ${sheets}. ` +
    'Check the header row spelling (first row of the data sheet).');
}

module.exports = { SpreadsheetError, sanitizeXlsx, loadWorkbook, pickWorksheet, cellText, normalizeHeader };
