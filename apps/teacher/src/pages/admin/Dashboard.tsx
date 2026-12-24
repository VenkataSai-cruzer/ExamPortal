import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/client';
import SetupWizard from '../../components/SetupWizard';
import { sortExamsByRecency, displayExamTitle } from '../../utils/examSelection';

interface Summary {
  totalStudents: number;
  inactiveStudents?: number;
  registeredStudents?: number;
  totalQuestions: number;
  totalExams: number;
  publishedExams: number;
  draftExams?: number;
  totalAttempts: number;
  inProgress: number;
  averageScore: number;
}

interface ServerStatus {
  primaryIP: string;
  localIPs: string[];
  port: number;
  connectedClients: number;
  clients: { name: string; admissionNumber: string; examTitle?: string }[];
}

const Icon = ({ name, size = 16 }: { name: string; size?: number }) => {
  const paths: Record<string, JSX.Element> = {
    users: <><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></>,
    'file-text': <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M9 13h6M9 17h4"/></>,
    calendar: <><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></>,
    award: <><circle cx="12" cy="8" r="6"/><path d="M8.21 13.89 7 23l5-3 5 3-1.21-9.11"/></>,
    clock: <><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></>,
    'bar-chart-2': <path d="M18 20V10M12 20V4M6 20v-6"/>,
    'arrow-right': <><path d="M5 12h14M13 6l6 6-6 6"/></>,
    wifi: <><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></>,
    copy: <><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></>,
    check: <path d="M20 6 9 17l-5-5"/>,
    'external-link': <><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></>,
    plus: <><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></>,
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name] ?? null}
    </svg>
  );
};

function CopyButton({ text, disabled }: { text: string; disabled?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const done = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    };
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        done();
      } catch {
        /* clipboard unavailable — leave button in idle state */
      }
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  };
  return (
    <button
      onClick={copy}
      disabled={disabled}
      title={disabled ? 'Server address not loaded yet' : 'Copy server address'}
      className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-500
        hover:text-gray-900 border border-gray-200 hover:border-gray-300 bg-white
        rounded-md px-2.5 py-1 transition-all duration-150 disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <Icon name={copied ? 'check' : 'copy'} size={12} />
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function StatCard({ label, value, sub, to, live }: {
  label: string;
  value: number | string | undefined;
  sub?: string;
  to: string;
  live?: boolean;
}) {
  return (
    <Link
      to={to}
      className="card card-hover p-5 flex flex-col gap-3"
    >
      <div className="text-xs font-medium text-gray-500">{label}</div>
      <div className={`text-3xl font-bold tabular-nums tracking-tight ${live ? 'text-emerald-600' : 'text-gray-900'}`}>
        {value !== undefined
          ? value
          : <span className="inline-block w-14 h-7 bg-gray-100 rounded animate-pulse" />}
      </div>
      {sub && <div className="text-xs text-gray-400">{sub}</div>}
    </Link>
  );
}

export default function Dashboard() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [nextExam, setNextExam] = useState<any>(null);
  const [examsLoaded, setExamsLoaded] = useState(false);
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    const load = () => {
      let failed = false;
      const fail = () => { failed = true; setLoadError(true); };
      api.get('/reports/summary').then((res) => { setSummary(res.data); if (!failed) setLoadError(false); }).catch(fail);
      api.get('/admin/server-status').then((res) => setStatus(res.data)).catch(fail);
      api.get('/exams').then((res) => {
        const list = sortExamsByRecency(res.data.exams || []);
        const priority = ['live', 'kiosk_lobby', 'seating_published', 'draft', 'ended'];
        setNextExam(priority.map((st) => list.find((e: any) => (e.flow_state || 'draft') === st)).find(Boolean) || null);
        setExamsLoaded(true);
      }).catch(fail);
    };
    load();
    const interval = setInterval(load, 8000);
    return () => clearInterval(interval);
  }, []);

  const serverAddr = status ? `${status.primaryIP}:${status.port}` : '—';

  return (
    <div className="max-w-5xl space-y-8">

      {/* ── Header ── */}
      <div className="page-header flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Dashboard</h1>
          <p className="text-sm text-gray-500 mt-0.5">System overview</p>
        </div>
        <Link
          to="/admin/exams?new=1"
          className="inline-flex items-center gap-1.5 bg-gray-900 text-white text-sm font-medium
            px-4 py-2 rounded-lg hover:bg-gray-800 transition-colors duration-150"
        >
          <Icon name="plus" size={14} />
          New exam
        </Link>
      </div>

      {loadError && (
        <div className="card p-3 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
          Could not reach the server. Figures below may be missing or out of date — check the server is running; this page retries automatically.
        </div>
      )}

      {/* ── Server address ── */}
      <div className="card p-5 flex flex-wrap items-center justify-between gap-5">
        <div className="space-y-1">
          <div className="text-xs font-medium text-gray-500">Server address</div>
          <div className="font-mono text-2xl font-bold text-gray-900 tracking-tight">{serverAddr}</div>
          <div className="text-xs text-gray-400">
            Kiosks auto-discover. Use this address if auto-discovery fails.
          </div>
        </div>
        <div className="flex items-center gap-4">
          <CopyButton text={serverAddr} disabled={!status} />
          <div className="text-right">
            <div className="text-2xl font-bold text-gray-900 tabular-nums">{status ? status.connectedClients : '—'}</div>
            <div className="flex items-center gap-1.5 justify-end" title="Each connected student is counted once">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              <span className="text-xs text-gray-500">students online</span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Next action: one clear path, no hunting ── */}
      <div className="card">
        <div className="px-5 py-4 border-b border-gray-100">
          <h2 className="text-sm font-semibold text-gray-900 truncate" title={nextExam?.title}>Next action{nextExam ? ` — ${displayExamTitle(nextExam)}` : ''}</h2>
          <p className="text-xs text-gray-400 mt-0.5">Follow top to bottom. Each step opens the right page.{nextExam ? ` ${nextExam.num_questions} questions per student · ${nextExam.pool_size ?? nextExam.num_questions} in pool · ${nextExam.duration_minutes} minutes.` : ''}</p>
        </div>
        <div className="divide-y divide-gray-100">
          {(() => {
            // Exactly one "do this now" step. Draft means the exam exists,
            // so seating is next; publish follows from the Exams page.
            const flow = nextExam ? (nextExam.flow_state || 'draft') : null;
            const activeStep = !examsLoaded ? -1
              : !nextExam ? 0
              : flow === 'draft' ? (nextExam.seating_locked ? 2 : 1)
              : flow === 'seating_published' ? 3
              : flow === 'kiosk_lobby' ? 4
              : 5; // live -> End Exam, ended -> Results
            const steps = [
              { label: '1. Create exam (draft)', detail: 'Details → Questions → Save draft. No date/time needed.', to: nextExam ? '/admin/exams' : '/admin/exams?new=1' },
              { label: '2. Seating — Normal or Toast', detail: 'Normal: roll-number order to systems in physical order. Toast: random systems — download the faculty PDF to announce each student’s system.', to: nextExam ? `/admin/seating?examId=${nextExam.id}` : '/admin/seating' },
              { label: '3. Publish Seating', detail: 'Locks seating. Kiosks do not open yet.', to: '/admin/exams' },
              { label: '4. Start Kiosk', detail: 'All PCs open lobby with assigned student identity. Exam does not start yet.', to: '/admin/exams' },
              { label: '5. Start Exam', detail: 'Students begin. Watch Live Monitor.', to: flow === 'live' ? `/admin/live?examId=${nextExam.id}` : '/admin/exams' },
              { label: '6. End Exam → Results', detail: 'PDF/Excel marks + certificates auto-generated.', to: flow === 'ended' && nextExam ? `/admin/results?examId=${nextExam.id}` : '/admin/exams' },
            ];
            return steps.map((step, i) => {
              const active = i === activeStep;
              const done = !!nextExam && i < activeStep;
              return (
                <Link key={step.label} to={step.to} aria-current={active ? 'step' : undefined}
                  className={`flex items-center gap-4 px-5 py-3 hover:bg-gray-50 ${active ? 'bg-emerald-50/60' : ''}`}>
                  <div className="flex-1 min-w-0">
                    <div className={`text-sm font-medium ${done ? 'text-gray-400' : 'text-gray-900'}`}>
                      {step.label}{active ? '  ← do this now' : done ? '  ✓ done' : ''}
                    </div>
                    <div className="text-xs text-gray-400 mt-0.5">{step.detail}</div>
                  </div>
                  <Icon name="arrow-right" size={15} />
                </Link>
              );
            });
          })()}
        </div>
      </div>

      {summary && (summary.totalStudents === 0 || summary.totalQuestions === 0 || summary.totalExams === 0) && <SetupWizard />}

      {/* ── Quick actions ── */}
      <div className="flex flex-wrap gap-2">
        <Link to="/admin/students/import" className="btn-secondary btn-sm gap-1.5"><Icon name="users" size={13} /> Import students</Link>
        <Link to="/admin/questions"       className="btn-secondary btn-sm gap-1.5"><Icon name="file-text" size={13} /> Add questions</Link>
      </div>

      {/* ── Stats ── */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <StatCard
          label="Active students"
          value={summary?.totalStudents}
          sub={summary?.inactiveStudents ? `${summary.registeredStudents ?? summary.totalStudents + summary.inactiveStudents} registered · ${summary.inactiveStudents} inactive` : 'Registered and eligible for seating'}
          to="/admin/students"
        />
        <StatCard label="Questions in bank" value={summary?.totalQuestions} sub="All subjects — each exam uses its selected pool" to="/admin/questions" />
        <StatCard
          label="Exams beyond draft"
          value={summary?.publishedExams}
          sub={summary ? `${summary.totalExams} total · ${summary.draftExams ?? summary.totalExams - summary.publishedExams} draft` : undefined}
          to="/admin/exams"
        />
        <StatCard
          label="Submitted attempts"
          value={summary?.totalAttempts}
          sub="Across all exams — matches Results"
          to="/admin/results"
        />
        <StatCard
          label="In progress now"
          value={summary?.inProgress}
          sub="Started, not yet submitted"
          to="/admin/live"
          live
        />
        <StatCard
          label="Average score"
          value={summary ? (summary.totalAttempts ? `${summary.averageScore}%` : '—') : undefined}
          sub="Submitted attempts, all exams"
          to="/admin/results"
        />
      </div>

      {/* ── Live connections ── */}
      {status && status.clients.length > 0 && (
        <div className="card">
          <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              <h2 className="text-sm font-semibold text-gray-900">Students online</h2>
              <span className="text-xs text-gray-400 ml-1">({status.connectedClients})</span>
            </div>
            <Link
              to="/admin/live"
              className="text-xs font-medium text-gray-500 hover:text-gray-900 flex items-center gap-1 transition-colors"
            >
              Full view <Icon name="external-link" size={12} />
            </Link>
          </div>
          <div className="divide-y divide-gray-100">
            {status.clients.slice(0, 10).map((c, i) => (
              <div key={i} className="flex items-center justify-between px-5 py-3 hover:bg-gray-50 transition-colors duration-100">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-7 h-7 rounded-full bg-gray-100 text-gray-600 flex items-center justify-center text-xs font-semibold shrink-0 select-none">
                    {c.name.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-gray-900 truncate">{c.name}</div>
                    <div className="text-xs text-gray-400 font-mono">{c.admissionNumber}</div>
                  </div>
                </div>
                <div className="shrink-0 ml-4">
                  {c.examTitle
                    ? <span className="badge badge-primary">{c.examTitle}</span>
                    : <span className="text-xs text-gray-400">—</span>}
                </div>
              </div>
            ))}
            {status.clients.length > 10 && (
              <div className="px-5 py-3 text-center">
                <Link to="/admin/live" className="text-xs text-gray-500 hover:text-gray-900 font-medium transition-colors">
                  +{status.clients.length - 10} more
                </Link>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
