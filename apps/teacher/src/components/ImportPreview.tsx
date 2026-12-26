import { useEffect, useMemo, useRef, useState } from 'react';
import api, { apiErrorMessage } from '../api/client';
import { useToast } from '../context/ToastContext';

/**
 * Universal import preview (students + questions).
 *
 * Flow: choose a PDF / Excel / CSV file -> Upload & Preview -> the extracted
 * rows are shown in an editable table BELOW the upload controls -> the
 * teacher fixes anything by hand -> Save. Nothing is written to the
 * database on upload; only the explicit Save button calls /import/save,
 * and only with rows that pass live client validation.
 *
 * Backend contract:
 *   POST /api/import/preview  multipart: file + kind=students|questions
 *     -> { kind, fileName, sheetNames?, chosenSheet?, headersFound: [],
 *          rows: [{ ...fields, _row, _errors: [], _duplicate }],
 *          summary: { total, valid, invalid, duplicates }, warnings: [] }
 *   POST /api/import/save     JSON: { kind, rows }
 *     -> { created, skipped, errors: [{ row, error }] }
 */

export type ImportKind = 'students' | 'questions';

interface ImportPreviewProps {
  kind: ImportKind;
  /** Existing class/section names — offered as a dropdown (datalist); typing a new name is allowed. */
  classNames: string[];
  /** Existing subject names (questions only) — dropdown (datalist); typing a new name is allowed. */
  subjectNames?: string[];
  /** Called after a successful save so the parent can refresh its list (and class/subject meta). */
  onSaved: () => void;
  /** Chosen BEFORE upload (subject for questions, class for students). Every preview row is saved there. */
  targetName?: string;
}

interface PreviewRow {
  uid: number;
  _row: number;
  _duplicate: boolean;
  _serverErrors: string[];
  // students
  name: string;
  registration_number: string;
  // shared
  class_name: string;
  class_code: string;
  subject_code: string;
  _canonical?: any;
  // questions
  subject: string;
  question_text: string;
  option_a: string;
  option_b: string;
  option_c: string;
  option_d: string;
  correct_answer: string;
  difficulty: string;
}

interface PreviewMeta {
  fileName: string;
  sheetNames: string[];
  chosenSheet: string;
  headersFound: string[];
  warnings: string[];
}

interface SaveResult {
  created: number;
  skipped: number;
  errors: { row: number | string; error: string }[];
}

const ACCEPT = '.pdf,.xlsx,.xls,.csv';
const PAGE_SIZES = [10, 25, 50];

let nextUid = 1;

function str(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return str(record.message ?? record.error ?? record.warning ?? record.name ?? '');
  }
  return String(value).trim();
}

function normalizeDifficulty(value: unknown): string {
  const v = str(value).toLowerCase();
  if (!v) return 'medium'; // same default as the manual Add-question form
  if (v === 'easy' || v === '1') return 'easy';
  if (v === 'medium' || v === 'moderate' || v === '2') return 'medium';
  if (v === 'hard' || v === 'difficult' || v === '3') return 'hard';
  return '';
}

function normalizeCorrectAnswer(value: unknown, options: string[]): string {
  const v = str(value);
  if (!v) return '';
  const letter = v.toUpperCase().replace(/[^A-D]/g, '');
  if (/^[A-D]$/.test(v.toUpperCase()) || /^[([]?[A-D][).\]]?$/.test(v.toUpperCase())) return letter;
  // Some files store the full correct option text instead of A–D.
  const idx = options.findIndex((o) => o.trim().toLowerCase() === v.toLowerCase());
  return idx >= 0 ? 'ABCD'[idx] : '';
}

function toPreviewRow(raw: any, fallbackRow: number): PreviewRow {
  const options = [str(raw?.option_a), str(raw?.option_b), str(raw?.option_c), str(raw?.option_d)];
  const joinedName = [raw?.surname, raw?.first_name, raw?.other_name].map(str).filter(Boolean).join(' ');
  return {
    uid: nextUid++,
    _row: Number.isFinite(Number(raw?._row)) && raw?._row != null ? Number(raw._row) : fallbackRow,
    _duplicate: Boolean(raw?._duplicate),
    _serverErrors: Array.isArray(raw?._errors) ? raw._errors.map(str).filter(Boolean) : [],
    name: str(raw?.name) || joinedName,
    registration_number: str(raw?.registration_number ?? raw?.admission_number ?? raw?.registration_no),
    class_name: str(raw?.class_name ?? raw?.class ?? raw?.section),
    class_code: str(raw?.class_code ?? raw?._canonical?.class_code),
    subject_code: str(raw?.subject_code ?? raw?._canonical?.subject_code),
    _canonical: raw?._canonical,
    subject: str(raw?.subject ?? raw?.subject_name),
    question_text: str(raw?.question_text ?? raw?.question),
    option_a: options[0],
    option_b: options[1],
    option_c: options[2],
    option_d: options[3],
    correct_answer: normalizeCorrectAnswer(raw?.correct_answer ?? raw?.correct_option, options),
    difficulty: normalizeDifficulty(raw?.difficulty),
  };
}

function blankRow(kind: ImportKind, rowNumber: number, className: string, subject: string): PreviewRow {
  return {
    uid: nextUid++,
    _row: rowNumber,
    _duplicate: false,
    _serverErrors: [],
    name: '',
    registration_number: '',
    class_name: className,
    class_code: '',
    subject_code: '',
    subject: kind === 'questions' ? subject : '',
    question_text: '',
    option_a: '',
    option_b: '',
    option_c: '',
    option_d: '',
    correct_answer: '',
    difficulty: 'medium',
  };
}

interface RowValidation {
  fieldErrors: Partial<Record<keyof PreviewRow, string>>;
  errors: string[];
  duplicate: boolean;
  valid: boolean;
}

/** Live validation for every row, including duplicates within the preview itself. */
function validateRows(kind: ImportKind, rows: PreviewRow[]): RowValidation[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const fieldErrors: RowValidation['fieldErrors'] = {};
    const errors: string[] = [];
    const require = (field: keyof PreviewRow, label: string) => {
      if (!str(row[field])) {
        fieldErrors[field] = `${label} is required.`;
        errors.push(`${label} is required.`);
      }
    };

    if (kind === 'students') {
      require('name', 'Name');
      require('registration_number', 'Registration number');
      require('class_name', 'Class / section');
    } else {
      require('subject', 'Subject');
      require('question_text', 'Question');
      require('option_a', 'Option A');
      require('option_b', 'Option B');
      require('option_c', 'Option C');
      require('option_d', 'Option D');
      const options = [row.option_a, row.option_b, row.option_c, row.option_d]
        .map((o) => o.trim().toLowerCase())
        .filter(Boolean);
      if (options.length === 4 && new Set(options).size !== 4) {
        errors.push('Options A–D must all be different.');
      }
      if (!/^[A-D]$/.test(row.correct_answer)) {
        fieldErrors.correct_answer = 'Choose the correct answer (A–D).';
        errors.push('Choose the correct answer (A–D).');
      }
      if (!['easy', 'medium', 'hard'].includes(row.difficulty)) {
        fieldErrors.difficulty = 'Choose a difficulty.';
        errors.push('Choose a difficulty.');
      }
    }

    // Duplicate within this preview: the first occurrence can save,
    // later ones are flagged so the teacher can fix or delete them.
    let duplicate = row._duplicate;
    const key =
      kind === 'students'
        ? row.registration_number.trim().toLowerCase()
        : `${row.subject.trim().toLowerCase()}|${row.question_text.trim().toLowerCase()}`;
    const keyComplete = kind === 'students' ? Boolean(key) : Boolean(row.subject.trim() && row.question_text.trim());
    if (keyComplete) {
      if (seen.has(key)) {
        duplicate = true;
        errors.push(
          kind === 'students'
            ? `Duplicate registration number in this file (first at row ${seen.get(key)}).`
            : `Duplicate question in this file (first at row ${seen.get(key)}).`,
        );
      } else {
        seen.set(key, row._row);
      }
    }
    if (row._duplicate && !errors.some((e) => /duplicate/i.test(e))) {
      errors.push(
        kind === 'students'
          ? 'Duplicate — this registration number already exists.'
          : 'Duplicate — this question already exists for the subject.',
      );
    }

    // Server-side findings we cannot re-check locally (e.g. format rules).
    // They are cleared for a row as soon as the teacher edits it.
    for (const serverError of row._serverErrors) {
      if (!errors.some((e) => e.toLowerCase() === serverError.toLowerCase())) errors.push(serverError);
    }

    return { fieldErrors, errors, duplicate, valid: errors.length === 0 };
  });
}

export default function ImportPreview({ kind, classNames, subjectNames = [], onSaved, targetName = '' }: ImportPreviewProps) {
  const { showToast } = useToast();
  const isStudents = kind === 'students';
  const noun = isStudents ? 'students' : 'questions';

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [meta, setMeta] = useState<PreviewMeta | null>(null);
  const [rows, setRows] = useState<PreviewRow[] | null>(null);
  const [result, setResult] = useState<SaveResult | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [applyClass, setApplyClass] = useState('');
  const [applySubject, setApplySubject] = useState('');
  const [registry, setRegistry] = useState<{classes:any[];subjects:any[]}>({classes:[],subjects:[]});
  const [resumed, setResumed] = useState(false);

  // Import resume: an unsaved preview (with the teacher's hand edits) is
  // kept on this PC, so navigating away, refreshing or restarting Teacher
  // does not lose it — same promise the student-import wizard already
  // makes. Cleared on Save-complete, Cancel preview, or choosing a new
  // file; ignored after 7 days or for a different target class/subject.
  const storageKey = `proctify-import-preview-${kind}`;
  const clearStoredPreview = () => {
    try { localStorage.removeItem(storageKey); } catch { /* private mode */ }
  };
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!saved || saved.kind !== kind || (saved.targetName || '') !== (targetName || '')) return;
      if (!Array.isArray(saved.rows) || saved.rows.length === 0 || !saved.meta) return;
      if (!saved.savedAt || Date.now() - saved.savedAt > 7 * 24 * 60 * 60 * 1000) {
        localStorage.removeItem(storageKey);
        return;
      }
      setMeta(saved.meta);
      setRows(saved.rows.map((row: PreviewRow) => ({ ...row, uid: nextUid++ })));
      if (saved.registry) setRegistry(saved.registry);
      setApplyClass(saved.applyClass || '');
      setApplySubject(saved.applySubject || '');
      setResumed(true);
    } catch { /* corrupted stored preview: start fresh */ }
    // Restore once on mount; kind/targetName are fixed for this mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (rows === null || !meta) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify({
        kind, targetName, meta, rows, registry, applyClass, applySubject, savedAt: Date.now(),
      }));
    } catch { /* storage full/private mode: preview still works in memory */ }
  }, [storageKey, kind, targetName, meta, rows, registry, applyClass, applySubject]);

  const busy = previewing || saving;
  const validations = useMemo(() => (rows ? validateRows(kind, rows) : []), [kind, rows]);
  const summary = useMemo(
    () => ({
      total: rows?.length ?? 0,
      valid: validations.filter((v) => v.valid).length,
      invalid: validations.filter((v) => !v.valid).length,
      duplicates: validations.filter((v) => v.duplicate).length,
    }),
    [rows, validations],
  );

  const maxPage = Math.max(1, Math.ceil((rows?.length ?? 0) / pageSize));
  const safePage = Math.min(page, maxPage);
  const pageStart = (safePage - 1) * pageSize;
  const pageRows = (rows ?? []).slice(pageStart, pageStart + pageSize);

  const newNames = (values: string[], existing: string[]) => {
    const known = new Set(existing.map((n) => n.trim().toLowerCase()));
    return Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)))
      .filter((v) => !known.has(v.toLowerCase()));
  };
  const newClasses = rows ? newNames(rows.map((r) => r.class_name), classNames) : [];
  const newSubjects = !isStudents && rows ? newNames(rows.map((r) => r.subject), subjectNames) : [];

  const clearPreview = () => {
    clearStoredPreview();
    setResumed(false);
    setFile(null);
    setMeta(null);
    setRows(null);
    setError('');
    setPage(1);
    setApplyClass('');
    setApplySubject('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const cancelPreview = () => {
    clearPreview();
    setResult(null);
  };

  const chooseFile = (chosen: File | null) => {
    // A different file makes any preview below stale — clear it so the
    // teacher can never save rows from a previous file by mistake.
    clearStoredPreview();
    setResumed(false);
    setMeta(null);
    setRows(null);
    setResult(null);
    setError('');
    setPage(1);
    if (chosen && !/\.(pdf|xlsx|xls|csv)$/i.test(chosen.name)) {
      setFile(null);
      setError('Choose a PDF, Excel (.xlsx / .xls) or CSV file.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setFile(chosen);
  };

  const uploadAndPreview = async () => {
    if (!file || busy) return;
    setPreviewing(true);
    setError('');
    setResult(null);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('kind', kind);
      const res = await api.post('/import/preview', form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      const data = res.data ?? {};
      const extracted: PreviewRow[] = (Array.isArray(data.rows) ? data.rows : []).map(
        (raw: any, i: number) => toPreviewRow(raw, i + 1),
      ).map((row: PreviewRow) => targetName
        ? { ...row, ...(isStudents ? { class_name: targetName } : { subject: targetName }), _serverErrors: [] }
        : row);
      setMeta({
        fileName: str(data.fileName ?? data.file_name) || file.name,
        sheetNames: Array.isArray(data.sheetNames) ? data.sheetNames.map(str).filter(Boolean) : [],
        chosenSheet: str(data.chosenSheet),
        headersFound: Array.isArray(data.headersFound) ? data.headersFound.map(str).filter(Boolean) : [],
        warnings: Array.isArray(data.warnings) ? data.warnings.map(str).filter(Boolean) : [],
      });
      setRegistry(data.registry_options || data.canonical_registry || {classes:[],subjects:[]});
      setResumed(false);
      setRows(extracted);
      setPage(1);
      // Pre-fill the apply-to-all helpers when the file has one obvious value.
      const distinct = (values: string[]) => Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)));
      const classesInFile = distinct(extracted.map((r) => r.class_name));
      setApplyClass(isStudents && targetName ? targetName : classesInFile.length === 1 ? classesInFile[0] : '');
      const subjectsInFile = distinct(extracted.map((r) => r.subject));
      setApplySubject(!isStudents && targetName ? targetName : subjectsInFile.length === 1 ? subjectsInFile[0] : '');
      if (extracted.length === 0) {
        setError(`No ${noun} could be extracted from this file. Check the file, or add rows manually below.`);
      }
    } catch (err) {
      setMeta(null);
      setRows(null);
      setError(`Could not preview this file: ${apiErrorMessage(err)}`);
    } finally {
      setPreviewing(false);
    }
  };

  const updateRow = (uid: number, field: keyof PreviewRow, value: string) => {
    setRows((prev) =>
      (prev ?? []).map((row) => {
        if (row.uid !== uid) return row;
        const next = { ...row, [field]: value, _serverErrors: [] };
        // Editing the identity fields means the server's duplicate
        // verdict no longer applies to this row.
        const identityFields: (keyof PreviewRow)[] = isStudents
          ? ['registration_number']
          : ['subject', 'question_text'];
        if (identityFields.includes(field)) next._duplicate = false;
        return next;
      }),
    );
  };

  const addRow = () => {
    const current = rows ?? [];
    const nextRowNumber = current.reduce((max, r) => Math.max(max, r._row), 0) + 1;
    const next = [...current, blankRow(kind, nextRowNumber, applyClass.trim(), applySubject.trim())];
    setRows(next);
    setPage(Math.max(1, Math.ceil(next.length / pageSize)));
  };

  const deleteRow = (uid: number) => {
    setRows((prev) => (prev ?? []).filter((r) => r.uid !== uid));
  };

  const applyToAll = (field: 'class_name' | 'subject', value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setRows((prev) =>
      (prev ?? []).map((row) => ({ ...row, [field]: trimmed, _serverErrors: [] })),
    );
    showToast(`${field === 'class_name' ? 'Class / section' : 'Subject'} “${trimmed}” applied to all rows.`);
  };

  const jumpToFirstIssue = () => {
    const idx = validations.findIndex((v) => !v.valid);
    if (idx >= 0) setPage(Math.floor(idx / pageSize) + 1);
  };

  const canonicalSelect = (row: PreviewRow, type: 'class'|'subject') => {
    const options = type === 'class' ? registry.classes : registry.subjects;
    const mapping = row._canonical?.[type];
    if (!options.length || mapping?.status === 'matched') return mapping?.canonical_code ? <div className="text-xs text-emerald-700 mt-1">✓ {mapping.canonical_code}</div> : null;
    const value = type === 'class' ? row.class_code : row.subject_code;
    return <select aria-label={`Map row ${row._row} ${type} to canonical registry`} className="input input-sm mt-1" value={value} onChange={(e)=>{const opt=options.find((o:any)=>(o.canonical_code||o.code)===e.target.value); setRows(prev=>(prev??[]).map(x=>x.uid===row.uid?{...x,[type==='class'?'class_code':'subject_code']:e.target.value,[type==='class'?'class_name':'subject']:opt?.name||x[type==='class'?'class_name':'subject'],_serverErrors:[]}:x));}}>
      <option value="">Map to canonical {type}…</option>
      {options.map((o:any)=><option key={o.canonical_code||o.code||o.id} value={o.canonical_code||o.code}>{o.name} · {o.canonical_code||o.code}</option>)}
    </select>;
  };

  const save = async () => {
    if (!rows || busy || summary.valid < 1) return;
    const validRows = rows.filter((_, i) => validations[i].valid);
    const payloadRows = validRows.map((row) =>
      isStudents
        ? {
            _row: row._row,
            name: row.name.trim(),
            registration_number: row.registration_number.trim(),
            class_name: row.class_name.trim(), class_code: row.class_code.trim(), _canonical: row._canonical,
          }
        : {
            _row: row._row,
            subject: row.subject.trim(), subject_code: row.subject_code.trim(),
            class_name: row.class_name.trim(), class_code: row.class_code.trim(), _canonical: row._canonical,
            question_text: row.question_text.trim(),
            option_a: row.option_a.trim(),
            option_b: row.option_b.trim(),
            option_c: row.option_c.trim(),
            option_d: row.option_d.trim(),
            correct_answer: row.correct_answer,
            difficulty: row.difficulty,
          },
    );

    setSaving(true);
    setError('');
    try {
      const res = await api.post('/import/save', { kind, rows: payloadRows });
      const data = res.data ?? {};
      const errors: SaveResult['errors'] = (Array.isArray(data.errors) ? data.errors : []).map((e: any) =>
        typeof e === 'string'
          ? { row: '', error: e }
          : { row: e?.row ?? e?._row ?? '', error: str(e?.error ?? e?.message) || 'Could not be saved.' },
      );
      const saveResult: SaveResult = {
        created: Number(data.created) || 0,
        skipped: Number(data.skipped) || 0,
        errors,
      };
      setResult(saveResult);
      onSaved();
      showToast(
        saveResult.created > 0
          ? `Saved ${saveResult.created} ${saveResult.created === 1 ? noun.slice(0, -1) : noun}.`
          : `No ${noun} were saved.`,
        saveResult.created > 0 ? 'success' : 'error',
      );

      // Keep only what still needs attention: rows that were invalid and
      // were never sent, plus sent rows the server rejected (with the
      // server's reason attached). Saved rows leave the preview so Save
      // can never create them twice.
      const failedByRow = new Map(errors.map((e) => [String(e.row), e.error]));
      const remaining = rows.flatMap((row, i) => {
        if (!validations[i].valid) return [row];
        const failure = failedByRow.get(String(row._row));
        return failure ? [{ ...row, _serverErrors: [failure] }] : [];
      });
      if (remaining.length === 0) {
        clearPreview(); // result banner stays visible
      } else {
        setRows(remaining);
        setPage(1);
      }
    } catch (err) {
      setError(`Could not save: ${apiErrorMessage(err)} Your preview below is unchanged — fix anything needed and press Save again.`);
    } finally {
      setSaving(false);
    }
  };

  const classListId = `import-preview-${kind}-classes`;
  const subjectListId = `import-preview-${kind}-subjects`;
  const cellClass = (invalid: boolean) => `input input-sm ${invalid ? 'input-error' : ''}`;

  return (
    <section className="card p-4 space-y-3" aria-label={`Import ${noun}`}>
      <div>
        <h2 className="section-title">Step 2 · Import {noun} from a file{targetName ? ` into ${targetName}` : ''}</h2>
        <p className="section-subtitle">
          Upload any PDF, Excel (.xlsx / .xls) or CSV file. The extracted {noun} appear below for
          checking and editing — <strong className="text-gray-700">nothing is saved until you press Save</strong>.
        </p>
      </div>

      {/* Upload controls */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPT}
          aria-label={`Choose a ${noun} file to import`}
          className="input text-sm flex-1 min-w-56"
          disabled={busy}
          onChange={(e) => chooseFile(e.target.files?.[0] ?? null)}
        />
        <button
          type="button"
          className="btn-primary shrink-0"
          onClick={uploadAndPreview}
          disabled={!file || busy}
          title={!file ? 'Choose a file first' : undefined}
        >
          {previewing ? 'Extracting…' : 'Upload & Preview'}
        </button>
        {(rows !== null || file) && (
          <button type="button" className="btn-ghost shrink-0" onClick={cancelPreview} disabled={busy}>
            Cancel preview
          </button>
        )}
      </div>
      <p className="text-xs text-gray-400">
        {isStudents
          ? 'Expected data: student name, registration number and class / section. Column names and order can vary.'
          : 'Expected data: subject, class / section, question, options A–D, correct answer (A–D) and difficulty. Column names and order can vary.'}
      </p>

      {resumed && rows !== null && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-sm text-blue-800 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
          <span>Resumed your unsaved {noun} import{meta?.fileName ? ` from ${meta.fileName}` : ''} — your edits were kept on this PC. Save when ready, or discard it.</span>
          <button type="button" className="btn-ghost btn-sm shrink-0" onClick={cancelPreview} disabled={busy}>Discard resumed import</button>
        </div>
      )}

      {error && (
        <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200/30 rounded-lg px-3 py-2">
          {error}
        </div>
      )}

      {result && (
        <div
          role="status"
          className={`text-sm rounded-lg px-3 py-2 border ${
            result.created > 0
              ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
              : 'text-amber-800 bg-amber-50 border-amber-200'
          }`}
        >
          <span className="font-medium">
            Saved {result.created} {result.created === 1 ? noun.slice(0, -1) : noun}
            {result.skipped > 0 ? ` · skipped ${result.skipped}` : ''}.
          </span>
          {rows !== null && rows.length > 0 && (
            <span> Rows still shown below were not saved — fix them and press Save again, or delete them.</span>
          )}
          {result.errors.length > 0 && (
            <ul className="list-disc pl-5 mt-1 max-h-32 overflow-auto">
              {result.errors.map((e, i) => (
                <li key={i}>
                  {e.row !== '' ? `Row ${e.row}: ` : ''}
                  {e.error}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {previewing && <p className="text-sm text-gray-500">Extracting {noun} from {file?.name}…</p>}

      {rows !== null && meta && (
        <fieldset disabled={saving} className="space-y-3 min-w-0">
          {/* What was extracted */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
            <span className="font-medium text-gray-700">{meta.fileName}</span>
            {meta.chosenSheet && (
              <span>
                Sheet: {meta.chosenSheet}
                {meta.sheetNames.length > 1 ? ` (of ${meta.sheetNames.join(', ')})` : ''}
              </span>
            )}
            {meta.headersFound.length > 0 && <span>Columns found: {meta.headersFound.join(', ')}</span>}
          </div>

          {meta.warnings.length > 0 && (
            <ul className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 list-disc pl-7 space-y-0.5">
              {meta.warnings.map((warning, i) => (
                <li key={i}>{warning}</li>
              ))}
            </ul>
          )}

          {/* Live summary */}
          <div className="flex flex-wrap items-center gap-2 text-xs" aria-live="polite">
            <span className="badge-neutral">{summary.total} row{summary.total !== 1 ? 's' : ''}</span>
            <span className="badge-success">{summary.valid} valid</span>
            {summary.invalid > 0 && <span className="badge-danger">{summary.invalid} need attention</span>}
            {summary.duplicates > 0 && (
              <span className="badge-warning">{summary.duplicates} duplicate{summary.duplicates !== 1 ? 's' : ''}</span>
            )}
            {summary.invalid > 0 && (
              <button type="button" className="btn-ghost btn-sm" onClick={jumpToFirstIssue}>
                Go to first issue
              </button>
            )}
            {(newClasses.length > 0 || newSubjects.length > 0) && (
              <span className="text-gray-500">
                Will be created on Save:
                {newSubjects.length > 0 ? ` subject ${newSubjects.join(', ')}` : ''}
                {newSubjects.length > 0 && newClasses.length > 0 ? ' ·' : ''}
                {newClasses.length > 0 ? ` class ${newClasses.join(', ')}` : ''}
              </span>
            )}
          </div>

          {/* Apply-to-all helpers */}
          <div className="flex flex-wrap items-end gap-2 rounded-lg border border-gray-200 bg-gray-50/60 px-3 py-2">
            {!isStudents && (
              <div className="flex items-end gap-2">
                <div>
                  <label className="label !mb-1 text-xs" htmlFor={`${subjectListId}-apply`}>Subject for all rows</label>
                  <input
                    id={`${subjectListId}-apply`}
                    className="input input-sm w-44"
                    list={subjectListId}
                    value={applySubject}
                    placeholder="Pick or type new"
                    onChange={(e) => setApplySubject(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={!applySubject.trim() || rows.length === 0}
                  onClick={() => applyToAll('subject', applySubject)}
                >
                  Apply to all
                </button>
              </div>
            )}
            <div className="flex items-end gap-2">
              <div>
                <label className="label !mb-1 text-xs" htmlFor={`${classListId}-apply`}>Class / section for all rows</label>
                <input
                  id={`${classListId}-apply`}
                  className="input input-sm w-44"
                  list={classListId}
                  value={applyClass}
                  placeholder="Pick or type new"
                  onChange={(e) => setApplyClass(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!applyClass.trim() || rows.length === 0}
                onClick={() => applyToAll('class_name', applyClass)}
              >
                Apply to all
              </button>
            </div>
            <span className="text-xs text-gray-400 pb-1.5">Overwrites that column in every row. Each cell below can also be edited individually.</span>
          </div>

          <datalist id={classListId}>
            {Array.from(new Set(classNames)).map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          {!isStudents && (
            <datalist id={subjectListId}>
              {Array.from(new Set(subjectNames)).map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          )}

          {/* Editable preview table */}
          <div className="table-scroll !max-h-[26rem]">
            <table className={`table ${isStudents ? 'min-w-[46rem]' : 'min-w-[76rem]'}`}>
              <thead>
                <tr>
                  <th className="w-12">Row</th>
                  {isStudents ? (
                    <>
                      <th>Name *</th>
                      <th>Registration no. *</th>
                      <th>Class / section *</th>
                    </>
                  ) : (
                    <>
                      <th>Subject *</th>
                      <th>Class / section</th>
                      <th>Question *</th>
                      <th>Option A *</th>
                      <th>Option B *</th>
                      <th>Option C *</th>
                      <th>Option D *</th>
                      <th>Correct *</th>
                      <th>Difficulty</th>
                    </>
                  )}
                  <th>Status</th>
                  <th className="w-16" />
                </tr>
              </thead>
              <tbody>
                {pageRows.length === 0 ? (
                  <tr>
                    <td colSpan={isStudents ? 6 : 12} className="py-8 text-center text-gray-400 text-sm">
                      No rows to preview. Add a row manually, or cancel and choose another file.
                    </td>
                  </tr>
                ) : (
                  pageRows.map((row, pageIndex) => {
                    const validation = validations[pageStart + pageIndex];
                    const rowClass = validation.duplicate
                      ? 'bg-amber-50/70'
                      : validation.valid
                        ? undefined
                        : 'bg-red-50/60';
                    const textCell = (
                      field: keyof PreviewRow,
                      label: string,
                      opts: { list?: string; mono?: boolean; area?: boolean; minWidth?: string } = {},
                    ) => {
                      const invalid = Boolean(validation.fieldErrors[field]);
                      const common = {
                        value: String(row[field]),
                        'aria-label': `Row ${row._row} ${label}`,
                        'aria-invalid': invalid || undefined,
                        title: validation.fieldErrors[field],
                        className: `${cellClass(invalid)} ${opts.mono ? 'font-mono' : ''} ${opts.minWidth ?? ''}`,
                        onChange: (e: { target: { value: string } }) => updateRow(row.uid, field, e.target.value),
                      };
                      return opts.area ? (
                        <textarea {...common} rows={2} />
                      ) : (
                        <input {...common} list={opts.list} placeholder={opts.list ? 'Pick or type new' : undefined} />
                      );
                    };
                    return (
                      <tr key={row.uid} className={rowClass}>
                        <td className="text-gray-400 text-xs font-mono align-top">{row._row}</td>
                        {isStudents ? (
                          <>
                            <td className="!py-2 align-top">{textCell('name', 'name', { minWidth: 'min-w-44' })}</td>
                            <td className="!py-2 align-top">{textCell('registration_number', 'registration number', { mono: true, minWidth: 'min-w-36' })}</td>
                            <td className="!py-2 align-top">{textCell('class_name', 'class / section', { list: classListId, minWidth: 'min-w-36' })}{canonicalSelect(row,'class')}</td>
                          </>
                        ) : (
                          <>
                            <td className="!py-2 align-top">{textCell('subject', 'subject', { list: subjectListId, minWidth: 'min-w-32' })}{canonicalSelect(row,'subject')}</td>
                            <td className="!py-2 align-top">{textCell('class_name', 'class / section', { list: classListId, minWidth: 'min-w-28' })}{canonicalSelect(row,'class')}</td>
                            <td className="!py-2 align-top">{textCell('question_text', 'question', { area: true, minWidth: 'min-w-56' })}</td>
                            <td className="!py-2 align-top">{textCell('option_a', 'option A', { area: true, minWidth: 'min-w-32' })}</td>
                            <td className="!py-2 align-top">{textCell('option_b', 'option B', { area: true, minWidth: 'min-w-32' })}</td>
                            <td className="!py-2 align-top">{textCell('option_c', 'option C', { area: true, minWidth: 'min-w-32' })}</td>
                            <td className="!py-2 align-top">{textCell('option_d', 'option D', { area: true, minWidth: 'min-w-32' })}</td>
                            <td className="!py-2 align-top">
                              <select
                                aria-label={`Row ${row._row} correct answer`}
                                aria-invalid={Boolean(validation.fieldErrors.correct_answer) || undefined}
                                className={`${cellClass(Boolean(validation.fieldErrors.correct_answer))} w-20`}
                                value={row.correct_answer}
                                onChange={(e) => updateRow(row.uid, 'correct_answer', e.target.value)}
                              >
                                <option value="">—</option>
                                <option value="A">A</option>
                                <option value="B">B</option>
                                <option value="C">C</option>
                                <option value="D">D</option>
                              </select>
                            </td>
                            <td className="!py-2 align-top">
                              <select
                                aria-label={`Row ${row._row} difficulty`}
                                aria-invalid={Boolean(validation.fieldErrors.difficulty) || undefined}
                                className={`${cellClass(Boolean(validation.fieldErrors.difficulty))} w-28`}
                                value={row.difficulty}
                                onChange={(e) => updateRow(row.uid, 'difficulty', e.target.value)}
                              >
                                <option value="">—</option>
                                <option value="easy">Easy</option>
                                <option value="medium">Medium</option>
                                <option value="hard">Hard</option>
                              </select>
                            </td>
                          </>
                        )}
                        <td className="!py-2 align-top min-w-40">
                          {validation.valid ? (
                            <span className="badge-success">Valid</span>
                          ) : (
                            <>
                              <span className={validation.duplicate ? 'badge-warning' : 'badge-danger'}>
                                {validation.duplicate ? 'Duplicate' : 'Needs fixing'}
                              </span>
                              <ul className="mt-1 space-y-0.5 text-xs text-red-700">
                                {validation.errors.map((message, i) => (
                                  <li key={i}>{message}</li>
                                ))}
                              </ul>
                            </>
                          )}
                        </td>
                        <td className="!py-2 align-top text-right">
                          <button
                            type="button"
                            className="btn-ghost btn-sm text-red-600 hover:bg-red-50"
                            aria-label={`Delete row ${row._row}`}
                            onClick={() => deleteRow(row.uid)}
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination + row actions + Save */}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-secondary btn-sm" onClick={addRow}>
              + Add row
            </button>
            <span className="text-xs text-gray-500">
              {rows.length === 0
                ? '0 rows'
                : `Showing ${pageStart + 1}–${pageStart + pageRows.length} of ${rows.length} · Page ${safePage} of ${maxPage}`}
            </span>
            <label className="text-xs text-gray-500 flex items-center gap-1">
              Rows per page
              <select
                className="input input-sm w-20"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
              >
                {PAGE_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex gap-2">
              <button type="button" className="btn-secondary btn-sm" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>
                Previous
              </button>
              <button type="button" className="btn-secondary btn-sm" disabled={safePage >= maxPage} onClick={() => setPage(safePage + 1)}>
                Next
              </button>
            </div>
            <div className="ml-auto flex items-center gap-2">
              {summary.invalid > 0 && (
                <span className="text-xs text-gray-500">
                  Only the {summary.valid} valid row{summary.valid !== 1 ? 's' : ''} will be saved; the rest stay here to fix.
                </span>
              )}
              <button type="button" className="btn-ghost" onClick={cancelPreview} disabled={busy}>
                Cancel preview
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={save}
                disabled={saving || summary.valid < 1}
                title={summary.valid < 1 ? 'Fix at least one row before saving' : undefined}
              >
                {saving ? 'Saving…' : `Save ${summary.valid} ${summary.valid === 1 ? noun.slice(0, -1) : noun}`}
              </button>
            </div>
          </div>
        </fieldset>
      )}
    </section>
  );
}
