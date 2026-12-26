import { useMemo, useRef, useState } from 'react';
import {
  IMPORT_FIELDS, IMPORT_TEMPLATES, parseImportFile, parseImportText,
  validatePreviewRow, type ImportKind, type PreviewRow,
} from '../lib/imports';

interface Props {
  kind: ImportKind;
  /** Called only after faculty reviews the editable preview and saves. */
  onSave: (rows: PreviewRow[]) => Promise<string>;
  onClose: () => void;
  /** Chosen BEFORE upload (subject code for questions, class code for students). */
  targetCode?: string;
  targetLabel?: string;
  /** Existing identities for conflict checks: key + scope (class/subject/name). */
  existing?: { key: string; scope: string; label: string }[];
}

const TITLES: Record<ImportKind, string> = {
  students: 'Import students', questions: 'Import questions',
  classes: 'Import classes', subjects: 'Import subjects',
};

/**
 * Upload CSV/Excel/PDF or paste rows -> editable preview below -> save only
 * after review. Nothing is written while previewing.
 */
export default function ImportPanel({ kind, onSave, onClose, targetCode = '', targetLabel = '', existing = [] }: Props) {
  const [paste, setPaste] = useState('');
  const [rows, setRows] = useState<PreviewRow[] | null>(null);
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const fields = IMPORT_FIELDS[kind];

  // Identity is ONE key everywhere (portal, Supabase, lab): student =
  // registration number alone, question = text, registry = code. The
  // scope (class/subject/name) must agree with what already exists —
  // a mismatch is a visible conflict, never a silent move/overwrite.
  const normCode = (v: string) => String(v || '').trim().toUpperCase().replace(/\s+/g, '-');
  const keyOf = (r: PreviewRow) => kind === 'students'
    ? r.registration_number.trim().toLowerCase()
    : kind === 'questions'
      ? r.question_text.trim().toLowerCase()
      : normCode(r.code);
  const scopeOf = (r: PreviewRow) => kind === 'students'
    ? normCode(r.class_code)
    : kind === 'questions' ? normCode(r.subject_code) : r.name.trim().toLowerCase();
  const { errors, warnings, dupes } = useMemo(() => {
    const seen = new Map<string, number>();
    const existingByKey = new Map(existing.map((e) => [e.key, e]));
    let dupeCount = 0;
    const errs: string[] = []; const warns: string[] = [];
    (rows || []).forEach((r, i) => {
      let err = validatePreviewRow(kind, r);
      let warn = '';
      const key = keyOf(r);
      if (key) {
        if (seen.has(key)) {
          dupeCount++;
          err = err || `Duplicate in this file (first at row ${(seen.get(key) || 0) + 1}) — remove or fix this row.`;
        } else seen.set(key, i);
        const found = existingByKey.get(key);
        if (found) {
          if (found.scope !== scopeOf(r)) {
            err = err || `Already exists as ${found.label} — scope does not match this row. Fix the row or remove it; nothing is moved silently.`;
          } else {
            warn = `Will update existing ${found.label}.`;
          }
        }
      }
      if (targetCode && (kind === 'students' || kind === 'questions')) {
        const field = kind === 'students' ? 'class_code' : 'subject_code';
        if (r[field] && normCode(r[field]) !== normCode(targetCode)) {
          err = err || `File says ${r[field]}, selected target is ${targetCode} — edit this row to ${targetCode} or change the selection.`;
        }
      }
      errs.push(err); warns.push(warn);
    });
    return { errors: errs, warnings: warns, dupes: dupeCount };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, kind, existing, targetCode]);
  const invalid = errors.filter(Boolean).length;

  const showPreview = (rawPreview: PreviewRow[], from: string) => {
    // Fill the chosen target only where the file left it blank. A file
    // value that disagrees stays visible as a conflict above.
    const preview = targetCode
      ? rawPreview.map((r) => {
          const field = kind === 'students' ? 'class_code' : 'subject_code';
          return r[field]?.trim() ? r : { ...r, [field]: targetCode };
        })
      : rawPreview;
    if (!preview.length) { setError('No rows found. Check the file/paste and column headers.'); return; }
    setError(''); setRows(preview); setSource(from);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try { showPreview(await parseImportFile(kind, file), file.name); }
    catch (e: any) { setError(e.message || String(e)); }
  };

  const save = async () => {
    if (!rows || invalid) return;
    setSaving(true); setError('');
    try { await onSave(rows); onClose(); }
    catch (e: any) { setError(e.message || String(e)); }
    finally { setSaving(false); }
  };

  const setCell = (i: number, key: string, value: string) =>
    setRows((prev) => (prev || []).map((r, j) => (j === i ? { ...r, [key]: value } : r)));

  return (
    <section className="card import-panel">
      <div className="row between">
        <h3>Step 2 · {TITLES[kind]}{targetLabel ? ` into ${targetLabel}` : ''}</h3>
        <button className="btn ghost small" onClick={onClose}>Close</button>
      </div>
      <p className="muted small">
        Upload a CSV, Excel (.xlsx/.xls) or text-based PDF file, or paste rows. Extracted data appears
        below in an editable preview — fix anything there. Nothing is saved until you
        click <strong>Save reviewed rows</strong>.
      </p>
      <div className="row wrap gap">
        <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,.xlsx,.xls,.pdf" className="hidden"
          onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
        <button className="btn secondary" onClick={() => fileRef.current?.click()}>
          Choose CSV / Excel / PDF file
        </button>
        <button className="btn ghost" onClick={() => setPaste(IMPORT_TEMPLATES[kind])}>
          Fill template example
        </button>
      </div>
      <label className="field">
        <span>…or paste CSV / spreadsheet rows</span>
        <textarea rows={4} value={paste} onChange={(e) => setPaste(e.target.value)}
          placeholder={IMPORT_TEMPLATES[kind]} spellCheck={false} />
      </label>
      <button className="btn secondary" disabled={!paste.trim()}
        onClick={() => {
          try { showPreview(parseImportText(kind, paste), 'pasted rows'); }
          catch (e: any) { setError(e.message || String(e)); }
        }}>
        Preview pasted rows
      </button>
      {error && <p className="alert error">{error}</p>}

      {rows && (
        <>
          <div className="row between wrap">
            <p className="small">
              <strong>{rows.length}</strong> row(s) from {source}
              {invalid > 0 && <> · <span className="bad">{invalid} need fixing</span></>}
              {dupes > 0 && <> · <span className="bad">{dupes} duplicate(s) in preview — fix or remove them</span></>}
              {invalid === 0 && <> · <span className="good">all rows valid</span></>}
            </p>
            <button className="btn ghost small" onClick={() => { setRows(null); setSource(''); }}>
              Discard preview
            </button>
          </div>
          <div className="table-wrap preview">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  {fields.map((f) => <th key={f.key}>{f.label}{f.required ? ' *' : ''}</th>)}
                  <th>Status</th><th />
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={i} className={errors[i] ? 'row-bad' : ''}>
                    <td className="muted">{i + 1}</td>
                    {fields.map((f) => (
                      <td key={f.key}>
                        <input value={row[f.key] || ''} style={{ minWidth: f.width || 110 }}
                          onChange={(e) => setCell(i, f.key, e.target.value)} />
                      </td>
                    ))}
                    <td className={errors[i] ? 'bad small' : warnings[i] ? 'small' : 'good small'}>
                      {errors[i] || warnings[i] || 'OK'}
                    </td>
                    <td>
                      <button className="btn ghost small" title="Remove row"
                        onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row gap">
            <button className="btn" disabled={saving || invalid > 0 || rows.length === 0} onClick={save}>
              {saving ? 'Saving…' : `Save reviewed rows (${rows.length})`}
            </button>
            {invalid > 0 && <span className="muted small">Fix or remove the highlighted rows first.</span>}
          </div>
        </>
      )}
    </section>
  );
}
