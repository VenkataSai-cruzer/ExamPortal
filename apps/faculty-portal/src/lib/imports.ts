// Import parsing for students / questions / classes / subjects.
// Sources: CSV file, Excel (.xlsx/.xls via SheetJS, loaded on demand),
// text-based PDF (pdf.js, loaded on demand; scanned PDFs need OCR and
// are refused with a clear message), or pasted CSV/TSV text. Parsing
// only produces preview rows — nothing is saved until faculty
// reviews/edits the preview and clicks Save.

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

/* ------------------------------------------------------------------ */
/* PDF (text-based only): lines -> preview rows. Same layouts the lab  */
/* backend accepts: students as "REG Name" under a Class: heading;    */
/* questions as numbered MCQ blocks with A-D options and Answer/Key.  */
/* ------------------------------------------------------------------ */

const slugCode = (name: string): string =>
  String(name || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const CLASS_RE = /\b((?:I{1,3}|IV|V|[1-4](?:st|nd|rd|th)?)\s*(?:year\s*)?[A-Z]{2,}(?:\s*[-–]\s*|\s+)[A-Za-z]\b|[A-Z]{2,}\s*[-–]\s*[A-Za-z]\b)/;
const isRegToken = (tok: string): boolean =>
  tok.length >= 4 && /\d/.test(tok) && /^[A-Za-z0-9][A-Za-z0-9\-/]*$/.test(tok)
  && !/^(19|20)\d{2}$/.test(tok);

function blankRow(kind: ImportKind): PreviewRow {
  const row: PreviewRow = {};
  IMPORT_FIELDS[kind].forEach((f) => { row[f.key] = ''; });
  return row;
}

export function parsePdfLines(kind: ImportKind, lines: string[]): PreviewRow[] {
  const clean = lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (kind === 'students') {
    const rows: PreviewRow[] = [];
    let currentClass = '';
    for (const line of clean) {
      if (/^\d{1,4}$/.test(line)) continue;
      const ctx = line.match(/^class(?:\s*name)?\s*[:\-]\s*(.+)$/i);
      if (ctx) { currentClass = ctx[1].trim(); continue; }
      const tokens = line.split(/[\s,;|]+/).filter(Boolean);
      if (CLASS_RE.test(line) && line.replace(CLASS_RE, '').trim().length <= 2
        && !tokens.some(isRegToken)) {
        currentClass = line.match(CLASS_RE)![1].replace(/\s+/g, ' ').trim();
        continue;
      }
      let work = line.replace(/^\d{1,4}[.)]\s+/, '');
      let className = '';
      const cm = work.match(CLASS_RE);
      if (cm && work.replace(cm[0], '').trim().split(/\s+/).length >= 2) {
        className = cm[1].trim(); work = work.replace(cm[0], ' ');
      }
      const reg = work.split(/[\s,;|]+/).find(isRegToken) || '';
      if (!reg) continue; // headings/titles before/without a reg number
      const name = work.replace(reg, ' ').replace(/[-–|:,]+/g, ' ')
        .replace(/\s+/g, ' ').trim().replace(/^\d{1,4}\s+/, '');
      if (!/[A-Za-z]{2,}/.test(name)) continue;
      const cls = className || currentClass;
      rows.push({
        ...blankRow(kind), registration_number: reg, name,
        class_code: cls ? slugCode(cls) : '', class_name: cls,
      });
    }
    return rows;
  }
  if (kind === 'questions') {
    const rows: PreviewRow[] = [];
    let subject = ''; let className = ''; let difficulty = '';
    let current: PreviewRow | null = null;
    let inAnswerKey = false;
    const answerKey = new Map<number, string>();
    const push = () => { if (current) { rows.push(current); current = null; } };
    const inlineOptions = (text: string) => {
      const marks = [...text.matchAll(/(?:^|\s)\(?([A-Da-d])\s*[).]\s+/g)];
      const letters = marks.map((m) => m[1].toUpperCase());
      if (marks.length < 2 || letters[0] !== 'A' || new Set(letters).size !== letters.length) return null;
      const options: Record<string, string> = {};
      marks.forEach((m, i) => {
        const start = m.index! + m[0].length;
        const end = i + 1 < marks.length ? marks[i + 1].index! : text.length;
        options[`option_${m[1].toLowerCase()}`] = text.slice(start, end).trim();
      });
      return { before: text.slice(0, marks[0].index).trim(), options };
    };
    for (const line of clean) {
      if (/^\d{1,4}$/.test(line)) continue;
      if (/^answer\s*key\b/i.test(line)) { inAnswerKey = true; push(); continue; }
      if (inAnswerKey) {
        for (const m of line.matchAll(/(\d{1,3})\s*[.)\-:]\s*\(?([A-Da-d])\b/g)) {
          answerKey.set(Number(m[1]), m[2].toUpperCase());
        }
        continue;
      }
      const ctx = line.match(/^(subject|course|class|section|difficulty)\s*[:\-]\s*(.+)$/i);
      if (ctx) {
        if (/subject|course/i.test(ctx[1])) subject = ctx[2].trim();
        else if (/difficulty/i.test(ctx[1])) difficulty = ctx[2].trim().toLowerCase();
        else className = ctx[2].trim();
        continue;
      }
      const ans = line.match(/^(?:correct\s+)?(?:answer|ans|key)\s*[:\-]?\s*(.+)$/i);
      if (ans && current) { current.correct_answer = ans[1].trim(); continue; }
      const qStart = line.match(/^(?:Q(?:uestion)?\s*)?(\d{1,3})\s*[.)\]:\-]\s*(.+)$/i)
        || line.match(/^Q(?:uestion)?\s*(\d{1,3})\s*[:\-]?\s+(.+)$/i);
      if (qStart && (!current || current.option_a || current.correct_answer
        || Number(qStart[1]) === rows.length + 2)) {
        push();
        current = {
          ...blankRow(kind), question_text: qStart[2].trim(),
          subject_code: subject ? slugCode(subject) : '', subject_name: subject,
          class_code: className ? slugCode(className) : '',
          difficulty: /^(easy|medium|hard)$/.test(difficulty) ? difficulty : 'medium',
          marks: '1',
        };
        const inline = inlineOptions(current.question_text);
        if (inline) { current.question_text = inline.before; Object.assign(current, inline.options); }
        continue;
      }
      const opt = line.match(/^\(?([A-Da-d])\s*[).:\-]\s*(.+)$/);
      if (opt && current) {
        const inline = inlineOptions(line);
        if (inline) Object.assign(current, inline.options);
        else current[`option_${opt[1].toLowerCase()}`] = opt[2].trim();
        continue;
      }
      if (!current) continue;
      const lastOpt = ['option_d', 'option_c', 'option_b', 'option_a'].find((f) => current![f]);
      if (lastOpt && !current.correct_answer) current[lastOpt] += ` ${line}`;
      else if (!current.correct_answer) current.question_text += ` ${line}`;
    }
    push();
    answerKey.forEach((letter, num) => {
      const row = rows[num - 1];
      if (row && !row.correct_answer) row.correct_answer = letter;
    });
    // Resolve answer given as full option text / number to a letter.
    for (const row of rows) {
      const raw = String(row.correct_answer || '').trim();
      if (/^[1-4]$/.test(raw)) row.correct_answer = 'ABCD'[Number(raw) - 1];
      else if (/^[A-Da-d]$/.test(raw)) row.correct_answer = raw.toUpperCase();
      else if (raw) {
        const opts = [row.option_a, row.option_b, row.option_c, row.option_d];
        const idx = opts.findIndex((o) => o.trim().toLowerCase() === raw.toLowerCase());
        if (idx >= 0) row.correct_answer = 'ABCD'[idx];
      }
    }
    return rows;
  }
  // classes / subjects: "CODE Name" or "CODE - Name" lines.
  return clean.flatMap((line) => {
    const m = line.match(/^([A-Za-z0-9][A-Za-z0-9\-]*)\s*(?:[-–:]\s*|\s{2,}|\s+)([A-Za-z].+)$/);
    if (!m || !/[-]/.test(m[1])) return [];
    return [{ ...blankRow(kind), code: slugCode(m[1]), name: m[2].trim(), aliases: '' }];
  });
}

/** Extract text lines from a text-based PDF (pdf.js, lazy-loaded). */
export async function pdfToLines(file: File): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = (worker as any).default;
  let doc;
  try {
    doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  } catch {
    throw new Error('The PDF could not be read. It may be corrupted or password-protected.');
  }
  const lines: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    // Group text items into visual lines by their y position.
    const byY = new Map<number, { x: number; str: string }[]>();
    for (const item of content.items as any[]) {
      if (!('str' in item) || !item.str.trim()) continue;
      const y = Math.round(item.transform[5]);
      const key = [...byY.keys()].find((k) => Math.abs(k - y) <= 2) ?? y;
      if (!byY.has(key)) byY.set(key, []);
      byY.get(key)!.push({ x: item.transform[4], str: item.str });
    }
    [...byY.entries()].sort((a, b) => b[0] - a[0]).forEach(([, items]) => {
      lines.push(items.sort((a, b) => a.x - b.x).map((i) => i.str).join(' '));
    });
  }
  if (lines.join('').replace(/\s/g, '').length < 20) {
    throw new Error('No text was found in this PDF. It appears to be scanned or '
      + 'image-only, and OCR is not supported. Upload a text-based PDF, or Excel/CSV.');
  }
  return lines;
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
  if (/\.pdf$/.test(name)) {
    const rows = parsePdfLines(kind, await pdfToLines(file));
    if (!rows.length) {
      throw new Error(kind === 'students'
        ? 'No student rows could be recognized in this PDF. Use rows with registration number + name under a "Class:" heading, or upload Excel/CSV.'
        : kind === 'questions'
          ? 'No MCQ blocks could be recognized in this PDF. Use numbered questions with A-D options and Answer, or upload Excel/CSV.'
          : 'No rows could be recognized in this PDF. Upload Excel/CSV instead.');
    }
    return rows;
  }
  throw new Error('Choose a CSV, Excel (.xlsx / .xls) or PDF file, or paste rows below.');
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
