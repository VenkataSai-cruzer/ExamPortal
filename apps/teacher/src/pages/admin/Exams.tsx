import { EmptyState, ErrorState, SkeletonRows } from '../../components/ui';
import { useEffect, useState, FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import api, { apiErrorMessage } from '../../api/client';
import { Exam, Subject, ClassItem } from '../../types';
import Modal from '../../components/Modal';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useToast } from '../../context/ToastContext';
import ExamCreationWizard from './ExamCreationWizard';
import { displayExamTitle } from '../../utils/examSelection';

type ExamRow = Exam & { submitted_attempt_count?: number; faculty_label?: string | null };

const emptyForm = {
  title: '', subject_id: '', class_id: '',
  duration_minutes: 60, num_questions: 20, pass_mark_percent: 40,
  shuffle_questions: true, shuffle_options: true, instructions: '',
  results_visibility: 'manual',
};

export default function Exams() {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [exams, setExams] = useState<ExamRow[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [flowFilter, setFlowFilter] = useState('');
  const [busyAction, setBusyAction] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();

  const [modalOpen, setModalOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<Exam | null>(null);
  const [flowTarget, setFlowTarget] = useState<{ exam: Exam; label: string; endpoint: string; confirm: string; busyLabel?: string; danger?: boolean } | null>(null);
  const [resultsPublishTarget, setResultsPublishTarget] = useState<Exam | null>(null);
  const [launchResult, setLaunchResult] = useState<any>(null);

  const loadExams = () => {
    setLoading(true);
    api.get('/exams')
      .then((res) => { setExams(res.data.exams); setLoadError(''); })
      .catch((err) => setLoadError(apiErrorMessage(err)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadExams();
    api.get('/meta/subjects').then((res) => setSubjects(res.data.subjects)).catch((err) => showToast(apiErrorMessage(err), 'error'));
    api.get('/meta/classes').then((res) => setClasses(res.data.classes)).catch((err) => showToast(apiErrorMessage(err), 'error'));
    // Dashboard "New exam" deep-link opens the wizard directly.
    if (searchParams.get('new') === '1') {
      setWizardOpen(true);
      setSearchParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openAdd = () => {
    // Integrated exam creation wizard (basic details -> configuration -> questions -> review).
    setWizardOpen(true);
  };

  const openEdit = (exam: Exam) => {
    if (exam.is_published) {
      showToast('Only draft exams can be edited.', 'error');
      return;
    }
    setEditingId(exam.id);
    setForm({
      title: exam.title,
      subject_id: String(exam.subject_id),
      class_id: exam.class_id ? String(exam.class_id) : '',
      duration_minutes: exam.duration_minutes,
      num_questions: exam.num_questions,
      pass_mark_percent: exam.pass_mark_percent,
      shuffle_questions: exam.shuffle_questions,
      shuffle_options: exam.shuffle_options,
      instructions: exam.instructions || '',
      results_visibility: exam.results_visibility || 'manual',
    });
    setError('');
    setModalOpen(true);
  };

  // Edit only: creating an exam goes through ExamCreationWizard
  // (openAdd). This modal never creates, so there is no second,
  // divergent create-exam form to keep in sync.
  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingId) { setModalOpen(false); return; }
    if (!form.title.trim()) { setError('Exam title is required.'); return; }
    setSaving(true);
    setError('');
    try {
      const payload = { ...form, title: form.title.trim(), class_id: form.class_id || null };
      await api.put(`/exams/${editingId}`, payload);
      showToast('Exam updated.');
      setModalOpen(false);
      loadExams();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || busyAction) return;
    setBusyAction(true);
    try {
      await api.delete(`/exams/${deleteTarget.id}`);
      showToast('Exam deleted.');
      setDeleteTarget(null);
      loadExams();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally { setBusyAction(false); }
  };

  const toggleResultsPublish = async (exam: Exam) => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      if (exam.results_published) {
        await api.post(`/exams/${exam.id}/unpublish-results`);
        showToast('Results hidden from students.');
      } else {
        await api.post(`/exams/${exam.id}/publish-results`);
        showToast('Results published! Students can now view them.');
      }
      loadExams();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setBusyAction(false);
      setResultsPublishTarget(null);
    }
  };

  // PDF-spec flow: one primary button per state.
  const FLOW: Record<string, { label: string; endpoint: string; confirm: string; tooltip: string; busyLabel: string }> = {
    draft: { label: 'Start Kiosk', endpoint: 'start-kiosk', tooltip: 'Seating is prepared automatically, then the lobby opens. Exam/timer do not start yet.', busyLabel: 'Starting kiosks…', confirm: 'Start Kiosk? Seating is prepared automatically (Normal roll order, or your locked Toast plan), students see their assigned identity lobby and wait. The exam does not start yet.' },
    seating_published: { label: 'Start Kiosk', endpoint: 'start-kiosk', tooltip: 'Open the lobby on all assigned PCs. Students verify identity and wait — the exam and timer do not start yet.', busyLabel: 'Starting kiosks…', confirm: 'Start Kiosk on all assigned systems? Students see their assigned identity lobby and wait. The exam does not start yet.' },
    kiosk_lobby: { label: 'Start Exam', endpoint: 'start-exam', tooltip: 'Release questions to students waiting in the lobby. Timers start now.', busyLabel: 'Starting exam…', confirm: 'Start the exam now? Waiting students can begin immediately and their timers start.' },
    live: { label: 'End Exam', endpoint: 'end-exam', tooltip: 'Finalize all answers, close kiosks, generate results and certificates.', busyLabel: 'Ending exam…', confirm: 'End exam for everyone? Answers are finalized, kiosks close, results/certificates stay saved.' },
  };
  const flowOf = (exam: Exam) => exam.flow_state || (exam.is_released ? 'live' : exam.is_published ? 'seating_published' : 'draft');
  const flowLabel = (exam: Exam) => exam.is_paused ? 'Live — Paused'
    : ({ draft: 'Draft — not started', seating_published: 'Ready — kiosks closed', kiosk_lobby: 'Kiosk lobby — students waiting', live: 'Live — exam running', ended: 'Ended — exam finished' } as Record<string, string>)[flowOf(exam)];
  // Necessary secondary (back) action per state — exact flow, no duplicates.
  const SECONDARY: Record<string, { label: string; endpoint: string; confirm: string; tooltip: string; busyLabel: string }> = {
    seating_published: { label: 'Back to Draft', endpoint: 'unpublish-seating', tooltip: 'Back to Draft so exam/seating can be edited.', busyLabel: 'Returning…', confirm: 'Return to Draft? You can edit the exam/seating, then Start Kiosk again.' },
    kiosk_lobby: { label: 'Stop Kiosk', endpoint: 'stop-kiosk', tooltip: 'Close the lobby on all PCs. Seating stays ready.', busyLabel: 'Stopping kiosks…', confirm: 'Stop kiosk on all systems? Students leave the lobby; no answers exist yet. Start Kiosk again when ready.' },
    live: { label: 'Stop Kiosk', endpoint: 'stop-kiosk', tooltip: 'Finalize answers and close kiosk on all PCs. Students return to Ready.', busyLabel: 'Stopping kiosks…', confirm: 'Stop kiosk on all systems? Writing answers are finalized, results saved, kiosks close and PCs return to Ready.' },
    ended: { label: 'Stop Kiosk', endpoint: 'stop-kiosk', tooltip: 'Close any kiosk still open. Results stay saved.', busyLabel: 'Stopping kiosks…', confirm: 'Stop kiosk on all systems? Results stay saved and PCs return to Ready.' },
  };
  const runFlow = async () => {
    if (!flowTarget || busyAction) return;
    setBusyAction(true);
    const { exam, endpoint } = flowTarget;
    try {
      let res;
      try { res = await api.post(`/exams/${exam.id}/${endpoint}`); }
      catch (err: any) {
        if (endpoint === 'start-exam' && err?.response?.data?.code === 'LOBBY_NOT_READY'
          && window.confirm(`${err.response.data.error}\n\nStart anyway? Late students get only the remaining common time.`)) {
          res = await api.post(`/exams/${exam.id}/${endpoint}`, { confirmOverride: true });
        } else throw err;
      }
      if (res.data.kioskLaunch) setLaunchResult({ title: exam.title, examId: exam.id, startedAt: Date.now(), message: res.data.message, ...res.data.kioskLaunch });
      else showToast(res.data.message);
      setFlowTarget(null);
      loadExams();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); /* confirm stays open to retry */ }
    finally { setBusyAction(false); }
  };

  // Real-time launch status: poll per-PC launch states. Lobby count
  // is ONLY lobby_ready PCs; loading/queued/failed are separate, so
  // Teacher never sees "in lobby" for a PC still on connecting screen.
  useEffect(() => {
    if (!launchResult?.examId) return;
    let cancelled = false;
    const LABEL: Record<string, string> = {
      queued: 'Queued', sent: 'Command sent', received: 'Received by PC',
      window_open: 'Window opened', loading: 'Loading lobby',
      lobby_ready: 'In lobby', failed: 'Failed', absent: 'Absent', waiting: 'Waiting',
    };
    const tick = async () => {
      try {
        const res = await api.get(`/exams/${launchResult.examId}/launch-status`);
        if (cancelled) return;
        const pcs = res.data.pcs || [];
        if (!pcs.length) return;
        const byStudent = new Map(pcs.map((pc: any) => [pc.studentId, pc]));
        setLaunchResult((prev: any) => {
          if (!prev) return prev;
          const results = (prev.results || []).map((r: any) => {
            const pc: any = byStudent.get(r.studentId);
            if (!pc) return r;
            const secs = pc.secondsInState != null ? ` · ${pc.secondsInState}s` : '';
            return { ...r,
              status: pc.state === 'lobby_ready' ? 'opened' : pc.state === 'failed' ? 'attention' : 'sent',
              launchState: pc.state,
              reason: `${LABEL[pc.state] || pc.state}${secs}${pc.detail ? ` — ${pc.detail}` : ''}`,
            };
          });
          const c = res.data.counts || {};
          return { ...prev, results, launchCounts: c,
            launched: c.lobbyReady || 0,
            failed: (c.failed || 0) + results.filter((r: any) => ['offline', 'unavailable', 'unseated'].includes(r.status)).length };
        });
      } catch { /* keep last known states; next poll retries */ }
    };
    const id = setInterval(tick, 2000);
    const first = setTimeout(tick, 800);
    return () => { cancelled = true; clearInterval(id); clearTimeout(first); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launchResult?.examId, launchResult?.startedAt]);

  const visibleExams = exams.filter((exam) =>
    (!flowFilter || flowOf(exam) === flowFilter) &&
    (!search.trim() || `${exam.title} ${exam.subject_name || ''} ${exam.class_name || ''} ${exam.faculty_label || ''}`.toLowerCase().includes(search.trim().toLowerCase())));

  return (
    <div className="page-section">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Exams</h1>
          <p className="page-subtitle">
            Simple flow: Create exam → Start Kiosk → Start Exam → End Exam → Results. Seating is automatic (Normal roll order; Toast from Seating).
            <span className="block mt-1">Seating — <strong>Normal:</strong> roll-number order to systems in physical row/seat order. <strong>Toast:</strong> random systems; download the faculty PDF to announce each student’s system.</span>
          </p>
        </div>
        <button className="btn-primary" onClick={openAdd}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          Create Exam
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search exams…" aria-label="Search exams" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="input w-48" aria-label="Filter by exam stage" value={flowFilter} onChange={(e) => setFlowFilter(e.target.value)}>
          <option value="">All stages</option>
          <option value="draft">Draft — not started</option>
          <option value="seating_published">Ready — kiosks closed</option>
          <option value="kiosk_lobby">Kiosk lobby — students waiting</option>
          <option value="live">Live — exam running</option>
          <option value="ended">Ended — exam finished</option>
        </select>
        {(search || flowFilter) && (
          <button className="btn-ghost btn-sm" onClick={() => { setSearch(''); setFlowFilter(''); }}>Clear filters</button>
        )}
      </div>

      <div className="grid gap-3">
        {loading ? (
          <SkeletonRows rows={3} />
        ) : loadError ? (
          <ErrorState description={loadError} onRetry={loadExams} />
        ) : exams.length === 0 ? (
          <EmptyState title="No exams yet" description="Create your first exam, then Start Kiosk. Seating is automatic." actionLabel="Create Exam" onAction={openAdd} />
        ) : visibleExams.length === 0 ? (
          <EmptyState title="No exams match your filters" description="Try a different search or stage." actionLabel="Clear filters" onAction={() => { setSearch(''); setFlowFilter(''); }} />
        ) : (
          visibleExams.map((exam) => (
            <div key={exam.id} className="card p-2">
              <div className="flex flex-wrap items-center gap-3 justify-between p-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-semibold text-gray-900 break-words" title={displayExamTitle(exam)}>{displayExamTitle(exam)}</h3>
                  <span title={flowOf(exam) === 'draft' ? 'Draft — not started. Start Kiosk prepares seating automatically.' : flowLabel(exam)}
                    className={exam.is_paused ? 'badge-warning' : flowOf(exam) === 'live' ? 'badge-success' : flowOf(exam) === 'ended' ? 'badge-neutral' : 'badge-warning'}>
                    {flowLabel(exam)}
                  </span>
                  <span className={exam.results_published || exam.results_visibility === 'immediate' ? 'badge-primary' : 'badge-neutral'}>
                    Results: {exam.results_visibility === 'manual' ? (exam.results_published ? 'Shown to students' : 'Not shown yet') : 'Shown immediately'}
                  </span>
                </div>
                <div className="text-sm text-gray-500 mt-1 flex flex-wrap gap-x-3 gap-y-1">
                  <span>{exam.subject_name}{exam.class_name ? ` · ${exam.class_name}` : ''}</span>
                  {exam.faculty_label && <span>Faculty: {exam.faculty_label}</span>}
                  <span>{exam.duration_minutes} min</span>
                  <span title="Per-student count vs questions selected for this exam (pool). The Dashboard count is the whole question bank.">{exam.question_delivery === 'random' ? `Random ${exam.num_questions} per student · ${exam.pool_size ?? exam.num_questions} in pool` : `${exam.num_questions} per student · ${exam.pool_size ?? exam.num_questions} in pool, same for all`}{(exam.pool_size ?? exam.num_questions) !== exam.num_questions && exam.question_delivery !== 'random' ? ' — pool differs from per-student count; students get the first ' + exam.num_questions : ''}</span>
                  <span>Pass mark {exam.pass_mark_percent}%</span>
                  <span>
                    {exam.submitted_attempt_count === undefined
                      ? 'submitted attempts not reported'
                      : `${exam.submitted_attempt_count} submitted attempt${exam.submitted_attempt_count !== 1 ? 's' : ''}`}
                    {exam.attempt_count !== undefined && exam.submitted_attempt_count !== undefined && exam.attempt_count > exam.submitted_attempt_count
                      ? ` · ${exam.attempt_count - exam.submitted_attempt_count} in progress`
                      : ''}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 shrink-0">
                {/* Exact flow: one primary + necessary secondary per state. */}
                {flowOf(exam) === 'draft' && <>
                  <Link to={`/admin/seating?examId=${exam.id}`} className="btn-ghost btn-sm">Advanced · Seating</Link>
                  <button className="btn-ghost btn-sm" disabled={busyAction} onClick={() => openEdit(exam)}>Edit</button>
                  <button className="btn-ghost btn-sm text-red-700" disabled={busyAction} onClick={() => setDeleteTarget(exam)}>Delete</button>
                </>}
                {SECONDARY[flowOf(exam)] && (
                  <button className="btn-ghost btn-sm" disabled={busyAction} title={SECONDARY[flowOf(exam)].tooltip} onClick={() => setFlowTarget({ exam, ...SECONDARY[flowOf(exam)] })}>
                    {SECONDARY[flowOf(exam)].label}
                  </button>
                )}
                {flowOf(exam) === 'live' && (exam.is_paused ? (
                  <button className="btn-primary btn-sm" disabled={busyAction} title="Unlock answers and restart timers with paused time added back." onClick={() => setFlowTarget({ exam, label: 'Resume Exam', endpoint: 'resume', busyLabel: 'Resuming…', confirm: 'Resume the exam? Every writing student gets the paused time back and answers unlock.' })}>
                    Resume Exam
                  </button>
                ) : (
                  <button className="btn-secondary btn-sm" disabled={busyAction} title="Freeze all timers and lock answers until resumed." onClick={() => setFlowTarget({ exam, label: 'Pause Exam', endpoint: 'pause', busyLabel: 'Pausing…', confirm: 'Pause the exam for everyone? All timers freeze and answers lock until you resume. Students lose no time.' })}>
                    Pause Exam
                  </button>
                ))}
                {FLOW[flowOf(exam)] && (
                  <button className={flowOf(exam) === 'live' ? 'btn-warning btn-sm' : 'btn-primary btn-sm'} disabled={busyAction}
                    title={busyAction ? 'Please wait — another action is running' : FLOW[flowOf(exam)].tooltip} aria-label={`${FLOW[flowOf(exam)].label} — ${displayExamTitle(exam)}`}
                    onClick={() => setFlowTarget({ exam, ...FLOW[flowOf(exam)], danger: flowOf(exam) === 'live' })}>
                    {FLOW[flowOf(exam)].label}
                  </button>
                )}
                {['kiosk_lobby','live'].includes(flowOf(exam)) && <Link to={`/admin/live?examId=${exam.id}`} className="btn-secondary btn-sm">Live Monitor</Link>}
                {flowOf(exam) === 'ended' && <>
                  <Link to={`/admin/results?examId=${exam.id}`} className="btn-primary btn-sm">Results</Link>
                  <Link to={`/admin/certificates?examId=${exam.id}`} className="btn-secondary btn-sm">Certificates</Link>
                  {exam.results_visibility === 'manual' && (
                    <button
                      className="btn-ghost btn-sm"
                      disabled={!exam.results_published && (exam.submitted_attempt_count ?? 0) === 0}
                      title={!exam.results_published && (exam.submitted_attempt_count ?? 0) === 0
                        ? 'No submitted attempts — there are no results to publish yet'
                        : undefined}
                      onClick={() => setResultsPublishTarget(exam)}
                    >
                      {exam.results_published ? 'Hide Results' : 'Publish Results'}
                    </button>
                  )}
                </>}
              </div>
              </div>
              {flowOf(exam) === 'ended' && exam.results_visibility === 'manual' && !exam.results_published
                && (exam.submitted_attempt_count ?? 0) === 0 && (
                <p className="px-2 pb-2 text-xs text-gray-400">
                  No submitted attempts for this exam, so there are no results to publish.
                </p>
              )}
            </div>
          ))
        )}
      </div>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Edit Exam" size="lg">
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="label" htmlFor="exam-edit-title">Exam Title</label>
            <input id="exam-edit-title" className="input" placeholder="e.g. DBMS Mid-1 — III CSE" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
          </div>
          <div className="form-row">
            <div>
              <label className="label" htmlFor="exam-edit-subject">Subject</label>
              <select id="exam-edit-subject" className="input" value={form.subject_id} onChange={(e) => setForm({ ...form, subject_id: e.target.value })} required>
                <option value="">Select subject</option>
                {subjects.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="exam-edit-section">Section (optional)</label>
              <select id="exam-edit-section" className="input" value={form.class_id} onChange={(e) => setForm({ ...form, class_id: e.target.value })}>
                <option value="">Any section</option>
                {classes.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
              </select>
            </div>
          </div>
          <div className="form-row-3">
            <div>
              <label className="label" htmlFor="exam-edit-duration">Duration (min)</label>
              <input id="exam-edit-duration" type="number" min={1} className="input" value={form.duration_minutes} onChange={(e) => setForm({ ...form, duration_minutes: Number(e.target.value) })} required />
            </div>
            <div>
              <label className="label" htmlFor="exam-edit-questions">Questions per student</label>
              <input id="exam-edit-questions" type="number" min={1} className="input" value={form.num_questions} onChange={(e) => setForm({ ...form, num_questions: Number(e.target.value) })} required />
            </div>
            <div>
              <label className="label" htmlFor="exam-edit-pass">Pass Mark (%)</label>
              <input id="exam-edit-pass" type="number" min={0} max={100} className="input" value={form.pass_mark_percent} onChange={(e) => setForm({ ...form, pass_mark_percent: Number(e.target.value) })} required />
            </div>
          </div>
          <div className="flex gap-6">
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={form.shuffle_questions} onChange={(e) => setForm({ ...form, shuffle_questions: e.target.checked })} className="rounded border-gray-300" />
              Shuffle question order
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={form.shuffle_options} onChange={(e) => setForm({ ...form, shuffle_options: e.target.checked })} className="rounded border-gray-300" />
              Shuffle answer options
            </label>
          </div>
          <div>
            <label className="label" htmlFor="exam-edit-instructions">Instructions (shown before the exam starts)</label>
            <textarea id="exam-edit-instructions" className="input" rows={3} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="exam-edit-visibility">Result Visibility</label>
            <select id="exam-edit-visibility" className="input" value={form.results_visibility} onChange={(e) => setForm({ ...form, results_visibility: e.target.value })}>
              <option value="immediate">Show results immediately after submission</option>
              <option value="manual">Publish results manually by staff</option>
            </select>
          </div>
          <p className="text-xs text-gray-500 rounded-lg px-3 py-2 border border-gray-200">
            The question pool is automatically built from all questions matching this subject (and class, if set). Make sure the question bank has at least as many questions as your question count before publishing.
          </p>
          {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200/30 rounded-lg px-3 py-2">{error}</div>}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="btn-ghost" onClick={() => setModalOpen(false)}>Cancel</button>
            <button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
          </div>
        </form>
      </Modal>

      <ExamCreationWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onCreated={() => loadExams()}
        showToast={showToast}
        onSetupSeating={(examId) => navigate(`/admin/seating?examId=${examId}`)}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        title="Delete Exam"
        message={`Delete "${deleteTarget?.title}"? All associated results will also be removed.`}
        confirmLabel="Delete"
        busy={busyAction}
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={!!resultsPublishTarget}
        title={resultsPublishTarget?.results_published ? 'Hide Results' : 'Publish Results'}
        message={
          resultsPublishTarget?.results_published
            ? `Hide results for "${resultsPublishTarget?.title}" from students?`
            : `Publish results for "${resultsPublishTarget?.title}"? Students will then see their scores.`
        }
        confirmLabel={resultsPublishTarget?.results_published ? 'Hide' : 'Publish'}
        danger={!!resultsPublishTarget?.results_published}
        busy={busyAction}
        onConfirm={() => resultsPublishTarget && toggleResultsPublish(resultsPublishTarget)}
        onCancel={() => setResultsPublishTarget(null)}
      />


      {launchResult && (
        <div className="modal-overlay animate-modal-backdrop">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg animate-modal-content flex flex-col max-h-[calc(100dvh-2rem)] overflow-hidden my-auto" role="dialog" aria-modal="true" aria-label="Publish result">
            <div className="px-4 py-3 border-b border-gray-100">
              <h3 className="text-base font-semibold text-gray-900">Kiosk Lobby: {launchResult.title}</h3>
              <p className="text-sm text-gray-500 mt-1">{launchResult.message}</p>
              {launchResult.launchCounts
                ? <p className="text-sm mt-2"><b>{launchResult.launchCounts.lobbyReady}</b> in lobby · <b>{(launchResult.launchCounts.loading || 0) + (launchResult.launchCounts.queued || 0)}</b> loading · <b>{launchResult.failed || 0}</b> need attention</p>
                : <p className="text-sm mt-2"><b>{launchResult.launched || 0}</b> PC(s) sent launch command · <b>{launchResult.failed || 0}</b> need attention</p>}
            </div>
            <div className="px-3 py-3 space-y-1.5 max-h-80 overflow-auto overscroll-contain min-h-0">
              {(launchResult.results || []).length === 0 && <p className="text-sm text-amber-700 bg-amber-50 rounded-lg px-3 py-2">{launchResult.reason || 'No PCs opened. Approve PCs in Laboratory and keep the kiosk agent running, then Start Kiosk again.'}</p>}
              {(launchResult.results || []).map((r: any, i: number) => (
                <div key={i} className={`text-sm rounded-lg px-3 py-2 ${['sent', 'opened'].includes(r.status) ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'}`}>
                  <b>{r.admissionNumber || `Student ${r.studentId}`}</b>{r.hostname ? ` · ${r.hostname}` : ''} · {r.status}{r.reason ? ` — ${r.reason}` : ''}
                </div>
              ))}
            </div>
            <div className="px-4 py-3 border-t border-gray-100 flex justify-end gap-3">
              <Link to={`/admin/seating`} className="btn-ghost">Advanced · Seating</Link>
              <button className="btn-primary" onClick={() => setLaunchResult(null)}>Done</button>
            </div>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={!!flowTarget}
        title={flowTarget?.label || ''}
        message={flowTarget ? `"${flowTarget.exam.title}" — ${flowTarget.confirm}` : ''}
        confirmLabel={flowTarget?.label || 'Confirm'}
        busyLabel={flowTarget?.busyLabel}
        danger={!!flowTarget?.danger}
        busy={busyAction}
        onConfirm={runFlow}
        onCancel={() => setFlowTarget(null)}
      />
    </div>
  );
}
