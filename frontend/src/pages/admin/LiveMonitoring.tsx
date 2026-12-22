import { useCallback, useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import api, { getAdminToken } from '../../api/client';
import Modal from '../../components/Modal';

// Live monitoring + projector mode.
// The teacher sees every student writing right now: progress, time left,
// tab-switch flags and disconnections. Flags are evidence for the teacher
// to review — never automatic punishment.
// Projector mode shows big counts and alerts only (admission numbers,
// no names), safe to put on the lab projector.

interface LiveExam {
  id: number;
  title: string;
  attempt_count: number;
  in_progress_count: number;
}

interface LiveStudent {
  attempt_id: number;
  status: string;
  admission_number: string;
  name: string;
  answered_count: number;
  flagged_count: number;
  total_questions: number | null;
  tab_switch_count: number;
  remaining_seconds: number;
  stale: boolean;
  device_id: string | null;
  current_difficulty?: string;
  difficulty_reached?: string;
}

interface LiveEvent {
  id: number;
  type: string;
  detail: string | null;
  created_at: string;
  admission_number: string | null;
  surname: string | null;
  first_name: string | null;
}

interface Snapshot {
  exam: { id: number; title: string; duration_minutes: number; adaptive?: number };
  summary: { total: number; in_progress: number; submitted: number; flagged: number; stale: number };
  students: LiveStudent[];
  events: LiveEvent[];
}

const EVENT_LABELS: Record<string, string> = {
  exam_started: 'Started the exam',
  exam_submitted: 'Submitted',
  exam_auto_submitted: 'Auto-submitted (time up)',
  tab_switch: 'Left the exam window',
  cctv_phone: 'Phone detected on CCTV',
  cctv_person: 'Person detected on CCTV',
  cctv_object: 'CCTV detection',
  teacher_warning: 'Teacher warning sent',
  time_extended: 'Extra time granted',
  teacher_force_submit: 'Force-submitted by teacher',
};

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function LiveMonitoring() {
  const [exams, setExams] = useState<LiveExam[]>([]);
  const [examId, setExamId] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [projector, setProjector] = useState(false);
  const [error, setError] = useState('');
  const [control, setControl] = useState<{ attemptId: number; name: string; action: 'warn' | 'extend' | 'force-submit' } | null>(null);
  const [controlReason, setControlReason] = useState('');
  const [controlMessage, setControlMessage] = useState('Please focus on your exam.');
  const [controlMinutes, setControlMinutes] = useState(5);
  const [controlBusy, setControlBusy] = useState(false);

  const runControl = async () => {
    if (!control || !controlReason.trim()) return;
    setControlBusy(true);
    try {
      await api.post(`/admin/live/attempts/${control.attemptId}/${control.action}`, {
        reason: controlReason.trim(),
        message: controlMessage,
        minutes: controlMinutes,
      });
      setControl(null);
      setControlReason('');
      if (examId) loadSnapshot(examId);
    } catch {
      setError('Action failed. Check the reason and try again.');
    } finally {
      setControlBusy(false);
    }
  };
  const projectorRef = useRef<HTMLDivElement>(null);

  const loadSnapshot = useCallback(async (id: number) => {
    try {
      const res = await api.get(`/admin/live/exams/${id}`);
      setSnapshot(res.data);
      setError('');
    } catch {
      setError('Could not load live data. Retrying…');
    }
  }, []);

  useEffect(() => {
    api.get('/admin/live/exams').then((res) => {
      const list: LiveExam[] = res.data.exams || [];
      setExams(list);
      if (list.length && examId === null) {
        const active = list.find((e) => e.in_progress_count > 0) || list[0];
        setExamId(active.id);
      }
    }).catch(() => setError('Could not load exams.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!examId) return;
    loadSnapshot(examId);
    const interval = setInterval(() => loadSnapshot(examId), 3000);
    return () => clearInterval(interval);
  }, [examId, loadSnapshot]);

  // Instant alerts over the socket; polling above keeps the grid fresh.
  useEffect(() => {
    if (!examId) return;
    const socket: Socket = io('/', { path: '/socket.io' });
    socket.on('connect', () => socket.emit('admin:identify', { token: getAdminToken() }));
    socket.on('live:event', (event: { exam_id: number }) => {
      if (event.exam_id === examId) loadSnapshot(examId);
    });
    return () => { socket.disconnect(); };
  }, [examId, loadSnapshot]);

  const toggleProjector = async () => {
    if (!projector) {
      setProjector(true);
    } else {
      setProjector(false);
      try { await document.exitFullscreen(); } catch { /* already exited */ }
    }
  };

  useEffect(() => {
    const onChange = () => { if (!document.fullscreenElement) setProjector(false); };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  useEffect(() => {
    if (projector && projectorRef.current) {
      projectorRef.current.requestFullscreen().catch(() => {});
    }
  }, [projector]);

  const summary = snapshot?.summary;

  if (projector && snapshot && summary) {
    const alerts = snapshot.events.filter((e) => e.type === 'tab_switch').slice(0, 5);
    return (
      <div ref={projectorRef} className="fixed inset-0 bg-navy-950 text-white flex flex-col p-10 overflow-auto">
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-brand-300 text-sm font-semibold uppercase tracking-widest">Examination in progress</div>
            <h1 className="text-5xl font-bold mt-2">{snapshot.exam.title}</h1>
          </div>
          <button className="btn-secondary" onClick={toggleProjector}>Exit projector mode</button>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 mt-10">
          {[
            { label: 'Writing now', value: summary.in_progress },
            { label: 'Submitted', value: summary.submitted },
            { label: 'Total students', value: summary.total },
            { label: 'Flagged', value: summary.flagged },
          ].map((c) => (
            <div key={c.label} className="rounded-2xl bg-white/10 border border-white/10 p-8 text-center">
              <div className="text-7xl font-bold">{c.value}</div>
              <div className="text-brand-200 mt-2 text-lg">{c.label}</div>
            </div>
          ))}
        </div>
        <div className="mt-10">
          <h2 className="text-2xl font-semibold mb-4">Recent alerts</h2>
          {alerts.length === 0 ? (
            <p className="text-brand-200 text-xl">No alerts. The room is quiet.</p>
          ) : (
            <ul className="space-y-3">
              {alerts.map((e) => (
                <li key={e.id} className="rounded-xl bg-amber-500/20 border border-amber-400/40 px-6 py-4 text-2xl">
                  {e.admission_number || 'Student'} — left the exam window
                  <span className="text-brand-200 text-lg ml-3">{e.created_at}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="mt-auto pt-10 text-brand-300 text-lg">
          Please remain seated and keep your eyes on your own screen. Raise your hand if you need help.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Live Monitoring</h1>
          <p className="page-subtitle">Every student writing right now — progress, time left and flags, updated live.</p>
        </div>
        <div className="flex gap-2 items-center">
          <select
            className="input"
            value={examId ?? ''}
            onChange={(e) => setExamId(Number(e.target.value))}
            aria-label="Select exam"
          >
            {exams.length === 0 && <option value="">No published exams</option>}
            {exams.map((e) => (
              <option key={e.id} value={e.id}>
                {e.title} ({e.in_progress_count} writing)
              </option>
            ))}
          </select>
          <button className="btn-primary" onClick={toggleProjector} disabled={!snapshot}>
            Projector mode
          </button>
        </div>
      </div>

      {error && <div className="card p-4 text-amber-700 bg-amber-50">{error}</div>}

      {summary && summary.total > 0 && summary.in_progress === 0 && summary.submitted >= summary.total && examId !== null && (
        <div className="card p-4 flex flex-wrap items-center justify-between gap-3 bg-emerald-50 border-emerald-200">
          <div className="text-emerald-800 font-medium">
            Everyone has submitted. End the exam to close kiosk mode on all systems.
          </div>
          <button
            className="btn-primary"
            onClick={async () => {
              try {
                await api.post('/admin/kiosks/stop', { examId });
                if (examId) loadSnapshot(examId);
              } catch (err: any) { setError(err?.response?.data?.error || 'Could not end the exam.'); }
            }}
          >
            End exam &amp; close all kiosks
          </button>
        </div>
      )}

      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 animate-slide-in-up">
          {[
            { label: 'Writing now', value: summary.in_progress, accent: 'card-accent-green', dot: 'status-dot-green' },
            { label: 'Submitted', value: summary.submitted, accent: 'card-accent-blue', dot: 'status-dot-blue' },
            { label: 'Total', value: summary.total, accent: 'card-accent-blue', dot: 'status-dot-blue' },
            { label: 'Flagged (tab switch)', value: summary.flagged, accent: 'card-accent-amber', dot: 'status-dot-amber' },
            { label: 'No signal', value: summary.stale, accent: 'card-accent-amber', dot: 'status-dot-amber' },
          ].map((c) => (
            <div key={c.label} className={`stat-card ${c.accent}`}>
              <div className="flex items-center gap-2"><span className={c.dot} aria-hidden="true" /><span className="stat-label">{c.label}</span></div>
              <div className="stat-value mt-1.5">{c.value}</div>
            </div>
          ))}
        </div>
      )}

      <div className="grid lg:grid-cols-3 gap-5 items-start">
        {/* Student grid — one card per seat, colour-coded by state.
            Colour is never the only signal: every state also has a text label. */}
        <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {(snapshot?.students || []).map((s) => {
            const submitted = s.status !== 'in_progress';
            const cardClass = submitted
              ? 'student-card-submitted'
              : s.stale
                ? 'student-card-offline'
                : s.tab_switch_count > 0
                  ? 'student-card-flagged'
                  : 'student-card-writing';
            const dot = submitted ? 'status-dot-grey' : s.stale ? 'status-dot-amber' : s.tab_switch_count > 0 ? 'status-dot-amber' : 'status-dot-green';
            const statusText = submitted ? 'Submitted' : s.stale ? 'No signal' : s.tab_switch_count > 0 ? 'Writing · flagged' : 'Writing';
            return (
              <div key={s.attempt_id} className={cardClass}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 truncate">{s.name}</div>
                    <div className="text-slate-400 font-mono">{s.admission_number}</div>
                  </div>
                  <span className="badge-neutral shrink-0">
                    <span className={dot} aria-hidden="true" />{statusText}
                  </span>
                </div>
                <div className="mt-2 space-y-0.5">
                  <div>{s.answered_count}/{s.total_questions ?? '—'} answered{s.flagged_count > 0 ? ` · ${s.flagged_count} marked` : ''}</div>
                  {snapshot?.exam?.adaptive && <div className="capitalize">Level: {s.current_difficulty || '—'}</div>}
                  <div className="font-mono">{submitted ? '—' : formatTime(s.remaining_seconds)} left</div>
                  <div className={s.tab_switch_count > 0 ? 'text-amber-700 font-medium' : 'text-slate-400'}>
                    {s.tab_switch_count > 0 ? `${s.tab_switch_count} tab switch${s.tab_switch_count > 1 ? 'es' : ''}` : 'No flags'}
                  </div>
                </div>
                {!submitted && (
                  <div className="flex flex-wrap gap-1.5 mt-3 pt-2 border-t border-slate-100">
                    <button className="btn-secondary btn-sm" onClick={() => setControl({ attemptId: s.attempt_id, name: s.name, action: 'warn' })}>Warn</button>
                    <button className="btn-secondary btn-sm" onClick={() => setControl({ attemptId: s.attempt_id, name: s.name, action: 'extend' })}>+ Time</button>
                    <button className="btn-danger btn-sm" onClick={() => setControl({ attemptId: s.attempt_id, name: s.name, action: 'force-submit' })}>Submit</button>
                  </div>
                )}
              </div>
            );
          })}
          {snapshot && snapshot.students.length === 0 && (
            <div className="card p-6 text-slate-400 text-sm sm:col-span-2 xl:col-span-3">No students have started this exam yet.</div>
          )}
        </div>

        <div className="card p-4">
          <h2 className="font-semibold mb-3">Live feed</h2>
          <ul className="space-y-3 text-sm">
            {(snapshot?.events || []).slice(0, 30).map((e) => (
              <li key={e.id} className={e.type === 'tab_switch' || e.type.startsWith('cctv_') ? 'text-amber-700' : 'text-slate-600'}>
                <span className="font-medium">
                  {[e.surname, e.first_name].filter(Boolean).join(' ') || e.admission_number || 'Student'}
                </span>{' '}
                — {EVENT_LABELS[e.type] || e.type}
                <div className="text-slate-400 text-xs">{e.created_at}</div>
              </li>
            ))}
            {snapshot && snapshot.events.length === 0 && (
              <li className="text-slate-400">Events will appear here as students start, submit or leave the exam window.</li>
            )}
          </ul>
          <p className="text-slate-400 text-xs mt-4">
            Flags are evidence for you to review, not proof of cheating. Talk to the student before acting on them.
          </p>
        </div>
      </div>

      <Modal
        open={!!control}
        onClose={() => setControl(null)}
        title={
          control
            ? `${control.action === 'warn' ? 'Warn student' : control.action === 'extend' ? 'Grant extra time' : 'Force-submit exam'} — ${control.name}`
            : ''
        }
        size="sm"
      >
        {control && (
          <div className="space-y-4">
            {control.action === 'warn' && (
              <div>
                <label className="label">Message shown to student</label>
                <input className="input" value={controlMessage} onChange={(e) => setControlMessage(e.target.value)} />
              </div>
            )}
            {control.action === 'extend' && (
              <div>
                <label className="label">Extra minutes</label>
                <input className="input" type="number" min={1} max={120} value={controlMinutes}
                  onChange={(e) => setControlMinutes(Number(e.target.value))} />
              </div>
            )}
            <div>
              <label className="label label-required">Reason (recorded in audit log)</label>
              <input className="input" value={controlReason} onChange={(e) => setControlReason(e.target.value)}
                placeholder="e.g. Talking to neighbour / power cut in lab" />
            </div>
            <div className="flex gap-2 justify-end">
              <button className="btn-ghost" onClick={() => setControl(null)}>Cancel</button>
              <button
                className={control.action === 'force-submit' ? 'btn-danger' : 'btn-primary'}
                disabled={controlBusy || !controlReason.trim()}
                onClick={runControl}
              >
                {controlBusy ? 'Working…' : 'Confirm'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
