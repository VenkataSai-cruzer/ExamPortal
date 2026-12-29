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
}

const TITLES: Record<ImportKind, string> = {
  students: 'Import students', questions: 'Import questions',
  classes: 'Import classes', subjects: 'Import subjects',
};

/**
 * Upload CSV/Excel/PDF or paste rows -> editable preview below -> save only
 * after review. Nothing is written while previewing.
 */
export default function ImportPanel({ kind, onSave, onClose, targetCode = '', targetLabel = '' }: Props) {
  const [paste, setPaste] = useState('');
  const [rows, setRows] = useState<PreviewRow[] | null>(null);
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const fields = IMPORT_FIELDS[kind];

  const errors = useMemo(
    () => (rows || []).map((r) => validatePreviewRow(kind, r)), [rows, kind]);
  const invalid = errors.filter(Boolean).length;
  const dupes = useMemo(() => {
    if (!rows) return 0;
    const keyOf = (r: PreviewRow) => kind === 'students'
      ? `${r.registration_number.toLowerCase()}|${r.class_code.toUpperCase()}`
      : kind === 'questions'
        ? `${r.question_text.toLowerCase()}|${r.subject_code.toUpperCase()}`
        : r.code.toUpperCase();
    const seen = new Set<string>(); let n = 0;
    rows.forEach((r) => { const k = keyOf(r); if (seen.has(k)) n++; seen.add(k); });
    return n;
  }, [rows, kind]);

  const showPreview = (rawPreview: PreviewRow[], from: string) => {
    const preview = targetCode
      ? rawPreview.map((r) => ({ ...r, [kind === 'students' ? 'class_code' : 'subject_code']: targetCode }))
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
    if (!rows || invalid || saving) return;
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
        <button type="button" className="btn ghost small" disabled={saving} onClick={onClose}>Close</button>
      </div>
      <p className="muted small">
        Upload a CSV, Excel (.xlsx/.xls) or text-based PDF file, or paste rows. Extracted data appears
        below in an editable preview — fix anything there. Nothing is saved until you
        click <strong>Save reviewed rows</strong>.
      </p>
      <div className="row wrap gap">
        <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,.xlsx,.xls,.pdf" className="hidden"
          onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
        <button type="button" className="btn secondary" disabled={saving} onClick={() => fileRef.current?.click()}>
          Choose CSV / Excel / PDF file
        </button>
        <button type="button" className="btn ghost" disabled={saving} onClick={() => setPaste(IMPORT_TEMPLATES[kind])}>
          Fill template example
        </button>
      </div>
      <label className="field">
        <span>…or paste CSV / spreadsheet rows</span>
        <textarea rows={4} value={paste} onChange={(e) => setPaste(e.target.value)}
          placeholder={IMPORT_TEMPLATES[kind]} spellCheck={false} />
      </label>
      <button type="button" className="btn secondary" disabled={!paste.trim() || saving}
        onClick={() => {
          try { showPreview(parseImportText(kind, paste), 'pasted rows'); }
          catch (e: any) { setError(e.message || String(e)); }
        }}>
        Preview pasted rows
      </button>
      {error && <p className="alert error" role="alert">{error}</p>}

      {rows && (
        <>
          <div className="row between wrap">
            <p className="small">
              <strong>{rows.length}</strong> row(s) from {source}
              {invalid > 0 && <> · <span className="bad">{invalid} need fixing</span></>}
              {dupes > 0 && <> · {dupes} duplicate(s) in preview (later row wins on save)</>}
              {invalid === 0 && <> · <span className="good">all rows valid</span></>}
            </p>
            <button type="button" className="btn ghost small" disabled={saving} onClick={() => { setRows(null); setSource(''); }}>
              Discard preview
            </button>
          </div>
          <div className="table-wrap preview">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  {fields.map((f) => <th key={f.key}>{f.label}{f.required ? ' *' : ''}</th>)}
                  <th>Status</th><th><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={i} className={errors[i] ? 'row-bad' : ''}>
                    <td className="muted">{i + 1}</td>
                    {fields.map((f) => (
                      <td key={f.key}>
                        <input value={row[f.key] || ''} disabled={saving}
                          aria-label={`Row ${i + 1} ${f.label}`}
                          style={{ minWidth: f.width || 110 }}
                          onChange={(e) => setCell(i, f.key, e.target.value)} />
                      </td>
                    ))}
                    <td className={errors[i] ? 'bad small' : 'good small'}>
                      {errors[i] || 'OK'}
                    </td>
                    <td>
                      <button type="button" className="btn ghost small" disabled={saving}
                        aria-label={`Remove row ${i + 1}`} title="Remove row"
                        onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row gap">
            <button type="button" className="btn" disabled={saving || invalid > 0 || rows.length === 0} onClick={save}>
              {saving ? 'Saving…' : `Save reviewed rows (${rows.length})`}
            </button>
            {invalid > 0 && <span className="muted small">Fix or remove the highlighted rows first.</span>}
          </div>
        </>
      )}
    </section>
  );
}
