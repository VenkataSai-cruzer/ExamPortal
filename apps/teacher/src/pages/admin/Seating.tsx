import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiErrorMessage } from '../../api/client';
import { Exam } from '../../types';
import { useToast } from '../../context/ToastContext';
import { ErrorState, SkeletonRows } from '../../components/ui';
import ConfirmDialog from '../../components/ConfirmDialog';
import { displayExamTitle, examStageLabel } from '../../utils/examSelection';

interface Device {
  id: number;
  device_id: string;
  hostname: string | null;
  device_label: string | null;
  ip_address: string | null;
  app_version: string | null;
  is_active: number;
  approved: number;
  online: boolean;
  system_number?: string | null;
  lab_row?: number | null;
  lab_seat?: number | null;
}

interface SeatingAssignment {
  id: number;
  plan_id: number;
  student_id: number;
  device_id: string;
  seat_position: number;
  system_number?: string | null;
  hostname?: string | null;
  lab_row?: number | null;
  lab_seat?: number | null;
  admission_number: string;
  surname: string;
  first_name: string;
  class_id: number | null;
}

interface SeatingPlan {
  id: number;
  exam_id: number;
  mode: 'normal' | 'random';
  status: 'draft' | 'locked';
  generated_by: number;
  locked_by: number | null;
  locked_at: string | null;
  created_at: string;
}

export default function Seating() {
  const { showToast } = useToast();
  const [searchParams] = useSearchParams();
  const [exams, setExams] = useState<Exam[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [plans, setPlans] = useState<SeatingPlan[]>([]);

  const [examId, setExamId] = useState('');

  // Auto-select exam from URL ?examId=
  useEffect(() => {
    const id = searchParams.get('examId') || searchParams.get('exam_id');
    if (id) setExamId(id);
  }, [searchParams]);
  const [mode, setMode] = useState<'normal' | 'toast'>('normal');

  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [locking, setLocking] = useState(false);
  const [error, setError] = useState('');

  const [loadError, setLoadError] = useState('');
  const [plansLoading, setPlansLoading] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{ kind: 'lock' | 'regenerate' | 'delete'; planId?: number } | null>(null);
  const [activePlan, setActivePlan] = useState<SeatingPlan | null>(null);
  const [activeAssignments, setActiveAssignments] = useState<SeatingAssignment[]>([]);

  const approvedDevices = devices.filter((d) => d.approved && d.is_active);

  const loadBase = () => {
    setLoading(true);
    Promise.all([
      api.get('/exams').then((r) => setExams(r.data.exams)),
      api.get('/admin/kiosks/devices').then((r) => setDevices(r.data.devices)),
    ])
      .then(() => setLoadError(''))
      .catch((err) => setLoadError(apiErrorMessage(err)))
      .finally(() => setLoading(false));
  };

  // Existing plans for the chosen exam must be visible without regenerating.
  useEffect(() => {
    if (!examId) { setPlans([]); return; }
    setPlansLoading(true);
    api.get(`/admin/seating/plans?examId=${examId}`)
      .then((r) => setPlans(r.data.plans || []))
      .catch((err) => showToast(apiErrorMessage(err), 'error'))
      .finally(() => setPlansLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId]);

  useEffect(() => { loadBase(); }, []);

  const selectedExam = exams.find((e) => e.id === Number(examId));
  const createPlan = async () => {
    if (!examId) { setError('Select an exam.'); return; }
    setError('');
    setCreating(true);
    try {
      const res = await api.post('/admin/seating/plans', { exam_id: Number(examId), mode });
      const planId = res.data.planId;
      showToast(mode === 'toast'
        ? `Toast seating saved for ${res.data.studentCount} students (${res.data.spareSystemCount} spare). Download faculty PDF, then Lock Seating.`
        : `Normal seating saved for ${res.data.studentCount} students (${res.data.spareSystemCount} spare). Next: Lock Seating.`);
      const detail = await api.get(`/admin/seating/plans/${planId}`);
      setActivePlan(detail.data.plan);
      setActiveAssignments(detail.data.assignments);
      const refreshed = await api.get(`/admin/seating/plans?examId=${examId}`);
      setPlans(refreshed.data.plans);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const lockPlan = async () => {
    if (!activePlan) return;
    setLocking(true);
    setError('');
    try {
      await api.post(`/admin/seating/plans/${activePlan.id}/lock`);
      showToast('Seating ready. Next: Exams → Start Kiosk.');
      const detail = await api.get(`/admin/seating/plans/${activePlan.id}`);
      setActivePlan(detail.data.plan);
      setActiveAssignments(detail.data.assignments);
      const refreshed = await api.get(`/admin/seating/plans?examId=${examId}`);
      setPlans(refreshed.data.plans);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setLocking(false);
    }
  };

  const downloadPdf = async () => {
    if (!activePlan || downloading) return;
    setDownloading(true);
    try {
      const res = await api.get(`/admin/seating/plans/${activePlan.id}/pdf`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a'); a.href = url; a.download = `seating-plan-${activePlan.id}.pdf`; a.click();
      URL.revokeObjectURL(url);
      showToast('Faculty seating PDF downloaded.');
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setDownloading(false); }
  };

  const regeneratePlan = async () => {
    if (!activePlan || regenerating) return;
    setRegenerating(true);
    try {
      await api.post(`/admin/seating/plans/${activePlan.id}/regenerate`, {});
      showToast('Seating plan regenerated.');
      const detail = await api.get(`/admin/seating/plans/${activePlan.id}`);
      setActivePlan(detail.data.plan); setActiveAssignments(detail.data.assignments);
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setRegenerating(false); }
  };

  const viewPlan = async (plan: SeatingPlan) => {
    setError('');
    try {
      const detail = await api.get(`/admin/seating/plans/${plan.id}`);
      setActivePlan(detail.data.plan);
      setActiveAssignments(detail.data.assignments);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  };

  const deletePlan = async (planId: number) => {
    try {
      await api.delete(`/admin/seating/plans/${planId}`);
      showToast('Plan deleted.');
      if (activePlan?.id === planId) { setActivePlan(null); setActiveAssignments([]); }
      const r = await api.get(`/admin/seating/plans?examId=${examId}`);
      setPlans(r.data.plans);
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const publishedExams = exams; // seating can be prepared before Publish (recommended) or fixed after

  if (loading) return <SkeletonRows rows={6} />;
  if (loadError) return <ErrorState description={loadError} onRetry={loadBase} />;

  return (
    <div className="page-section">
      <div className="page-header">
        <h1 className="page-title">Seating Plans</h1>
        <p className="page-subtitle">Optional: choose Normal or Toast and lock. Or skip — Start Kiosk prepares Normal seating automatically.</p>
      </div>

      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200/30 rounded-lg px-3 py-2">{error}</div>}

      <div className="card p-2 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="seating-exam">Step 1 · Exam</label>
            <select id="seating-exam" className="input" value={examId} onChange={(e) => { setExamId(e.target.value); setActivePlan(null); setActiveAssignments([]); }}>
              <option value="">{exams.length === 0 ? 'No exams yet — create one on the Exams page' : 'Select exam'}</option>
              {publishedExams.map((e) => (
                <option key={e.id} value={e.id}>
                  {displayExamTitle(e)} — {examStageLabel(e)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="seating-mode">Step 2 · Seating mode (automatic)</label>
            <select id="seating-mode" className="input" value={mode} onChange={(e) => setMode(e.target.value as 'normal' | 'toast')}>
              <option value="normal">Normal — roll-number order → registered system order</option>
              <option value="toast">Toast — random systems (+ faculty PDF)</option>
            </select>
          </div>
        </div>
        <div className="rounded-lg bg-brand-50 border border-brand-100 px-3 py-2 text-sm text-brand-900">
          {mode === 'normal'
            ? 'Normal: every active student in the exam class is assigned automatically in roll-number order to approved systems in physical row → seat → system-number order. No manual system selection.'
            : 'Toast: every active student in the exam class is assigned randomly to approved systems. Download the faculty PDF to announce each student’s system.'}
          {' '}Approved PCs: <b>{approvedDevices.length}</b> ({approvedDevices.filter((d) => d.online).length} approved PCs online ·{' '}
          {approvedDevices.filter((d) => d.online && d.system_number?.trim() && d.lab_row && d.lab_seat).length} ready to use).
          Extra ready systems stay as spares if a PC gets stuck.
          {selectedExam?.class_name ? <> Exam class: <b>{selectedExam.class_name}</b>.</> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className={activePlan?.status === 'draft' ? 'btn-secondary' : 'btn-primary'} onClick={createPlan} disabled={creating || !examId || approvedDevices.length === 0}>
            {creating ? 'Assigning…' : mode === 'toast' ? 'Generate Toast Seating' : 'Generate Normal Seating'}
          </button>
          {!examId && <span className="text-xs text-gray-400">Select an exam first.</span>}
          {examId && approvedDevices.length === 0 && (
            <span className="text-xs text-amber-700">No approved systems yet — approve lab PCs in Laboratory first.</span>
          )}
        </div>
      </div>

      {activePlan && (
        <div className="card p-2 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="font-semibold text-gray-900">Seating Plan #{activePlan.id}</h3>
              <p className="text-sm text-gray-500">
                {exams.find((e) => e.id === activePlan.exam_id)?.title || `Exam ${activePlan.exam_id}`} · {activePlan.mode === 'random' ? 'Toast (random)' : 'Normal (roll order)'} · {activePlan.status === 'locked' ? 'Locked' : 'Draft'} · {activeAssignments.length} student{activeAssignments.length !== 1 ? 's' : ''}
                {activePlan.locked_at ? ` · Locked ${activePlan.locked_at}` : ''}
              </p>
            </div>
            <div className="flex gap-2">
              {activePlan.status === 'draft' && (<>
                <button className="btn-secondary btn-sm" onClick={() => setConfirmAction({ kind: 'regenerate' })} disabled={regenerating}>{regenerating ? 'Regenerating…' : 'Regenerate'}</button>
                <button className="btn-primary btn-sm" onClick={() => setConfirmAction({ kind: 'lock' })} disabled={locking}>
                  {locking ? 'Locking…' : 'Lock Seating'}
                </button>
              </>)}
              <button className="btn-secondary btn-sm" onClick={downloadPdf} disabled={downloading}>{downloading ? 'Downloading…' : 'Faculty Seating PDF'}</button>
            </div>
          </div>

          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>Seat</th>
                  <th>Student</th>
                  <th>Registration no.</th>
                  <th>Assigned System</th>
                </tr>
              </thead>
              <tbody>
                {activeAssignments.map((a) => (
                  <tr key={a.id}>
                    <td>{a.seat_position}</td>
                    <td>{a.surname} {a.first_name}</td>
                    <td className="font-mono text-xs">{a.admission_number}</td>
                    <td className="font-semibold">{a.system_number || a.hostname || a.device_id.slice(0, 12)}{a.lab_row ? ` (Row ${a.lab_row}, Seat ${a.lab_seat || '-'})` : ''}</td>
                  </tr>
                ))}
                {activeAssignments.length === 0 && (
                  <tr><td colSpan={4} className="py-8 text-center text-gray-400">No assignments.</td></tr>
                )}
              </tbody>
            </table>
          </div>

        </div>
      )}

      {examId && plansLoading && <p className="text-sm text-gray-400">Loading existing seating plans…</p>}
      {examId && !plansLoading && plans.length === 0 && (
        <p className="text-sm text-gray-400">No seating plan for this exam yet. Generate one above.</p>
      )}
      {plans.length > 0 && (
        <div className="table-container">
          <table className="table">
            <thead>
              <tr>
                <th>Plan ID</th>
                <th>Mode</th>
                <th>Status</th>
                <th>Created</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.id}>
                  <td>#{p.id}</td>
                  <td><span className="badge-neutral">{p.mode === 'random' ? 'Toast' : 'Normal'}</span></td>
                  <td>
                    <span className={p.status === 'locked' ? 'badge-success' : 'badge-warning'}>
                      <span className={p.status === 'locked' ? 'status-dot-green' : 'status-dot-amber'} aria-hidden="true" />
                      {p.status === 'locked' ? 'Locked' : 'Draft'}
                    </span>
                  </td>
                  <td className="text-xs">{p.created_at}</td>
                  <td className="text-right">
                    <div className="flex justify-end gap-2">
                      <button className="btn-ghost btn-sm" onClick={() => viewPlan(p)}>View</button>
                      {p.status === 'draft' && (
                        <button className="btn-ghost btn-sm text-red-700" onClick={() => setConfirmAction({ kind: 'delete', planId: p.id })}>Delete</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmDialog
        open={!!confirmAction}
        title={confirmAction?.kind === 'lock' ? 'Lock seating?' : confirmAction?.kind === 'regenerate' ? 'Regenerate seating?' : 'Delete seating plan?'}
        message={
          confirmAction?.kind === 'lock'
            ? 'Locking freezes these assignments. You cannot regenerate or delete a locked plan. Next: Start Kiosk on the Exams page.'
            : confirmAction?.kind === 'regenerate'
              ? 'Regenerating replaces every current assignment in this draft plan. Students may get different systems.'
              : 'Delete this draft seating plan? Its assignments will be removed. This cannot be undone.'
        }
        confirmLabel={confirmAction?.kind === 'lock' ? 'Lock Seating' : confirmAction?.kind === 'regenerate' ? 'Regenerate' : 'Delete'}
        danger={confirmAction?.kind !== 'lock'}
        busy={locking || regenerating}
        onConfirm={async () => {
          const action = confirmAction;
          setConfirmAction(null);
          if (!action) return;
          if (action.kind === 'lock') await lockPlan();
          else if (action.kind === 'regenerate') await regeneratePlan();
          else if (action.planId) await deletePlan(action.planId);
        }}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}
