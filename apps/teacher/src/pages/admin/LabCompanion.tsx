import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { apiErrorMessage } from '../../api/client';
import { fetchSetupCheck, SetupCheckResult, CheckStatus } from '../../api/lab';
import ConfirmDialog from '../../components/ConfirmDialog';
import { EmptyState, SkeletonRows } from '../../components/ui';
import { useToast } from '../../context/ToastContext';
import type { Exam } from '../../types';
import { formatDbDateTime } from '../../utils/dateTime';
import { displayExamTitle } from '../../utils/examSelection';

// Faculty mobile companion + lab readiness.
//
// One phone-friendly page for walking the lab: current exam state,
// Start Kiosk / Start / Pause-Resume / End (the same exam APIs the
// Exams page uses), alerts count, a readiness summary, the one-click
// setup checker and PC health / spare systems.
//
// Everything degrades honestly: the setup-check backend may land
// separately, so a missing /api/admin/lab-readiness/setup-check shows a clear
// "not available yet" panel while the local readiness summary —
// derived only from existing exam / kiosk / live / CCTV APIs —
// keeps working. Unknown values are shown as "—", never as zero.

interface Device {
  id: number;
  device_id: string;
  hostname: string | null;
  device_label: string | null;
  ip_address: string | null;
  app_version: string | null;
  is_active: number;
  approved: number;
  system_number: string | null;
  lab_row: number | null;
  lab_seat: number | null;
  last_heartbeat: string | null;
  online: boolean;
  health_flagged?: boolean;
  flag_reasons?: string[];
}

interface LiveSnapshot {
  summary: {
    total: number; in_progress: number; submitted: number; flagged: number;
    stale: number; waiting: number; system_flagged: number; spare_systems: number;
  };
  spareDevices: {
    device_id: string; system_number: string | null; hostname: string | null;
    lab_row: number | null; lab_seat: number | null; online: boolean;
  }[];
  events: { id: number; type: string }[];
}

interface ServerStatus {
  primaryIP: string;
  port: number;
  connectedClients: number;
}

interface ReadinessItem {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

type Tab = 'companion' | 'setup' | 'pcs';

const FLOW_LABEL: Record<string, string> = {
  draft: 'Draft',
  seating_published: 'Ready — kiosks closed',
  kiosk_lobby: 'Kiosk Lobby — Waiting',
  live: 'Live',
  ended: 'Ended',
};

const flowOf = (exam: Exam) =>
  exam.flow_state || (exam.is_released ? 'live' : exam.is_published ? 'seating_published' : 'draft');

/** The exam a faculty member walking in most likely wants: live first. */
function pickCurrentExam(exams: Exam[]): Exam | null {
  for (const state of ['live', 'kiosk_lobby', 'seating_published', 'draft', 'ended']) {
    const found = exams.find((e) => flowOf(e) === state);
    if (found) return found;
  }
  return exams[0] ?? null;
}

function StatusDot({ status }: { status: CheckStatus }) {
  const cls =
    status === 'pass' ? 'bg-emerald-500'
    : status === 'warn' ? 'bg-amber-500'
    : status === 'fail' ? 'bg-red-500'
    : 'bg-gray-300';
  const label =
    status === 'pass' ? 'OK' : status === 'warn' ? 'Check' : status === 'fail' ? 'Problem' : 'Unknown';
  return (
    <span className="inline-flex items-center gap-1.5 shrink-0">
      <span className={`w-2.5 h-2.5 rounded-full ${cls}`} aria-hidden="true" />
      <span className="text-xs font-medium text-gray-500">{label}</span>
    </span>
  );
}

function CheckRow({ item }: { item: ReadinessItem }) {
  const bg =
    item.status === 'pass' ? 'bg-emerald-50/60'
    : item.status === 'warn' ? 'bg-amber-50/70'
    : item.status === 'fail' ? 'bg-red-50/70'
    : '';
  return (
    <li className={`flex items-start justify-between gap-3 px-4 py-3 ${bg}`}>
      <div className="min-w-0">
        <div className="text-sm font-medium text-gray-900">{item.label}</div>
        <div className="text-xs text-gray-500 mt-0.5 break-words">{item.detail}</div>
      </div>
      <StatusDot status={item.status} />
    </li>
  );
}

function StatTile({ label, value, sub, tone }: {
  label: string;
  value: string;
  sub: string;
  tone?: 'good' | 'warn' | 'bad';
}) {
  const valueCls =
    tone === 'good' ? 'text-emerald-600'
    : tone === 'warn' ? 'text-amber-600'
    : tone === 'bad' ? 'text-red-600'
    : 'text-gray-900';
  return (
    <div className="card p-4 min-w-0">
      <div className="text-xs font-medium text-gray-500">{label}</div>
      <div className={`text-3xl font-bold tabular-nums tracking-tight mt-1 ${valueCls}`}>{value}</div>
      <div className="text-xs text-gray-400 mt-1 break-words">{sub}</div>
    </div>
  );
}

export default function LabCompanion() {
  const { showToast } = useToast();
  const [tab, setTab] = useState<Tab>('companion');
  const [exams, setExams] = useState<Exam[]>([]);
  const [examId, setExamId] = useState<number | null>(null);
  const userPickedRef = useRef(false);
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [live, setLive] = useState<LiveSnapshot | null>(null);
  const [cctvUnack, setCctvUnack] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [busyAction, setBusyAction] = useState('');
  const [confirm, setConfirm] = useState<{
    label: string; endpoint: string; message: string; danger?: boolean;
  } | null>(null);
  const [setup, setSetup] = useState<SetupCheckResult | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupError, setSetupError] = useState('');

  const exam = useMemo(
    () => exams.find((e) => e.id === examId) ?? pickCurrentExam(exams),
    [exams, examId],
  );
  const flow = exam ? flowOf(exam) : '';

  const load = useCallback(async () => {
    let examList: Exam[] = [];
    try {
      const res = await api.get('/exams');
      examList = res.data.exams || [];
      setExams(examList);
      setLoadError('');
      if (!userPickedRef.current) {
        const current = pickCurrentExam(examList);
        if (current) setExamId(current.id);
      }
    } catch (err) {
      setLoadError(apiErrorMessage(err));
    }

    // Secondary sources fail independently — one missing piece must
    // not blank the whole companion view.
    api.get('/admin/server-status')
      .then((res) => setStatus(res.data))
      .catch(() => setStatus(null));
    api.get('/admin/kiosks/devices')
      .then((res) => setDevices(res.data.devices || []))
      .catch(() => setDevices(null));
    api.get('/cctv/events?limit=50&exclude_mock=1')
      .then((res) => {
        const events = res.data.events || [];
        setCctvUnack(events.filter(
          (e: any) => e.source !== 'mock' && e.alert_type && e.alert_type !== 'person' && !e.acknowledged_at,
        ).length);
      })
      .catch(() => setCctvUnack(null));

    const target = examList.find((e) => e.id === examId) ?? pickCurrentExam(examList);
    if (target && ['seating_published', 'kiosk_lobby', 'live'].includes(flowOf(target))) {
      api.get(`/admin/live/exams/${target.id}`)
        .then((res) => setLive(res.data))
        .catch(() => setLive(null));
    } else {
      setLive(null);
    }
    setUpdatedAt(new Date());
    setLoading(false);
  }, [examId]);

  useEffect(() => {
    load();
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, [load]);

  // Probe the setup checker (GET only) when the exam changes; the
  // POST fallback is reserved for the explicit button press.
  const probeSetup = useCallback(async (id: number | null, explicit: boolean) => {
    setSetupBusy(true);
    setSetupError('');
    try {
      setSetup(await fetchSetupCheck(id, explicit));
    } catch (err) {
      setSetupError(apiErrorMessage(err));
    } finally {
      setSetupBusy(false);
    }
  }, []);

  useEffect(() => {
    probeSetup(exam?.id ?? null, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exam?.id]);

  // ---- Derived PC health / spare / alerts (honest unknowns) ----
  const approved = devices?.filter((d) => d.approved && d.is_active) ?? null;
  const approvedOnline = approved?.filter((d) => d.online) ?? null;
  // Ready = approved + online + assigned a system number/row/seat
  // (same rule as Laboratory/Sync). Online-but-unassigned PCs must
  // not count toward readiness.
  const readyPcs = approvedOnline?.filter(
    (d) => d.system_number?.trim() && d.lab_row && d.lab_seat,
  ) ?? null;
  const onlineUnassigned = approvedOnline && readyPcs
    ? approvedOnline.length - readyPcs.length : null;
  const flaggedPcs = devices?.filter(
    (d) => d.health_flagged || (d.flag_reasons?.length ?? 0) > 0,
  ) ?? null;
  const awaiting = devices?.filter((d) => !d.approved) ?? null;

  const spareList = live?.spareDevices?.length
    ? live.spareDevices.map((d) => ({
        id: d.device_id,
        label: d.system_number || d.hostname || d.device_id,
        detail: d.lab_row ? `Row ${d.lab_row}, Seat ${d.lab_seat ?? '-'}` : 'Approved & online (seat not reported)',
        online: d.online,
      }))
    : setup?.available && setup.spares.length
      ? setup.spares.map((p) => ({
          id: p.id, label: p.label, detail: p.detail || 'Spare system', online: p.online ?? null,
        }))
      : null;
  const spareCount = live ? live.summary.spare_systems : spareList ? spareList.length : null;

  const liveAlerts = live ? live.summary.flagged + live.summary.system_flagged : null;
  const alertsKnown = cctvUnack !== null && liveAlerts !== null;
  const alertsCount = alertsKnown ? (cctvUnack ?? 0) + (liveAlerts ?? 0) : null;

  // ---- Local readiness summary (existing APIs only) ----
  const readiness: ReadinessItem[] = useMemo(() => {
    if (!exam) return [];
    const items: ReadinessItem[] = [];
    items.push({
      id: 'stage',
      label: 'Exam stage',
      status: flow === 'draft' ? 'warn' : flow === 'ended' ? 'unknown' : 'pass',
      detail: flow === 'draft'
        ? 'Draft — Start Kiosk prepares seating automatically.'
        : `${FLOW_LABEL[flow] || flow}${exam.is_paused ? ' (paused)' : ''}`,
    });
    items.push({
      id: 'questions',
      label: 'Questions',
      status: exam.pool_size === undefined ? 'unknown'
        : exam.pool_size >= exam.num_questions ? 'pass' : 'fail',
      detail: exam.pool_size === undefined
        ? `${exam.num_questions} questions per student (pool size not reported).`
        : `${exam.pool_size} in pool · ${exam.num_questions} per student.`,
    });
    items.push({
      id: 'pcs',
      label: 'Lab PCs',
      status: !approved || !approvedOnline || !readyPcs ? 'unknown'
        : approved.length === 0 || readyPcs.length === 0 ? 'fail'
        : readyPcs.length < approved.length || (flaggedPcs?.length ?? 0) > 0 ? 'warn'
        : 'pass',
      detail: !approved || !approvedOnline || !readyPcs
        ? 'PC list could not be loaded.'
        : `${readyPcs.length} ready to use · ${approvedOnline.length}/${approved.length} approved PCs online` +
          `${onlineUnassigned ? ` · ${onlineUnassigned} online but not assigned (not counted)` : ''}` +
          `${flaggedPcs?.length ? ` · ${flaggedPcs.length} flagged` : ''}` +
          `${awaiting?.length ? ` · ${awaiting.length} awaiting approval` : ''}.`,
    });
    items.push({
      id: 'spares',
      label: 'Spare PCs',
      status: spareCount === null ? 'unknown' : spareCount > 0 ? 'pass' : 'warn',
      detail: spareCount === null
        ? 'Known once seating is published / kiosk or live data is available.'
        : spareCount > 0
          ? `${spareCount} spare approved online system${spareCount === 1 ? '' : 's'} ready to move a student to.`
          : 'No spare approved online PC — a stuck PC has nowhere to move to.',
    });
    items.push({
      id: 'server',
      label: 'Teacher server',
      status: status ? 'pass' : 'unknown',
      detail: status
        ? `${status.primaryIP}:${status.port} · ${status.connectedClients} student(s) connected.`
        : 'Server status could not be loaded.',
    });
    items.push({
      id: 'alerts',
      label: 'Alerts',
      status: alertsCount === null ? 'unknown' : alertsCount > 0 ? 'warn' : 'pass',
      detail: alertsCount === null
        ? 'Alert sources could not be loaded.'
        : alertsCount > 0
          ? `${cctvUnack ?? 0} unreviewed CCTV (latest 50 events) · ${liveAlerts ?? 0} flagged students/systems. Review in Live Monitor / CCTV.`
          : 'No unreviewed CCTV alerts or flagged students/systems.',
    });
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exam, flow, approved?.length, approvedOnline?.length, readyPcs?.length, onlineUnassigned, flaggedPcs?.length,
      awaiting?.length, spareCount, status, alertsCount, cctvUnack, liveAlerts]);

  const readinessCounts = {
    pass: readiness.filter((i) => i.status === 'pass').length,
    warn: readiness.filter((i) => i.status === 'warn').length,
    fail: readiness.filter((i) => i.status === 'fail').length,
    unknown: readiness.filter((i) => i.status === 'unknown').length,
  };
  const overall: { status: CheckStatus; text: string } =
    readinessCounts.fail > 0
      ? { status: 'fail', text: 'Not ready — fix the red items' }
      : readinessCounts.warn > 0
        ? { status: 'warn', text: 'Check the amber items' }
        : readinessCounts.unknown > 0
          ? { status: 'unknown', text: 'Some checks unknown' }
          : { status: 'pass', text: 'Ready' };

  // ---- Exam controls (existing APIs, same as Exams page) ----
  const controls = exam ? [
    {
      label: 'Start Kiosk', endpoint: 'start-kiosk',
      enabled: flow === 'draft' || flow === 'seating_published',
      reason: flow === 'kiosk_lobby' ? 'Kiosk lobby already open — Start Exam when students are seated' : 'Exam is not ready to open kiosks',
      tooltip: 'Open the lobby on all assigned PCs. Students verify identity and wait — the exam and timer do not start yet.',
      message: 'Start Kiosk on all assigned systems? Students see their assigned identity lobby and wait.',
      cls: 'btn-primary',
    },
    {
      label: 'Start Exam', endpoint: 'start-exam',
      enabled: flow === 'kiosk_lobby',
      reason: 'Needs Kiosk Lobby',
      tooltip: 'Release questions to students waiting in the lobby. Timers start now.',
      message: 'Start the exam now? Waiting students can begin immediately.',
      cls: 'btn-primary',
    },
    {
      label: exam.is_paused ? 'Resume Exam' : 'Pause Exam',
      endpoint: exam.is_paused ? 'resume' : 'pause',
      enabled: flow === 'live',
      reason: 'Needs a live exam',
      message: exam.is_paused
        ? 'Resume the exam? Every writing student gets the paused time back and answers unlock.'
        : 'Pause the exam for everyone? All timers freeze and answers lock until you resume. Students lose no time.',
      cls: 'btn-secondary',
    },
    {
      label: 'End Exam', endpoint: 'end-exam',
      enabled: flow === 'live',
      reason: 'Needs a live exam',
      message: 'End exam for everyone? Answers are finalized, kiosks close, results/certificates stay saved.',
      cls: 'btn-warning', danger: true,
    },
  ] : [];

  const runControl = async () => {
    if (!exam || !confirm || busyAction) return;
    setBusyAction(confirm.endpoint);
    try {
      const res = await api.post(`/exams/${exam.id}/${confirm.endpoint}`);
      showToast(res.data.message || `${confirm.label} done.`);
      setConfirm(null);
      await load();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setBusyAction('');
    }
  };

  const sortedDevices = devices ? [...devices].sort((a, b) => {
    const rank = (d: Device) =>
      (d.health_flagged || d.flag_reasons?.length) ? 0 : !d.approved ? 1 : !d.online ? 2 : 3;
    return rank(a) - rank(b) ||
      (a.system_number || a.hostname || '').localeCompare(b.system_number || b.hostname || '');
  }) : null;

  return (
    <div className="page-section max-w-3xl mx-auto w-full">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="page-title">Lab Companion</h1>
          <p className="page-subtitle">
            Phone-friendly lab control: readiness, exam state and PC health.
            {updatedAt && <> Exams updated {updatedAt.toLocaleTimeString()} · refreshes every 8s.</>}
          </p>
        </div>
        <button className="btn-secondary min-h-[48px] px-5" onClick={load} disabled={loading}>
          Refresh
        </button>
      </div>

      <div className="page-tabs flex gap-2 py-2 -my-2 overflow-x-auto" role="tablist" aria-label="Lab companion sections">
        {([
          ['companion', 'Companion'],
          ['setup', 'Setup check'],
          ['pcs', `PC health${flaggedPcs?.length ? ` (${flaggedPcs.length} flagged)` : ''}`],
        ] as [Tab, string][]).map(([t, label]) => (
          <button
            key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={`min-h-[48px] px-4 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
              tab === t ? 'bg-brand-700 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loadError && (
        <div className="card p-3 flex flex-wrap items-center justify-between gap-3 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
          <span>Could not load exams: {loadError}</span>
          <button className="btn-ghost btn-sm shrink-0 min-h-[44px]" onClick={load}>Retry</button>
        </div>
      )}

      {loading && exams.length === 0 ? (
        <SkeletonRows rows={4} />
      ) : exams.length === 0 && !loadError ? (
        <EmptyState
          title="No exams yet"
          description="Create an exam; it will appear here for lab control."
          actionLabel="Open Exams" actionTo="/admin/exams"
        />
      ) : exam && (
        <>
          {/* Exam picker + current state — always visible */}
          <div className="card p-4 space-y-3">
            <label className="label" htmlFor="lab-exam">Current exam</label>
            <select
              id="lab-exam"
              className="input min-h-[48px] text-base"
              value={exam.id}
              onChange={(e) => {
                userPickedRef.current = true;
                setExamId(Number(e.target.value));
                setLive(null);
              }}
            >
              {exams.map((e) => (
                <option key={e.id} value={e.id}>
                  {displayExamTitle(e)} — {FLOW_LABEL[flowOf(e)] || flowOf(e)}{e.is_paused ? ' (paused)' : ''}
                </option>
              ))}
            </select>
            <div className="flex flex-wrap items-center gap-2">
              <span className={
                exam.is_paused ? 'badge-warning'
                : flow === 'live' ? 'badge-success'
                : flow === 'ended' ? 'badge-neutral' : 'badge-warning'
              }>
                {exam.is_paused ? 'Live — Paused' : FLOW_LABEL[flow] || flow}
              </span>
              <span className="text-sm text-gray-500 break-words">
                {exam.subject_name}{exam.class_name ? ` · ${exam.class_name}` : ''}
                {' · '}{exam.duration_minutes} min · {exam.num_questions} questions
                {live ? ` · ${live.summary.in_progress} writing · ${live.summary.submitted} submitted` : ''}
              </span>
            </div>
            {flow === 'draft' && (
              <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200/60 rounded-lg px-3 py-2">
                Draft: Start Kiosk prepares seating automatically (Toast: lock that plan in Seating first).{' '}
                <Link className="underline font-medium" to={`/admin/seating?examId=${exam.id}`}>Open Seating</Link>
                {' · '}<Link className="underline font-medium" to="/admin/exams">Open Exams</Link>
              </p>
            )}
            {flow === 'ended' && (
              <p className="text-sm text-gray-600 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                This exam has ended.{' '}
                <Link className="underline font-medium" to={`/admin/results?examId=${exam.id}`}>View Results</Link>
              </p>
            )}
          </div>

          {tab === 'companion' && (
            <>
              {/* Readiness summary */}
              <div className="card overflow-hidden">
                <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-semibold text-gray-900">Readiness</h2>
                  <StatusDot status={overall.status} />
                </div>
                <div className="px-4 py-3">
                  <div className="text-base font-semibold text-gray-900">{overall.text}</div>
                  <div className="text-xs text-gray-500 mt-0.5">
                    {readinessCounts.pass} OK · {readinessCounts.warn} check ·{' '}
                    {readinessCounts.fail} problem · {readinessCounts.unknown} unknown
                    {' — '}<button className="underline font-medium" onClick={() => setTab('setup')}>
                      full setup check
                    </button>
                  </div>
                  {readiness.some((i) => i.status === 'fail' || i.status === 'warn') && (
                    <ul className="mt-2 space-y-1 text-sm">
                      {readiness.filter((i) => i.status === 'fail' || i.status === 'warn').slice(0, 4).map((i) => (
                        <li key={i.id} className="flex items-start gap-2">
                          <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${i.status === 'fail' ? 'bg-red-500' : 'bg-amber-500'}`} aria-hidden="true" />
                          <span className="min-w-0"><b>{i.label}:</b> {i.detail}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* At-a-glance tiles */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <StatTile
                  label="Approved PCs online"
                  value={approvedOnline && approved ? `${approvedOnline.length}/${approved.length}` : '—'}
                  sub={approved ? `${readyPcs?.length ?? '—'} ready to use (assigned)` : 'PC list unavailable'}
                  tone={approvedOnline && approved
                    ? approvedOnline.length === approved.length && approved.length > 0 ? 'good'
                      : approvedOnline.length === 0 ? 'bad' : 'warn'
                    : undefined}
                />
                <StatTile
                  label="Spare PCs"
                  value={spareCount === null ? '—' : String(spareCount)}
                  sub={spareCount === null ? 'known after seating/kiosk' : 'approved & online'}
                  tone={spareCount === null ? undefined : spareCount > 0 ? 'good' : 'warn'}
                />
                <StatTile
                  label="Alerts"
                  value={alertsCount === null ? '—' : String(alertsCount)}
                  sub={alertsCount === null ? 'alert sources unavailable' : 'CCTV unreviewed + flagged'}
                  tone={alertsCount === null ? undefined : alertsCount > 0 ? 'warn' : 'good'}
                />
                <StatTile
                  label={live ? 'Writing now' : 'Students connected'}
                  value={live ? String(live.summary.in_progress)
                    : status ? String(status.connectedClients) : '—'}
                  sub={live ? `${live.summary.submitted} submitted · ${live.summary.waiting} waiting`
                    : status ? `${status.primaryIP}:${status.port}` : 'server status unavailable'}
                />
              </div>

              {/* Exam controls — big tap targets */}
              <div className="card p-4">
                <h2 className="font-semibold text-gray-900 mb-1">Exam controls</h2>
                <p className="text-xs text-gray-400 mb-3">
                  Same actions as the Exams page. Disabled buttons say what stage they need.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  {controls.map((c) => (
                    <div key={c.endpoint + c.label} className="min-w-0">
                      <button
                        className={`${c.cls} w-full min-h-[56px] text-base px-3`}
                        disabled={!c.enabled || Boolean(busyAction)}
                        title={c.enabled ? ((c as any).tooltip || undefined) : c.reason}
                        onClick={() => setConfirm(c)}
                      >
                        {busyAction === c.endpoint ? 'Working…' : c.label}
                      </button>
                      {!c.enabled && (
                        <div className="text-[11px] text-gray-400 text-center mt-1">{c.reason}</div>
                      )}
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2 mt-4">
                  <Link to={`/admin/live?examId=${exam.id}`} className="btn-secondary min-h-[48px] px-4">Live Monitor</Link>
                  <Link to="/admin/cctv" className="btn-secondary min-h-[48px] px-4">
                    CCTV{typeof cctvUnack === 'number' && cctvUnack > 0 ? ` (${cctvUnack} alerts)` : ''}
                  </Link>
                  <Link to="/admin/kiosks" className="btn-secondary min-h-[48px] px-4">Laboratory PCs</Link>
                </div>
              </div>
            </>
          )}

          {tab === 'setup' && (
            <>
              {/* One-click backend setup checker */}
              <div className="card overflow-hidden">
                <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-semibold text-gray-900">One-click setup checker</h2>
                    <p className="text-xs text-gray-400 mt-0.5">
                      Server-side checks for this exam and lab.
                      {setup?.available && setup.checkedAt ? ` Last checked ${setup.checkedAt}.` : ''}
                    </p>
                  </div>
                  <button
                    className="btn-primary min-h-[48px] px-5"
                    disabled={setupBusy}
                    onClick={() => probeSetup(exam.id, true)}
                  >
                    {setupBusy ? 'Checking…' : 'Run setup check'}
                  </button>
                </div>

                {setupError ? (
                  <div className="px-4 py-3 text-sm text-red-700 bg-red-50" role="alert">
                    Setup check failed: {setupError}{' '}
                    <button className="underline font-medium" onClick={() => probeSetup(exam.id, true)}>
                      Try again
                    </button>
                  </div>
                ) : setupBusy && !setup ? (
                  <div className="px-4 py-6 text-sm text-gray-400" role="status">Checking setup…</div>
                ) : setup && !setup.available ? (
                  <div className="px-4 py-4 text-sm text-gray-600 bg-gray-50" role="status">
                    <b className="text-gray-900">Setup checker not available on this server yet.</b>{' '}
                    No server-side results yet — the <code className="font-mono text-xs">/api/admin/lab-readiness/setup-check</code> endpoint
                    was not found, or it only runs on demand (press <b>Run setup check</b> to try).
                    The local
                    readiness summary below uses the existing exam, PC, live and CCTV data
                    and still works.
                  </div>
                ) : setup?.available ? (
                  <>
                    <div className={`px-4 py-3 text-sm font-medium ${
                      setup.ready ? 'text-emerald-800 bg-emerald-50'
                      : setup.ready === false ? 'text-red-800 bg-red-50'
                      : 'text-gray-700 bg-gray-50'
                    }`} role="status">
                      {setup.ready ? 'Setup check: ready.'
                        : setup.ready === false ? 'Setup check: not ready — fix the red items below.'
                        : 'Setup check finished — review the items below.'}
                      {' '}{setup.items.filter((i) => i.status === 'pass').length} OK ·{' '}
                      {setup.items.filter((i) => i.status === 'warn').length} check ·{' '}
                      {setup.items.filter((i) => i.status === 'fail').length} problem
                    </div>
                    {setup.items.length === 0 ? (
                      <p className="px-4 py-4 text-sm text-gray-400">
                        The checker responded but returned no individual items.
                      </p>
                    ) : (
                      <ul className="divide-y divide-gray-100 max-h-[50dvh] overflow-y-auto overscroll-contain">
                        {setup.items.map((item) => (
                          <CheckRow
                            key={item.id}
                            item={{
                              ...item,
                              detail: [item.detail, item.hint].filter(Boolean).join(' — ') || 'No detail reported.',
                            }}
                          />
                        ))}
                      </ul>
                    )}
                  </>
                ) : null}
              </div>

              {/* Local readiness (always available) */}
              <div className="card overflow-hidden">
                <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-semibold text-gray-900">Local readiness</h2>
                    <p className="text-xs text-gray-400 mt-0.5">
                      From current exam, PC, live and CCTV data on this page.
                    </p>
                  </div>
                  <StatusDot status={overall.status} />
                </div>
                <ul className="divide-y divide-gray-100">
                  {readiness.map((item) => <CheckRow key={item.id} item={item} />)}
                </ul>
              </div>
            </>
          )}

          {tab === 'pcs' && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <StatTile
                  label="Approved PCs online"
                  value={approvedOnline && approved ? `${approvedOnline.length}/${approved.length}` : '—'}
                  sub={approved ? `${readyPcs?.length ?? '—'} ready to use (assigned)` : 'PC list unavailable'}
                  tone={approvedOnline && approved
                    ? approvedOnline.length === approved.length && approved.length > 0 ? 'good'
                      : approvedOnline.length === 0 ? 'bad' : 'warn'
                    : undefined}
                />
                <StatTile
                  label="Spare PCs"
                  value={spareCount === null ? '—' : String(spareCount)}
                  sub={spareCount === null ? 'known after seating/kiosk' : 'move a student here if stuck'}
                  tone={spareCount === null ? undefined : spareCount > 0 ? 'good' : 'warn'}
                />
                <StatTile
                  label="Flagged PCs"
                  value={flaggedPcs ? String(flaggedPcs.length) : '—'}
                  sub={flaggedPcs ? 'health flags to review' : 'PC list unavailable'}
                  tone={flaggedPcs ? (flaggedPcs.length > 0 ? 'warn' : 'good') : undefined}
                />
                <StatTile
                  label="Awaiting approval"
                  value={awaiting ? String(awaiting.length) : '—'}
                  sub={awaiting ? 'approve in Laboratory' : 'PC list unavailable'}
                  tone={awaiting ? (awaiting.length > 0 ? 'warn' : 'good') : undefined}
                />
              </div>

              {/* Spare systems */}
              <div className="card overflow-hidden">
                <div className="px-4 py-3 border-b border-gray-100">
                  <h2 className="font-semibold text-gray-900">Spare systems</h2>
                  <p className="text-xs text-gray-400 mt-0.5">
                    Approved online PCs not assigned to a student. Move a student from Live Monitor.
                  </p>
                </div>
                {spareList && spareList.length > 0 ? (
                  <ul className="divide-y divide-gray-100 max-h-[36dvh] overflow-y-auto overscroll-contain">
                    {spareList.map((s) => (
                      <li key={s.id} className="flex items-center justify-between gap-3 px-4 py-3">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-gray-900 truncate">{s.label}</div>
                          <div className="text-xs text-gray-400">{s.detail}</div>
                        </div>
                        <span className={s.online === null ? 'badge-neutral' : s.online ? 'badge-success' : 'badge-warning'}>
                          {s.online === null ? 'Unknown' : s.online ? 'Online' : 'Offline'}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-4 py-4 text-sm text-gray-500" role="status">
                    {spareCount === null
                      ? 'Spare systems are known once seating is published and kiosk/live data is available — nothing is guessed before that.'
                      : spareCount > 0
                        ? `${spareCount} spare system${spareCount === 1 ? '' : 's'} reported, but the individual PC list was not included in the response.`
                        : 'No spare approved online PC right now. Connect/approve an extra PC in Laboratory and keep its kiosk running.'}
                  </p>
                )}
                <div className="px-4 py-3 border-t border-gray-100 flex flex-wrap gap-2">
                  <Link to={`/admin/live?examId=${exam.id}`} className="btn-secondary min-h-[48px] px-4">Live Monitor</Link>
                  <Link to="/admin/kiosks" className="btn-secondary min-h-[48px] px-4">Laboratory PCs</Link>
                </div>
              </div>

              {/* All PCs, problems first */}
              <div className="card overflow-hidden">
                <div className="px-4 py-3 border-b border-gray-100">
                  <h2 className="font-semibold text-gray-900">
                    PC health{devices ? ` (${devices.length})` : ''}
                  </h2>
                  <p className="text-xs text-gray-400 mt-0.5">Flagged, unapproved and offline PCs first.</p>
                </div>
                {sortedDevices === null ? (
                  setup?.available && setup.pcs.length > 0 ? (
                    <ul className="divide-y divide-gray-100 max-h-[50dvh] overflow-y-auto overscroll-contain">
                      {setup.pcs.map((p) => (
                        <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-3">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-gray-900 truncate">{p.label}</div>
                            {p.detail && <div className="text-xs text-gray-400 break-words">{p.detail}</div>}
                          </div>
                          <span className={p.flagged ? 'badge-warning' : p.online ? 'badge-success' : 'badge-neutral'}>
                            {p.flagged ? 'Flagged' : p.online === null ? 'Unknown' : p.online ? 'Online' : 'Offline'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="px-4 py-4 text-sm text-gray-500" role="status">
                      PC list could not be loaded. Check the teacher server, then Refresh.
                    </p>
                  )
                ) : sortedDevices.length === 0 ? (
                  <p className="px-4 py-4 text-sm text-gray-500">
                    No lab PCs registered yet. Install Student Kiosk on each PC, then approve it in{' '}
                    <Link className="underline font-medium" to="/admin/kiosks">Laboratory</Link>.
                  </p>
                ) : (
                  <ul className="divide-y divide-gray-100 max-h-[50dvh] overflow-y-auto overscroll-contain">
                    {sortedDevices.map((d) => {
                      const flagged = d.health_flagged || (d.flag_reasons?.length ?? 0) > 0;
                      return (
                        <li key={d.id} className="flex items-start justify-between gap-3 px-4 py-3">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-gray-900 truncate">
                              {d.system_number || d.device_label || d.hostname || d.device_id}
                              {d.lab_row ? ` · Row ${d.lab_row}, Seat ${d.lab_seat ?? '-'}` : ''}
                            </div>
                            <div className="text-xs text-gray-400 break-words">
                              {[d.hostname, d.ip_address, d.app_version ? `v${d.app_version}` : null]
                                .filter(Boolean).join(' · ') || 'No details reported'}
                              {d.last_heartbeat ? ` · last seen ${formatDbDateTime(d.last_heartbeat)}` : ''}
                            </div>
                            {flagged && d.flag_reasons && d.flag_reasons.length > 0 && (
                              <div className="text-xs text-amber-700 font-medium mt-0.5 break-words">
                                {d.flag_reasons.join(' · ')}
                              </div>
                            )}
                          </div>
                          <span className={
                            flagged ? 'badge-warning shrink-0'
                            : !d.approved ? 'badge-warning shrink-0'
                            : d.online ? 'badge-success shrink-0' : 'badge-neutral shrink-0'
                          }>
                            {flagged ? 'Flagged' : !d.approved ? 'Awaiting approval' : d.online ? 'Online' : 'Offline'}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </>
          )}
        </>
      )}

      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirm?.label || ''}
        message={confirm?.message || ''}
        confirmLabel={busyAction ? 'Working…' : confirm?.label}
        danger={confirm?.danger}
        busy={Boolean(busyAction)}
        onConfirm={runControl}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
