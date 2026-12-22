import { useCallback, useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import api, { getAdminToken } from '../../api/client';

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
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {[
            { label: 'Writing now', value: summary.in_progress },
            { label: 'Submitted', value: summary.submitted },
            { label: 'Total', value: summary.total },
            { label: 'Flagged (tab switch)', value: summary.flagged },
            { label: 'Disconnected?', value: summary.stale },
          ].map((c) => (
            <div key={c.label} className="card p-4 text-center">
              <div className="text-3xl font-bold">{c.value}</div>
              <div className="text-slate-500 text-sm mt-1">{c.label}</div>
            </div>
          ))}
        </div>
      )}

      <div className="grid lg:grid-cols-3 gap-5 items-start">
        <div className="card overflow-x-auto lg:col-span-2">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 text-slate-600">
                <th className="text-left p-3">Student</th>
                <th className="text-left p-3">Status</th>
                <th className="text-left p-3">Progress</th>
                <th className="text-left p-3">Time left</th>
                <th className="text-left p-3">Flags</th>
                <th className="text-left p-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {(snapshot?.students || []).map((s) => (
                <tr key={s.attempt_id} className="border-t border-slate-100">
                  <td className="p-3">
                    <div className="font-medium">{s.name}</div>
                    <div className="text-slate-400 text-xs">{s.admission_number}</div>
                  </td>
                  <td className="p-3">
                    {s.status === 'in_progress' ? (
                      s.stale
                        ? <span className="text-amber-600 font-medium">No signal</span>
                        : <span className="text-emerald-600 font-medium">Writing</span>
                    ) : (
                      <span className="text-slate-500">Submitted</span>
                    )}
                  </td>
                  <td className="p-3">
                    {s.answered_count}/{s.total_questions ?? '—'} answered
                    {s.flagged_count > 0 && <span className="text-slate-400"> · {s.flagged_count} marked</span>}
                    {snapshot?.exam?.adaptive ? <span className="text-brand-700 capitalize"> · {s.current_difficulty} level</span> : null}
                  </td>
                  <td className="p-3 font-mono">{s.status === 'in_progress' ? formatTime(s.remaining_seconds) : '—'}</td>
                  <td className="p-3">
                    {s.tab_switch_count > 0
                      ? <span className="text-amber-600 font-medium">{s.tab_switch_count} tab switch{s.tab_switch_count > 1 ? 'es' : ''}</span>
                      : <span className="text-slate-400">None</span>}
                  </td>
                  <td className="p-3">
                    {s.status === 'in_progress' ? (
                      <div className="flex gap-1">
                        <button className="btn-ghost text-xs !px-2 !py-1" onClick={() => setControl({ attemptId: s.attempt_id, name: s.name, action: 'warn' })}>Warn</button>
                        <button className="btn-ghost text-xs !px-2 !py-1" onClick={() => setControl({ attemptId: s.attempt_id, name: s.name, action: 'extend' })}>+Time</button>
                        <button className="btn-ghost text-xs !px-2 !py-1 text-red-600" onClick={() => setControl({ attemptId: s.attempt_id, name: s.name, action: 'force-submit' })}>Submit</button>
                      </div>
                    ) : <span className="text-slate-300">—</span>}
                  </td>
                </tr>
              ))}
              {snapshot && snapshot.students.length === 0 && (
                <tr><td className="p-4 text-slate-400" colSpan={5}>No students have started this exam yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="card p-4">
          <h2 className="font-semibold mb-3">Live feed</h2>
          <ul className="space-y-3 text-sm">
            {(snapshot?.events || []).slice(0, 30).map((e) => (
              <li key={e.id} className={e.type === 'tab_switch' ? 'text-amber-700' : 'text-slate-600'}>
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

      {control && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 px-4">
          <div className="card p-6 max-w-md w-full">
            <h3 className="font-semibold text-slate-900 capitalize">
              {control.action === 'warn' ? 'Warn student' : control.action === 'extend' ? 'Grant extra time' : 'Force-submit exam'} — {control.name}
            </h3>
            {control.action === 'warn' && (
              <div className="mt-3">
                <label className="label">Message shown to student</label>
                <input className="input" value={controlMessage} onChange={(e) => setControlMessage(e.target.value)} />
              </div>
            )}
            {control.action === 'extend' && (
              <div className="mt-3">
                <label className="label">Extra minutes</label>
                <input className="input" type="number" min={1} max={120} value={controlMinutes}
                  onChange={(e) => setControlMinutes(Number(e.target.value))} />
              </div>
            )}
            <div className="mt-3">
              <label className="label">Reason (recorded in audit log) *</label>
              <input className="input" value={controlReason} onChange={(e) => setControlReason(e.target.value)}
                placeholder="e.g. Talking to neighbour / power cut in lab" />
            </div>
            <div className="flex gap-2 mt-5">
              <button className="btn-secondary flex-1" onClick={() => setControl(null)}>Cancel</button>
              <button className="btn-primary flex-1" disabled={controlBusy || !controlReason.trim()} onClick={runControl}>
                {controlBusy ? 'Working…' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
