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

type SectionState = 'loading' | 'ready' | 'error';

function ReportTable({ rows, labelKey, title, onExport, state, error, onRetry }: {
  rows: Row[]; labelKey: 'subject_name' | 'class_name'; title: string; onExport: () => void;
  state: SectionState; error?: string; onRetry: () => void;
}) {
  return (
    <div className="card">
      <div className="card-header flex items-center justify-between">
        <span className="text-sm font-semibold text-gray-900">{title}</span>
        <button className="btn-secondary btn-sm" onClick={onExport} disabled={state !== 'ready' || rows.length === 0} title={state === 'ready' && rows.length === 0 ? 'No data to export yet' : undefined}>Export Excel</button>
      </div>
      <div className="table-container border-0 rounded-none rounded-b-xl">
        <table className="table">
          <thead>
            <tr>
              <th>{labelKey === 'subject_name' ? 'Subject' : 'Section'}</th>
              <th className="text-right">Attempts</th>
              <th className="text-right">Average</th>
              <th className="text-right">Highest</th>
              <th className="text-right">Lowest</th>
              <th className="text-right">Pass / Fail</th>
            </tr>
          </thead>
          <tbody>
            {state === 'loading' ? (
              <tr><td colSpan={6} className="py-10 text-center text-gray-400 text-sm" role="status">Loading…</td></tr>
            ) : state === 'error' ? (
              <tr><td colSpan={6} className="py-10 text-center text-red-700 text-sm" role="alert">Could not load this report{error ? `: ${error}` : ''}. <button className="underline font-medium" onClick={onRetry}>Try again</button></td></tr>
            ) : rows.length === 0 ? (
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
  const [subjectState, setSubjectState] = useState<SectionState>('loading');
  const [classState, setClassState] = useState<SectionState>('loading');
  const [boardState, setBoardState] = useState<SectionState>('loading');
  const [examsState, setExamsState] = useState<SectionState>('loading');
  const [attendanceState, setAttendanceState] = useState<SectionState>('loading');
  const [sectionErrors, setSectionErrors] = useState<Record<string, string>>({});

  const loadAll = () => {
    setSubjectState('loading'); setClassState('loading');
    setBoardState('loading'); setExamsState('loading');
    api.get('/reports/by-subject')
      .then((r) => { setBySubject(r.data.report || []); setSubjectState('ready'); })
      .catch((err) => { setSectionErrors((e) => ({ ...e, subject: apiErrorMessage(err) })); setSubjectState('error'); });
    api.get('/reports/by-class')
      .then((r) => { setByClass(r.data.report || []); setClassState('ready'); })
      .catch((err) => { setSectionErrors((e) => ({ ...e, class: apiErrorMessage(err) })); setClassState('error'); });
    api.get('/exams')
      .then((r) => {
        setExams(r.data.exams || []);
        setExamsState('ready');
        if ((r.data.exams || []).length) setAttendanceExamId((cur) => cur || String(r.data.exams[0].id));
        else setAttendanceState('ready');
      })
      .catch((err) => { setSectionErrors((e) => ({ ...e, exams: apiErrorMessage(err) })); setExamsState('error'); setAttendanceState('error'); });
    api.get('/reports/leaderboard', { params: { limit: 5 } })
      .then((r) => { setTop(r.data.top || []); setBottom(r.data.bottom || []); setBoardState('ready'); })
      .catch((err) => { setSectionErrors((e) => ({ ...e, board: apiErrorMessage(err) })); setBoardState('error'); });
  };

  useEffect(loadAll, []);

  const loadAttendance = (id: string) => {
    if (!id) return;
    setAttendanceState('loading');
    api.get(`/reports/attendance/${id}`)
      .then((r) => { setAttendance(r.data.attendance || []); setAttendanceState('ready'); })
      .catch((err) => { setSectionErrors((e) => ({ ...e, attendance: apiErrorMessage(err) })); setAttendanceState('error'); });
  };

  useEffect(() => { loadAttendance(attendanceExamId); // eslint-disable-next-line react-hooks/exhaustive-deps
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
        <p className="page-subtitle">Performance across subjects and sections.</p>
      </div>

      <ReportTable rows={bySubject} labelKey="subject_name" title="By subject" state={subjectState} error={sectionErrors.subject} onRetry={loadAll} onExport={() => exportReport('by-subject')} />
      <ReportTable rows={byClass} labelKey="class_name" title="By section" state={classState} error={sectionErrors.class} onRetry={loadAll} onExport={() => exportReport('by-class')} />

      <div className="card">
        <div className="card-header flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm font-semibold text-gray-900">Attendance</span>
          <select className="input w-56" aria-label="Select exam for attendance" value={attendanceExamId} onChange={(e) => setAttendanceExamId(e.target.value)} disabled={examsState !== 'ready' || exams.length === 0}>
            {examsState === 'loading' && <option value="">Loading exams…</option>}
            {examsState === 'error' && <option value="">Exams could not be loaded</option>}
            {examsState === 'ready' && exams.length === 0 && <option value="">No exams yet</option>}
            {exams.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
          </select>
        </div>
        <div className="px-5 py-3 text-xs text-gray-500" role="status">
          {attendanceState === 'loading' ? 'Loading attendance…'
            : attendanceState === 'error' ? <>Attendance could not be loaded{sectionErrors.attendance || sectionErrors.exams ? `: ${sectionErrors.attendance || sectionErrors.exams}` : ''}. <button className="underline font-medium" onClick={() => attendanceExamId ? loadAttendance(attendanceExamId) : loadAll()}>Try again</button></>
            : exams.length === 0 ? 'No exams yet — attendance appears after an exam is created.'
            : `Attempted: ${attendance.filter((a) => a.status !== 'Absent').length} · Absent: ${attendance.filter((a) => a.status === 'Absent').length} · Total: ${attendance.length}`}
        </div>
        <div className="table-container border-0 rounded-none rounded-b-xl max-h-80 overflow-y-auto">
          <table className="table">
            <thead><tr><th>Registration no.</th><th>Name</th><th>Status</th><th>Submitted</th></tr></thead>
            <tbody>
              {attendanceState === 'loading' ? (
                <tr><td colSpan={4} className="py-10 text-center text-gray-400 text-sm">Loading…</td></tr>
              ) : attendanceState === 'error' ? (
                <tr><td colSpan={4} className="py-10 text-center text-red-700 text-sm">Attendance could not be loaded.</td></tr>
              ) : attendance.length === 0 ? (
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
              {boardState === 'loading' ? (
                <p className="text-sm text-gray-400 px-5 py-4" role="status">Loading…</p>
              ) : boardState === 'error' ? (
                <p className="text-sm text-red-700 px-5 py-4" role="alert">Could not load{sectionErrors.board ? `: ${sectionErrors.board}` : ''}. <button className="underline font-medium" onClick={loadAll}>Try again</button></p>
              ) : panel.data.length === 0 ? (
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
