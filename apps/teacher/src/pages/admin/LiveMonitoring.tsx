import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import api, { apiErrorMessage, getAdminToken } from '../../api/client';
import Modal from '../../components/Modal';
import ConfirmDialog from '../../components/ConfirmDialog';
import { EmptyState, SkeletonRows } from '../../components/ui';
import { useToast } from '../../context/ToastContext';
import { Link } from 'react-router-dom';
import { displayExamTitle } from '../../utils/examSelection';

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
  flow_state?: string | null;
  is_published?: number;
  is_released?: number;
}
interface SpareDevice {
  device_id: string;
  system_number: string | null;
  hostname: string | null;
  lab_row: number | null;
  lab_seat: number | null;
  online: boolean;
}

interface LiveStudent {
  attempt_id: number | null;
  student_id: number;
  status: string;
  presence_status: string;
  system_number: string | null;
  hostname: string | null;
  lab_row: number | null;
  lab_seat: number | null;
  device_online: boolean;
  system_flagged: boolean;
  flag_reasons: string[];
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
  identity_status?: 'confirmed' | 'absent' | 'not_confirmed';
  identity_confirmed_at?: string | null;
  absent?: boolean;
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
  exam: { id: number; title: string; duration_minutes: number; adaptive?: number; flow_state?: string; is_paused?: boolean; paused_at?: string | null; pause_reason?: string | null };
  summary: { total: number; in_progress: number; submitted: number; flagged: number; stale: number; waiting: number; online?: number; system_flagged: number; spare_systems: number; absent?: number; expected_present?: number; confirmed?: number; not_confirmed?: number };
  students: LiveStudent[];
  spareDevices: SpareDevice[];
  events: LiveEvent[];
}

const EVENT_LABELS: Record<string, string> = {
  exam_started: 'Started the exam',
  exam_submitted: 'Submitted',
  exam_auto_submitted: 'Auto-submitted (time up)',
  tab_switch: 'Left the exam window',
  cctv_phone: 'Phone detected on CCTV — review',
  cctv_person: 'Person detected on CCTV',
  cctv_person_count: 'Person count mismatch on CCTV — review',
  cctv_leaving: 'Standing/leaving proxy (door zone) — review',
  cctv_wandering: 'Wandering proxy (crossed zones) — review',
  cctv_teacher_desk: 'Teacher-desk movement on CCTV — review',
  cctv_object: 'CCTV detection — review',
  teacher_warning: 'Teacher warning sent',
  time_extended: 'Extra time granted',
  teacher_force_submit: 'Force-submitted by teacher',
  exam_paused: 'Exam paused by teacher',
  exam_resumed: 'Exam resumed by teacher',
  system_reassigned: 'Moved to spare system',
  identity_confirmed: 'Present in lobby on assigned system',
  marked_absent: 'Marked absent by faculty',
  absent_undone: 'Absent mark removed by faculty',
};

// Older exams may have no flow_state: released = live, published =
// seating published, otherwise draft (same rule as the backend).
function flowOf(e: { flow_state?: string | null; is_published?: number; is_released?: number }): string {
  return e.flow_state || (e.is_released ? 'live' : e.is_published ? 'seating_published' : 'draft');
}
const FLOW_LABELS: Record<string, string> = {
  live: 'Live', kiosk_lobby: 'Kiosk lobby', seating_published: 'Seating published',
  ended: 'Ended', draft: 'Draft — not started',
};
const isMockAlert = (e: any) => e?.source === 'mock';

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function LiveMonitoring() {
  const { showToast } = useToast();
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
  const [searchParams] = useSearchParams();
  const [reassign, setReassign] = useState<LiveStudent | null>(null);
  const [reassignDeviceId, setReassignDeviceId] = useState('');
  const [reassignReason, setReassignReason] = useState('System stuck / not responding');
  const [reassignBusy, setReassignBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [cctvAlerts, setCctvAlerts] = useState<any[]>([]);
  const [cctvPopup, setCctvPopup] = useState<any | null>(null);
  const [examsLoading, setExamsLoading] = useState(true);
  const [studentSearch, setStudentSearch] = useState('');
  const [studentFilter, setStudentFilter] = useState<'all' | 'writing' | 'submitted' | 'flagged' | 'offline' | 'waiting' | 'absent' | 'not_confirmed'>('all');
  const [studentPage, setStudentPage] = useState(1);
  const [absentBusy, setAbsentBusy] = useState<number | null>(null);
  const [endExamOpen, setEndExamOpen] = useState(false);
  const [endingExam, setEndingExam] = useState(false);
  const cctvSettingsRef = useRef({ sound_enabled: true, popup_enabled: true });
  const seenCctvRef = useRef<Set<number>>(new Set());

  const controlInvalid =
    !controlReason.trim() ||
    (control?.action === 'warn' && !controlMessage.trim()) ||
    (control?.action === 'extend' && (!Number.isInteger(controlMinutes) || controlMinutes < 1 || controlMinutes > 120));

  const runControl = async () => {
    if (!control || controlInvalid || controlBusy) return;
    setControlBusy(true);
    try {
      await api.post(`/admin/live/attempts/${control.attemptId}/${control.action}`, {
        reason: controlReason.trim(),
        message: controlMessage,
        minutes: controlMinutes,
      });
      showToast(control.action === 'warn' ? `Warning sent to ${control.name}.` : control.action === 'extend' ? `${controlMinutes} extra minute(s) granted to ${control.name}.` : `${control.name}'s exam was force-submitted.`);
      setControl(null);
      setControlReason('');
      if (examId) loadSnapshot(examId);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setControlBusy(false);
    }
  };
  const runReassign = async () => {
    if (!reassign || !examId || !reassignReason.trim()) return;
    if (!snapshot?.spareDevices?.length) {
      setError('No spare approved online system is available. Connect/approve a spare PC in Laboratory, keep its kiosk agent running, then try again.');
      return;
    }
    setReassignBusy(true);
    try {
      const res = await api.post(`/admin/live/exams/${examId}/reassign-system`, {
        student_id: reassign.student_id,
        new_device_id: reassignDeviceId || snapshot.spareDevices[0].device_id,
        reason: reassignReason.trim(),
      });
      setNotice(res.data.message);
      showToast(res.data.message || 'Student moved to spare system.');
      setReassign(null);
      loadSnapshot(examId);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setReassignBusy(false);
    }
  };
  const toggleAbsent = async (s: LiveStudent) => {
    if (!examId || absentBusy !== null) return;
    setAbsentBusy(s.student_id);
    try {
      const res = await api.post(`/admin/live/exams/${examId}/students/${s.student_id}/absent`, { absent: !s.absent });
      showToast(res.data.message || (s.absent ? 'Absent mark removed.' : 'Marked absent.'));
      loadSnapshot(examId);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setAbsentBusy(null);
    }
  };
  const [pauseBusy, setPauseBusy] = useState(false);
  const togglePause = async () => {
    if (!examId || !snapshot) return;
    const paused = !!snapshot.exam.is_paused;
    if (!paused && !window.confirm('Pause the exam for everyone? All timers freeze and answers lock until you resume. Students lose no time.')) return;
    setPauseBusy(true);
    try {
      const res = await api.post(`/exams/${examId}/${paused ? 'resume' : 'pause'}`, {});
      setNotice(res.data.message);
      loadSnapshot(examId);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setPauseBusy(false);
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
        const requested = Number(searchParams.get('examId') || searchParams.get('exam_id'));
        // Default to the exam actually in the lab. A draft is never
        // auto-selected — it would look like monitoring with nobody there.
        const active = requested ? list.find((e) => e.id === requested) : (list.find((e) => flowOf(e) === 'live')
          || list.find((e) => flowOf(e) === 'live')
          || list.find((e) => flowOf(e) === 'kiosk_lobby')
          || list.find((e) => e.in_progress_count > 0)
          || list.find((e) => flowOf(e) === 'seating_published')
          || list.find((e) => flowOf(e) === 'ended'));
        if (active) setExamId(active.id);
      }
    }).catch(() => setError('Could not load exams. Refresh the page to retry.'))
      .finally(() => setExamsLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadCctv = useCallback(async (announce = false) => {
    try {
      const [setup, ev] = await Promise.all([
        api.get('/cctv/setup'),
        api.get('/cctv/events?limit=10'),
      ]);
      cctvSettingsRef.current = setup.data.settings;
      const list = (ev.data.events || []).filter((e: any) => e.alert_type && e.alert_type !== 'person');
      setCctvAlerts(list);
      const newest = list[0];
      if (announce && newest && !seenCctvRef.current.has(newest.id) && !newest.acknowledged_at) {
        seenCctvRef.current.add(newest.id);
        if (cctvSettingsRef.current.popup_enabled) setCctvPopup(newest);
        if (cctvSettingsRef.current.sound_enabled) {
          try {
            const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
            const osc = ctx.createOscillator();
            osc.frequency.value = 880;
            osc.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.25);
          } catch { /* sound is best-effort */ }
        }
      } else if (newest) {
        seenCctvRef.current.add(newest.id);
      }
    } catch { /* CCTV is optional; live grid keeps working */ }
  }, []);

  useEffect(() => {
    loadCctv(false);
    const t = setInterval(() => loadCctv(true), 5000);
    return () => clearInterval(t);
  }, [loadCctv]);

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
    socket.on('cctv:event', () => loadCctv(true));
    return () => { socket.disconnect(); };
  }, [examId, loadSnapshot, loadCctv]);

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

  const visibleStudents = (snapshot?.students || []).filter((s) => {
    if (studentSearch.trim() &&
      !`${s.name} ${s.admission_number} ${s.system_number || ''} ${s.hostname || ''}`.toLowerCase().includes(studentSearch.trim().toLowerCase())) return false;
    if (studentFilter === 'submitted') return s.presence_status === 'submitted';
    if (studentFilter === 'flagged') return s.tab_switch_count > 0 || s.system_flagged || s.stale;
    if (studentFilter === 'offline') return !s.absent && s.presence_status !== 'submitted' && (!s.device_online || s.system_flagged);
    if (studentFilter === 'waiting') return !s.absent && s.status === 'not_started'
      && ['waiting_lobby', 'not_started', 'assigned', 'system_flagged'].includes(s.presence_status);
    if (studentFilter === 'absent') return !!s.absent;
    if (studentFilter === 'not_confirmed') return !s.absent && s.identity_status === 'not_confirmed';
    if (studentFilter === 'writing') return !!s.attempt_id && s.presence_status !== 'submitted';
    return true;
  });

  // Paginate the card grid (24/page): a full lab is 60+ cards re-rendered
  // every 3s poll. Page clamps as polling/filtering shrinks the list.
  const LIVE_PAGE_SIZE = 24;
  const liveMaxPage = Math.max(1, Math.ceil(visibleStudents.length / LIVE_PAGE_SIZE));
  const liveSafePage = Math.min(studentPage, liveMaxPage);
  const pagedStudents = visibleStudents.slice((liveSafePage - 1) * LIVE_PAGE_SIZE, liveSafePage * LIVE_PAGE_SIZE);

  if (projector && snapshot && summary) {
    const alerts = snapshot.events.filter((e) => e.type === 'tab_switch').slice(0, 5);
    return (
      <div ref={projectorRef} className="fixed inset-0 bg-gray-950 text-white flex flex-col p-10 overflow-auto overscroll-contain">
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-brand-300 text-sm font-semibold uppercase tracking-widest">Examination in progress</div>
            <h1 className="text-5xl font-bold mt-2">{displayExamTitle(snapshot.exam)}</h1>
          </div>
          <button className="btn-secondary" onClick={toggleProjector}>Exit projector mode</button>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 mt-10">
          {[
            { label: 'Writing now', value: summary.in_progress },
            { label: 'Submitted', value: summary.submitted },
            { label: 'Expected present', value: summary.expected_present ?? summary.total },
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
    <div className="page-section">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Live Monitor</h1>
          <p className="page-subtitle">Seated students, progress and flags. <a className="text-brand-600 hover:underline" href="/admin/lab-companion">Lab Companion</a> · <a className="text-brand-600 hover:underline" href="/admin/cctv">CCTV</a></p>
        </div>
        <div className="flex gap-2 items-center">
          <select
            className="input max-w-xs"
            value={examId ?? ''}
            onChange={(e) => { setSnapshot(null); setNotice(''); setStudentPage(1); setExamId(Number(e.target.value)); }}
            aria-label="Select exam"
            disabled={examsLoading || exams.length === 0}
          >
            {examsLoading && <option value="">Loading exams…</option>}
            {!examsLoading && exams.length === 0 && <option value="">No published exams</option>}
            {!examsLoading && exams.length > 0 && examId === null && (
              <option value="">Select an exam…</option>
            )}
            {exams.map((e) => (
              <option key={e.id} value={e.id}>
                {displayExamTitle(e)} — {FLOW_LABELS[flowOf(e)] || flowOf(e)} ({e.in_progress_count ?? '—'} writing)
              </option>
            ))}
          </select>
          {snapshot?.exam.flow_state === 'live' && (
            <button className={snapshot.exam.is_paused ? 'btn-primary' : 'btn-secondary'}
              onClick={togglePause} disabled={pauseBusy}>
              {pauseBusy ? 'Working…' : snapshot.exam.is_paused ? 'Resume Exam' : 'Pause Exam'}
            </button>
          )}
          {snapshot && ['kiosk_lobby','live','ended'].includes(snapshot.exam.flow_state || '') && (
            <button className="btn-secondary" disabled={endingExam} title="Close kiosk on all PCs; PCs return to Ready" onClick={async () => {
              if (!window.confirm('Stop kiosk on all systems? Answers/results stay saved and PCs return to Ready.')) return;
              setEndingExam(true);
              try { const res = await api.post(`/exams/${examId}/stop-kiosk`, {}); setNotice(res.data.message || 'Kiosks stopped.'); if (examId) loadSnapshot(examId); }
              catch (e:any) { setError(e?.response?.data?.error || 'Could not stop kiosks.'); }
              finally { setEndingExam(false); }
            }}>{endingExam ? 'Stopping…' : 'Stop Kiosk'}</button>
          )}
          <button className="btn-secondary" onClick={toggleProjector} disabled={!snapshot} title={!snapshot ? 'Select a live exam first' : undefined}>
            Projector mode
          </button>
        </div>
      </div>

      {snapshot?.exam.is_paused && (
        <div className="card p-3 flex flex-wrap items-center justify-between gap-3 bg-amber-50 border-amber-300">
          <div className="text-amber-900 font-medium">
            Exam paused{snapshot.exam.pause_reason ? ` — ${snapshot.exam.pause_reason}` : ''}.
            All student timers are frozen and answers are locked. Resume when the lab is ready; students get the paused time back.
          </div>
          <button className="btn-primary" onClick={togglePause} disabled={pauseBusy}>
            {pauseBusy ? 'Working…' : 'Resume Exam'}
          </button>
        </div>
      )}
      {error && (
        <div className="card p-3 flex items-center justify-between gap-3 text-amber-700 bg-amber-50 border-amber-200/30" role="alert">
          <span>{error}</span>
          <button className="btn-ghost btn-sm shrink-0" onClick={() => setError('')}>Dismiss</button>
        </div>
      )}
      {notice && (
        <div className="card p-3 flex items-center justify-between gap-3 text-emerald-700 bg-emerald-50 border-emerald-200/30" role="status">
          <span>{notice}</span>
          <button className="btn-ghost btn-sm shrink-0" onClick={() => setNotice('')}>Dismiss</button>
        </div>
      )}
      {examsLoading && <SkeletonRows rows={4} />}
      {!examsLoading && !error && exams.length === 0 && (
        <EmptyState title="No exams to monitor" description="Start Kiosk and start the kiosk lobby from the Exams page; the exam will appear here." actionLabel="Open Exams" actionTo="/admin/exams" />
      )}
      {!examsLoading && exams.length > 0 && examId === null && (
        <EmptyState title="No live or lobby exam right now" description="Only draft exams exist, so nothing was auto-selected. Start Kiosk and start the kiosk lobby from the Exams page, or pick an exam above to inspect it." actionLabel="Open Exams" actionTo="/admin/exams" />
      )}
      {!examsLoading && examId !== null && !snapshot && !error && <SkeletonRows rows={4} />}
      {snapshot && !['live', 'kiosk_lobby'].includes(snapshot.exam.flow_state || '') && (
        <div className="card p-3 text-sm text-amber-800 bg-amber-50 border-amber-200/30" role="status">
          This exam is <b>{FLOW_LABELS[snapshot.exam.flow_state || 'draft'] || snapshot.exam.flow_state}</b>, not
          live. Counts below are its saved state, not students writing now. Start the kiosk lobby / exam
          from the Exams page, or select the live exam above.
        </div>
      )}

      {summary && summary.total > 0 && summary.in_progress === 0 && (summary.expected_present ?? summary.total) > 0 && summary.submitted >= (summary.expected_present ?? summary.total) && examId !== null && (
        <div className="card p-3 flex flex-wrap items-center justify-between gap-3 bg-emerald-50 border-emerald-200/30">
          <div className="text-emerald-700 font-medium">
            Everyone has submitted. End the exam to close kiosk mode on all systems.
          </div>
          <button className="btn-primary" onClick={() => setEndExamOpen(true)} disabled={endingExam}>
            {endingExam ? 'Ending…' : 'End exam & close all kiosks'}
          </button>
        </div>
      )}

      {cctvPopup && (
        <div className={`card p-3 flex flex-wrap items-center justify-between gap-3 ${isMockAlert(cctvPopup) ? 'bg-blue-50 border-blue-300' : 'bg-amber-50 border-amber-300'}`} role="alert">
          <div className={`${isMockAlert(cctvPopup) ? 'text-blue-900' : 'text-amber-900'} font-medium min-w-0 break-words`}>
            {isMockAlert(cctvPopup) && <span className="badge-primary mr-2">TEST</span>}
            CCTV alert: {cctvPopup.detail || cctvPopup.label} ({cctvPopup.camera || 'camera'})
          </div>
          <div className="flex gap-2">
            <button className="btn-secondary btn-sm" onClick={async () => {
              try { await api.post(`/cctv/events/${cctvPopup.id}/acknowledge`); } catch { /* ignore */ }
              setCctvPopup(null); loadCctv(false);
            }}>Reviewed</button>
            <button className="btn-ghost btn-sm" onClick={() => setCctvPopup(null)}>Dismiss</button>
          </div>
        </div>
      )}

      {cctvAlerts.length > 0 && (
        <div className="card p-3">
          <div className="flex items-center justify-between mb-2">
            <h2 className="font-semibold text-gray-900">CCTV alerts</h2>
            <Link className="text-sm text-brand-600 hover:underline" to="/admin/cctv">CCTV</Link>
          </div>
          <ul className="divide-y divide-gray-100 text-sm">
            {cctvAlerts.slice(0, 5).map((e: any) => (
              <li key={e.id} className="py-2 flex items-center justify-between gap-3">
                <span className={`min-w-0 break-words ${e.acknowledged_at ? 'text-gray-400' : isMockAlert(e) ? 'text-blue-800' : 'text-amber-800 font-medium'}`}>
                  {isMockAlert(e) && <span className="badge-primary mr-2">TEST</span>}
                  {e.detail || e.label} · {e.camera || 'camera'}
                </span>
                <span className="text-xs text-gray-400 shrink-0">
                  {new Date(e.created_at.replace(' ', 'T') + 'Z').toLocaleTimeString()}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-5 xl:grid-cols-10 gap-3">
          {[
            { label: 'Present in lobby', value: summary.confirmed ?? '—', dot: 'status-dot-green' },
            { label: 'Not in lobby yet', value: summary.not_confirmed ?? '—', dot: 'status-dot-amber' },
            { label: 'Absent', value: summary.absent ?? '—', dot: 'status-dot-grey' },
            { label: 'Expected present', value: summary.expected_present ?? summary.total, dot: 'status-dot-blue' },
            { label: 'Writing now', value: summary.in_progress, dot: 'status-dot-green' },
            { label: 'Submitted', value: summary.submitted, dot: 'status-dot-blue' },
            { label: 'Flagged (tab switch)', value: summary.flagged, dot: 'status-dot-amber' },
            { label: 'Waiting / not started', value: summary.waiting, dot: 'status-dot-blue' },
            { label: 'Assigned PCs online', value: summary.online ?? '—', dot: 'status-dot-green' },
            { label: 'System flagged', value: summary.system_flagged, dot: 'status-dot-amber' },
            { label: 'Spare systems', value: summary.spare_systems, dot: 'status-dot-green' },
          ].map((c) => (
            <div key={c.label} className="card p-3">
              <div className="flex items-center gap-2"><span className={c.dot} aria-hidden="true" /><span className="stat-label">{c.label}</span></div>
              <div className="stat-value mt-1">{c.value}</div>
            </div>
          ))}
        </div>
      )}

      {snapshot && snapshot.students.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <input className="input max-w-xs" placeholder="Search name, registration no. or system…" aria-label="Search students" value={studentSearch} onChange={(e) => { setStudentSearch(e.target.value); setStudentPage(1); }} />
          <select className="input w-44" aria-label="Filter students by state" value={studentFilter} onChange={(e) => { setStudentFilter(e.target.value as typeof studentFilter); setStudentPage(1); }}>
            <option value="all">All students ({snapshot.students.length})</option>
            <option value="writing">Writing</option>
            <option value="submitted">Submitted</option>
            <option value="flagged">Flagged / system issue</option>
            <option value="offline">Offline / system not responding</option>
            <option value="waiting">Waiting / not started</option>
            <option value="not_confirmed">Not in lobby yet</option>
            <option value="absent">Absent</option>
          </select>
          {(studentSearch || studentFilter !== 'all') && (
            <>
              <span className="text-xs text-gray-400">{visibleStudents.length} shown</span>
              <button className="btn-ghost btn-sm" onClick={() => { setStudentSearch(''); setStudentFilter('all'); setStudentPage(1); }}>Clear filters</button>
            </>
          )}
        </div>
      )}

      {snapshot && (
      <div className="grid lg:grid-cols-3 gap-3 items-start">
        {/* Student grid — one card per seat, colour-coded by state.
            Colour is never the only signal: every state also has a text label. */}
        <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {pagedStudents.map((s) => {
            const submitted = s.presence_status === 'submitted';
            const cardClass = submitted
              ? 'student-card-submitted'
              : s.system_flagged || s.stale
                ? 'student-card-offline'
                : s.tab_switch_count > 0
                  ? 'student-card-flagged'
                  : 'student-card-writing';
            const dot = submitted ? 'status-dot-grey' : s.system_flagged || s.stale ? 'status-dot-amber' : s.tab_switch_count > 0 ? 'status-dot-amber' : 'status-dot-green';
            const statusText = submitted ? 'Submitted'
              : s.absent ? 'Absent'
              : s.presence_status === 'waiting_lobby' && s.identity_status === 'confirmed' ? 'Present — waiting in lobby'
              : s.system_flagged ? 'System flagged — see faculty'
              : s.presence_status === 'paused' ? 'Paused — timer frozen'
              : s.presence_status === 'waiting_lobby' ? 'Waiting in lobby'
              : s.presence_status === 'not_started' ? 'Not started / absent?'
              : s.presence_status === 'assigned' ? 'Assigned'
              : s.tab_switch_count > 0 ? 'Writing · flagged' : 'Writing';
            const canReassign = !submitted && ['kiosk_lobby', 'live'].includes(snapshot?.exam?.flow_state || '');
            return (
              <div key={s.student_id} className={cardClass}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-gray-900 truncate" title={s.name}>{s.name}</div>
                    <div className="text-gray-400 font-mono">{s.admission_number}</div>
                  </div>
                  <span className="badge-neutral shrink-0 whitespace-nowrap">
                    <span className={dot} aria-hidden="true" />{statusText}
                  </span>
                </div>
                <div className="mt-2 space-y-0.5">
                  <div className="font-semibold">{s.system_number || s.hostname || 'No system'}{s.lab_row ? ` · Row ${s.lab_row}, Seat ${s.lab_seat || '-'}` : ''} · {s.device_online ? 'Online' : 'Offline'}</div>
                  {s.flag_reasons?.map((reason) => (
                    <div key={reason} className="text-amber-700 font-medium">{reason}</div>
                  ))}
                  <div className={s.absent ? 'text-gray-500 font-medium' : s.identity_status === 'confirmed' ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                    {s.absent ? 'Absent (excluded from counts)' : s.identity_status === 'confirmed' ? 'Present in lobby' : 'Not in lobby yet'}
                  </div>
                  <div>{s.answered_count}/{s.total_questions ?? '—'} answered{s.flagged_count > 0 ? ` · ${s.flagged_count} marked` : ''}</div>
                  {snapshot?.exam?.adaptive && <div className="capitalize">Level: {s.current_difficulty || '—'}</div>}
                  <div className="font-mono">{submitted || !s.attempt_id ? '—' : formatTime(s.remaining_seconds)} left</div>
                  <div className={s.tab_switch_count > 0 ? 'text-amber-700 font-medium' : 'text-gray-400'}>
                    {s.tab_switch_count > 0 ? `${s.tab_switch_count} tab switch${s.tab_switch_count > 1 ? 'es' : ''}` : 'No flags'}
                  </div>
                </div>
                {(s.attempt_id && !submitted) || canReassign || !s.attempt_id ? (
                  <div className="flex flex-wrap gap-1.5 mt-3 pt-2 border-t border-gray-100">
                    {s.attempt_id && !submitted && <>
                      <button className="btn-secondary btn-sm" onClick={() => setControl({ attemptId: s.attempt_id!, name: s.name, action: 'warn' })}>Warn</button>
                      <button className="btn-secondary btn-sm" onClick={() => setControl({ attemptId: s.attempt_id!, name: s.name, action: 'extend' })}>+ Time</button>
                      <button className="btn-danger btn-sm" onClick={() => setControl({ attemptId: s.attempt_id!, name: s.name, action: 'force-submit' })}>Force submit</button>
                    </>}
                    {!s.attempt_id && (
                      <button className="btn-secondary btn-sm" disabled={absentBusy === s.student_id}
                        onClick={() => toggleAbsent(s)}>
                        {absentBusy === s.student_id ? 'Saving…' : s.absent ? 'Undo absent' : 'Mark absent'}
                      </button>
                    )}
                    {canReassign && !s.absent && (
                      <button className={s.system_flagged ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                        onClick={() => { setReassign(s); setReassignDeviceId(snapshot?.spareDevices?.[0]?.device_id || ''); setNotice(''); }}>
                        Reassign system
                      </button>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
          {snapshot && snapshot.students.length === 0 && (
            <div className="card p-6 text-gray-400 text-sm sm:col-span-2 xl:col-span-3">No seated students for this exam yet. Start Kiosk prepares seating automatically. <Link className="text-brand-600 hover:underline" to={`/admin/seating?examId=${snapshot.exam.id}`}>Open Seating</Link></div>
          )}
          {snapshot && snapshot.students.length > 0 && visibleStudents.length === 0 && (
            <div className="card p-6 text-gray-400 text-sm sm:col-span-2 xl:col-span-3">
              {studentFilter === 'offline' && !studentSearch
                ? 'No offline systems — every expected PC is responding.'
                : 'No students match your search/filter.'}{' '}
              <button className="text-brand-600 hover:underline" onClick={() => { setStudentSearch(''); setStudentFilter('all'); setStudentPage(1); }}>Clear filters</button>
            </div>
          )}
          {visibleStudents.length > LIVE_PAGE_SIZE && (
            <div className="flex items-center justify-between gap-3 text-sm text-gray-500 sm:col-span-2 xl:col-span-3">
              <span>Showing {(liveSafePage - 1) * LIVE_PAGE_SIZE + 1}–{(liveSafePage - 1) * LIVE_PAGE_SIZE + pagedStudents.length} of {visibleStudents.length} · Page {liveSafePage} of {liveMaxPage}</span>
              <div className="flex gap-2">
                <button className="btn-secondary btn-sm" disabled={liveSafePage <= 1} onClick={() => setStudentPage(liveSafePage - 1)}>Previous</button>
                <button className="btn-secondary btn-sm" disabled={liveSafePage >= liveMaxPage} onClick={() => setStudentPage(liveSafePage + 1)}>Next</button>
              </div>
            </div>
          )}
        </div>

        <div className="card p-2">
          <h2 className="font-semibold px-2 pt-2 pb-2">Live feed</h2>
          <ul className="divide-y divide-gray-100 border-t border-gray-100 text-sm">
            {(snapshot?.events || []).slice(0, 30).map((e) => {
              const isTest = /^TEST\b/.test(e.detail || '');
              return (
              <li key={e.id} className={`px-2 py-2.5 break-words ${isTest ? 'text-blue-700' : e.type === 'tab_switch' || e.type.startsWith('cctv_') ? 'text-amber-700' : 'text-gray-600'}`}>
                {isTest && <span className="badge-primary mr-2">TEST</span>}
                <span className="font-medium">
                  {[e.surname, e.first_name].filter(Boolean).join(' ') || e.admission_number || (e.type.startsWith('cctv_') ? 'CCTV' : 'Student')}
                </span>{' '}
                — {EVENT_LABELS[e.type] || e.type}
                {e.detail && <div className="text-xs mt-1">{e.detail}</div>}
                <div className="text-gray-500 text-xs mt-1">{e.created_at}</div>
              </li>
              );
            })}
            {snapshot && snapshot.events.length === 0 && (
              <li className="px-2 py-3 text-gray-400">Events will appear here as students start, submit or leave the exam window.</li>
            )}
          </ul>
          <p className="text-gray-500 text-xs px-2 py-3">
            Flags are evidence for you to review, not proof of cheating. Talk to the student before acting on them.
          </p>
        </div>
      </div>
      )}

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
              {!controlReason.trim() && <p className="text-xs text-gray-400 mt-1">A reason is required so the action can be reviewed later.</p>}
              {control.action === 'warn' && !controlMessage.trim() && <p className="text-xs text-red-600 mt-1">Enter the message shown to the student.</p>}
              {control.action === 'extend' && (!Number.isInteger(controlMinutes) || controlMinutes < 1 || controlMinutes > 120) && (
                <p className="text-xs text-red-600 mt-1">Extra time must be a whole number between 1 and 120 minutes.</p>
              )}
            </div>
            <div className="flex gap-2 justify-end">
              <button className="btn-ghost" onClick={() => setControl(null)}>Cancel</button>
              <button
                className={control.action === 'force-submit' ? 'btn-danger' : 'btn-primary'}
                disabled={controlBusy || controlInvalid}
                onClick={runControl}
              >
                {controlBusy ? 'Working…' : control.action === 'warn' ? 'Send warning' : control.action === 'extend' ? 'Grant extra time' : 'Force-submit exam'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!reassign} onClose={() => setReassign(null)}
        title={reassign ? `Reassign System — ${reassign.name} (${reassign.admission_number})` : ''} size="sm">
        {reassign && (
          <div className="space-y-4">
            <p className="text-sm text-gray-600">
              Current system: <b>{reassign.system_number || reassign.hostname || '—'}</b>.
              The old kiosk is stopped and its assignment cancelled. The spare kiosk opens
              {snapshot?.exam?.flow_state === 'live' ? ' and resumes the same attempt with answers and time preserved.' : ' the same waiting lobby.'}
            </p>
            {snapshot?.spareDevices?.length ? (
              <div>
                <label className="label">Spare approved online system</label>
                <select className="input" value={reassignDeviceId} onChange={(e) => setReassignDeviceId(e.target.value)}>
                  {snapshot.spareDevices.map((d) => (
                    <option key={d.device_id} value={d.device_id}>
                      {d.system_number || d.hostname || d.device_id}{d.lab_row ? ` · Row ${d.lab_row}, Seat ${d.lab_seat || '-'}` : ''}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="rounded-lg bg-amber-50 border border-amber-200/30 px-3 py-2 text-sm text-amber-800">
                No spare approved online system is available. Connect/approve a spare PC in Laboratory,
                keep its kiosk agent running, then reopen this dialog.
              </div>
            )}
            <div>
              <label className="label label-required">Reason (recorded in audit log)</label>
              <input className="input" value={reassignReason} onChange={(e) => setReassignReason(e.target.value)}
                placeholder="e.g. System stuck / no display / power issue" />
            </div>
            <div className="flex gap-2 justify-end">
              <button className="btn-ghost" onClick={() => setReassign(null)}>Cancel</button>
              <button className="btn-primary" disabled={reassignBusy || !reassignReason.trim() || !snapshot?.spareDevices?.length}
                onClick={runReassign}>
                {reassignBusy ? 'Moving…' : 'Move to Spare System'}
              </button>
            </div>
          </div>
        )}
      </Modal>
      <ConfirmDialog
        open={endExamOpen}
        title="End exam and close all kiosks?"
        message="Everyone has submitted. Ending now closes kiosk mode on all lab systems and finalises this exam session."
        confirmLabel="End exam"
        busy={endingExam}
        onConfirm={async () => {
          if (!examId || endingExam) return;
          setEndingExam(true);
          try {
            await api.post(`/exams/${examId}/end-exam`, {});
            showToast('Exam ended. All kiosks closed.');
            setEndExamOpen(false);
            loadSnapshot(examId);
          } catch (err: any) {
            setError(err?.response?.data?.error || 'Could not end the exam.');
            setEndExamOpen(false);
          } finally { setEndingExam(false); }
        }}
        onCancel={() => setEndExamOpen(false)}
      />
    </div>
  );
}
