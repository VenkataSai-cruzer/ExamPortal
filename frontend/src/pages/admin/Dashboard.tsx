import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/client';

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

// Lucide line icons, 1.75 stroke, 20 px.
const PageIcon = ({ name }: { name: string }) => {
  const paths: Record<string, JSX.Element> = {
    users: <><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></>,
    'file-text': <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M9 13h6M9 17h4"/></>,
    calendar: <><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></>,
    award: <><circle cx="12" cy="8" r="6"/><path d="M8.21 13.89 7 23l5-3 5 3-1.21-9.11"/></>,
    clock: <><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></>,
    'bar-chart-2': <path d="M18 20V10M12 20V4M6 20v-6"/>,
    check: <path d="M20 6 9 17l-5-5"/>,
    server: <><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6 6h.01M6 18h.01"/></>,
  };
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name] ?? null}
    </svg>
  );
};

export default function Dashboard() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [status, setStatus] = useState<ServerStatus | null>(null);

  useEffect(() => {
    const load = () => {
      api.get('/reports/summary').then((res) => setSummary(res.data)).catch(() => {});
      api.get('/admin/server-status').then((res) => setStatus(res.data)).catch(() => {});
    };
    load();
    const interval = setInterval(load, 8000);
    return () => clearInterval(interval);
  }, []);

  const statCards = [
    { label: 'Students',           value: summary?.totalStudents,  icon: 'users',       to: '/admin/students'  },
    { label: 'Questions',          value: summary?.totalQuestions, icon: 'file-text',   to: '/admin/questions' },
    { label: 'Published Exams',    value: summary?.publishedExams, sub: `of ${summary?.totalExams ?? 0} total`, icon: 'calendar', to: '/admin/exams' },
    { label: 'Completed Attempts', value: summary?.totalAttempts,  icon: 'award',       to: '/admin/results'   },
    { label: 'In Progress Now',    value: summary?.inProgress,     icon: 'clock',       to: '/admin/live', accent: true },
    { label: 'Average Score',      value: summary ? `${summary.averageScore}%` : undefined, icon: 'bar-chart-2', to: '/admin/reports' },
  ];

  return (
    <div className="page-section">
      <div className="page-header">
        <h1 className="page-title">Dashboard</h1>
        <p className="page-subtitle">Overview of your examination system.</p>
      </div>

      {/* Server address — one surface */}
      <div className="card p-2">
        <div className="flex flex-wrap items-center justify-between gap-4 p-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Server address — share with students
            </div>
            <div className="text-2xl font-bold font-mono text-slate-900 mt-1">
              {status ? `${status.primaryIP}:${status.port}` : '—'}
            </div>
            <p className="text-sm text-slate-500 mt-1">
              Kiosks find the server automatically. Use this address as fallback if auto-discovery is blocked.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="status-dot-green" aria-hidden="true" />
            <span className="text-2xl font-bold text-slate-900 tabular-nums">{status?.connectedClients ?? 0}</span>
            <span className="text-sm text-slate-500">connected</span>
          </div>
        </div>
      </div>

      {/* First-run checklist */}
      {summary && (summary.totalStudents === 0 || summary.totalQuestions === 0 || summary.totalExams === 0) && (
        <div className="card p-2">
          <div className="px-2 pt-2 pb-1">
            <h2 className="section-title">Get started</h2>
            <p className="text-sm text-slate-500 mt-0.5">Three steps to your first exam.</p>
          </div>
          <ol className="divide-y divide-slate-100">
            {[
              { done: summary.totalStudents > 0,  label: 'Add students',               detail: 'Import a class list or add students one by one.',          to: '/admin/students/import' },
              { done: summary.totalQuestions > 0, label: 'Build the question bank',    detail: 'Add questions with difficulty tags for adaptive exams.',    to: '/admin/questions'      },
              { done: summary.totalExams > 0,     label: 'Create and release an exam', detail: 'Publish, assign seats, and push it to the lab PCs.',        to: '/admin/exams'          },
            ].map((step, i) => (
              <li key={step.label} className="flex items-start gap-3 px-2 py-3">
                <span className={`w-5 h-5 rounded-md flex items-center justify-center text-xs font-mono font-bold shrink-0 mt-0.5 ${
                  step.done ? 'bg-slate-100 text-slate-400' : 'bg-brand-700 text-white'
                }`}>
                  {step.done ? (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  ) : i + 1}
                </span>
                <div className="min-w-0">
                  <Link
                    to={step.to}
                    className={`text-sm font-medium transition-colors duration-150 ease-out ${
                      step.done ? 'text-slate-400 line-through' : 'text-slate-900 hover:text-brand-700'
                    }`}
                  >
                    {step.label}
                  </Link>
                  <p className="text-xs text-slate-500 mt-1">{step.detail}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* Quick actions */}
      <div className="flex flex-wrap gap-2">
        <Link to="/admin/exams"           className="btn-primary">New exam</Link>
        <Link to="/admin/live"            className="btn-secondary">Live monitoring</Link>
        <Link to="/admin/students/import" className="btn-secondary">Import students</Link>
        <Link to="/admin/results"         className="btn-secondary">View results</Link>
      </div>

      {/* Stat cards — single surface each, outer 16 / padding 8 / inner 8 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {statCards.map((c) => (
          <Link key={c.label} to={c.to} className="card card-hover block p-2">
            <div className="flex items-start justify-between gap-3 p-2">
              <div className="min-w-0">
                <div className="stat-label">{c.label}</div>
                <div className={`stat-value mt-1 ${c.accent ? 'text-brand-700' : 'text-slate-900'}`}>
                  {c.value !== undefined
                    ? c.value
                    : <span className="skeleton inline-block w-12 h-7 align-middle" />}
                </div>
                {c.sub && <div className="text-xs text-slate-500 mt-1">{c.sub}</div>}
              </div>
              <div className="stat-icon shrink-0">
                <PageIcon name={c.icon} />
              </div>
            </div>
          </Link>
        ))}
      </div>

      {/* Live connections — one surface, rows split by 1 px dividers */}
      {status && status.clients.length > 0 && (
        <div className="card p-2">
          <div className="flex items-center justify-between px-2 py-2">
            <h2 className="section-title">Live connections</h2>
            <span className="text-sm text-slate-500 tabular-nums">{status.clients.length} active</span>
          </div>
          <div className="divide-y divide-slate-100 border-t border-slate-100">
            {status.clients.map((c, i) => (
              <div key={i} className="flex items-center justify-between gap-3 px-2 py-2.5">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center text-xs font-bold shrink-0">
                    {c.name.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0 truncate">
                    <span className="font-medium text-slate-800 text-sm">{c.name}</span>
                    <span className="text-slate-400 ml-2 font-mono text-xs">{c.admissionNumber}</span>
                  </div>
                </div>
                <span className="text-xs text-slate-500 shrink-0">{c.examTitle || 'Browsing'}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
