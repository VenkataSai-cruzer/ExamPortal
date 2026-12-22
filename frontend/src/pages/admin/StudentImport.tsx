import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiErrorMessage } from '../../api/client';
import { studentImportApi } from '../../api/studentImport';
import { useToast } from '../../context/ToastContext';

type Step = 1 | 2 | 3 | 4 | 5 | 6 | 7;

interface Warning {
  code: string;
  message: string;
  field?: string;
  pages?: number[];
}

interface ColumnMapping {
  ordinal: number;
  source_header: string;
  destination_field: string | null;
  duplicate_header?: boolean;
  sample_values?: string[];
}

interface SourcePayload {
  preview_id: number;
  source: {
    file_name: string | null;
    format: string;
    size_bytes: number | null;
    total_rows: number;
    text_preview: string | null;
    pages?: number;
  };
  columns: ColumnMapping[];
  fields: { field: string; required: boolean }[];
  missing_required: string[];
  duplicate_destinations: string[];
  unmapped_columns: number[];
  warnings: Warning[];
  sample_rows?: { row_number: number; values: string[] }[];
  preview?: { status: string; expires_at: string };
}

interface RowRecord {
  row_number: number;
  source_row_number: number;
  source_values: string[];
  values: Record<string, string | number | null> | null;
  errors: { field: string; code: string; message: string }[];
  warnings: { field: string; code: string; message: string }[];
  excluded: boolean;
  status: 'valid' | 'invalid' | 'excluded';
  matched_student_id: number | null;
  corrections: { at: string; values: Record<string, string> }[];
}

interface Impact {
  mode: string;
  total_rows: number;
  insert_count: number;
  update_count: number;
  conflict_count: number;
  skipped_count: number;
  blocked_count: number;
  excluded_count: number;
  can_confirm: boolean;
}

interface SummaryCounts {
  total_rows: number;
  valid_rows: number;
  warning_rows: number;
  invalid_rows: number;
  excluded_rows: number;
  duplicate_admission_rows: number;
  existing_student_rows: number;
  new_student_rows: number;
}

interface PreviewBody {
  preview_id: number;
  filename: string;
  source_format: string;
  status: string;
  import_mode: string;
  expires_at: string;
  validated_at: string | null;
  confirmed_at: string | null;
  result_summary: Record<string, unknown> | null;
}

interface ImportResult {
  import_id: string;
  status: string;
  mode: string;
  inserted: number;
  updated: number;
  skipped: number;
  excluded: number;
  failed: number;
  completed_at?: string;
  temporary_passwords?: { admission_number: string; password: string }[];
  review?: { inserted_admission_numbers?: string[]; fields_imported?: string[] };
  replayed?: boolean;
}

const STORAGE_KEY = 'cbt_student_import_preview';
const STEPS = [
  { id: 1, label: 'Upload' },
  { id: 2, label: 'Extraction' },
  { id: 3, label: 'Mapping' },
  { id: 4, label: 'Validation' },
  { id: 5, label: 'Import mode' },
  { id: 6, label: 'Confirm' },
  { id: 7, label: 'Done' },
];

const MODE_INFO: { id: string; label: string; description: string }[] = [
  { id: 'add_only', label: 'Add only', description: 'Insert new students. Rows whose admission number already exists are conflicts and are not written.' },
  { id: 'update_only', label: 'Update only', description: 'Update students matched by admission number. Unmatched rows are skipped and never inserted.' },
  { id: 'add_update', label: 'Add and update', description: 'Insert unmatched admission numbers and update matched students.' },
];

function formatBytes(bytes: number | null | undefined) {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function StudentImport() {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<Step>(1);
  const [previewId, setPreviewId] = useState<number | null>(null);
  const [preview, setPreview] = useState<PreviewBody | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState<SourcePayload | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping[]>([]);
  const [summary, setSummary] = useState<SummaryCounts | null>(null);
  const [rows, setRows] = useState<RowRecord[]>([]);
  const [rowFilter, setRowFilter] = useState<'' | 'invalid' | 'warning' | 'excluded'>('');
  const [mode, setMode] = useState('add_only');
  const [impact, setImpact] = useState<Impact | null>(null);
  const [classes, setClasses] = useState<{ id: number; name: string }[]>([]);
  const [sections, setSections] = useState<{ id: number; class_id: number; name: string }[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [editing, setEditing] = useState<RowRecord | null>(null);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  // Synchronous guards: state updates are async, so a second click in the same
  // tick would otherwise start a duplicate confirmation.
  const confirmingRef = useRef(false);
  const resultRef = useRef<ImportResult | null>(null);

  const clearSession = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    resultRef.current = null;
    confirmingRef.current = false;
    setPreviewId(null);
    setPreview(null);
    setSource(null);
    setMapping([]);
    setSummary(null);
    setRows([]);
    setImpact(null);
    setResult(null);
    setConfirmed(false);
    setUnderstood(false);
    setError('');
    setStep(1);
  }, []);

  const loadRows = useCallback(async (id: number, filter: '' | 'invalid' | 'warning' | 'excluded' = '') => {
    const res = await studentImportApi.getRows(id, filter || undefined);
    setRows(res.data.rows || []);
  }, []);

  const loadContext = useCallback(async (id: number) => {
    const [previewRes, summaryRes] = await Promise.all([
      studentImportApi.getPreview(id),
      studentImportApi.getSummary(id),
    ]);
    const body: PreviewBody = previewRes.data.preview;
    setPreview(body);
    setMode(body.import_mode || 'add_only');
    setImpact(summaryRes.data.impact);
    setClasses(summaryRes.data.classes || []);
    setSections(summaryRes.data.sections || []);
    if (body.status === 'confirmed') {
      const resultRes = await studentImportApi.getResult(id);
      resultRef.current = resultRes.data.result;
      setResult(resultRes.data.result);
      setConfirmed(true);
      setStep(7);
      return body;
    }
    if (body.status === 'cancelled') {
      localStorage.removeItem(STORAGE_KEY);
      setPreviewId(null);
      setPreview(null);
      setSource(null);
      setMapping([]);
      setSummary(null);
      setRows([]);
      setImpact(null);
      setResult(null);
      setConfirmed(false);
      setStep(1);
      setError('This preview was cancelled. Upload the file again to start a new import.');
      return body;
    }
    try {
      const sourceRes = await studentImportApi.getSource(id);
      const payload: SourcePayload = sourceRes.data;
      setSource(payload);
      setMapping(payload.columns.map((c) => ({ ...c, destination_field: c.destination_field || '' })));
      if (body.status === 'validated') {
        const validateRes = await studentImportApi.validate(id);
        setSummary(validateRes.data.summary);
        setImpact(validateRes.data.impact);
        await loadRows(id);
        setStep(4);
      } else {
        setStep(3);
      }
    } catch (err: any) {
      if (err?.response?.status === 404) setStep(1);
      else throw err;
    }
    return body;
  }, [loadRows]);

  useEffect(() => {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) {
      setLoading(false);
      return;
    }
    const id = Number(stored);
    if (!Number.isInteger(id) || id < 1) {
      localStorage.removeItem(STORAGE_KEY);
      setLoading(false);
      return;
    }
    setPreviewId(id);
    loadContext(id)
      .catch(() => {
        localStorage.removeItem(STORAGE_KEY);
        setPreviewId(null);
        setStep(1);
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chooseFile = (selected: File | null) => {
    setFile(selected);
    setError('');
  };

  const startImport = async () => {
    if (!file) {
      setError('Choose a CSV, XLSX or text-based PDF file first.');
      return;
    }
    const extension = (file.name.split('.').pop() || '').toLowerCase();
    const format = ['csv', 'xlsx', 'xls', 'pdf'].includes(extension) ? extension : 'unknown';
    if (format === 'unknown') {
      setError('Unsupported file type. Choose a .csv, .xlsx or text-based .pdf file.');
      return;
    }
    setBusy(true);
    setError('');
    let newId: number | null = null;
    try {
      const created = await studentImportApi.createPreview({ filename: file.name, source_format: format });
      newId = created.data.preview_id;
      setPreviewId(newId as number);
      localStorage.setItem(STORAGE_KEY, String(newId));
      const form = new FormData();
      form.append('file', file);
      const uploaded = await studentImportApi.uploadSource(newId as number, form);
      const payload: SourcePayload = uploaded.data;
      setSource(payload);
      setMapping(payload.columns.map((c) => ({ ...c, destination_field: c.destination_field || '' })));
      await loadContext(newId as number);
      setStep(2);
      showToast('File uploaded and extracted.', 'success');
    } catch (err) {
      if (newId) {
        // Previews expire automatically; the sweep removes staged files.
        localStorage.removeItem(STORAGE_KEY);
        setPreviewId(null);
      }
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const saveMappingAndValidate = async () => {
    if (!previewId) return;
    const missing = (source?.missing_required || []).filter((field) => {
      const index = mapping.find((c) => c.destination_field === field);
      return !index;
    });
    if (missing.length > 0) {
      setError(`Map the required field(s): ${missing.join(', ')}.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const payload = { columns: mapping.map((c) => ({ ordinal: c.ordinal, destination_field: c.destination_field || null })) };
      const mapped = await studentImportApi.updateMapping(previewId, payload);
      setSource((prev) => (prev ? { ...prev, ...mapped.data, sample_rows: prev.sample_rows } : prev));
      const validated = await studentImportApi.validate(previewId);
      setSummary(validated.data.summary);
      setImpact(validated.data.impact);
      setPreview((prev) => (prev ? { ...prev, status: 'validated', validated_at: new Date().toISOString() } : prev));
      await loadRows(previewId);
      setStep(4);
      showToast('Rows validated.', 'success');
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const revalidate = async () => {
    if (!previewId) return;
    setBusy(true);
    setError('');
    try {
      const res = await studentImportApi.validate(previewId);
      setSummary(res.data.summary);
      setImpact(res.data.impact);
      await loadRows(previewId, rowFilter);
      showToast('Validation refreshed against current records.', 'success');
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const applyFilter = async (filter: '' | 'invalid' | 'warning' | 'excluded') => {
    setRowFilter(filter);
    if (previewId) {
      setBusy(true);
      try { await loadRows(previewId, filter); } catch (err) { setError(apiErrorMessage(err)); } finally { setBusy(false); }
    }
  };

  const beginEdit = (row: RowRecord) => {
    setEditing(row);
    setEditValues({
      admission_number: String(row.values?.admission_number || ''),
      surname: String(row.values?.surname || ''),
      first_name: String(row.values?.first_name || ''),
      other_name: String(row.values?.other_name || ''),
      class_id: row.values?.class_id ? String(row.values.class_id) : '',
      section_id: row.values?.section_id ? String(row.values.section_id) : '',
    });
  };

  const saveRow = async () => {
    if (!previewId || !editing) return;
    setBusy(true);
    setError('');
    try {
      const res = await studentImportApi.correctRow(previewId, editing.row_number, {
        admission_number: editValues.admission_number,
        surname: editValues.surname,
        first_name: editValues.first_name,
        other_name: editValues.other_name,
        class_id: editValues.class_id ? Number(editValues.class_id) : null,
        section_id: editValues.section_id ? Number(editValues.section_id) : null,
      });
      setImpact(res.data.impact);
      const refreshed = await studentImportApi.validate(previewId);
      setSummary(refreshed.data.summary);
      setImpact(refreshed.data.impact);
      await loadRows(previewId, rowFilter);
      setEditing(null);
      showToast('Row corrected and revalidated.', 'success');
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleRow = async (row: RowRecord) => {
    if (!previewId) return;
    setBusy(true);
    setError('');
    try {
      const action = row.excluded ? 'include' : 'exclude';
      const res = await studentImportApi.rowAction(previewId, row.row_number, action);
      setImpact(res.data.impact);
      const refreshed = await studentImportApi.validate(previewId);
      setSummary(refreshed.data.summary);
      setImpact(refreshed.data.impact);
      await loadRows(previewId, rowFilter);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const chooseMode = async (nextMode: string) => {
    if (!previewId) return;
    setMode(nextMode);
    setBusy(true);
    setError('');
    try {
      const res = await studentImportApi.setMode(previewId, nextMode);
      setImpact(res.data.impact);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const goToConfirm = () => {
    if (!impact) return;
    if (impact.blocked_count > 0) {
      setError('Fix or exclude the invalid rows before continuing.');
      return;
    }
    if (impact.conflict_count > 0) {
      setError('Resolve the conflicting rows (exclude them or choose another mode) before continuing.');
      return;
    }
    setIdempotencyKey(`${previewId}-${crypto.randomUUID()}`);
    setUnderstood(false);
    setStep(6);
  };

  const confirmImport = async () => {
    if (!previewId || !idempotencyKey) return;
    if (!understood) {
      setError('Tick the confirmation box to proceed.');
      return;
    }
    // Synchronous re-entry guard: a double click in the same tick must not send
    // a second confirmation, so the original response keeps the passwords.
    if (confirmingRef.current) return;
    confirmingRef.current = true;
    setBusy(true);
    setError('');
    try {
      const res = await studentImportApi.confirm(previewId, {
        confirm: true,
        mode,
        idempotency_key: idempotencyKey,
      });
      // A replay response must never overwrite an original response that already
      // contains the one-time temporary passwords.
      if (res.data?.replayed && resultRef.current) return;
      resultRef.current = res.data;
      setResult(res.data);
      setConfirmed(true);
      setStep(7);
      showToast(res.data?.replayed ? 'This import was already processed.' : 'Import completed.', 'success');
    } catch (err: any) {
      const code = err?.response?.data?.code;
      if (code === 'EXAM_IN_PROGRESS') {
        setError(err.response.data.error);
      } else if (code === 'STALE_PREVIEW' || code === 'VALIDATION_ERRORS' || code === 'CONFLICTS_PRESENT') {
        setError(err.response.data.error);
        try {
          const refreshed = await studentImportApi.validate(previewId);
          setSummary(refreshed.data.summary);
          setImpact(refreshed.data.impact);
          await loadRows(previewId);
          setStep(4);
          showToast('Records changed. Review the refreshed validation before confirming again.', 'info');
          return;
        } catch (_) { /* fall through to the message below */ }
      }
      setError(apiErrorMessage(err));
    } finally {
      confirmingRef.current = false;
      setBusy(false);
    }
  };

  // Cancel/discard the active preview on the server first. Local state is only
  // cleared once the server confirms cancellation, so a failed call can never
  // report a preview as cancelled when it is still active.
  const cancelPreview = async () => {
    if (!previewId) {
      clearSession();
      return;
    }
    if (cancelling) return;
    setCancelling(true);
    setError('');
    try {
      const res = await studentImportApi.cancel(previewId);
      if (res.data && res.data.status === 'cancelled') {
        clearSession();
        showToast('Import cancelled. The staged file was removed.', 'success');
      } else {
        setError('The preview could not be confirmed as cancelled. Reload and try again.');
      }
    } catch (err: any) {
      const code = err?.response?.data?.code;
      if (code === 'CONFIRM_IN_PROGRESS') {
        setError('This import is being confirmed right now and cannot be cancelled. Wait for it to finish.');
      } else if (err?.response?.status === 404) {
        // Already gone: safe to clear the local reference.
        clearSession();
      } else if (code === 'ALREADY_CONFIRMED') {
        setError('This import has already been confirmed and cannot be cancelled.');
      } else {
        setError(`Could not cancel the import: ${apiErrorMessage(err)}`);
      }
    } finally {
      setCancelling(false);
    }
  };

  const canContinueFromValidation = !!impact && impact.blocked_count === 0;
  const sectionsForClass = useMemo(
    () => sections.filter((s) => String(s.class_id) === String(editValues.class_id)),
    [sections, editValues.class_id]
  );

  if (loading) {
    return <div className="p-6 text-slate-500">Loading import…</div>;
  }

  return (
    <div className="space-y-6 max-w-6xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-800">Import Students</h1>
          <p className="text-sm text-slate-500 mt-1">
            Upload, validate and confirm student records. Nothing is written until you confirm the final summary.
          </p>
        </div>
        {previewId && !confirmed && step !== 7 && (
          <button
            className="btn-ghost"
            onClick={cancelPreview}
            disabled={busy || cancelling}
            aria-label="Cancel import and discard this preview"
            data-testid="cancel-import"
          >
            {cancelling ? 'Cancelling…' : 'Cancel import'}
          </button>
        )}
      </div>

      <ol className="flex flex-wrap gap-2 text-xs" aria-label="Import steps">
        {STEPS.map((s) => (
          <li
            key={s.id}
            aria-current={step === s.id ? 'step' : undefined}
            className={`rounded-md px-2.5 py-1 border ${step === s.id ? 'bg-brand-50 border-brand-300 text-brand-800 font-medium' : step > s.id ? 'bg-success-50 border-success-500/30 text-success-700' : 'bg-white border-slate-200 text-slate-500'}`}
          >
            {s.id}. {s.label}
          </li>
        ))}
      </ol>

      <div role="alert" aria-live="polite">
        {error && <div className="text-sm text-danger-700 bg-danger-50 border border-danger-500/30 rounded-lg px-3 py-2">{error}</div>}
      </div>

      {step === 1 && (
        <section className="card p-2 space-y-3">
          <h2 className="font-semibold text-slate-800">1. Upload student data</h2>
          <p className="text-sm text-slate-600">
            Supported formats: CSV, XLSX, or text-based PDF. Maximum 10 MB and 5,000 rows. The file is stored privately and cleaned up automatically.
          </p>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.xlsx,.xls,.pdf"
            className="input"
            aria-label="Student data file"
            onChange={(e) => chooseFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)}
          />
          {file && (
            <div className="text-sm text-slate-600 flex flex-wrap gap-x-4">
              <span className="font-medium">{file.name}</span>
              <span>{formatBytes(file.size)}</span>
            </div>
          )}
          <div className="flex justify-end">
            <button className="btn-primary" onClick={startImport} disabled={busy || !file}>
              {busy ? 'Uploading…' : 'Upload and extract'}
            </button>
          </div>
        </section>
      )}

      {step === 2 && source && (
        <section className="card p-2 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold text-slate-800">2. Extracted data</h2>
              <p className="text-sm text-slate-500">
                {source.source.file_name || 'Uploaded file'} · {formatBytes(source.source.size_bytes)} · {source.source.format.toUpperCase()}
              </p>
            </div>
            <div className="flex gap-4 text-sm">
              <div><div className="text-slate-400">Rows</div><div className="text-lg font-semibold">{source.source.total_rows}</div></div>
              <div><div className="text-slate-400">Columns</div><div className="text-lg font-semibold">{source.columns.length}</div></div>
            </div>
          </div>

          {source.warnings.length > 0 && (
            <div className="bg-warning-50 border border-warning-500/30 text-warning-700 rounded-lg px-3 py-2 text-sm space-y-1">
              <div className="font-medium">Extraction warnings</div>
              {source.warnings.map((w, i) => (
                <div key={`${w.code}-${i}`}>{w.message}{w.pages && w.pages.length ? ` (pages ${w.pages.join(', ')})` : ''}</div>
              ))}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 text-slate-500 text-left border-b border-slate-200">
                  {source.columns.map((c) => <th key={c.ordinal} className="px-3 py-2 font-medium">{c.source_header || `Column ${c.ordinal + 1}`}</th>)}
                </tr>
              </thead>
              <tbody>
                {(source.sample_rows && source.sample_rows.length > 0 ? source.sample_rows.slice(0, 5) : []).map((row) => (
                  <tr key={row.row_number} className="border-b border-slate-100">
                    {source.columns.map((c) => <td key={c.ordinal} className="px-3 py-2 text-slate-700">{row.values[c.ordinal] ?? ''}</td>)}
                  </tr>
                ))}
                {(source.sample_rows || []).length === 0 && (
                  <tr><td colSpan={Math.max(1, source.columns.length)} className="px-3 py-6 text-center text-slate-400">No sample rows available.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {source.source.text_preview && (
            <details className="text-sm">
              <summary className="cursor-pointer text-slate-600">Source text preview (first 4,000 characters)</summary>
              <pre className="mt-2 max-h-48 overflow-auto bg-slate-50 rounded-lg p-3 text-xs whitespace-pre-wrap">{source.source.text_preview}</pre>
            </details>
          )}

          <div className="flex justify-end">
            <button className="btn-primary" onClick={() => setStep(3)}>Continue to column mapping</button>
          </div>
        </section>
      )}

      {step === 3 && source && (
        <section className="card p-2 space-y-3">
          <h2 className="font-semibold text-slate-800">3. Column mapping</h2>
          <p className="text-sm text-slate-600">
            Choose which student field each column supplies. Required fields are marked; unmapped columns are kept in the source file but not imported.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 text-slate-500 text-left border-b border-slate-200">
                  <th className="px-3 py-2 font-medium">Source column</th>
                  <th className="px-3 py-2 font-medium">Sample</th>
                  <th className="px-3 py-2 font-medium">Maps to</th>
                </tr>
              </thead>
              <tbody>
                {mapping.map((column, index) => (
                  <tr key={column.ordinal} className="border-b border-slate-100">
                    <td className="px-3 py-2 text-slate-700">
                      {column.source_header || `Column ${column.ordinal + 1}`}
                      {column.duplicate_header && <span className="ml-1 text-xs text-warning-700">(duplicate header)</span>}
                    </td>
                    <td className="px-3 py-2 text-slate-500">{column.sample_values?.[0] || '—'}</td>
                    <td className="px-3 py-2">
                      <select
                        className="input"
                        aria-label={`Destination for ${column.source_header || `column ${column.ordinal + 1}`}`}
                        value={column.destination_field || ''}
                        onChange={(e) => {
                          const next = [...mapping];
                          next[index] = { ...next[index], destination_field: e.target.value || null };
                          setMapping(next);
                        }}
                      >
                        <option value="">— Do not import —</option>
                        {source.fields.map((f) => (
                          <option key={f.field} value={f.field}>{f.field.replace('_', ' ')}{f.required ? ' (required)' : ''}</option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {source.missing_required.length > 0 && (
            <p className="text-sm text-warning-700 bg-warning-50 border border-warning-500/30 rounded-lg px-3 py-2">
              Required fields not mapped yet: {source.missing_required.join(', ')}.
            </p>
          )}
          <div className="flex justify-between">
            <button
              className="btn-ghost"
              onClick={cancelPreview}
              disabled={busy || cancelling}
              aria-label="Cancel this preview and choose another file"
            >
              {cancelling ? 'Cancelling…' : 'Replace file'}
            </button>
            <button className="btn-primary" onClick={saveMappingAndValidate} disabled={busy}>
              {busy ? 'Saving…' : 'Save mapping and validate rows'}
            </button>
          </div>
        </section>
      )}

      {step === 4 && source && (
        <section className="card p-2 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold text-slate-800">4. Validation</h2>
              <p className="text-sm text-slate-500">Errors must be corrected or the row excluded. Warnings are shown for review.</p>
            </div>
            <button className="btn-secondary" onClick={revalidate} disabled={busy}>Revalidate all rows</button>
          </div>

          {summary && (
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              {[
                { label: 'Total', value: summary.total_rows, tone: 'text-slate-800' },
                { label: 'Valid', value: summary.valid_rows, tone: 'text-success-700' },
                { label: 'Warnings', value: summary.warning_rows, tone: 'text-warning-700' },
                { label: 'Invalid', value: summary.invalid_rows, tone: 'text-danger-700' },
                { label: 'Excluded', value: summary.excluded_rows, tone: 'text-slate-500' },
              ].map((card) => (
                <div key={card.label} className="rounded-lg border border-slate-200 px-3 py-2">
                  <div className="text-xs text-slate-400">{card.label}</div>
                  <div className={`text-xl font-semibold ${card.tone}`}>{card.value}</div>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-2 text-sm">
            {([['', 'All rows'], ['invalid', 'Invalid'], ['warning', 'Warnings'], ['excluded', 'Excluded']] as const).map(([value, label]) => (
              <button
                key={label}
                className={`rounded-md px-2.5 py-1 border transition-colors duration-150 ease-out ${rowFilter === value ? 'bg-brand-700 text-white border-brand-700' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                onClick={() => applyFilter(value)}
                disabled={busy}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 text-slate-500 text-left border-b border-slate-200">
                  <th className="px-3 py-2 font-medium">Row</th>
                  <th className="px-3 py-2 font-medium">Admission</th>
                  <th className="px-3 py-2 font-medium">Name</th>
                  <th className="px-3 py-2 font-medium">Class / section</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Issues</th>
                  <th className="px-3 py-2 font-medium"></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.row_number} className={`border-b border-slate-100 align-top ${row.excluded ? 'opacity-60' : ''}`}>
                    <td className="px-3 py-2 text-slate-500">{row.row_number}</td>
                    <td className="px-3 py-2 font-mono text-slate-700">{String(row.values?.admission_number || '—')}</td>
                    <td className="px-3 py-2 text-slate-700">
                      {[row.values?.surname, row.values?.first_name, row.values?.other_name].filter(Boolean).join(' ') || '—'}
                      {row.matched_student_id && <div className="text-xs text-slate-400">Matches student #{row.matched_student_id}</div>}
                    </td>
                    <td className="px-3 py-2 text-slate-600">
                      {String(row.values?.class || '—')}{row.values?.section ? ` / ${row.values.section}` : ''}
                    </td>
                    <td className="px-3 py-2">
                      {row.excluded ? (
                        <span className="badge-neutral">Excluded</span>
                      ) : row.status === 'invalid' ? (
                        <span className="text-xs rounded-md px-2 py-0.5 bg-danger-50 text-danger-700">Invalid</span>
                      ) : (
                        <span className="text-xs rounded-md px-2 py-0.5 bg-success-50 text-success-700">Valid</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs space-y-1 max-w-md">
                      {row.errors.map((e, i) => <div key={`e${i}`} className="text-danger-700">{e.message}</div>)}
                      {row.warnings.map((w, i) => <div key={`w${i}`} className="text-warning-700">{w.message}</div>)}
                      {row.errors.length === 0 && row.warnings.length === 0 && <span className="text-slate-400">—</span>}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <button className="btn-ghost btn-sm text-xs" onClick={() => beginEdit(row)} disabled={busy || row.excluded}>Edit</button>
                      <button className="btn-ghost btn-sm text-xs" onClick={() => toggleRow(row)} disabled={busy}>
                        {row.excluded ? 'Restore' : 'Exclude'}
                      </button>
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr><td colSpan={7} className="px-3 py-8 text-center text-slate-400">No rows match this filter.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {editing && (
            <div className="border border-slate-200 rounded-lg p-4 space-y-3 bg-slate-50">
              <div className="flex items-center justify-between">
                <h3 className="font-medium text-slate-800">Correct row {editing.row_number}</h3>
                <button className="text-xs text-slate-500" onClick={() => setEditing(null)}>Close</button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {(['admission_number', 'surname', 'first_name', 'other_name'] as const).map((field) => (
                  <div key={field}>
                    <label className="label" htmlFor={`edit-${field}`}>{field.replace('_', ' ')}</label>
                    <input
                      id={`edit-${field}`}
                      className="input"
                      value={editValues[field] || ''}
                      onChange={(e) => setEditValues({ ...editValues, [field]: e.target.value })}
                    />
                  </div>
                ))}
                <div>
                  <label className="label" htmlFor="edit-class">Class</label>
                  <select
                    id="edit-class"
                    className="input"
                    value={editValues.class_id}
                    onChange={(e) => setEditValues({ ...editValues, class_id: e.target.value, section_id: '' })}
                  >
                    <option value="">— None —</option>
                    {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                {sections.length > 0 && (
                  <div>
                    <label className="label" htmlFor="edit-section">Section</label>
                    <select
                      id="edit-section"
                      className="input"
                      value={editValues.section_id}
                      onChange={(e) => setEditValues({ ...editValues, section_id: e.target.value })}
                    >
                      <option value="">— None —</option>
                      {sectionsForClass.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </div>
                )}
              </div>
              <div className="text-xs text-slate-500">
                Original source values are preserved for review: {editing.source_values.join(' | ') || '—'}
              </div>
              <div className="flex justify-end gap-2">
                <button className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
                <button className="btn-primary" onClick={saveRow} disabled={busy}>{busy ? 'Saving…' : 'Save correction'}</button>
              </div>
            </div>
          )}

          <div className="flex justify-between">
            <button className="btn-ghost" onClick={() => setStep(3)} disabled={busy}>Back to mapping</button>
            <button className="btn-primary" onClick={() => setStep(5)} disabled={busy || !canContinueFromValidation}>
              Continue to import mode
            </button>
          </div>
        </section>
      )}

      {step === 5 && (
        <section className="card p-2 space-y-3">
          <h2 className="font-semibold text-slate-800">5. Import configuration</h2>
          <div className="space-y-2">
            {MODE_INFO.map((option) => (
              <label key={option.id} className={`flex gap-3 items-start border rounded-lg px-4 py-3 cursor-pointer ${mode === option.id ? 'border-brand-300 bg-brand-50' : 'border-slate-200'}`}>
                <input
                  type="radio"
                  name="import-mode"
                  value={option.id}
                  checked={mode === option.id}
                  onChange={() => chooseMode(option.id)}
                  className="mt-1"
                />
                <span>
                  <span className="block font-medium text-slate-800">{option.label}</span>
                  <span className="block text-sm text-slate-600">{option.description}</span>
                </span>
              </label>
            ))}
          </div>

          <div className="rounded-lg border border-slate-200 p-4 text-sm space-y-2">
            <div className="font-medium text-slate-800">Impact summary</div>
            {impact ? (
              <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
                <div>New records: <strong>{impact.insert_count}</strong></div>
                <div>Updated: <strong>{impact.update_count}</strong></div>
                <div>Conflicts: <strong className={impact.conflict_count ? 'text-danger-700' : ''}>{impact.conflict_count}</strong></div>
                <div>Skipped: <strong>{impact.skipped_count}</strong></div>
                <div>Excluded: <strong>{impact.excluded_count}</strong></div>
              </div>
            ) : <div className="text-slate-400">Loading impact…</div>}
            <p className="text-xs text-slate-500">
              Existing students keep their ID, password, account state, login session, creation date and all exam history. This import can insert new students and update profile fields only — it never deletes students or resets passwords.
            </p>
          </div>

          <div className="flex justify-between">
            <button className="btn-ghost" onClick={() => setStep(4)} disabled={busy}>Back to validation</button>
            <button className="btn-primary" onClick={goToConfirm} disabled={busy || !impact}>Review and confirm</button>
          </div>
        </section>
      )}

      {step === 6 && impact && (
        <section className="card p-2 space-y-3">
          <h2 className="font-semibold text-slate-800">6. Final confirmation</h2>
          <div className="rounded-lg border border-warning-500/30 bg-warning-50 px-3 py-2.5 text-sm text-warning-700">
            This will write {impact.insert_count} new student(s) and update {impact.update_count} existing student(s) using <strong>{MODE_INFO.find((m) => m.id === mode)?.label}</strong>.
            {impact.skipped_count > 0 && ` ${impact.skipped_count} row(s) will be skipped.`}
            {impact.excluded_count > 0 && ` ${impact.excluded_count} row(s) are excluded.`}
          </div>
          <div className="text-sm text-slate-600 space-y-1">
            <div>Preview: #{previewId} · {source?.source.file_name}</div>
            <div>Mode: {MODE_INFO.find((m) => m.id === mode)?.label}</div>
            <div>Confirmation expires with the preview at {preview ? new Date(preview.expires_at).toLocaleString() : '—'}.</div>
          </div>
          <label className="flex items-start gap-3 text-sm text-slate-700">
            <input type="checkbox" className="mt-1" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            <span>I have reviewed the rows and understand that existing student profiles will be updated where matched. New students receive temporary passwords shown after completion.</span>
          </label>
          <div className="flex justify-between">
            <button className="btn-ghost" onClick={() => setStep(5)} disabled={busy}>Back</button>
            <button className="btn-primary" onClick={confirmImport} disabled={busy || !understood}>
              {busy ? 'Importing…' : 'Confirm import'}
            </button>
          </div>
        </section>
      )}

      {step === 7 && result && (
        <section className="card p-2 space-y-3">
          <h2 className="font-semibold text-slate-800">7. Import complete</h2>
          {result.replayed && (
            <p className="text-sm text-brand-800 bg-brand-50 border border-brand-200 rounded-lg px-3 py-2">
              This confirmation was already processed; the original result is shown. No duplicate students were created.
              Temporary passwords were displayed once and are not shown again.
            </p>
          )}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-sm">
            {[
              ['Inserted', result.inserted],
              ['Updated', result.updated],
              ['Skipped', result.skipped],
              ['Excluded', result.excluded],
              ['Failed', result.failed],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-lg border border-slate-200 px-3 py-2">
                <div className="text-xs text-slate-400">{label}</div>
                <div className="text-xl font-semibold text-slate-800">{value as number}</div>
              </div>
            ))}
          </div>
          <div className="text-xs text-slate-500">
            Import ID: <span className="font-mono">{result.import_id}</span>
            {result.completed_at && <> · Completed {new Date(result.completed_at).toLocaleString()}</>}
          </div>

          {(!result.temporary_passwords || result.temporary_passwords.length === 0) && (
            <p className="text-sm text-warning-700 bg-warning-50 border border-warning-500/30 rounded-lg px-3 py-2">
              Temporary passwords are shown only once and cannot be retrieved again. If one was missed, reset that
              student&apos;s password from the student record.
            </p>
          )}

          {result.temporary_passwords && result.temporary_passwords.length > 0 && (
            <div className="rounded-lg border border-success-500/30 bg-success-50 px-3 py-2 text-sm">
              <div className="font-medium text-success-700">Temporary passwords — save them now, they are shown once</div>
              <div className="mt-2 max-h-48 overflow-auto font-mono text-xs text-slate-800">
                {result.temporary_passwords.map((t) => (
                  <div key={t.admission_number}>{t.admission_number}: {t.password}</div>
                ))}
              </div>
            </div>
          )}

          {result.review?.inserted_admission_numbers && result.review.inserted_admission_numbers.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-slate-600">Review inserted admission numbers</summary>
              <div className="mt-2 text-xs text-slate-600 break-words">{result.review.inserted_admission_numbers.join(', ')}</div>
            </details>
          )}

          <div className="flex flex-wrap gap-2 justify-end">
            <button className="btn-secondary" onClick={() => navigate('/admin/students')}>View students</button>
            <button className="btn-primary" onClick={clearSession}>Start another import</button>
          </div>
        </section>
      )}

      {step === 7 && !result && confirmed && (
        <section className="card p-2">
          <p className="text-sm text-slate-600">This import has been confirmed. Loading the result…</p>
        </section>
      )}
    </div>
  );
}
