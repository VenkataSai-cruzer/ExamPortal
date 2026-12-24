'use strict';
// Universal import extraction (students + questions).
//
// Flow the UI drives: POST /api/import/preview extracts rows from ANY
// .xlsx/.xls/.csv/.pdf WITHOUT saving anything; the teacher edits the rows;
// POST /api/import/save re-validates the edited rows server-side and only
// then writes, in one transaction, skipping invalid/duplicate rows.
//
// The legacy direct-save endpoints (POST /api/students/import,
// POST /api/questions/import) are untouched and keep their response shapes.
//
// Honest limits:
//  - True legacy BIFF .xls (OLE compound file) cannot be read by ExcelJS and
//    no maintained pure-JS reader is bundled; such files get a clear 400
//    asking for .xlsx/CSV. ".xls" files that are really xlsx/csv/html (a
//    common export trick) ARE parsed by content sniffing.
//  - PDF is text extraction only (pdf-parse, already a dependency). Scanned
//    / image PDFs return zero rows plus a clear warning; no OCR is faked.
//    Table/MCQ layout parsing is heuristic and every row stays editable.

const { loadWorkbook, cellText: sheetCellText, SpreadsheetError } = require('./spreadsheetImport');
const { sanitizeText } = require('../utils/sanitize');
const registry = require('./canonicalRegistry');

const MAX_ROWS = 5000;
const HEADER_SEARCH_ROWS = 10;
const STUB_HASH = '$2a$10$unusedstubhashfortelekioskstudentaccounts0000000000000';

class ImportError extends Error {
  constructor(message, status = 400) { super(message); this.name = 'ImportError'; this.status = status; }
}

const FIELDS = {
  students: ['name', 'registration_number', 'class_name'],
  questions: ['subject', 'class_name', 'question_text', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_answer', 'difficulty'],
};

// Header synonyms, compared after normalizeHeader() so case, spaces,
// underscores and punctuation never matter ("Reg. No." == "reg_no").
const SYNONYMS = {
  name: ['name', 'student name', 'full name', 'student full name', 'name of student', 'name of the student',
    'candidate name', 'name of candidate', 'student', 'candidate'],
  surname: ['surname', 'last name', 'family name'],
  first_name: ['first name', 'given name', 'firstname'],
  other_name: ['other name', 'middle name', 'other names'],
  registration_number: ['registration number', 'registration no', 'reg no', 'reg number', 'regd no', 'regd number',
    'registration', 'roll number', 'roll no', 'roll', 'admission number', 'admission no', 'admission',
    'hall ticket', 'hall ticket number', 'hall ticket no', 'ht no', 'student id', 'pin number', 'pin no'],
  class_name: ['class name', 'class', 'class section', 'section', 'branch section', 'year section',
    'year branch section', 'branch and section', 'programme section', 'program section', 'batch section', 'group'],
  subject: ['subject', 'subject name', 'course', 'course name', 'paper', 'paper name'],
  // Canonical registry codes may arrive as their own columns; they map to
  // the registry entry first, with the name column as fallback.
  class_code: ['class code', 'section code', 'canonical class code'],
  subject_code: ['subject code', 'course code', 'canonical subject code'],
  question_text: ['question text', 'question', 'questions', 'q text', 'question statement', 'problem statement', 'problem'],
  option_a: ['option a', 'a', 'option 1', 'choice a', 'choice 1', 'opt a', 'first option'],
  option_b: ['option b', 'b', 'option 2', 'choice b', 'choice 2', 'opt b', 'second option'],
  option_c: ['option c', 'c', 'option 3', 'choice c', 'choice 3', 'opt c', 'third option'],
  option_d: ['option d', 'd', 'option 4', 'choice d', 'choice 4', 'opt d', 'fourth option'],
  correct_answer: ['correct answer', 'answer', 'correct option', 'answer key', 'key', 'correct', 'ans', 'correct choice'],
  difficulty: ['difficulty', 'difficulty level', 'level', 'complexity'],
  // Components combined into class_name when a sheet splits them out.
  _year: ['year', 'academic year', 'year of study'],
  _branch: ['branch', 'department', 'dept', 'programme', 'program'],
};

function normalizeHeader(v) {
  return String(v == null ? '' : v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

const HEADER_TO_FIELD = (() => {
  const map = new Map();
  for (const [field, names] of Object.entries(SYNONYMS)) {
    for (const n of names) if (!map.has(n)) map.set(n, field);
  }
  // Canonical field names themselves (question_text, registration_number...).
  for (const f of [...FIELDS.students, ...FIELDS.questions, 'surname', 'first_name', 'other_name', 'class_code', 'subject_code']) {
    map.set(normalizeHeader(f), f);
  }
  map.set('class', 'class_name');
  map.set('correct option', 'correct_answer');
  map.set('admission number', 'registration_number');
  return map;
})();

function str(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    return Number.isInteger(v) ? String(v) : String(v);
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v).trim();
}

// Registration numbers: keep leading zeros / text exactly; only a purely
// numeric "123.0" (spreadsheet float artefact) collapses to "123".
function cleanRegistration(v) {
  const s = str(v).replace(/\s+/g, '');
  return /^\d+\.0+$/.test(s) ? s.slice(0, s.indexOf('.')) : s;
}

const DIFFICULTY_SYNONYMS = {
  easy: 'easy', simple: 'easy', low: 'easy', beginner: 'easy', basic: 'easy', 1: 'easy',
  medium: 'medium', moderate: 'medium', average: 'medium', normal: 'medium', intermediate: 'medium', 2: 'medium',
  hard: 'hard', difficult: 'hard', high: 'hard', advanced: 'hard', tough: 'hard', 3: 'hard',
};

// Returns { value, error } — blank defaults to medium (per contract).
function normalizeDifficulty(raw) {
  const s = str(raw).toLowerCase();
  if (!s) return { value: 'medium', error: null };
  const v = DIFFICULTY_SYNONYMS[s];
  if (v) return { value: v, error: null };
  return { value: 'medium', error: `difficulty "${str(raw)}" is not easy, medium or hard.` };
}

// Accepts A-D (any case, "(B)", "Option B", "B. text"), 1-4, or the full
// text of one of the options. Returns '' when it cannot be resolved.
function normalizeCorrectAnswer(raw, row) {
  const s = str(raw);
  if (!s) return '';
  const opts = ['option_a', 'option_b', 'option_c', 'option_d'].map((f) => str(row && row[f]));
  const byText = (text) => {
    const t = text.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!t) return '';
    const hits = opts.map((o, i) => (o.trim().toLowerCase().replace(/\s+/g, ' ') === t ? i : -1)).filter((i) => i >= 0);
    return hits.length === 1 ? 'ABCD'[hits[0]] : '';
  };
  if (/^[1-4]$/.test(s)) return 'ABCD'[Number(s) - 1];
  let m = s.match(/^(?:option|choice|opt)?\s*\(?([a-dA-D])\)?$/);
  if (m) return m[1].toUpperCase();
  m = s.match(/^\(?([a-dA-D])\)?\s*[.):\-]\s*(.+)$/);
  if (m) {
    const letter = m[1].toUpperCase();
    // "B. <text>" — trust the letter only if the text matches that option
    // (or no option text is known yet); otherwise fall back to text match.
    const optText = opts['ABCD'.indexOf(letter)];
    if (!optText || optText.trim().toLowerCase() === m[2].trim().toLowerCase()) return letter;
    return byText(m[2]) || letter;
  }
  m = s.match(/^(?:option|choice|opt)\s*([1-4])$/i);
  if (m) return 'ABCD'[Number(m[1]) - 1];
  return byText(s);
}

function normKeyText(s) {
  return str(s).toLowerCase().replace(/\s+/g, ' ').replace(/[.\s]+$/, '');
}

// Coerce an extracted/edited raw row into canonical fields. Accepts the
// aliases the old import shapes used (class, correct_option,
// admission_number, surname/first_name) so edited rows round-trip safely.
function mappingCode(raw, kindKey, field) {
  const mapping = raw && raw._canonical;
  if (!mapping) return '';
  const entry = mapping[kindKey];
  return str(mapping[field] ?? (entry && (entry.canonical_code ?? entry.code)) ?? '');
}
function canonicalRow(kind, raw) {
  const r = raw || {};
  if (kind === 'students') {
    let name = str(r.name);
    if (!name && (r.surname || r.first_name || r.other_name)) {
      name = [str(r.surname), str(r.first_name), str(r.other_name)].filter(Boolean).join(' ');
    }
    return {
      name,
      registration_number: cleanRegistration(r.registration_number ?? r.admission_number ?? r.roll_number ?? ''),
      class_name: str(r.class_name ?? r.class ?? ''),
      class_code: registry.normalizeCode(r.class_code ?? mappingCode(r, 'class', 'class_code')),
    };
  }
  const row = {
    subject: str(r.subject ?? r.subject_name ?? ''),
    subject_code: registry.normalizeCode(r.subject_code ?? mappingCode(r, 'subject', 'subject_code')),
    class_name: str(r.class_name ?? r.class ?? ''),
    class_code: registry.normalizeCode(r.class_code ?? mappingCode(r, 'class', 'class_code')),
    question_text: str(r.question_text ?? r.question ?? ''),
    option_a: str(r.option_a), option_b: str(r.option_b),
    option_c: str(r.option_c), option_d: str(r.option_d),
    correct_answer: '',
    difficulty: 'medium',
  };
  row.correct_answer = normalizeCorrectAnswer(r.correct_answer ?? r.correct_option ?? r.answer ?? '', row)
    || str(r.correct_answer ?? r.correct_option ?? r.answer ?? '');
  row._difficultyRaw = r.difficulty;
  return row;
}

function validateRow(kind, row) {
  const errors = [];
  if (kind === 'students') {
    if (!row.name) errors.push('name is missing.');
    if (!row.registration_number) errors.push('registration_number is missing.');
    if (!row.class_name && !row.class_code) errors.push('class_name is missing.');
  } else {
    if (!row.subject && !row.subject_code) errors.push('subject is missing.');
    // class_name is optional for questions (blank = any section, class_id NULL),
    // matching the question bank and the preview UI. Students require a class.
    if (!row.question_text) errors.push('question_text is missing.');
    for (const f of ['option_a', 'option_b', 'option_c', 'option_d']) {
      if (!row[f]) errors.push(`${f} is missing.`);
    }
    if (!row.correct_answer) errors.push('correct_answer is missing.');
    else if (!/^[A-D]$/.test(row.correct_answer)) {
      errors.push(`correct_answer "${row.correct_answer}" must be A, B, C or D (or the full text of an option).`);
    }
    const d = normalizeDifficulty(row._difficultyRaw);
    row.difficulty = d.value;
    if (d.error) errors.push(d.error);
  }
  for (const f of FIELDS[kind]) {
    if (row[f] && String(row[f]).length > 10000) errors.push(`${f} is too long.`);
  }
  return errors;
}

function duplicateKey(kind, row) {
  if (kind === 'students') {
    return row.registration_number ? `reg:${row.registration_number.toUpperCase()}` : '';
  }
  return row.question_text ? `q:${normKeyText(row.subject)}|${normKeyText(row.question_text)}` : '';
}

// Existing-DB duplicate keys + (for questions) subject name -> id, so
// faculty scoping can be checked without creating anything.
function dbState(db, kind) {
  if (kind === 'students') {
    const regs = new Set(db.prepare('SELECT admission_number FROM students').all()
      .map((r) => String(r.admission_number).toUpperCase()));
    return { regs };
  }
  const subjects = db.prepare('SELECT id, name FROM subjects').all();
  const subjectIdByName = new Map(subjects.map((s) => [normKeyText(s.name), s.id]));
  const subjectNameById = new Map(subjects.map((s) => [s.id, s.name]));
  const questionKeys = new Set(db.prepare(
    'SELECT q.question_text, s.name AS subject FROM questions q JOIN subjects s ON s.id = q.subject_id'
  ).all().map((r) => `q:${normKeyText(r.subject)}|${normKeyText(r.question_text)}`));
  return { subjectIdByName, subjectNameById, questionKeys };
}

// Attach _canonical mapping/suggestions to a row and rewrite its
// class/subject to the canonical name+code when the input resolves by
// code, name or alias ("3 CSE A" -> III CSE-A / III-CSE-A, "DSA" ->
// Data Structures / DATA-STRUCTURES). Unmatched input keeps its text and
// carries suggestions + the code it would be created with. Read-only:
// preview must never write to the database.
function annotateCanonical(db, kind, row, entries) {
  const classMapping = registry.mappingInEntries(entries.classes, 'class', {
    code: row.class_code || null, name: row.class_name || null,
  });
  if (classMapping.status === 'matched') {
    row.class_name = classMapping.name;
    row.class_code = classMapping.canonical_code;
  }
  if (kind === 'students') {
    row._canonical = {
      class: classMapping,
      class_code: classMapping.canonical_code || row.class_code || null,
      class_name: classMapping.name || row.class_name || null,
      suggestions: classMapping.suggestions,
    };
    return row._canonical;
  }
  const subjectMapping = registry.mappingInEntries(entries.subjects, 'subject', {
    code: row.subject_code || null, name: row.subject || null,
  });
  if (subjectMapping.status === 'matched') {
    row.subject = subjectMapping.name;
    row.subject_code = subjectMapping.canonical_code;
  }
  row._canonical = {
    subject: subjectMapping,
    class: classMapping,
    subject_code: subjectMapping.canonical_code || row.subject_code || null,
    subject_name: subjectMapping.name || row.subject || null,
    class_code: classMapping.canonical_code || row.class_code || null,
    class_name: classMapping.name || row.class_name || null,
    suggestions: { subject: subjectMapping.suggestions, class: classMapping.suggestions },
  };
  return row._canonical;
}

// Attach _row/_errors/_duplicate/_canonical to canonical rows. scopeIds:
// null = unrestricted faculty; otherwise the subject ids a teacher may import.
function annotateRows(db, kind, rows, scopeIds) {
  const state = dbState(db, kind);
  const entries = {
    classes: registry.loadEntries(db, 'classes'),
    subjects: registry.loadEntries(db, 'subjects'),
  };
  const seen = new Map(); // duplicateKey -> first _row
  for (const row of rows) {
    annotateCanonical(db, kind, row, entries);
    const errors = validateRow(kind, row);
    // A code that matches nothing cannot create a nameless entry on save.
    const classMapping = row._canonical.class;
    if (classMapping.input_code && !classMapping.input && classMapping.status !== 'matched') {
      errors.push(`class_code "${classMapping.input_code}" does not match any class; add class_name to create it.`);
    }
    if (kind === 'questions') {
      const subjectMapping = row._canonical.subject;
      if (subjectMapping.input_code && !subjectMapping.input && subjectMapping.status !== 'matched') {
        errors.push(`subject_code "${subjectMapping.input_code}" does not match any subject; add subject to create it.`);
      }
    }
    let duplicate = false;
    const key = duplicateKey(kind, row);
    if (key && seen.has(key)) {
      duplicate = true;
      errors.push(kind === 'students'
        ? `Duplicate registration_number "${row.registration_number}" in this file (first seen at row ${seen.get(key)}).`
        : `Duplicate question in this file (first seen at row ${seen.get(key)}).`);
    } else if (key) {
      seen.set(key, row._row);
    }
    if (kind === 'students' && row.registration_number
        && state.regs.has(row.registration_number.toUpperCase())) {
      duplicate = true;
      errors.push(`A student with registration_number "${row.registration_number}" already exists.`);
    }
    if (kind === 'questions') {
      if (key && state.questionKeys.has(key)) {
        duplicate = true;
        errors.push('This question already exists for this subject.');
      }
      if (scopeIds !== null && (row.subject || row.subject_code)) {
        // Scope follows the canonical entry: importing by alias/code of an
        // assigned subject is fine; an unmatched subject would create a
        // new one, which a restricted teacher may not do.
        const sid = row._canonical.subject.id
          ?? state.subjectIdByName.get(normKeyText(row.subject));
        if (sid === undefined || sid === null || !scopeIds.includes(Number(sid))) {
          errors.push(`Subject "${row.subject || row.subject_code}" is not assigned to you.`);
        }
      }
    }
    row._errors = errors;
    row._duplicate = duplicate;
    delete row._difficultyRaw;
  }
  return rows;
}

function summarize(rows) {
  return {
    total: rows.length,
    valid: rows.filter((r) => r._errors.length === 0).length,
    invalid: rows.filter((r) => r._errors.length > 0).length,
    duplicates: rows.filter((r) => r._duplicate).length,
  };
}

// ---------------------------------------------------------------------------
// Spreadsheet / CSV extraction
// ---------------------------------------------------------------------------

// Match one candidate header row (array of raw cell strings, 0-based) to
// canonical fields. Returns { colFor: Map field->colIndex, matched:Set }.
function matchHeaders(kind, cells) {
  const colFor = new Map();
  cells.forEach((cell, col) => {
    const field = HEADER_TO_FIELD.get(normalizeHeader(cell));
    if (field && !colFor.has(field)) colFor.set(field, col);
  });
  // A split surname/first_name pair counts as the name field.
  const matched = new Set([...colFor.keys()].filter((f) => FIELDS[kind].includes(f)));
  if (kind === 'students' && (colFor.has('surname') || colFor.has('first_name'))) matched.add('name');
  return { colFor, matched };
}

// Turn a 2-D string grid (one sheet) into canonical rows, or return null
// when no plausible header row exists in the first HEADER_SEARCH_ROWS rows.
function rowsFromGrid(kind, grid) {
  let best = null;
  const search = Math.min(HEADER_SEARCH_ROWS, grid.length);
  for (let r = 0; r < search; r++) {
    const { colFor, matched } = matchHeaders(kind, grid[r] || []);
    const score = matched.size;
    if (!best || score > best.score) best = { headerRow: r, colFor, matched, score };
  }
  const minScore = kind === 'students' ? 2 : 3;
  if (!best || best.score < minScore) return null;

  const { colFor, headerRow } = best;
  const warnings = [];
  if (headerRow > 0) warnings.push(`Skipped ${headerRow} title row(s) above the header row.`);
  const missing = FIELDS[kind].filter((f) => f !== 'difficulty' && !best.matched.has(f)
    && !(f === 'class_name' && colFor.has('class_code'))
    && !(f === 'subject' && colFor.has('subject_code')));
  if (missing.length) {
    warnings.push(`No column found for: ${missing.join(', ')}. Those fields are blank below — fill them before saving.`);
  }
  const headersFound = (grid[headerRow] || []).map((h) => str(h)).filter(Boolean);

  // Year + Branch (+ Section) split columns combine into class_name.
  const splitClass = !colFor.has('class_name') || (colFor.has('_year') && colFor.has('_branch'));
  const get = (cells, field) => (colFor.has(field) ? str(cells[colFor.get(field)]) : '');

  const rows = [];
  const fillDown = { subject: '', class_name: '', subject_code: '', class_code: '' }; // vertically merged cells
  for (let r = headerRow + 1; r < grid.length; r++) {
    const cells = grid[r] || [];
    if (cells.every((c) => !str(c))) continue;
    // A repeated header row mid-sheet (page-break artefact) is not data.
    if (matchHeaders(kind, cells).matched.size >= minScore
        && cells.some((c) => normalizeHeader(c) && HEADER_TO_FIELD.has(normalizeHeader(c)))
        && get(cells, kind === 'students' ? 'registration_number' : 'question_text')
          && HEADER_TO_FIELD.has(normalizeHeader(get(cells, kind === 'students' ? 'registration_number' : 'question_text')))) {
      continue;
    }
    const raw = {};
    for (const f of [...FIELDS[kind], 'surname', 'first_name', 'other_name', 'class_code', 'subject_code']) raw[f] = get(cells, f);
    if (splitClass && (colFor.has('_year') || colFor.has('_branch'))) {
      const parts = [get(cells, '_year'), get(cells, '_branch')];
      // 'section' mapped to class_name; in split mode it is the last part.
      if (colFor.has('class_name')) parts.push(get(cells, 'class_name'));
      const combined = parts.filter(Boolean).join(' ').replace(/\s+-\s+/g, '-').trim();
      // "III CSE A" -> "III CSE-A" to match class naming used elsewhere.
      raw.class_name = combined.replace(/^(\S+\s+\S+)\s+([A-Za-z])$/, '$1-$2');
    }
    for (const f of ['subject', 'class_name', 'subject_code', 'class_code']) {
      if (raw[f]) fillDown[f] = raw[f];
      else if (fillDown[f] && colFor.has(f)) raw[f] = fillDown[f];
    }
    const row = canonicalRow(kind, raw);
    row._row = r + 1; // 1-based sheet row, as the teacher sees in Excel
    rows.push(row);
    if (rows.length > MAX_ROWS) throw new ImportError(`The file has more than ${MAX_ROWS} data rows. Split it into smaller files.`);
  }
  return { rows, headersFound, warnings, score: best.score, headerRow };
}

// No recognizable headers anywhere: map columns positionally to the
// canonical field order so the teacher still gets editable rows.
function positionalRows(kind, grid) {
  const fields = FIELDS[kind];
  const rows = [];
  grid.forEach((cells, r) => {
    if (!cells || cells.every((c) => !str(c))) return;
    const raw = {};
    fields.forEach((f, i) => { raw[f] = str(cells[i]); });
    const row = canonicalRow(kind, raw);
    row._row = r + 1;
    rows.push(row);
  });
  if (rows.length > MAX_ROWS) throw new ImportError(`The file has more than ${MAX_ROWS} data rows. Split it into smaller files.`);
  return rows;
}

function worksheetGrid(worksheet) {
  const grid = [];
  const maxRow = worksheet.rowCount || 0;
  if (maxRow > MAX_ROWS + HEADER_SEARCH_ROWS + 5) {
    throw new ImportError(`The sheet has more than ${MAX_ROWS} data rows. Split it into smaller files.`);
  }
  for (let r = 1; r <= maxRow; r++) {
    const row = worksheet.getRow(r);
    const width = Math.min(100, Math.max(row.cellCount || 0, worksheet.columnCount || 0));
    const cells = [];
    for (let c = 1; c <= width; c++) {
      const cell = row.getCell(c);
      // Merged cells: slaves read through to the master value in ExcelJS,
      // but be explicit so a merged class/subject title is not lost.
      const src = cell && cell.isMerged && cell.master ? cell.master : cell;
      cells.push(sheetCellText(src));
    }
    grid.push(cells);
  }
  return grid;
}

async function extractWorkbook(kind, buffer, fileName) {
  const workbook = await loadWorkbook(buffer, fileName);
  const sheetNames = workbook.worksheets.map((w) => w.name);
  let best = null;
  let fallback = null;
  for (const ws of workbook.worksheets) {
    const grid = worksheetGrid(ws);
    const found = rowsFromGrid(kind, grid);
    if (found && (!best || found.score > best.found.score
        || (found.score === best.found.score && found.rows.length > best.found.rows.length))) {
      best = { ws, grid, found };
    }
    if (!fallback || grid.filter((g) => g.some((c) => str(c))).length
        > fallback.grid.filter((g) => g.some((c) => str(c))).length) {
      fallback = { ws, grid };
    }
  }
  const warnings = [];
  if (!best) {
    warnings.push('No recognizable header row was found in any sheet, so columns were mapped in order '
      + `(${FIELDS[kind].join(', ')}). Check every row before saving.`);
    if (sheetNames.length > 1) warnings.push(`Sheets in file: ${sheetNames.join(', ')}. Used "${fallback.ws.name}".`);
    return {
      rows: positionalRows(kind, fallback.grid), headersFound: [],
      sheetNames, chosenSheet: fallback.ws.name, warnings,
    };
  }
  warnings.push(...best.found.warnings);
  const others = sheetNames.filter((n) => n !== best.ws.name);
  if (others.length) warnings.push(`Used sheet "${best.ws.name}". Other sheet(s) were not imported: ${others.join(', ')}.`);
  return {
    rows: best.found.rows, headersFound: best.found.headersFound,
    sheetNames, chosenSheet: best.ws.name, warnings,
  };
}

// CSV/TSV with delimiter sniffing; values stay text so leading zeros in
// registration numbers survive (ExcelJS CSV parsing would coerce them).
function parseDelimited(text) {
  const firstLines = text.split(/\r?\n/).slice(0, 5).join('\n');
  let delimiter = ',';
  let bestCount = -1;
  for (const d of [',', ';', '\t', '|']) {
    const count = firstLines.split(d).length - 1;
    if (count > bestCount) { bestCount = count; delimiter = d; }
  }
  const rows = [];
  let row = []; let field = ''; let inQuotes = false;
  const endRow = () => { row.push(field); field = ''; rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === '') { inQuotes = true; continue; }
    if (ch === delimiter) { row.push(field); field = ''; continue; }
    if (ch === '\r') { if (text[i + 1] === '\n') i++; endRow(); continue; }
    if (ch === '\n') { endRow(); continue; }
    field += ch;
  }
  if (inQuotes) throw new ImportError('The CSV file has an unterminated quoted field. Fix the quoting and upload it again.');
  if (field !== '' || row.length) endRow();
  if (rows.length > MAX_ROWS + HEADER_SEARCH_ROWS + 5) {
    throw new ImportError(`The file has more than ${MAX_ROWS} data rows. Split it into smaller files.`);
  }
  return rows;
}

function extractDelimited(kind, buffer) {
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  // ".xls" files that are really an HTML table export.
  if (/^\s*</.test(text) && /<table[\s>]/i.test(text)) return extractHtmlTable(kind, text);
  const grid = parseDelimited(text);
  const found = rowsFromGrid(kind, grid);
  if (found) {
    return { rows: found.rows, headersFound: found.headersFound, sheetNames: [], chosenSheet: null, warnings: found.warnings };
  }
  return {
    rows: positionalRows(kind, grid), headersFound: [], sheetNames: [], chosenSheet: null,
    warnings: ['No recognizable header row was found, so columns were mapped in order '
      + `(${FIELDS[kind].join(', ')}). Check every row before saving.`],
  };
}

function extractHtmlTable(kind, html) {
  const strip = (s) => s.replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ').trim();
  const grid = [];
  for (const tr of html.matchAll(/<tr[\s>][\s\S]*?<\/tr>/gi)) {
    const cells = [...tr[0].matchAll(/<t[dh][\s>][\s\S]*?<\/t[dh]>/gi)]
      .map((td) => strip(td[0].replace(/^<t[dh][^>]*>/i, '').replace(/<\/t[dh]>$/i, '')));
    if (cells.length) grid.push(cells);
  }
  if (!grid.length) throw new ImportError('No table was found in this file. Save it as .xlsx or CSV and try again.');
  const found = rowsFromGrid(kind, grid);
  if (found) return { rows: found.rows, headersFound: found.headersFound, sheetNames: [], chosenSheet: null, warnings: found.warnings };
  return {
    rows: positionalRows(kind, grid), headersFound: [], sheetNames: [], chosenSheet: null,
    warnings: ['No recognizable header row was found, so columns were mapped in order. Check every row before saving.'],
  };
}

// ---------------------------------------------------------------------------
// PDF extraction (text-based PDFs only; no OCR)
// ---------------------------------------------------------------------------

async function pdfText(buffer) {
  let result;
  try {
    const { PDFParse } = require('pdf-parse');
    const parser = new PDFParse({ data: buffer });
    result = await parser.getText();
    await parser.destroy();
  } catch (err) {
    throw new ImportError('The PDF could not be read. It may be corrupted or password-protected.');
  }
  const text = String((result && result.text) || '')
    .replace(/--\s*\d+\s+of\s+\d+\s*--/gi, '')
    .replace(/--\s*page\s+\d+\s+of\s+\d+\s*--/gi, '');
  return text;
}

const CLASS_RE = /\b((?:I{1,3}|IV|V|[1-4](?:st|nd|rd|th)?)\s*(?:year\s*)?[A-Z]{2,}(?:\s*[-–]\s*|\s+)[A-Za-z]\b|[A-Z]{2,}\s*[-–]\s*[A-Za-z]\b)/;
const REG_RE = /\b(?=[A-Za-z0-9\-/]*\d)[A-Za-z0-9]+(?:[-/][A-Za-z0-9]+)*\b/;

function isRegToken(tok) {
  return tok.length >= 4 && /\d/.test(tok) && /^[A-Za-z0-9][A-Za-z0-9\-/]*$/.test(tok)
    && !/^(19|20)\d{2}$/.test(tok);
}

function parseStudentPdfLines(lines) {
  const rows = [];
  const warnings = [];
  let currentClass = '';
  let headersFound = [];
  let unparsed = 0;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (!line || /^\d{1,4}$/.test(line)) continue; // page numbers
    const classCtx = line.match(/^class(?:\s*name)?\s*[:\-]\s*(.+)$/i);
    if (classCtx) { currentClass = classCtx[1].trim(); continue; }
    // Header line: several known header words and no registration token.
    const headerHits = line.split(/[\s,;|]+/).filter((w) => HEADER_TO_FIELD.has(normalizeHeader(w))).length;
    const tokens = line.split(/[\s,;|]+/).filter(Boolean);
    if (headerHits >= 2 && !tokens.some(isRegToken)) {
      if (!headersFound.length) headersFound = line.split(/\s{2,}|[,;|]/).map((s) => s.trim()).filter(Boolean);
      continue;
    }
    // A lone class heading like "III CSE-A" sets context for rows below.
    if (CLASS_RE.test(line) && line.replace(CLASS_RE, '').trim().length <= 2 && !tokens.some(isRegToken)) {
      currentClass = line.match(CLASS_RE)[1].replace(/\s+/g, ' ').trim();
      continue;
    }

    // Delimited / column-spaced line: split, then classify each part.
    let parts = null;
    if (/[|;\t]/.test(rawLine)) parts = rawLine.split(/[|;\t]/).map((s) => s.trim()).filter(Boolean);
    else if (/\s{2,}/.test(rawLine.trim())) parts = rawLine.trim().split(/\s{2,}/).map((s) => s.trim()).filter(Boolean);
    else if ((line.match(/,/g) || []).length >= 2) parts = line.split(',').map((s) => s.trim()).filter(Boolean);

    let name = ''; let reg = ''; let className = '';
    if (parts && parts.length >= 2) {
      const rest = [];
      for (const part of parts) {
        const clean = part.replace(/^\d{1,4}[.)]\s*/, '').trim();
        if (!reg && isRegToken(clean.replace(/\s/g, '')) && !/\s/.test(clean)) reg = clean;
        else if (!className && CLASS_RE.test(clean) && clean.replace(CLASS_RE, '').trim().length <= 2) {
          className = clean.match(CLASS_RE)[1].trim();
        } else if (!/^\d{1,4}$/.test(clean)) rest.push(clean);
      }
      name = rest.join(' ').replace(/^[-–:]+|[-–:]+$/g, '').trim();
      // A part may itself be "REG Name" or "Name REG".
      if (!reg && name) {
        const m = name.match(REG_RE);
        if (m && isRegToken(m[0])) { reg = m[0]; name = name.replace(m[0], ' ').replace(/\s+/g, ' ').trim(); }
      }
    } else {
      // Single-spaced line: [serial] REG Name [Class] in some order.
      let work = line.replace(/^\d{1,4}[.)]\s+/, '');
      const cm = work.match(CLASS_RE);
      if (cm) { className = cm[1].trim(); work = work.replace(cm[0], ' '); }
      const regTok = work.split(/[\s,;|]+/).find(isRegToken);
      if (regTok) { reg = regTok; work = work.replace(regTok, ' '); }
      name = work.replace(/[-–|:,]+/g, ' ').replace(/\s+/g, ' ').trim()
        .replace(/^\d{1,4}\s+/, '');
      if (!/[A-Za-z]{2,}/.test(name)) name = '';
    }

    if (reg || (name && currentClass) || (name && className)) {
      const row = canonicalRow('students', {
        name, registration_number: reg, class_name: className || currentClass,
      });
      row._row = rows.length + 1;
      rows.push(row);
    } else if (rows.some((r) => r.registration_number)
        && /[A-Za-z]{3,}/.test(line) && !/^(page|total|signature|principal|head|department|college|university)/i.test(line)) {
      // Unrecognized line after data has started: keep it editable rather
      // than silently dropping a possible student. Lines before the first
      // data row are titles/headings and are ignored.
      unparsed++;
      const row = canonicalRow('students', { name: line, registration_number: '', class_name: currentClass });
      row._row = rows.length + 1;
      rows.push(row);
    }
    if (rows.length > MAX_ROWS) throw new ImportError(`The PDF has more than ${MAX_ROWS} rows. Split it into smaller files.`);
  }
  if (unparsed) {
    warnings.push(`${unparsed} line(s) did not match a student-row pattern (registration number + name + class); `
      + 'they are shown as editable rows — fix or delete them before saving.');
  }
  return { rows, headersFound, warnings };
}

function parseQuestionPdfLines(lines) {
  const rows = [];
  const warnings = [];
  let subject = ''; let className = ''; let difficulty = '';
  let current = null;
  let inAnswerKey = false;
  const answerKey = new Map();

  const pushCurrent = () => { if (current) { rows.push(current); current = null; } };
  const newQuestion = (text) => {
    pushCurrent();
    current = {
      subject, class_name: className, question_text: text.trim(),
      option_a: '', option_b: '', option_c: '', option_d: '',
      correct_answer: '', difficulty: difficulty || 'medium', _difficultyRaw: difficulty,
      _row: rows.length + 1,
    };
  };
  // Split "A) x B) y C) z D) w" (also a. b. c. d.) occurring on one line.
  const inlineOptions = (text) => {
    const re = /(?:^|\s)\(?([A-Da-d])\s*[).]\s+/g;
    const marks = [...text.matchAll(re)];
    const letters = marks.map((m) => m[1].toUpperCase());
    if (marks.length < 2 || letters[0] !== 'A' || new Set(letters).size !== letters.length) return null;
    const out = {};
    marks.forEach((m, i) => {
      const start = m.index + m[0].length;
      const end = i + 1 < marks.length ? marks[i + 1].index : text.length;
      out[`option_${m[1].toLowerCase()}`] = text.slice(start, end).trim();
    });
    return { before: text.slice(0, marks[0].index).trim(), options: out };
  };
  const applyInline = (text) => {
    const split = inlineOptions(text);
    if (!split || !current) return false;
    if (split.before && !current.question_text) current.question_text = split.before;
    Object.assign(current, split.options);
    return true;
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (!line || /^\d{1,4}$/.test(line)) continue;

    if (/^answer\s*key\b/i.test(line)) { inAnswerKey = true; pushCurrent(); continue; }
    if (inAnswerKey) {
      for (const m of line.matchAll(/(\d{1,3})\s*[.)\-:]\s*\(?([A-Da-d])\b/g)) {
        answerKey.set(Number(m[1]), m[2].toUpperCase());
      }
      continue;
    }

    const ctx = line.match(/^(subject|course|class|section|difficulty)\s*[:\-]\s*(.+)$/i);
    if (ctx) {
      const val = ctx[2].trim();
      if (/subject|course/i.test(ctx[1])) subject = val;
      else if (/difficulty/i.test(ctx[1])) difficulty = val;
      else className = val;
      continue;
    }

    const ans = line.match(/^(?:correct\s+)?(?:answer|ans|key)\s*[:\-]?\s*(.+)$/i);
    if (ans && current) {
      current.correct_answer = ans[1].trim();
      continue;
    }

    const qStart = line.match(/^(?:Q(?:uestion)?\s*)?(\d{1,3})\s*[.)\]:\-]\s*(.+)$/i)
      || line.match(/^Q(?:uestion)?\s*(\d{1,3})\s*[:\-]?\s+(.+)$/i);
    // A numbered line is a new question only if it is not an option
    // continuation and (no current question, or current already has
    // options/answer, or numbering is sequential).
    if (qStart && (!current || current.option_a || current.correct_answer
        || Number(qStart[1]) === rows.length + 2)) {
      let text = qStart[2].trim();
      const diffTag = text.match(/[\[(](easy|medium|hard)[\])]\s*$/i);
      newQuestion(diffTag ? text.replace(diffTag[0], '').trim() : text);
      if (diffTag) { current.difficulty = diffTag[1].toLowerCase(); current._difficultyRaw = diffTag[1]; }
      const inline = inlineOptions(current.question_text);
      if (inline) { current.question_text = inline.before; Object.assign(current, inline.options); }
      continue;
    }

    const opt = line.match(/^\(?([A-Da-d])\s*[).:\-]\s*(.+)$/);
    if (opt && current) {
      const field = `option_${opt[1].toLowerCase()}`;
      if (!applyInline(line)) current[field] = opt[2].trim();
      continue;
    }

    if (!current) {
      // Heading / instruction lines before the first question are ignored,
      // unless nothing question-like ever appears (handled by caller).
      continue;
    }
    // Continuation of the question or of the last option seen.
    const lastOpt = ['option_d', 'option_c', 'option_b', 'option_a'].find((f) => current[f]);
    if (lastOpt && !current.correct_answer) current[lastOpt] += ` ${line}`;
    else if (!current.correct_answer) current.question_text += ` ${line}`;
  }
  pushCurrent();

  for (const [num, letter] of answerKey) {
    const row = rows[num - 1];
    if (row && !row.correct_answer) row.correct_answer = letter;
  }
  // Resolve correct answers now that options are known.
  for (const row of rows) {
    row.correct_answer = normalizeCorrectAnswer(row.correct_answer, row) || row.correct_answer;
  }
  if (rows.length > MAX_ROWS) throw new ImportError(`The PDF has more than ${MAX_ROWS} questions. Split it into smaller files.`);
  return { rows, warnings };
}

async function extractPdf(kind, buffer) {
  const text = await pdfText(buffer);
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (text.replace(/\s/g, '').length < 20) {
    return {
      rows: [], headersFound: [], sheetNames: [], chosenSheet: null,
      warnings: ['No text was found in this PDF. It appears to be a scanned or image-only PDF, '
        + 'and OCR is not supported. Upload a text-based PDF, or the same data as Excel/CSV.'],
    };
  }
  if (kind === 'students') {
    const { rows, headersFound, warnings } = parseStudentPdfLines(lines);
    if (!rows.length) {
      warnings.push('No student rows could be recognized in this PDF. Rows are shown as editable text lines; '
        + 'for a reliable import use a table with registration number, name and class, or upload Excel/CSV.');
      lines.slice(0, MAX_ROWS).forEach((line, i) => {
        const row = canonicalRow('students', { name: line.trim() });
        row._row = i + 1;
        rows.push(row);
      });
    } else {
      warnings.push('PDF tables are read by layout heuristics — check name, registration number and class on every row before saving.');
    }
    return { rows, headersFound, sheetNames: [], chosenSheet: null, warnings };
  }
  const { rows, warnings } = parseQuestionPdfLines(lines);
  if (!rows.length) {
    warnings.push('No MCQ blocks (numbered question, A-D options, Answer) could be recognized in this PDF. '
      + 'Each text line is shown as an editable row; for a reliable import use that MCQ layout, or upload Excel/CSV.');
    lines.slice(0, MAX_ROWS).forEach((line, i) => {
      const row = canonicalRow('questions', { question_text: line.trim() });
      row._row = i + 1;
      rows.push(row);
    });
  } else {
    const incomplete = rows.filter((r) => !r.option_a || !r.correct_answer).length;
    warnings.push('PDF questions are read by layout heuristics — check options and correct answers before saving.');
    if (incomplete) warnings.push(`${incomplete} question(s) are missing options or a correct answer in the PDF layout.`);
    if (rows.some((r) => !r.subject)) warnings.push('No "Subject:" line was found in the PDF, so subject is blank — fill it before saving.');
    if (rows.some((r) => !r.class_name)) warnings.push('No "Class:" line was found in the PDF, so class is blank (any section) — set it in the preview if these questions belong to one class.');
  }
  return { rows, headersFound: [], sheetNames: [], chosenSheet: null, warnings };
}

// ---------------------------------------------------------------------------
// Preview (no writes) and save (transactional, skips invalid/duplicates)
// ---------------------------------------------------------------------------

function sniffFormat(fileName, buffer) {
  const name = String(fileName || '').toLowerCase();
  const ext = (name.match(/\.[a-z0-9]+$/) || [''])[0];
  if (!['.xlsx', '.xls', '.csv', '.pdf', '.tsv', '.txt'].includes(ext)) {
    throw new ImportError('Only Excel (.xlsx/.xls), CSV or PDF files are allowed.');
  }
  if (!buffer || !buffer.length) throw new ImportError('The uploaded file is empty.');
  if (buffer.length >= 5 && buffer.toString('ascii', 0, 5) === '%PDF-') return 'pdf';
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b) return 'xlsx';
  if (buffer.length >= 4 && buffer[0] === 0xd0 && buffer[1] === 0xcf
      && buffer[2] === 0x11 && buffer[3] === 0xe0) return 'xls-ole';
  if (ext === '.pdf') throw new ImportError('This file does not appear to be a valid PDF.');
  if (ext === '.xlsx') throw new ImportError('This file does not appear to be a valid Excel (.xlsx) workbook.');
  return 'csv'; // .csv/.tsv/.txt, and ".xls" that is really csv/html text
}

async function previewImport(db, scopeIds, { kind, fileName, buffer }) {
  if (!FIELDS[kind]) throw new ImportError('kind must be "students" or "questions".');
  const format = sniffFormat(fileName, buffer);
  let extracted;
  if (format === 'xls-ole') {
    throw new ImportError('Legacy .xls files cannot be read directly. Open the file in Excel and Save As .xlsx or CSV, then upload it again.');
  } else if (format === 'pdf') {
    extracted = await extractPdf(kind, buffer);
  } else if (format === 'xlsx') {
    try {
      extracted = await extractWorkbook(kind, buffer, fileName);
    } catch (err) {
      if (err instanceof SpreadsheetError) throw new ImportError(err.message);
      throw err;
    }
  } else {
    extracted = extractDelimited(kind, buffer);
  }
  const rows = annotateRows(db, kind, extracted.rows, scopeIds);
  const registryOptions = registry.registryOptions(db);
  if (scopeIds !== null) {
    registryOptions.subjects = registryOptions.subjects
      .filter((sub) => scopeIds.includes(Number(sub.id)));
  }
  return {
    kind,
    fileName: fileName || '',
    format,
    sheetNames: extracted.sheetNames || [],
    chosenSheet: extracted.chosenSheet ?? null,
    headersFound: extracted.headersFound || [],
    rows,
    summary: summarize(rows),
    warnings: extracted.warnings || [],
    // Canonical choices for mapping unmatched rows; each row's _canonical
    // carries its own mapping + suggestions.
    registry_options: registryOptions,
    canonical_registry: registryOptions,
  };
}

// Save-side registry resolution: explicit class_code/subject_code (or a
// teacher-chosen _canonical mapping, already folded into those fields by
// canonicalRow) wins, then name/alias; a new entry is created with the
// supplied code or its deterministic derived code. The teacher's original
// wording is kept as an alias when it differs from the canonical name.
function upsertForImport(db, kind, name, code, originalInput, cache, used) {
  const cleanName = name ? sanitizeText(name) : '';
  const cacheKey = `${kind}|${code || ''}|${normKeyText(cleanName)}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const entry = registry.upsertCanonical(db, kind, {
    name: cleanName || undefined,
    canonical_code: code || undefined,
    aliases: originalInput && normKeyText(originalInput) !== normKeyText(cleanName)
      ? [originalInput] : [],
  });
  cache.set(cacheKey, entry);
  if (!used.some((e) => e.id === entry.id)) used.push(entry);
  return entry;
}

// Save edited rows. Re-validates everything server-side (the preview's
// _errors are never trusted), skips invalid/duplicate/unassigned rows with
// a per-row report, and inserts the rest in a single transaction.
function saveImport(db, scopeIds, { kind, rows: inputRows }) {
  if (!FIELDS[kind]) throw new ImportError('kind must be "students" or "questions".');
  if (!Array.isArray(inputRows)) throw new ImportError('rows array is required.');
  if (inputRows.length > MAX_ROWS) throw new ImportError(`At most ${MAX_ROWS} rows can be saved at once.`);

  const rows = inputRows.map((raw, i) => {
    const row = canonicalRow(kind, raw);
    row._row = Number.isInteger(raw && raw._row) ? raw._row : i + 1;
    return row;
  });
  annotateRows(db, kind, rows, scopeIds);

  const errors = [];
  const valid = [];
  for (const row of rows) {
    if (row._errors.length) errors.push({ row: row._row, error: row._errors.join(' ') });
    else valid.push(row);
  }

  const createdIds = [];
  const registryCache = new Map();
  const usedClasses = [];
  const usedSubjects = [];
  const tx = db.transaction(() => {
    for (const row of valid) {
      const classId = (row.class_name || row.class_code)
        ? upsertForImport(db, 'class', row.class_name, row.class_code,
          row._canonical?.class?.input, registryCache, usedClasses).id
        : null;
      if (kind === 'students') {
        const parts = sanitizeText(row.name).split(/\s+/).filter(Boolean);
        const surname = parts[0] || row.name;
        const firstName = parts.slice(1).join(' ');
        const info = db.prepare(
          `INSERT INTO students (admission_number, surname, first_name, other_name, class_id, password_hash, password_reset)
           VALUES (?, ?, ?, NULL, ?, ?, 0)`
        ).run(row.registration_number, surname, firstName, classId, STUB_HASH);
        createdIds.push(Number(info.lastInsertRowid));
      } else {
        // Scope was checked in annotateRows before any subject creation,
        // so a restricted teacher can never create an unassigned subject.
        const subjectId = upsertForImport(db, 'subject', row.subject, row.subject_code,
          row._canonical?.subject?.input, registryCache, usedSubjects).id;
        const info = db.prepare(
          `INSERT INTO questions (subject_id, class_id, question_text, option_a, option_b, option_c, option_d, correct_option, difficulty)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(subjectId, classId, sanitizeText(row.question_text),
          sanitizeText(row.option_a), sanitizeText(row.option_b),
          sanitizeText(row.option_c), sanitizeText(row.option_d),
          row.correct_answer, row.difficulty);
        createdIds.push(Number(info.lastInsertRowid));
      }
    }
  });
  tx();

  return {
    kind,
    created: createdIds.length,
    skipped: errors.length,
    errors,
    createdIds,
    canonical: { classes: usedClasses, subjects: usedSubjects },
    registry_options: registry.registryOptions(db),
  };
}

module.exports = {
  ImportError, FIELDS, MAX_ROWS,
  previewImport, saveImport,
  // Exported for unit tests / reuse.
  normalizeHeader, normalizeCorrectAnswer, normalizeDifficulty,
  canonicalRow, parseDelimited, parseStudentPdfLines, parseQuestionPdfLines,
};
