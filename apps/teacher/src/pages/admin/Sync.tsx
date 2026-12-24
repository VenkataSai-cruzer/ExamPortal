import { useEffect, useState } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { useToast } from '../../context/ToastContext';

type Exam = { id: number; title: string; flow_state: string };
type Check = { key: string; label: string; ok: boolean; detail: string };
type Ready = {
  ready: boolean; checks: Check[]; counts: any; exam: any; pre_exam_preview?: any; canonical?: any;
  seating_mode_label?: string; tally?: any;
};
type Pkg = {
  package_id: string; kind: string; direction: string;
  exam_id: number; status: string; created_at: string;
};
type SupaStatus = { configured: boolean; mode: string | null; lab_name?: string | null; setup?: string };
type SupaPkg = { package_id: string; title?: string; class_code?: string; subject_code?: string; seating_mode?: string; status?: string; published_at?: string; created_at?: string; summary?: any };
type ImportResult = {
  exam_id: number; seated: number; expected_students: number;
  spare_systems: number; seating: any; tally: any; readiness: Ready;
};

export default function Sync() {
  const { showToast } = useToast();
  const toast = {
    success: (m: string) => showToast(m),
    error: (m: string) => showToast(m, 'error'),
  };
  const [exams, setExams] = useState<Exam[]>([]);
  const [examId, setExamId] = useState('');
  const [ready, setReady] = useState<Ready | null>(null);
  const [packages, setPackages] = useState<Pkg[]>([]);
  const [busy, setBusy] = useState(false);
  const [seatingMode, setSeatingMode] = useState<'normal' | 'toast'>('normal');
  const [exactAssignments, setExactAssignments] = useState(false);
  const [lastImport, setLastImport] = useState<ImportResult | null>(null);
  const [appsScript, setAppsScript] = useState<any>(null);
  const [supa, setSupa] = useState<SupaStatus | null>(null);
  const [supaPkgs, setSupaPkgs] = useState<SupaPkg[]>([]);
  const [supaPkgId, setSupaPkgId] = useState('');
  const [supaError, setSupaError] = useState('');

  const loadStatus = () => api.get('/sync/status')
    .then((r) => setPackages(r.data.packages || [])).catch(() => {});

  useEffect(() => {
    api.get('/exams').then((r) => {
      const list = r.data.exams || r.data || [];
      setExams(list);
      if (list[0]) setExamId(String(list[0].id));
    }).catch((e) => toast.error(apiErrorMessage(e)));
    loadStatus();
    api.get('/sync/apps-script/status').then((r) => setAppsScript(r.data)).catch(() => {});
    loadSupabase();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (examId) {
      api.get(`/sync/readiness/${examId}`)
        .then((r) => setReady(r.data))
        .catch((e) => toast.error(apiErrorMessage(e)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId]);

  const download = async (kind: string) => {
    setBusy(true);
    try {
      const params = kind === 'package'
        ? {
          seating_mode: seatingMode,
          include_preferred_assignments: exactAssignments ? '1' : '0',
        }
        : undefined;
      const r = await api.get(`/sync/exam/${examId}/${kind}`, { params });
      const blob = new Blob([JSON.stringify(r.data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = kind === 'package'
        ? `proctify-exam-${examId}.sync.json`
        : `proctify-results-${examId}.sync.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      toast.success(kind === 'package'
        ? `Signed ${seatingMode === 'toast' ? 'Toast' : 'Normal'} package downloaded. Any lab can import it and auto-seat on its own systems.`
        : 'Signed results package downloaded.');
      loadStatus();
    } catch (e) {
      toast.error(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const importFile = async (file: File) => {
    setBusy(true);
    try {
      const pkg = JSON.parse(await file.text());
      const r = await api.post('/sync/import', { package: pkg });
      toast.success(r.data.message);
      setLastImport(r.data);
      setExamId(String(r.data.exam_id));
      setReady(r.data.readiness);
      loadStatus();
      const list = await api.get('/exams').catch(() => null);
      if (list) setExams(list.data.exams || list.data || []);
    } catch (e) {
      toast.error(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmStartKiosk = async () => {
    if (!examId || busy) return;
    setBusy(true);
    try {
      const r = await api.post(`/exams/${examId}/start-kiosk`);
      toast.success(r.data.message || 'Kiosks started. Students are in the lobby.');
      const readyRes = await api.get(`/sync/readiness/${examId}`);
      setReady(readyRes.data);
    } catch (e) { toast.error(apiErrorMessage(e)); } finally { setBusy(false); }
  };
  const loadSupabase = async () => {
    try {
      const st = await api.get('/sync/supabase/status');
      setSupa(st.data); setSupaError('');
      if (st.data.configured) {
        const r = await api.get('/sync/supabase/packages');
        setSupaPkgs(r.data.packages || []);
        if (r.data.packages?.[0]) setSupaPkgId(r.data.packages[0].package_id);
      }
    } catch (e) { setSupaError(apiErrorMessage(e)); }
  };
  const pullSupabase = async () => {
    setBusy(true);
    try {
      const r = await api.post('/sync/supabase/pull', supaPkgId ? { package_id: supaPkgId } : {});
      toast.success(r.data.message);
      setLastImport(r.data); setExamId(String(r.data.exam_id)); setReady(r.data.readiness);
      loadStatus(); loadSupabase();
      const list = await api.get('/exams').catch(() => null);
      if (list) setExams(list.data.exams || list.data || []);
    } catch (e) { toast.error(apiErrorMessage(e)); } finally { setBusy(false); }
  };
  const pushSupabaseResults = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/sync/supabase/push-results/${examId}`, {});
      toast.success(r.data.message); loadStatus();
    } catch (e) { toast.error(apiErrorMessage(e)); } finally { setBusy(false); }
  };
  const pullAppsScript = async () => {
    setBusy(true);
    try {
      const r = await api.post('/sync/apps-script/pull', {});
      toast.success(r.data.message);
      setLastImport(r.data); setExamId(String(r.data.exam_id)); setReady(r.data.readiness);
      loadStatus();
    } catch (e) { toast.error(apiErrorMessage(e)); } finally { setBusy(false); }
  };
  const pushAppsScriptResults = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/sync/apps-script/push-results/${examId}`, {});
      toast.success(r.data.message); loadStatus();
    } catch (e) { toast.error(apiErrorMessage(e)); } finally { setBusy(false); }
  };
  const tally = lastImport?.tally;
  const seating = lastImport?.seating;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Hybrid Sync</h1>
          <p className="page-subtitle">
            Faculty prepare anywhere: exam, questions, class, review, draft.
            The package carries the seating choice — not fixed PCs — so any
            lab can import it, tally the class, auto-seat on its own systems,
            then Start Kiosk → Start Exam. Students write only in lab kiosk,
            offline-safe. No online student mode.
          </p>
        </div>
      </div>

      <div className="card" style={{ borderColor: '#2563eb' }}>
        <h2>Faculty Portal — pull exam package</h2>
        <p className="page-subtitle">
          Faculty prepare anywhere in the Faculty Portal and publish a signed
          package. This lab pulls it over the internet, tallies the class,
          auto-seats on its own systems, then runs the exam offline in the
          kiosk. Results push back after End Exam. No online student mode.
        </p>
        {supaError && <p role="alert">{supaError}</p>}
        {supa && !supa.configured && (
          <div>
            <p><strong>Not configured on this lab server.</strong> Add to <code>services/backend/.env</code>, then restart Proctify:</p>
            <pre style={{ overflowX: 'auto', fontSize: 12 }}>{`CBT_SUPABASE_URL=https://<project-ref>.supabase.co
CBT_LAB_PAIRING_TOKEN=<lab pairing token>
CBT_SUPABASE_ANON_KEY=<anon public key>
CBT_LAB_NAME=Lab 1
CBT_SYNC_PACKAGE_KEY=<64 hex chars — same key faculty enter when publishing>`}</pre>
            <p className="page-subtitle">Pairing token is preferred (one faculty, revocable). Service key fallback: <code>CBT_SUPABASE_SERVICE_KEY</code> + <code>CBT_SUPABASE_FACULTY_ID</code> instead of pairing token + anon key. Never share these keys in chat or screenshots. See docs/FACULTY-PORTAL.md.</p>
          </div>
        )}
        {supa?.configured && (
          <p>Connected{supa.lab_name ? ` as ${supa.lab_name}` : ''} · {supa.mode === 'pairing_token' ? 'lab pairing token' : 'service key'} · {supaPkgs.length} published package(s)</p>
        )}
        {supa?.configured && supaPkgs.length > 0 && (
          <label>
            Published package
            <select value={supaPkgId} onChange={(e) => setSupaPkgId(e.target.value)}>
              {supaPkgs.map((pk) => (
                <option key={pk.package_id} value={pk.package_id}>
                  {pk.title || pk.package_id.slice(0, 8)} · {pk.class_code || ''} · {pk.subject_code || ''} · {pk.seating_mode || 'normal'} · {pk.status || 'published'}
                </option>
              ))}
            </select>
          </label>
        )}
        {supa?.configured && supaPkgs.length === 0 && (
          <p className="page-subtitle">No published packages yet — faculty publish from the Faculty Portal, then Refresh.</p>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <button className="btn-primary" disabled={busy || !supa?.configured || supaPkgs.length === 0} onClick={pullSupabase}>
            Pull package &amp; auto-seat
          </button>
          <button className="btn-secondary" disabled={busy || !examId || !supa?.configured} onClick={pushSupabaseResults}>
            Push results to Faculty Portal
          </button>
          <button className="btn-secondary" disabled={busy} onClick={loadSupabase}>Refresh</button>
        </div>
      </div>

      <div className="card">
        <label>
          Exam
          <select value={examId} onChange={(e) => setExamId(e.target.value)}>
            {exams.map((e) => (
              <option key={e.id} value={e.id}>{e.title} · {e.flow_state}</option>
            ))}
          </select>
        </label>

        <fieldset style={{ marginTop: 16 }}>
          <legend>Seating in package</legend>
          <label style={{ display: 'block', marginTop: 8 }}>
            <input
              type="radio" name="seating-mode" value="normal"
              checked={seatingMode === 'normal'}
              onChange={() => setSeatingMode('normal')}
            />{' '}
            Normal — roll-number order by the importing lab&apos;s physical PC order
          </label>
          <label style={{ display: 'block', marginTop: 8 }}>
            <input
              type="radio" name="seating-mode" value="toast"
              checked={seatingMode === 'toast'}
              onChange={() => setSeatingMode('toast')}
            />{' '}
            Toast — random allocation generated in the importing lab
          </label>
          <label style={{ display: 'block', marginTop: 12 }}>
            <input
              type="checkbox" checked={exactAssignments}
              onChange={(e) => setExactAssignments(e.target.checked)}
            />{' '}
            Keep exact PC assignments from this room (single lab only; leave
            off if another lab may be used)
          </label>
        </fieldset>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 16 }}>
          <button
            className="btn-primary" disabled={!examId || busy}
            onClick={() => download('package')}
          >
            Export exam package
          </button>
          <button
            className="btn-secondary" disabled={!examId || busy}
            onClick={() => download('results-package')}
          >
            Export results package
          </button>
          <label className="btn-secondary" style={{ cursor: 'pointer' }}>
            Import exam package
            <input
              type="file" accept=".json,application/json" hidden
              onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])}
            />
          </label>
        </div>
        <p className="page-subtitle">
          First lab setup stays local: class students and every system&apos;s
          number/row/seat. On import, Proctify tallies the package class
          against this lab, reports missing/extra students, and locks
          seating automatically. Answer key/model answers are encrypted in
          the package and decrypted only on the lab server.
        </p>
      </div>

      <details className="card">
        <summary><strong>Advanced (optional): Google Apps Script — faculty Drive</strong></summary>
        <p className="page-subtitle">
          Faculty prepare in their own Sheet/Drive and publish from the
          Proctify menu. This lab pulls the signed package, tallies the
          class, auto-seats on its own systems, runs the exam offline,
          then pushes results back to the faculty Sheet. No online
          student mode.
        </p>
        <p>{appsScript?.configured
          ? 'Configured on this lab server.'
          : 'Not configured: set CBT_APPS_SCRIPT_URL and CBT_APPS_SCRIPT_PAIRING_KEY in services/backend/.env and restart. See docs/APPS-SCRIPT-DRIVE-HYBRID.md.'}</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn-primary" disabled={busy || !appsScript?.configured} onClick={pullAppsScript}>
            Pull latest package from faculty Drive
          </button>
          <button className="btn-secondary" disabled={busy || !examId || !appsScript?.configured} onClick={pushAppsScriptResults}>
            Push results to faculty Sheet
          </button>
        </div>
      </details>

      {lastImport && tally && seating && (
        <div className="card">
          <h2>Import tally &amp; auto-seating</h2>
          <p>
            {seating.mode_label}: {lastImport.seated}/{lastImport.expected_students} seated
            in this lab · {lastImport.spare_systems} spare system(s)
            {seating.unseated_students?.length
              ? ` · unseated: ${seating.unseated_students.map((s: any) => s.admission_number).join(', ')}`
              : ''}
          </p>
          <p>
            Class {tally.class_name || ''}: {tally.matched} already in this lab ·{' '}
            {tally.added_from_package} added from package ·{' '}
            {tally.extra_in_lab?.length || 0} extra in lab
            {tally.extra_in_lab?.length
              ? ` (${tally.extra_in_lab.map((s: any) => s.admission_number).join(', ')}) — review before Start Kiosk`
              : ''}
          </p>
          {seating.assignments?.length > 0 && (
            <table className="table">
              <thead>
                <tr><th>Roll number</th><th>Assigned system</th><th>Row / Seat</th></tr>
              </thead>
              <tbody>
                {seating.assignments.map((a: any) => (
                  <tr key={a.admission_number}>
                    <td>{a.admission_number}</td>
                    <td>{a.system_number || a.hostname || '-'}</td>
                    <td>{a.lab_row ? `Row ${a.lab_row}, Seat ${a.lab_seat ?? '-'}` : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="page-subtitle">
            Next in Exams/Live Monitor: Start Kiosk → Start Exam → Pause/Resume
            → End Exam, or Stop Kiosk before start. Reassign a stuck system to
            a spare from Live Monitor. Results and certificates follow End Exam.
          </p>
        </div>
      )}

      {ready?.pre_exam_preview && (
        <div className="card">
          <h2>Pre-exam preview — confirm before Start Kiosk</h2>
          <p>{ready.pre_exam_preview.summary}</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
            <div className="card"><strong>Class / Subject</strong><p>{ready.pre_exam_preview.class?.name || ready.exam?.class_name || '-'} · {ready.pre_exam_preview.class?.canonical_code || ready.canonical?.class?.canonical_code || ''}<br/>{ready.pre_exam_preview.subject?.name || ready.exam?.subject_name || '-'} · {ready.pre_exam_preview.subject?.canonical_code || ready.canonical?.subject?.canonical_code || ''}</p></div>
            <div className="card"><strong>Students / Questions</strong><p>{ready.pre_exam_preview.expected_students ?? ready.counts?.expected_students} students · {ready.pre_exam_preview.questions ?? ready.counts?.questions} questions</p></div>
            <div className="card"><strong>Seating / Systems</strong><p>{ready.seating_mode_label} · {ready.counts?.seated}/{ready.counts?.expected_students} seated · {ready.counts?.online} online · {ready.counts?.spare} spare</p></div>
            <div className="card"><strong>Cameras / Readiness</strong><p>{ready.counts?.cameras} camera(s) · {ready.ready ? 'READY' : 'NOT READY'}</p></div>
          </div>
          {ready.pre_exam_preview.blockers?.length > 0 && <p role="alert">Blockers: {ready.pre_exam_preview.blockers.map((b:any)=>b.label||b).join(' · ')}</p>}
          <button className="btn-primary" disabled={busy || !ready.ready || ready.exam?.flow_state !== 'seating_published'} onClick={confirmStartKiosk}>
            Confirm preview &amp; Start Kiosk
          </button>
          {ready.exam?.flow_state !== 'seating_published' && <p className="page-subtitle">Start Kiosk is available after seating is published; current state: {ready.exam?.flow_state}.</p>}
        </div>
      )}

      {ready && (
        <div className="card">
          <h2>Lab readiness: {ready.ready ? 'READY' : 'NOT READY'}</h2>
          <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
            {ready.checks.map((c) => (
              <li key={c.key}><strong>{c.ok ? '✓' : '✗'} {c.label}</strong> — {c.detail}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="card">
        <h2>Sync status</h2>
        {packages.length ? (
          <table className="table">
            <thead>
              <tr>
                <th>Package</th><th>Kind</th><th>Direction</th>
                <th>Exam</th><th>Status</th><th>Time</th>
              </tr>
            </thead>
            <tbody>
              {packages.map((p) => (
                <tr key={p.package_id}>
                  <td>{p.package_id.slice(0, 8)}</td><td>{p.kind}</td>
                  <td>{p.direction}</td><td>{p.exam_id || '-'}</td>
                  <td>{p.status}</td><td>{p.created_at}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p>No sync packages yet.</p>}
      </div>
    </div>
  );
}
