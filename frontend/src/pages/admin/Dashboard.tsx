import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/client';
import SetupWizard from '../../components/SetupWizard';

interface Summary {
  totalStudents: number;
  totalQuestions: number;
  totalExams: number;
  publishedExams: number;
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

function CopyButton({ text }: { text: string }) {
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
      className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-500
        hover:text-gray-900 border border-gray-200 hover:border-gray-300 bg-white
        rounded-md px-2.5 py-1 transition-all duration-150"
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
  const [status, setStatus] = useState<ServerStatus | null>(null);

  useEffect(() => {
    const load = () => {
      api.get('/reports/summary').then((res) => setSummary(res.data)).catch(() => {});
      api.get('/admin/server-status').then((res) => setStatus(res.data)).catch(() => {});
      api.get('/exams').then((res) => { const list = res.data.exams || []; setNextExam(list.find((e: any) => ['kiosk_lobby','live','seating_published','draft'].includes(e.flow_state)) || list[0] || null); }).catch(() => {});
    };
    load();
    const interval = setInterval(load, 8000);
    return () => clearInterval(interval);
  }, []);

  const serverAddr = status ? `${status.primaryIP}:${status.port}` : '—';

  return (
    <div className="max-w-5xl space-y-8">

      {/* ── Header ── */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Dashboard</h1>
          <p className="text-sm text-gray-500 mt-0.5">System overview</p>
        </div>
        <Link
          to="/admin/exams"
          className="inline-flex items-center gap-1.5 bg-gray-900 text-white text-sm font-medium
            px-4 py-2 rounded-lg hover:bg-gray-800 transition-colors duration-150"
        >
          <Icon name="plus" size={14} />
          New exam
        </Link>
      </div>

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
          <CopyButton text={serverAddr} />
          <div className="text-right">
            <div className="text-2xl font-bold text-gray-900 tabular-nums">{status?.connectedClients ?? 0}</div>
            <div className="flex items-center gap-1.5 justify-end">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              <span className="text-xs text-gray-500">connected</span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Next action: one clear path, no hunting ── */}
      <div className="card">
        <div className="px-5 py-4 border-b border-gray-100">
          <h2 className="text-sm font-semibold text-gray-900">Next action{nextExam ? ` — ${nextExam.title}` : ''}</h2>
          <p className="text-xs text-gray-400 mt-0.5">Follow top to bottom. Each step opens the right page.</p>
        </div>
        <div className="divide-y divide-gray-100">
          {[
            { label: '1. Create exam (draft)', detail: 'Details → Questions → Save draft. No date/time needed.', to: '/admin/exams', state: 'draft' },
            { label: '2. Seating — Normal or Toast', detail: 'Automatic assignment. Download faculty PDF for Toast.', to: nextExam ? `/admin/seating?examId=${nextExam.id}` : '/admin/seating', state: 'draft' },
            { label: '3. Publish Seating', detail: 'Locks seating. Kiosks do not open yet.', to: '/admin/exams', state: 'seating_published' },
            { label: '4. Start Kiosk', detail: 'All PCs open lobby with assigned student identity.', to: '/admin/exams', state: 'kiosk_lobby' },
            { label: '5. Start Exam', detail: 'Students begin. Watch Live Monitor.', to: '/admin/exams', state: 'live' },
            { label: '6. End Exam → Results', detail: 'PDF/Excel marks + certificates auto-generated.', to: nextExam ? `/admin/results?examId=${nextExam.id}` : '/admin/results', state: 'ended' },
          ].map((s) => {
            const order = ['draft','seating_published','kiosk_lobby','live','ended'];
            const current = nextExam ? order.indexOf(nextExam.flow_state || 'draft') : -1;
            const mine = order.indexOf(s.state);
            const active = nextExam && ((s.state === 'draft' && current === 0) || mine === current + 1 || (s.state === 'ended' && current === 4));
            return (
              <Link key={s.label} to={s.to} className={`flex items-center gap-4 px-5 py-3 hover:bg-gray-50 ${active ? 'bg-emerald-50/60' : ''}`}>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-gray-900">{s.label}{active ? '  ← do this now' : ''}</div>
                  <div className="text-xs text-gray-400 mt-0.5">{s.detail}</div>
                </div>
                <Icon name="arrow-right" size={15} />
              </Link>
            );
          })}
        </div>
      </div>

      {summary && (summary.totalStudents === 0 || summary.totalQuestions === 0 || summary.totalExams === 0) && <SetupWizard />}

      {/* ── Get started (only shown when setup is incomplete) ── */}
      {summary && (summary.totalStudents === 0 || summary.totalQuestions === 0 || summary.totalExams === 0) && (
        <div className="card">
          <div className="px-5 py-4 border-b border-gray-100">
            <h2 className="text-sm font-semibold text-gray-900">Setup checklist</h2>
            <p className="text-xs text-gray-400 mt-0.5">Complete these steps to run your first exam.</p>
          </div>
          <div className="divide-y divide-gray-100">
            {[
              {
                done: summary.totalStudents > 0,
                step: '1',
                label: 'Add students',
                detail: 'Import a class list or add students manually.',
                to: '/admin/students/import',
              },
              {
                done: summary.totalQuestions > 0,
                step: '2',
                label: 'Add questions',
                detail: 'Build your question bank before creating an exam.',
                to: '/admin/questions',
              },
              {
                done: summary.totalExams > 0,
                step: '3',
                label: 'Create an exam',
                detail: 'Set up and publish an exam for students.',
                to: '/admin/exams',
              },
            ].map((s) => (
              <Link
                key={s.label}
                to={s.to}
                className="flex items-center gap-4 px-5 py-4 hover:bg-gray-50 transition-colors duration-100 group"
              >
                <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                  s.done ? 'bg-emerald-100 text-emerald-600' : 'bg-gray-900 text-white'
                }`}>
                  {s.done
                    ? <Icon name="check" size={13} />
                    : s.step}
                </div>
                <div className="flex-1 min-w-0">
                  <div className={`text-sm font-medium ${s.done ? 'line-through text-gray-400' : 'text-gray-900'}`}>
                    {s.label}
                  </div>
                  <div className="text-xs text-gray-400 mt-0.5">{s.detail}</div>
                </div>
                {!s.done && (
                  <span className="text-gray-300 group-hover:text-gray-500 transition-colors duration-100">
                    <Icon name="arrow-right" size={15} />
                  </span>
                )}
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* ── Quick actions ── */}
      <div className="flex flex-wrap gap-2">
        <Link to="/admin/live"            className="btn-secondary btn-sm gap-1.5"><Icon name="clock" size={13} /> Live monitor</Link>
        <Link to="/admin/students/import" className="btn-secondary btn-sm gap-1.5"><Icon name="users" size={13} /> Import students</Link>
        <Link to="/admin/results"         className="btn-secondary btn-sm gap-1.5"><Icon name="award" size={13} /> Results</Link>
        <Link to="/admin/reports"         className="btn-secondary btn-sm gap-1.5"><Icon name="bar-chart-2" size={13} /> Reports</Link>
      </div>

      {/* ── Stats ── */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <StatCard label="Students"          value={summary?.totalStudents}  to="/admin/students" />
        <StatCard label="Questions"         value={summary?.totalQuestions} to="/admin/questions" />
        <StatCard
          label="Published exams"
          value={summary?.publishedExams}
          sub={`${summary?.totalExams ?? 0} total`}
          to="/admin/exams"
        />
        <StatCard label="Completed attempts" value={summary?.totalAttempts} to="/admin/results" />
        <StatCard
          label="In progress now"
          value={summary?.inProgress}
          to="/admin/live"
          live
        />
        <StatCard
          label="Average score"
          value={summary ? `${summary.averageScore}%` : undefined}
          to="/admin/reports"
        />
      </div>

      {/* ── Live connections ── */}
      {status && status.clients.length > 0 && (
        <div className="card">
          <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              <h2 className="text-sm font-semibold text-gray-900">Active connections</h2>
              <span className="text-xs text-gray-400 ml-1">({status.clients.length})</span>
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
