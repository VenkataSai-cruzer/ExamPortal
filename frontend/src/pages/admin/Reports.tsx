import { useEffect, useState } from 'react';
import api from '../../api/client';

interface Row {
  subject_name?: string; class_name?: string;
  attempts: number; average: number; highest: number; lowest: number; pass_count: number; fail_count: number;
}
interface LeaderRow {
  percentage: number; score: number; total_questions: number;
  admission_number: string; surname: string; first_name: string; exam_title: string;
}

function ReportTable({ rows, labelKey, title, onExport }: {
  rows: Row[]; labelKey: 'subject_name' | 'class_name'; title: string; onExport: () => void;
}) {
  return (
    <div className="card">
      <div className="card-header flex items-center justify-between">
        <span className="text-sm font-semibold text-gray-900">{title}</span>
        <button className="btn-secondary btn-sm" onClick={onExport}>Export Excel</button>
      </div>
      <div className="table-container border-0 rounded-none rounded-b-xl">
        <table className="table">
          <thead>
            <tr>
              <th>{labelKey === 'subject_name' ? 'Subject' : 'Class'}</th>
              <th className="text-right">Attempts</th>
              <th className="text-right">Average</th>
              <th className="text-right">Highest</th>
              <th className="text-right">Lowest</th>
              <th className="text-right">Pass / Fail</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={6} className="py-10 text-center text-gray-400 text-sm">No data yet.</td></tr>
            ) : rows.map((r, i) => (
              <tr key={i}>
                <td className="font-medium text-gray-900">{r[labelKey]}</td>
                <td className="text-right tabular-nums text-gray-600">{r.attempts}</td>
                <td className="text-right tabular-nums text-gray-600">{r.average}%</td>
                <td className="text-right tabular-nums text-gray-600">{r.highest}%</td>
                <td className="text-right tabular-nums text-gray-600">{r.lowest}%</td>
                <td className="text-right tabular-nums text-gray-600">{r.pass_count} / {r.fail_count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function Reports() {
  const [bySubject, setBySubject] = useState<Row[]>([]);
  const [byClass, setByClass] = useState<Row[]>([]);
  const [top, setTop] = useState<LeaderRow[]>([]);
  const [bottom, setBottom] = useState<LeaderRow[]>([]);

  useEffect(() => {
    api.get('/reports/by-subject').then((r) => setBySubject(r.data.report));
    api.get('/reports/by-class').then((r) => setByClass(r.data.report));
    api.get('/reports/leaderboard', { params: { limit: 5 } }).then((r) => { setTop(r.data.top); setBottom(r.data.bottom); });
  }, []);

  const exportReport = (type: 'by-subject' | 'by-class') =>
    window.open(`/api/reports/export/excel?type=${type}&token=${localStorage.getItem('cbt_admin_token')}`, '_blank');

  return (
    <div className="page-section max-w-5xl">
      <div className="page-header">
        <h1 className="page-title">Reports</h1>
        <p className="page-subtitle">Performance across subjects and classes.</p>
      </div>

      <ReportTable rows={bySubject} labelKey="subject_name" title="By subject" onExport={() => exportReport('by-subject')} />
      <ReportTable rows={byClass} labelKey="class_name" title="By class" onExport={() => exportReport('by-class')} />

      <div className="grid md:grid-cols-2 gap-4">
        {[
          { title: 'Top performers', data: top, color: 'text-emerald-700' },
          { title: 'Needs attention', data: bottom, color: 'text-red-600' },
        ].map((panel) => (
          <div key={panel.title} className="card">
            <div className="card-header">
              <span className="text-sm font-semibold text-gray-900">{panel.title}</span>
            </div>
            <div className="divide-y divide-gray-100">
              {panel.data.length === 0 ? (
                <p className="text-sm text-gray-400 px-5 py-4">No data yet.</p>
              ) : panel.data.map((r, i) => (
                <div key={i} className="flex items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-gray-900 truncate">{r.surname} {r.first_name}</div>
                    <div className="text-xs text-gray-400 truncate">{r.exam_title}</div>
                  </div>
                  <span className={`text-sm font-bold tabular-nums shrink-0 ${panel.color}`}>{r.percentage}%</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
