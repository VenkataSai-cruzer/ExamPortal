import { useEffect, useState } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { useToast } from '../../context/ToastContext';

type Exam = { id: number; title: string; flow_state: string };
type Ready = { ready: boolean; checks: any[]; counts: any; exam: any; pre_exam_preview?: any; seating_mode_label?: string };
type SupaPkg = { package_id: string; title?: string; class_code?: string; subject_code?: string; seating_mode?: string; status?: string };

export default function Sync() {
  const { showToast } = useToast();
  const [exams, setExams] = useState<Exam[]>([]);
  const [examId, setExamId] = useState('');
  const [ready, setReady] = useState<Ready | null>(null);
  const [busy, setBusy] = useState(false);
  const [supa, setSupa] = useState<any>(null);
  const [supaPkgs, setSupaPkgs] = useState<SupaPkg[]>([]);
  const [supaPkgId, setSupaPkgId] = useState('');
  const [seatingMode, setSeatingMode] = useState<'normal' | 'toast'>('normal');

  const loadExams = async () => {
    const r = await api.get('/exams').catch(() => null);
    if (r) setExams(r.data.exams || r.data || []);
    return r?.data.exams || r?.data || [];
  };
  const loadReadiness = async (id: string | number) => {
    if (!id) return;
    const r = await api.get(`/sync/readiness/${id}`);
    setReady(r.data); setExamId(String(id));
  };
  const loadSupabase = async () => {
    try {
      const st = await api.get('/sync/supabase/status');
      setSupa(st.data);
      if (st.data.configured) {
        const r = await api.get('/sync/supabase/packages');
        setSupaPkgs(r.data.packages || []);
        if (r.data.packages?.[0]) setSupaPkgId(r.data.packages[0].package_id);
      }
    } catch { /* setup hint shown when not configured */ }
  };

  useEffect(() => {
    loadExams().then((list) => { if (list[0]) loadReadiness(list[0].id).catch(() => {}); });
    loadSupabase();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { showToast(apiErrorMessage(e), 'error'); } finally { setBusy(false); }
  };

  const pull = () => run(async () => {
    const r = await api.post('/sync/supabase/pull', supaPkgId ? { package_id: supaPkgId } : {});
    showToast('Exam received and seating done. Check preview below.');
    setReady(r.data.readiness); setExamId(String(r.data.exam_id)); await loadExams();
  });
  const importFile = (file: File) => run(async () => {
    const pkg = JSON.parse(await file.text());
    const r = await api.post('/sync/import', { package: pkg });
    showToast('Exam imported and seating done. Check preview below.');
    setReady(r.data.readiness); setExamId(String(r.data.exam_id)); await loadExams();
  });
  const act = (path: string, msg: string) => run(async () => {
    const id = ready?.exam?.id || examId;
    const r = await api.post(`/exams/${id}/${path}`);
    showToast(r.data.message || msg);
    await loadReadiness(id); await loadExams();
  });
  const pushResults = () => run(async () => {
    const id = ready?.exam?.id || examId;
    if (supa?.configured) {
      const r = await api.post(`/sync/supabase/push-results/${id}`, {});
      showToast(r.data.message || 'Results sent to Faculty Portal.');
    } else {
      const r = await api.get(`/sync/exam/${id}/results-package`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(r.data, null, 2)], { type: 'application/json' }));
      a.download = `proctify-results-${id}.sync.json`; a.click();
      showToast('Results file downloaded. Send it to faculty.');
    }
  });
  const exportPackage = () => run(async () => {
    const r = await api.get(`/sync/exam/${examId}/package`, { params: { seating_mode: seatingMode } });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(r.data, null, 2)], { type: 'application/json' }));
    a.download = `proctify-exam-${examId}.sync.json`; a.click();
  });

  const state = ready?.exam?.flow_state || 'draft';
  const preview = ready?.pre_exam_preview;
  const blockers = preview?.blockers || [];
  const step = state === 'ended' ? 5 : state === 'live' ? 4 : state === 'kiosk_lobby' ? 3 : ready?.ready ? 2 : 1;

  return (
    <div className="page">
      <div className="page-header"><div>
        <h1>Exam from Faculty Portal</h1>
        <p className="page-subtitle">Receive exam → check → start kiosk → start exam → end → send results. Students write only in this lab.</p>
      </div></div>

      <div className="card">
        <p><strong>{['1 Receive exam', '2 Check preview', '3 Start kiosk', '4 Start exam', '5 End & send results']
          .map((s, i) => i + 1 === step ? `[${s}]` : s).join('  →  ')}</strong></p>
      </div>

      <div className="card">
        <h2>1. Receive exam</h2>
        {supa?.configured ? (
          <>
            {supaPkgs.length > 0 ? (
              <label>Published exam
                <select value={supaPkgId} onChange={(e) => setSupaPkgId(e.target.value)}>
                  {supaPkgs.map((pk) => <option key={pk.package_id} value={pk.package_id}>
                    {pk.title || 'Exam'} · {pk.class_code || ''} · {pk.subject_code || ''}
                  </option>)}
                </select>
              </label>
            ) : <p>No published exam yet. Faculty publish in Faculty Portal, then Refresh.</p>}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
              <button className="btn-primary" disabled={busy || !supaPkgs.length} onClick={pull}>Receive exam &amp; do seating</button>
              <button className="btn-secondary" disabled={busy} onClick={loadSupabase}>Refresh</button>
              <label className="btn-secondary" style={{ cursor: 'pointer' }}>Import file instead
                <input type="file" accept=".json,application/json" hidden onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} />
              </label>
            </div>
          </>
        ) : (
          <>
            <p>One-time setup: Faculty Portal → <strong>Labs</strong> → Create pairing code → paste setup block into <code>services/backend/.env</code> → restart.</p>
            <label className="btn-primary" style={{ cursor: 'pointer', display: 'inline-block' }}>Import exam file
              <input type="file" accept=".json,application/json" hidden onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} />
            </label>
          </>
        )}
      </div>

      {preview && (
        <div className="card">
          <h2>2. Check preview</h2>
          <p style={{ fontSize: 18 }}><strong>{ready.exam.title}</strong> · {ready.exam.class_name} · {ready.exam.subject_name}</p>
          <p>{preview.expected_students} student(s) · {preview.seated} seated ({ready.seating_mode_label}) · {preview.questions} question(s) · {ready.counts.online} system(s) online</p>
          {ready.ready
            ? <p><strong>✓ READY{preview.warnings?.length ? ' (warning: extra students in lab class, not seated)' : ''}</strong></p>
            : <p role="alert"><strong>Not ready:</strong> {blockers.map((b: any) => `${b.label} — ${b.detail}`).join(' · ')}</p>}
          <button className="btn-secondary" disabled={busy} onClick={() => run(async () => loadReadiness(ready.exam.id))}>Refresh</button>
        </div>
      )}

      <div className="card">
        <h2>3. Conduct exam</h2>
        {state === 'seating_published' && (
          <button className="btn-primary" disabled={busy || !ready?.ready} onClick={() => act('start-kiosk', 'Kiosks opened.')}>
            Start Kiosk — students sit &amp; verify
          </button>)}
        {state === 'kiosk_lobby' && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn-primary" disabled={busy} onClick={() => act('start-exam', 'Exam started.')}>Start Exam</button>
            <button className="btn-secondary" disabled={busy} onClick={() => act('stop-kiosk', 'Kiosks stopped.')}>Stop Kiosk</button>
          </div>)}
        {state === 'live' && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn-primary" disabled={busy} onClick={() => act('end-exam', 'Exam ended.')}>End Exam</button>
            <a className="btn-secondary" href="#/admin/live">Live Monitor — pause, warn, reassign</a>
          </div>)}
        {state === 'ended' && (
          <button className="btn-primary" disabled={busy} onClick={pushResults}>Send results to faculty</button>)}
        {state === 'draft' && <p>Receive an exam above first. Seating is done automatically.</p>}
      </div>

      <details className="card">
        <summary><strong>Advanced</strong> — export, other exams, technical checks</summary>
        <div style={{ marginTop: 12 }}>
          <label>Exam
            <select value={examId} onChange={(e) => loadReadiness(e.target.value).catch(() => {})}>
              {exams.map((e) => <option key={e.id} value={e.id}>{e.title} · {e.flow_state}</option>)}
            </select>
          </label>
          <label style={{ display: 'block', marginTop: 12 }}>Seating when exporting
            <select value={seatingMode} onChange={(e) => setSeatingMode(e.target.value as any)}>
              <option value="normal">Normal — roll-number order</option>
              <option value="toast">Toast — random</option>
            </select>
          </label>
          <button className="btn-secondary" disabled={busy || !examId} onClick={exportPackage} style={{ marginTop: 12 }}>Export exam file</button>
          {ready && <ul style={{ lineHeight: 1.7 }}>
            {ready.checks.map((c: any) => <li key={c.key}>{c.warning ? '⚠' : c.ok ? '✓' : '✗'} <strong>{c.label}</strong> — {c.detail}</li>)}
          </ul>}
        </div>
      </details>
    </div>
  );
}
