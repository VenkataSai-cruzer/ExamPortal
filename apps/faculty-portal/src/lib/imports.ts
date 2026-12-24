// Import parsing for students / questions / classes / subjects.
// Sources: CSV file, Excel (.xlsx/.xls via SheetJS, loaded on demand),
// or pasted CSV/TSV text. Parsing only produces preview rows — nothing
// is saved until faculty reviews/edits the preview and clicks Save.

export type ImportKind = 'students' | 'questions' | 'classes' | 'subjects';

export interface ImportField { key: string; label: string; required?: boolean; width?: number }

export const IMPORT_FIELDS: Record<ImportKind, ImportField[]> = {
  students: [
    { key: 'registration_number', label: 'Registration no.', required: true },
    { key: 'name', label: 'Student name', required: true, width: 220 },
    { key: 'class_code', label: 'Class code', required: true },
    { key: 'class_name', label: 'Class name' },
  ],
  questions: [
    { key: 'question_text', label: 'Question', required: true, width: 320 },
    { key: 'option_a', label: 'Option A', required: true },
    { key: 'option_b', label: 'Option B', required: true },
    { key: 'option_c', label: 'Option C', required: true },
    { key: 'option_d', label: 'Option D', required: true },
    { key: 'correct_answer', label: 'Correct (A-D)', required: true },
    { key: 'subject_code', label: 'Subject code', required: true },
    { key: 'class_code', label: 'Class code' },
    { key: 'difficulty', label: 'Difficulty' },
    { key: 'marks', label: 'Marks' },
  ],
  classes: [
    { key: 'code', label: 'Class code', required: true },
    { key: 'name', label: 'Class name', required: true, width: 220 },
    { key: 'aliases', label: 'Aliases (comma separated)' },
  ],
  subjects: [
    { key: 'code', label: 'Subject code', required: true },
    { key: 'name', label: 'Subject name', required: true, width: 220 },
    { key: 'aliases', label: 'Aliases (comma separated)' },
  ],
};

export const IMPORT_TEMPLATES: Record<ImportKind, string> = {
  students: 'registration_number,name,class_code,class_name\n23A51A0501,Ananya Sharma,III-CSE-A,III CSE-A\n23A51A0502,Rahul Verma,III-CSE-A,III CSE-A',
  questions: 'question_text,option_a,option_b,option_c,option_d,correct_answer,subject_code,class_code,difficulty,marks\n"Which structure is LIFO?",Queue,Stack,Array,Graph,B,DATA-STRUCTURES,III-CSE-A,easy,1',
  classes: 'code,name,aliases\nIII-CSE-A,III CSE-A,"3 CSE A"',
  subjects: 'code,name,aliases\nDATA-STRUCTURES,Data Structures,DSA',
};

const HEADER_ALIASES: Record<string, string[]> = {
  registration_number: ['registration_number', 'registration', 'reg_no', 'regno', 'admission_number', 'admission_no', 'roll_number', 'roll_no', 'roll', 'student_id', 'id'],
  name: ['name', 'student_name', 'full_name', 'class_name_name', 'subject_name_name'],
  class_code: ['class_code', 'class', 'section', 'class_id'],
  class_name: ['class_name'],
  question_text: ['question_text', 'question', 'text'],
  option_a: ['option_a', 'a', 'option1', 'option_1'],
  option_b: ['option_b', 'b', 'option2', 'option_2'],
  option_c: ['option_c', 'c', 'option3', 'option_3'],
  option_d: ['option_d', 'd', 'option4', 'option_4'],
  correct_answer: ['correct_answer', 'correct_option', 'answer', 'correct', 'key'],
  subject_code: ['subject_code', 'subject', 'subject_id'],
  subject_name: ['subject_name'],
  difficulty: ['difficulty', 'level'],
  marks: ['marks', 'mark', 'points'],
  code: ['code', 'canonical_code', 'class_code', 'subject_code'],
  aliases: ['aliases', 'alias'],
};

const normHeader = (h: string): string =>
  String(h || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** Map raw header names to field keys for this import kind. */
function mapHeaders(kind: ImportKind, headers: string[]): (string | null)[] {
  const fields = IMPORT_FIELDS[kind].map((f) => f.key);
  const used = new Set<string>();
  return headers.map((h) => {
    const n = normHeader(h);
    // Exact field key first, then aliases. For registry kinds the
    // generic "name" column must not be stolen by student aliases.
    let match: string | null = fields.includes(n) && !used.has(n) ? n : null;
    if (!match) {
      for (const field of fields) {
        if (used.has(field)) continue;
        const aliases = field === 'name' && (kind === 'classes' || kind === 'subjects')
          ? ['name', 'class_name', 'subject_name', 'canonical_name']
          : HEADER_ALIASES[field] || [field];
        if (aliases.includes(n)) { match = field; break; }
      }
    }
    if (match) used.add(match);
    return match;
  });
}

export type PreviewRow = Record<string, string>;

/** Rows (first = header) -> editable preview objects. Headerless paste
 *  in template column order is also accepted. */
export function rowsToPreview(kind: ImportKind, rows: string[][]): PreviewRow[] {
  const clean = rows.filter((r) => r.some((c) => String(c ?? '').trim() !== ''));
  if (!clean.length) return [];
  const fields = IMPORT_FIELDS[kind];
  const mapped = mapHeaders(kind, clean[0].map(String));
  const hasHeader = mapped.filter(Boolean).length >= 2;
  const body = hasHeader ? clean.slice(1) : clean;
  const keys = hasHeader ? mapped : fields.map((f) => f.key);
  return body.map((cells) => {
    const row: PreviewRow = {};
    fields.forEach((f) => { row[f.key] = ''; });
    keys.forEach((key, i) => {
      if (key && row[key] !== undefined) row[key] = String(cells[i] ?? '').trim();
    });
    // Questions: accept "1-4" or full option text as the correct answer.
    if (kind === 'questions' && row.correct_answer) {
      const raw = row.correct_answer.trim();
      if (/^[1-4]$/.test(raw)) row.correct_answer = 'ABCD'[Number(raw) - 1];
      else if (!/^[A-Da-d]$/.test(raw)) {
        const opts = [row.option_a, row.option_b, row.option_c, row.option_d];
        const idx = opts.findIndex((o) => o.trim().toLowerCase() === raw.toLowerCase());
        if (idx >= 0) row.correct_answer = 'ABCD'[idx];
      } else row.correct_answer = raw.toUpperCase();
    }
    return row;
  }).filter((r) => Object.values(r).some((v) => v !== ''));
}

/** CSV/TSV parser with quoted cells, escaped quotes and CRLF. */
export function parseDelimited(text: string): string[][] {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] || '';
  const delim = firstLine.includes('\t') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = []; let cell = ''; let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = ''; rows.push(row); row = [];
    } else cell += ch;
  }
  row.push(cell); rows.push(row);
  return rows;
}

export async function parseImportFile(kind: ImportKind, file: File): Promise<PreviewRow[]> {
  const name = file.name.toLowerCase();
  if (/\.(xlsx|xls)$/.test(name)) {
    // SheetJS loaded only when an Excel file is actually chosen.
    const XLSX = await import('xlsx');
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    if (!sheet) throw new Error('Excel file has no sheets.');
    const rows = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' })
      .map((r) => r.map((c) => String(c ?? '')));
    return rowsToPreview(kind, rows);
  }
  if (/\.(csv|tsv|txt)$/.test(name)) {
    return rowsToPreview(kind, parseDelimited(await file.text()));
  }
  throw new Error('Choose a CSV or Excel (.xlsx / .xls) file, or paste rows below.');
}

export const parseImportText = (kind: ImportKind, text: string): PreviewRow[] =>
  rowsToPreview(kind, parseDelimited(text));

/** Per-row validation for the preview. Returns error text or ''. */
export function validatePreviewRow(kind: ImportKind, row: PreviewRow): string {
  const missing = IMPORT_FIELDS[kind]
    .filter((f) => f.required && !String(row[f.key] || '').trim())
    .map((f) => f.label);
  if (missing.length) return `Missing: ${missing.join(', ')}`;
  if (kind === 'questions') {
    if (!/^[A-D]$/i.test(row.correct_answer.trim())) return 'Correct answer must be A, B, C or D';
    if (row.difficulty && !/^(easy|medium|hard)$/i.test(row.difficulty.trim())) {
      return 'Difficulty must be easy, medium or hard';
    }
    if (row.marks && !(Number(row.marks) > 0)) return 'Marks must be a positive number';
  }
  return '';
}
