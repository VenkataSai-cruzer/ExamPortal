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

const iconMap: Record<string, JSX.Element> = {
  users: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"><circle cx="9" cy="7" r="4" /><path d="M2 21v-1a7 7 0 0 1 7-7h0a7 7 0 0 1 7 7v1" /><circle cx="17" cy="8" r="3" strokeOpacity="0.6" /><path d="M23 21v-1a5 5 0 0 0-3.5-4.77" strokeOpacity="0.6" /></svg>,
  'file-text': <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" /><path d="M14 2v6h6" /><path d="M9 13h6M9 17h6M9 9h1" /></svg>,
  calendar: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>,
  award: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"><circle cx="12" cy="8" r="6" /><path d="M8.5 13.5 7 22l5-3 5 3-1.5-8.5" /></svg>,
  clock: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></svg>,
  'bar-chart': <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"><path d="M12 20V10M18 20V4M6 20v-4" /></svg>,
};

export default function Dashboard() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [status, setStatus] = useState<ServerStatus | null>(null);

  useEffect(() => {
    const load = () => {
      api.get('/reports/summary').then((res) => setSummary(res.data));
      api.get('/admin/server-status').then((res) => setStatus(res.data));
    };
    load();
    const interval = setInterval(load, 6000);
    return () => clearInterval(interval);
  }, []);

  const cards = [
    { label: 'Students', value: summary?.totalStudents, icon: 'users', to: '/admin/students', accent: 'card-accent-blue', iconColor: 'bg-brand-50 text-brand-600' },
    { label: 'Questions', value: summary?.totalQuestions, icon: 'file-text', to: '/admin/questions', accent: 'card-accent-purple', iconColor: 'bg-purple-50 text-purple-600' },
    { label: 'Published Exams', value: summary?.publishedExams, sub: `of ${summary?.totalExams ?? 0} total`, icon: 'calendar', to: '/admin/exams', accent: 'card-accent-blue', iconColor: 'bg-brand-50 text-brand-600' },
    { label: 'Completed Attempts', value: summary?.totalAttempts, icon: 'award', to: '/admin/results', accent: 'card-accent-green', iconColor: 'bg-emerald-50 text-emerald-600' },
    { label: 'In Progress Now', value: summary?.inProgress, icon: 'clock', to: '/admin/live', accent: 'card-accent-amber', iconColor: 'bg-amber-50 text-amber-600', emphasize: true },
    { label: 'Average Score', value: summary ? `${summary.averageScore}%` : undefined, icon: 'bar-chart', to: '/admin/reports', accent: 'card-accent-blue', iconColor: 'bg-brand-50 text-brand-600' },
  ];

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Page header */}
      <div className="page-header">
        <h1 className="page-title">Dashboard</h1>
        <p className="page-subtitle">Overview of your examination system.</p>
      </div>

      {/* Network card */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-brand-700 via-brand-800 to-navy-900 text-white shadow-card-xl p-6">
        <div className="absolute top-0 right-0 w-64 h-64 bg-white/5 rounded-full -translate-y-1/2 translate-x-1/3" />
        <div className="relative flex flex-wrap items-center justify-between gap-6">
          <div>
            <div className="text-brand-200 text-xs font-semibold uppercase tracking-wider mb-2">Server Address (share with students)</div>
            <div className="text-3xl font-bold font-mono tracking-tight">{status ? `${status.primaryIP}:${status.port}` : '—'}</div>
            <p className="text-brand-200 text-sm mt-2 max-w-md">Student kiosks on this network find the server automatically. This address is the fallback if auto-discovery is blocked.</p>
          </div>
          <div className="flex items-center gap-3 bg-white/10 backdrop-blur-sm px-5 py-3 rounded-xl border border-white/10">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
            <div>
              <div className="text-2xl font-bold leading-none">{status?.connectedClients ?? 0}</div>
              <div className="text-brand-200 text-xs mt-0.5">connected now</div>
            </div>
          </div>
        </div>
      </div>

      {/* First-run checklist: guide a new college to its first exam */}
      {summary && (summary.totalStudents === 0 || summary.totalQuestions === 0 || summary.totalExams === 0) && (
        <div className="card p-6">
          <h2 className="font-semibold text-slate-900">Get started</h2>
          <p className="text-sm text-slate-500 mt-1">Three steps to your first exam.</p>
          <ol className="mt-4 space-y-3">
            {[
              { done: summary.totalStudents > 0, label: 'Add students', detail: 'Import a class list or add students one by one.', to: '/admin/students/import' },
              { done: summary.totalQuestions > 0, label: 'Build the question bank', detail: 'Add questions with difficulty tags for adaptive exams.', to: '/admin/questions' },
              { done: summary.totalExams > 0, label: 'Create and release an exam', detail: 'Publish, assign seats, and push it to the lab PCs.', to: '/admin/exams' },
            ].map((stepItem, i) => (
              <li key={stepItem.label} className="flex items-start gap-3">
                <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                  stepItem.done ? 'bg-emerald-100 text-emerald-700' : 'bg-brand-100 text-brand-700'
                }`}>
                  {stepItem.done ? '✓' : i + 1}
                </span>
                <div className="flex-1">
                  <Link to={stepItem.to} className={`text-sm font-medium hover:text-brand-700 ${stepItem.done ? 'text-slate-400 line-through' : 'text-slate-900'}`}>
                    {stepItem.label}
                  </Link>
                  <p className="text-xs text-slate-400">{stepItem.detail}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* Quick actions */}
      <div className="flex flex-wrap gap-2">
        <Link to="/admin/exams" className="btn-primary">New exam</Link>
        <Link to="/admin/live" className="btn-secondary">Live monitoring</Link>
        <Link to="/admin/students/import" className="btn-secondary">Import students</Link>
        <Link to="/admin/results" className="btn-secondary">View results</Link>
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 animate-slide-in-up">
        {cards.map((c) => (
          <Link key={c.label} to={c.to} className={`stat-card card-hover block ${c.accent}`}>
            <div className="flex items-start justify-between">
              <div className="min-w-0">
                <div className="stat-label">{c.label}</div>
                <div className={`stat-value mt-1.5 ${c.emphasize && c.value ? 'text-amber-600' : ''}`}>
                  {c.value ?? <span className="inline-block w-12 h-7 bg-slate-100 rounded animate-pulse align-middle" />}
                </div>
                {c.sub && <div className="text-xs text-slate-400 mt-1">{c.sub}</div>}
              </div>
              <div className={`stat-icon ${c.iconColor}`}>
                {iconMap[c.icon]}
              </div>
            </div>
          </Link>
        ))}
      </div>

      {/* Live connections */}
      {status && status.clients.length > 0 && (
        <div className="card">
          <div className="card-header flex items-center justify-between">
            <h2 className="section-title">Live Connections</h2>
            <span className="badge-success">{status.clients.length} active</span>
          </div>
          <div className="divide-y divide-slate-100">
            {status.clients.map((c, i) => (
              <div key={i} className="flex items-center justify-between px-5 py-3 hover:bg-slate-50/50 transition-colors">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-full bg-brand-100 text-brand-700 flex items-center justify-center text-xs font-bold">
                    {c.name.charAt(0).toUpperCase()}
                  </div>
                  <div>
                    <span className="font-medium text-slate-800 text-sm">{c.name}</span>
                    <span className="text-slate-400 ml-2 font-mono text-xs">{c.admissionNumber}</span>
                  </div>
                </div>
                <span className="text-slate-500 text-xs bg-slate-100 px-2.5 py-1 rounded-full">{c.examTitle || 'Browsing'}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}