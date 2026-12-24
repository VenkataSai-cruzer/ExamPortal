import { useEffect, useState } from 'react';
import api, { apiErrorMessage, downloadAuthenticated } from '../../api/client';
import { Exam } from '../../types';
import { useToast } from '../../context/ToastContext';

interface Row {
  subject_name?: string; class_name?: string;
  attempts: number; average: number; highest: number; lowest: number; pass_count: number; fail_count: number;
}
interface AttendanceRow { admission_number: string; name: string; status: string; submitted_at: string | null; }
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
  const [exams, setExams] = useState<Exam[]>([]);
  const [attendanceExamId, setAttendanceExamId] = useState('');
  const [attendance, setAttendance] = useState<AttendanceRow[]>([]);
  const { showToast } = useToast();

  useEffect(() => {
    api.get('/reports/by-subject').then((r) => setBySubject(r.data.report));
    api.get('/reports/by-class').then((r) => setByClass(r.data.report));
    api.get('/exams').then((r) => {
      setExams(r.data.exams);
      if (r.data.exams.length) setAttendanceExamId(String(r.data.exams[0].id));
    });
    api.get('/reports/leaderboard', { params: { limit: 5 } }).then((r) => { setTop(r.data.top); setBottom(r.data.bottom); });
  }, []);

  useEffect(() => {
    if (!attendanceExamId) return;
    api.get(`/reports/attendance/${attendanceExamId}`)
      .then((r) => setAttendance(r.data.attendance))
      .catch((err) => showToast(apiErrorMessage(err), 'error'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attendanceExamId]);

  const exportReport = async (type: 'by-subject' | 'by-class') => {
    try {
      // Authenticated blob download (window.open cannot send the Bearer header).
      await downloadAuthenticated(`/reports/export/excel?type=${type}`, `${type}-report.xlsx`);
      showToast('Report Excel downloaded.');
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  return (
    <div className="page-section max-w-5xl">
      <div className="page-header">
        <h1 className="page-title">Reports</h1>
        <p className="page-subtitle">Performance across subjects and classes.</p>
      </div>

      <ReportTable rows={bySubject} labelKey="subject_name" title="By subject" onExport={() => exportReport('by-subject')} />
      <ReportTable rows={byClass} labelKey="class_name" title="By class" onExport={() => exportReport('by-class')} />

      <div className="card">
        <div className="card-header flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm font-semibold text-gray-900">Attendance</span>
          <select className="input w-56" value={attendanceExamId} onChange={(e) => setAttendanceExamId(e.target.value)}>
            {exams.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
          </select>
        </div>
        <div className="px-5 py-3 text-xs text-gray-500">
          Attempted: {attendance.filter((a) => a.status !== 'Absent').length} · Absent: {attendance.filter((a) => a.status === 'Absent').length} · Total: {attendance.length}
        </div>
        <div className="table-container border-0 rounded-none rounded-b-xl max-h-80 overflow-y-auto">
          <table className="table">
            <thead><tr><th>Admission No.</th><th>Name</th><th>Status</th><th>Submitted</th></tr></thead>
            <tbody>
              {attendance.length === 0 ? (
                <tr><td colSpan={4} className="py-10 text-center text-gray-400 text-sm">No attendance data yet.</td></tr>
              ) : attendance.map((a) => (
                <tr key={a.admission_number}>
                  <td className="font-mono text-xs">{a.admission_number}</td>
                  <td className="font-medium text-gray-900">{a.name}</td>
                  <td><span className={`badge ${a.status === 'Absent' ? 'badge-danger' : 'badge-success'}`}>{a.status}</span></td>
                  <td className="text-xs text-gray-400">{a.submitted_at || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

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
