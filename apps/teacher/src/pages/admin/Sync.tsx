import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { apiErrorMessage } from '../../api/client';
import { useToast } from '../../context/ToastContext';
import ConfirmDialog from '../../components/ConfirmDialog';

type Exam = { id: number; title: string; flow_state: string; is_paused?: boolean | number; pause_reason?: string | null };
type Check = { key: string; label: string; detail?: string; ok?: boolean; warning?: boolean; status?: string };
type Ready = {
  ready: boolean;
  checks: Check[];
  counts: any;
  exam: any;
  blockers?: Check[];
  warnings?: Check[];
  pre_exam_preview?: any;
  seating_mode_label?: string;
};
type SupaPkg = { package_id: string; title?: string; class_code?: string; subject_code?: string };

// Plain words for exam steps — never show the raw stored value.
const FLOW_LABEL: Record<string, string> = {
  draft: 'Not started yet',
  seating_published: 'Seating ready',
  kiosk_lobby: 'Students in lobby',
  live: 'Exam running',
  ended: 'Exam ended',
};
const flowLabel = (state?: string) => FLOW_LABEL[state || ''] || 'Not started yet';

// Last line of defence for anything shown to faculty: strip setup
// variable names, file paths and anything that looks like a secret
// token, so a pairing code can never appear in a message by accident.
function safeMessage(raw: unknown, fallback = 'Something went wrong. Please try again.') {
  let s = String(raw || fallback);
  if (/JSON|Unexpected token|not valid/i.test(s)) {
    return 'That file could not be read. Choose the exam file sent by faculty and try again.';
  }
  s = s
    // Mask secret-looking values, but keep setup variable names and
    // the exact .env path: faculty need those to fix a key mismatch.
    .replace(/[A-Za-z0-9][A-Za-z0-9_-]{23,}/g, (m) => (/^CBT_[A-Z_]+$/.test(m) ? m : '••••••••'))
    .replace(/Supabase/gi, 'Faculty Portal');
  return s;
}
const plainDetail = (s?: string) => safeMessage(s || '', '');

export default function Sync() {
  const { showToast } = useToast();
  const [exams, setExams] = useState<Exam[]>([]);
  const [examId, setExamId] = useState('');
  const [ready, setReady] = useState<Ready | null>(null);
  const [busy, setBusy] = useState(false);
  // Pairing: keep ONLY whether this lab is paired. The pairing code
  // itself stays on the teacher PC, is never sent to this page, and
  // is never shown, revealed or copied here — only a masked mark.
  const [pairing, setPairing] = useState<'checking' | 'paired' | 'unpaired' | 'error'>('checking');
  const [supaPkgs, setSupaPkgs] = useState<SupaPkg[]>([]);
  const [pairCode, setPairCode] = useState('');
  const [supaPkgId, setSupaPkgId] = useState('');
  const [seatingMode, setSeatingMode] = useState<'normal' | 'toast'>('normal');
  // Monotonic request id: a slow readiness reply for a previously
  // selected exam must never overwrite the current exam's preview.
  const readinessSeq = useRef(0);
  const readinessTarget = useRef('');
  const supabaseSeq = useRef(0);
  const [initialLoading, setInitialLoading] = useState(true);
  const [examsError, setExamsError] = useState('');
  const [confirmAction, setConfirmAction] = useState<{ path: string; label: string; message: string; success: string; danger?: boolean } | null>(null);

  const loadExams = async () => {
    try {
      const r = await api.get('/exams');
      setExams(r.data.exams || r.data || []);
      setExamsError('');
      return r.data.exams || r.data || [];
    } catch (err) {
      setExamsError(apiErrorMessage(err));
      return [];
    }
  };
  const loadReadiness = async (id: string | number, onlyIfCurrent = false) => {
    if (!id || (onlyIfCurrent && readinessTarget.current !== String(id))) return;
    readinessTarget.current = String(id);
    const seq = ++readinessSeq.current;
    setExamId(String(id));
    const r = await api.get(`/sync/readiness/${id}`);
    if (seq !== readinessSeq.current || readinessTarget.current !== String(id) || String(r.data?.exam?.id) !== String(id)) return;
    setReady(r.data);
  };
  const loadSupabase = async () => {
    const seq = ++supabaseSeq.current;
    try {
      const st = await api.get('/sync/supabase/status');
      if (seq !== supabaseSeq.current) return;
      const configured = st.data?.configured === true;
      setPairing(configured ? 'paired' : 'unpaired');
      if (configured) {
        const r = await api.get('/sync/supabase/packages');
        if (seq !== supabaseSeq.current) return;
        const pkgs: SupaPkg[] = r.data.packages || [];
        setSupaPkgs(pkgs);
        // Drop a stale selection (unpublished/removed since last load)
        // instead of pulling a package id that no longer exists.
        setSupaPkgId((cur) => (pkgs.some((pk) => pk.package_id === cur)
          ? cur : pkgs[0]?.package_id || ''));
      } else {
        setSupaPkgs([]); setSupaPkgId('');
      }
    } catch {
      if (seq !== supabaseSeq.current) return;
      // A failed check is not proof the lab is unpaired — say so
      // instead of showing one-time setup instructions again.
      setPairing((p) => (p === 'paired' ? p : 'error'));
    }
  };

  useEffect(() => {
    // Resume only the last IMPORTED exam. Guessing the newest-scheduled
    // exam showed an unrelated (possibly ready/ended) preview and
    // conduct steps even when this lab was unpaired and had received
    // nothing.
    Promise.allSettled([
      loadExams().then(async () => {
        const st = await api.get('/sync/status').catch(() => null);
        const importedId = st?.data?.latest_imported_exam_id;
        if (importedId) await loadReadiness(importedId).catch(() => {});
      }),
      loadSupabase(),
    ]).finally(() => setInitialLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Preview counts (PCs online/ready, seating) go stale as PCs switch
  // on/off — refresh the shown exam while it is on screen.
  const shownExamId = ready?.exam?.id;
  useEffect(() => {
    if (!shownExamId) return undefined;
    const t = setInterval(() => { loadReadiness(shownExamId, true).catch(() => {}); loadExams(); }, 10000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownExamId]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { showToast(safeMessage(apiErrorMessage(e)), 'error'); } finally { setBusy(false); }
  };

  const pairLab = () => run(async () => {
    const r = await api.post('/sync/supabase/pair', { code: pairCode });
    setPairCode(''); showToast(safeMessage(r.data.message, 'Lab paired.'));
    await loadSupabase();
  });
  const pull = () => run(async () => {
    const r = await api.post('/sync/supabase/pull', supaPkgId ? { package_id: supaPkgId } : {});
    showToast('Exam received and seating done. Check the preview in Step 2.');
    readinessSeq.current += 1; supabaseSeq.current += 1; readinessTarget.current = String(r.data.exam_id);
    setReady(r.data.readiness); setExamId(String(r.data.exam_id)); await loadExams();
  });
  const importFile = (file: File) => run(async () => {
    const pkg = JSON.parse(await file.text());
    const r = await api.post('/sync/import', { package: pkg });
    showToast('Exam imported and seating done. Check the preview in Step 2.');
    readinessSeq.current += 1; supabaseSeq.current += 1; readinessTarget.current = String(r.data.exam_id);
    setReady(r.data.readiness); setExamId(String(r.data.exam_id)); await loadExams();
  });
  const act = (path: string, msg: string) => run(async () => {
    const id = ready?.exam?.id || examId;
    const r = await api.post(`/exams/${id}/${path}`);
    showToast(safeMessage(r.data.message, msg));
    await loadReadiness(id); await loadExams();
  });
  const pushResults = () => run(async () => {
    const id = ready?.exam?.id || examId;
    if (pairing === 'paired') {
      const r = await api.post(`/sync/supabase/push-results/${id}`, {});
      showToast(safeMessage(r.data.message, 'Results sent to faculty.'));
    } else {
      const r = await api.get(`/sync/exam/${id}/results-package`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(r.data, null, 2)], { type: 'application/json' }));
      a.download = `proctify-results-${id}.sync.json`; a.click();
      showToast('Results file downloaded. Send it to faculty.');
    }
  });
  const exportPackage = () => run(async () => {
    const id = ready?.exam?.id || examId;
    const r = await api.get(`/sync/exam/${id}/package`, { params: { seating_mode: seatingMode } });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(r.data, null, 2)], { type: 'application/json' }));
    a.download = `proctify-exam-${id}.sync.json`; a.click();
  });

  const state = ready?.exam?.flow_state || 'draft';
  // Readiness payload has no pause flag; the exams list does. A paused
  // live exam must never read as simply "running" here.
  const shownExamRow = exams.find((e) => String(e.id) === String(ready?.exam?.id ?? examId));
  const isPaused = state === 'live' && !!(ready?.exam?.is_paused ?? shownExamRow?.is_paused);
  const stateLabel = isPaused ? 'Exam paused — timers frozen, answers locked' : flowLabel(state);
  const preview = ready?.pre_exam_preview;
  const blockers: Check[] = ready?.blockers || preview?.blockers || [];
  const warnings: Check[] = ready?.warnings || preview?.warnings || [];
  const examReceived = !!ready?.checks?.find((c) => c.key === 'package')?.ok;
  // Three steps, numbered the same in the progress line and the cards
  // below. Step 3 contains its own sub-steps (start kiosk → start
  // exam → end exam → send results), shown inside that card.
  const step = ['seating_published', 'kiosk_lobby', 'live', 'ended'].includes(state)
    ? 3 : (examReceived || preview) ? 2 : 1;
  const steps = ['Receive exam', 'Check preview', 'Conduct exam'];
  const conductSubStep = state === 'ended' ? 3 : state === 'live' ? 2 : state === 'kiosk_lobby' ? 1 : 0;
  const readySystems = ready?.counts?.ready_systems;
  const onlineUnassigned = ready?.counts?.online_unassigned ?? preview?.online_unassigned_systems ?? 0;

  const pairForm = (buttonLabel: string) => (
    <div className="flex flex-wrap items-end gap-2">
      <label className="label" htmlFor="sync-pair-code">6-digit pairing code
        <input id="sync-pair-code" className="input" inputMode="numeric" autoComplete="one-time-code"
          maxLength={6} placeholder="123456" value={pairCode}
          onChange={(e) => setPairCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))} />
      </label>
      <button className="btn-secondary" disabled={busy || pairCode.length !== 6} onClick={pairLab}>{buttonLabel}</button>
    </div>
  );

  return (
    <div className="page-section">
      <div className="page-header">
        <div>
          <h1 className="page-title">Exam from Faculty Portal</h1>
          <p className="page-subtitle">Receive the exam, check it, then conduct it in this lab. Students write only on lab PCs.</p>
        </div>
      </div>

      <ol className="flex flex-wrap items-center gap-2" aria-label="Progress">
        {steps.map((label, i) => {
          const n = i + 1;
          const done = !initialLoading && (n < step || (state === 'ended' && n === 3));
          const current = !initialLoading && n === step && !done;
          return (
            <li key={label} className="flex items-center gap-2">
              <span
                aria-current={current ? 'step' : undefined}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium ${
                  current ? 'bg-brand-700 text-white'
                  : done ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-100'
                  : 'bg-gray-100 text-gray-500'}`}
              >
                {done ? '✓' : n}. {label}{initialLoading && n === 1 ? ' — checking…' : current ? ' — now' : ''}
              </span>
              {n < steps.length && <span aria-hidden="true" className="text-gray-300">→</span>}
            </li>
          );
        })}
      </ol>

      <section className="card space-y-4 p-5" aria-labelledby="sync-step-1">
        <h2 id="sync-step-1" className="section-title">1. Receive exam</h2>

        {pairing === 'checking' && <p className="text-sm text-gray-500">Checking whether this lab is paired with the Faculty Portal…</p>}

        {pairing === 'paired' && (
          <>
            <p className="flex flex-wrap items-center gap-2 text-sm text-gray-600">
              <span className="badge-success"><span className="status-dot-green" aria-hidden="true" />Lab paired</span>
            </p>
            {supaPkgs.length > 0 ? (
              <div>
                <label className="label" htmlFor="sync-published-exam">Published exam</label>
                <select id="sync-published-exam" className="input" value={supaPkgId} onChange={(e) => setSupaPkgId(e.target.value)}>
                  {supaPkgs.map((pk) => (
                    <option key={pk.package_id} value={pk.package_id}>
                      {pk.title || 'Exam'}{pk.class_code ? ` · ${pk.class_code}` : ''}{pk.subject_code ? ` · ${pk.subject_code}` : ''}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p className="text-sm text-gray-600">No published exam yet. Ask faculty to publish the exam in the Faculty Portal, then choose Refresh.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary" disabled={busy || !supaPkgs.length} onClick={pull}>Receive exam &amp; do seating</button>
              <button className="btn-secondary" disabled={busy} onClick={() => run(loadSupabase)}>Refresh</button>
            </div>
          </>
        )}

        {pairing === 'error' && (
          <>
            <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Could not check lab pairing. Check this PC&apos;s internet connection, then choose Refresh.
              You can also import the exam file sent by faculty.
            </p>
            <div className="flex flex-wrap gap-2">
              <label className="btn-primary cursor-pointer">Import exam file
                <input type="file" accept=".json,application/json" hidden onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} />
              </label>
              <button className="btn-secondary" disabled={busy} onClick={() => run(loadSupabase)}>Refresh</button>
            </div>
          </>
        )}

        {pairing === 'unpaired' && (
          <>
            <p className="flex flex-wrap items-center gap-2 text-sm text-gray-600">
              <span className="badge-warning"><span className="status-dot-amber" aria-hidden="true" />Lab not paired yet</span>
            </p>
            <div className="space-y-2 text-sm text-gray-600">
              <p><strong>One-time setup:</strong> Faculty Portal → Labs → Create pairing code, then enter the 6-digit code here. One time only.</p>
              {pairForm('Pair this lab')}
            </div>
            <div className="flex flex-wrap gap-2">
              <label className="btn-primary cursor-pointer">Import exam file
                <input type="file" accept=".json,application/json" hidden onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} />
              </label>
              <button className="btn-secondary" disabled={busy} onClick={() => run(loadSupabase)}>Refresh</button>
            </div>
          </>
        )}
      </section>

      {!(preview && ready) && (
        <section className="card space-y-4 p-5" aria-labelledby="sync-step-2">
          <h2 id="sync-step-2" className="section-title">2. Check preview</h2>
          <p className="text-sm text-gray-600">Receive an exam in Step 1 first. Its class, students, questions, seating and systems will appear here to check before conducting it in Step 3.</p>
        </section>
      )}
      {preview && ready && (
        <section className="card space-y-4 p-5" aria-labelledby="sync-step-2">
          <h2 id="sync-step-2" className="section-title">2. Check preview</h2>
          <div>
            <p className="text-lg font-semibold text-gray-900">{ready.exam.title}</p>
            <p className="text-sm text-gray-500">{ready.exam.class_name} · {ready.exam.subject_name} · Status: {stateLabel}</p>
          </div>
          <p className="text-sm text-gray-700">
            {preview.expected_students} student(s) · {preview.seated} seated ({ready.seating_mode_label}) ·{' '}
            {preview.questions} question(s) ·{' '}
            {readySystems !== undefined && readySystems !== null
              ? `${readySystems} system(s) ready to use (approved, online, assigned)`
              : ready.counts?.online !== undefined && ready.counts?.online !== null
                ? `${ready.counts.online} system(s) online (readiness not reported)`
                : 'system readiness not reported'}
          </p>

          {onlineUnassigned > 0 && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2">
              <p className="text-sm text-amber-800">
                <strong>{onlineUnassigned} PC(s) are online but not assigned</strong> — missing a system number, row or seat,
                so they are not counted for seating or as spares.
              </p>
              <Link className="btn-secondary btn-sm shrink-0" to="/admin/kiosks">Open Laboratory to assign</Link>
            </div>
          )}

          {state !== 'seating_published' ? (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2">
              <p className="text-sm font-semibold text-blue-800">Status: {stateLabel} — use Step 3 for the next action.</p>
            </div>
          ) : ready.ready ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2">
              <p className="text-sm font-semibold text-emerald-800">✓ Ready — go to Step 3 and start the kiosk.</p>
              {warnings.length > 0 && (
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-amber-800">
                  {warnings.map((w) => <li key={w.key}><strong>{w.label}:</strong> {plainDetail(w.detail)}</li>)}
                </ul>
              )}
            </div>
          ) : (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2">
              <p className="text-sm font-semibold text-red-800">Not ready yet — fix these first:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-red-800">
                {(blockers.length ? blockers : [{ key: 'unknown', label: 'Check the list below', detail: '' }]).map((b) => (
                  <li key={b.key}><strong>{b.label}</strong>{b.detail ? <> — {plainDetail(b.detail)}</> : null}</li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <button className="btn-secondary" disabled={busy} onClick={() => run(async () => loadReadiness(ready.exam.id))}>Refresh preview</button>
          </div>
        </section>
      )}

      <section className="card space-y-4 p-5" aria-labelledby="sync-step-3">
        <h2 id="sync-step-3" className="section-title">3. Conduct exam</h2>
        <ol className="flex flex-wrap items-center gap-2 text-sm" aria-label="Conduct exam sub-steps">
          {['Start kiosk', 'Start exam', 'End exam', 'Send results'].map((label, i) => (
            <li key={label} className="flex items-center gap-2">
              <span className={!initialLoading && i === conductSubStep && state !== 'draft'
                ? 'font-semibold text-brand-700'
                : !initialLoading && (i < conductSubStep || state === 'ended' && i < 3) ? 'text-emerald-700' : 'text-gray-400'}>
                {!initialLoading && i < conductSubStep ? '✓ ' : ''}3.{i + 1} {label}
              </span>
              {i < 3 && <span aria-hidden="true" className="text-gray-300">→</span>}
            </li>
          ))}
        </ol>
        <p className="text-sm text-gray-600">Status: <strong>{initialLoading ? 'Checking…' : stateLabel}</strong></p>

        {state === 'seating_published' && (
          <div className="space-y-2">
            <button className="btn-primary" disabled={busy || !ready?.ready} onClick={() => setConfirmAction({ path: 'start-kiosk', label: 'Start kiosk', message: 'Open the kiosk lobby on all assigned systems? Students sit, verify identity and wait — the exam timer does not start yet.', success: 'Kiosk opened. Students can sit and verify.' })}>
              Start kiosk — students sit &amp; verify
            </button>
            {!ready?.ready && <p className="text-sm text-amber-700">Finish the fixes in Step 2 first — the kiosk can start only when the preview is ready.</p>}
          </div>
        )}
        {state === 'kiosk_lobby' && (
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" disabled={busy} onClick={() => setConfirmAction({ path: 'start-exam', label: 'Start exam', message: 'Start the exam now? Students waiting in the lobby can begin immediately and their timers start.', success: 'Exam started.' })}>Start exam</button>
            <button className="btn-secondary" disabled={busy} onClick={() => setConfirmAction({ path: 'stop-kiosk', label: 'Stop kiosk', message: 'Stop the kiosk on all systems? Students leave the lobby; seating stays saved.', success: 'Kiosk stopped.' })}>Stop kiosk</button>
          </div>
        )}
        {state === 'live' && (
          <div className="space-y-2">
            {isPaused && (
              <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                Exam paused{shownExamRow?.pause_reason ? ` — ${shownExamRow.pause_reason}` : ''}. All student timers are frozen and answers are locked. Resume when the lab is ready; students get the paused time back.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {isPaused && (
                <button className="btn-primary" disabled={busy} onClick={() => act('resume', 'Exam resumed.')}>Resume exam</button>
              )}
              <button className={isPaused ? 'btn-secondary' : 'btn-primary'} disabled={busy} onClick={() => setConfirmAction({ path: 'end-exam', label: 'End exam', message: 'End the exam for everyone? Answers are finalized, kiosks close, and results/certificates stay saved. This cannot be undone.', success: 'Exam ended.', danger: true })}>End exam</button>
              <Link className="btn-secondary" to={`/admin/live?examId=${ready?.exam?.id ?? examId}`}>Live Monitor — pause, warn, reassign</Link>
            </div>
          </div>
        )}
        {state === 'ended' && (
          <button className="btn-primary" disabled={busy} onClick={pushResults}>
            {pairing === 'paired' ? 'Send results to faculty' : 'Download results file for faculty'}
          </button>
        )}
        {state === 'draft' && !initialLoading && (
          <p className="text-sm text-gray-600">Receive an exam in Step 1 first. Seating is done automatically when the exam is received.</p>
        )}
      </section>

      <details className="card p-5">
        <summary className="cursor-pointer text-sm font-semibold text-gray-700">Advanced — re-pair, exam file, other exams, all checks</summary>
        <div className="mt-4 space-y-4">
          {pairing === 'paired' && (
            <div className="space-y-2 text-sm text-gray-600">
              <p><strong>Re-pair this lab:</strong> Faculty Portal → Labs → Create pairing code, then enter the new 6-digit code. This replaces the current pairing.</p>
              {pairForm('Re-pair / replace pairing')}
            </div>
          )}
          <div>
            <label className="btn-secondary cursor-pointer">Import exam file instead
              <input type="file" accept=".json,application/json" hidden onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} />
            </label>
            <p className="mt-1 text-sm text-gray-500">Only if the lab has no internet: faculty downloads the exam file and you import it here.</p>
          </div>
          <div>
            <label className="label" htmlFor="sync-exam">Exam</label>
            <select id="sync-exam" className="input" value={examId} onChange={(e) => { setReady(null); loadReadiness(e.target.value).catch(() => {}); }}>
              {exams.length === 0 && <option value="">{initialLoading ? 'Loading exams…' : examsError ? 'Exams could not be loaded' : 'No exams yet'}</option>}
              {exams.map((e) => <option key={e.id} value={e.id}>{e.title} · {e.flow_state === 'live' && e.is_paused ? 'Exam paused' : flowLabel(e.flow_state)}</option>)}
            </select>
            {examsError && <p role="alert" className="mt-1 text-sm text-red-700">Could not load exams: {examsError} <button className="underline font-medium" onClick={() => loadExams()}>Try again</button></p>}
          </div>
          <div>
            <label className="label" htmlFor="sync-seating-mode">Seating when exporting a file</label>
            <select id="sync-seating-mode" className="input" value={seatingMode} onChange={(e) => setSeatingMode(e.target.value as 'normal' | 'toast')}>
              <option value="normal">Normal — roll-number order</option>
              <option value="toast">Toast — random</option>
            </select>
          </div>
          <button className="btn-secondary" disabled={busy || !examId} onClick={exportPackage}>Export exam file</button>
          {ready && (
            <ul className="space-y-1.5 text-sm text-gray-700">
              {ready.checks.map((c) => (
                <li key={c.key} className="flex gap-2">
                  <span aria-hidden="true">{c.warning || c.status === 'warn' ? '⚠' : c.ok ? '✓' : '✗'}</span>
                  <span><strong>{c.label}</strong>{c.detail ? <> — {plainDetail(c.detail)}</> : null}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>

      <ConfirmDialog
        open={!!confirmAction}
        title={confirmAction?.label || ''}
        message={confirmAction ? `${ready?.exam?.title ? `"${ready.exam.title}" — ` : ''}${confirmAction.message}` : ''}
        confirmLabel={confirmAction?.label || 'Confirm'}
        danger={confirmAction?.danger}
        busy={busy}
        onConfirm={async () => { const c = confirmAction; setConfirmAction(null); if (c) await act(c.path, c.success); }}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}
