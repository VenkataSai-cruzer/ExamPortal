import { useEffect, useState } from 'react';
import api from '../../api/client';

interface Row {
  subject_name?: string;
  class_name?: string;
  attempts: number;
  average: number;
  highest: number;
  lowest: number;
  pass_count: number;
  fail_count: number;
}

interface LeaderRow {
  percentage: number;
  score: number;
  total_questions: number;
  admission_number: string;
  surname: string;
  first_name: string;
  exam_title: string;
}

export default function Reports() {
  const [bySubject, setBySubject] = useState<Row[]>([]);
  const [byClass, setByClass] = useState<Row[]>([]);
  const [top, setTop] = useState<LeaderRow[]>([]);
  const [bottom, setBottom] = useState<LeaderRow[]>([]);

  useEffect(() => {
    api.get('/reports/by-subject').then((res) => setBySubject(res.data.report));
    api.get('/reports/by-class').then((res) => setByClass(res.data.report));
    api.get('/reports/leaderboard', { params: { limit: 5 } }).then((res) => {
      setTop(res.data.top);
      setBottom(res.data.bottom);
    });
  }, []);

  const exportReport = (type: 'by-subject' | 'by-class') => {
    window.open(`/api/reports/export/excel?type=${type}&token=${localStorage.getItem('cbt_admin_token')}`, '_blank');
  };

  const ReportTable = ({ rows, labelKey, title, onExport }: { rows: Row[]; labelKey: 'subject_name' | 'class_name'; title: string; onExport: () => void }) => (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
        <h2 className="section-title">{title}</h2>
        <button className="btn-secondary btn-sm" onClick={onExport}>Export Excel</button>
      </div>
      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>{title.includes('Subject') ? 'Subject' : 'Class'}</th>
              <th>Attempts</th>
              <th>Average</th>
              <th>Highest</th>
              <th>Lowest</th>
              <th>Pass / Fail</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={6} className="py-8 text-center text-slate-400">No data yet.</td></tr>
            ) : (
              rows.map((r, i) => (
                <tr key={i}>
                  <td className="font-medium">{r[labelKey]}</td>
                  <td className="text-slate-600 tabular-nums">{r.attempts}</td>
                  <td className="text-slate-600 tabular-nums">{r.average}%</td>
                  <td className="text-slate-600 tabular-nums">{r.highest}%</td>
                  <td className="text-slate-600 tabular-nums">{r.lowest}%</td>
                  <td className="text-slate-600 tabular-nums">{r.pass_count} / {r.fail_count}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <div className="page-section">
      <div>
        <h1 className="page-title">Reports</h1>
        <p className="page-subtitle">Performance breakdowns across subjects and classes.</p>
      </div>

      <ReportTable rows={bySubject} labelKey="subject_name" title="Subject Report" onExport={() => exportReport('by-subject')} />
      <ReportTable rows={byClass} labelKey="class_name" title="Class Report" onExport={() => exportReport('by-class')} />

      <div className="grid md:grid-cols-2 gap-3">
        <div className="card p-2">
          <h2 className="section-title px-2 pt-2 pb-2">Top Performers</h2>
          <div className="border-t border-slate-100">
            {top.length === 0 && <p className="text-sm text-slate-400 px-2 py-3">No data yet.</p>}
            {top.map((r, i) => (
              <div key={i} className="flex items-center justify-between gap-3 text-sm px-2 py-2.5 border-b border-slate-100 last:border-0">
                <div className="min-w-0">
                  <span className="font-medium text-slate-800">{r.surname} {r.first_name}</span>
                  <span className="text-slate-500 text-xs ml-2">{r.exam_title}</span>
                </div>
                <span className="font-semibold text-success-700 tabular-nums shrink-0">{r.percentage}%</span>
              </div>
            ))}
          </div>
        </div>
        <div className="card p-2">
          <h2 className="section-title px-2 pt-2 pb-2">Needs Attention</h2>
          <div className="border-t border-slate-100">
            {bottom.length === 0 && <p className="text-sm text-slate-400 px-2 py-3">No data yet.</p>}
            {bottom.map((r, i) => (
              <div key={i} className="flex items-center justify-between gap-3 text-sm px-2 py-2.5 border-b border-slate-100 last:border-0">
                <div className="min-w-0">
                  <span className="font-medium text-slate-800">{r.surname} {r.first_name}</span>
                  <span className="text-slate-500 text-xs ml-2">{r.exam_title}</span>
                </div>
                <span className="font-semibold text-danger-700 tabular-nums shrink-0">{r.percentage}%</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
