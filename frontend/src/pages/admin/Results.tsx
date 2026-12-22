import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiErrorMessage } from '../../api/client';
import { Exam } from '../../types';
import { useToast } from '../../context/ToastContext';
import ConfirmDialog from '../../components/ConfirmDialog';
import Modal from '../../components/Modal';

interface ResultRow {
  id: number;
  student_id: number;
  admission_number: string;
  surname: string;
  first_name: string;
  class_name: string | null;
  correct_count: number;
  total_questions: number;
  percentage: number;
  passed: number;
  submitted_at: string;
  tab_switch_count: number;
}

interface Stats {
  totalAttempts: number;
  highest: number;
  lowest: number;
  average: number;
  passCount: number;
  failCount: number;
}

export default function Results() {
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [exams, setExams] = useState<Exam[]>([]);
  const [examId, setExamId] = useState(searchParams.get('examId') || '');
  const [results, setResults] = useState<ResultRow[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [absentees, setAbsentees] = useState<{ admission_number: string; surname: string; first_name: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ResultRow | null>(null);
  const [reviewAttemptId, setReviewAttemptId] = useState<number | null>(null);
  const [reviewData, setReviewData] = useState<any>(null);
  const [reviewLoading, setReviewLoading] = useState(false);

  useEffect(() => {
    api.get('/exams').then((res) => {
      setExams(res.data.exams);
      if (!examId && res.data.exams.length > 0) setExamId(String(res.data.exams[0].id));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!examId) return;
    setSearchParams({ examId });
    setLoading(true);
    api
      .get(`/results/exam/${examId}`)
      .then((res) => {
        setResults(res.data.results);
        setStats(res.data.stats);
        setAbsentees(res.data.absentees);
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId]);

  useEffect(() => {
    if (!reviewAttemptId) { setReviewData(null); return; }
    setReviewLoading(true);
    api.get(`/results/attempt/${reviewAttemptId}/review`)
      .then((res) => setReviewData(res.data))
      .catch((err) => showToast(apiErrorMessage(err), 'error'))
      .finally(() => setReviewLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewAttemptId]);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.delete(`/results/attempt/${deleteTarget.id}`);
      showToast('Result deleted. Student can retake the exam.');
      setDeleteTarget(null);
      setResults((prev) => prev.filter((r) => r.id !== deleteTarget.id));
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const exportFile = (type: 'excel' | 'pdf') => {
    window.open(`/api/results/exam/${examId}/export/${type}?token=${localStorage.getItem('cbt_admin_token')}`, '_blank');
  };

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Results</h1>
          <p className="page-subtitle">View and export student exam results.</p>
        </div>
        <div className="flex gap-2">
          <select className="input max-w-xs" value={examId} onChange={(e) => setExamId(e.target.value)}>
            {exams.map((e) => (<option key={e.id} value={e.id}>{e.title}</option>))}
          </select>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: 'Attempts', value: stats.totalAttempts },
            { label: 'Average', value: `${stats.average}%` },
            { label: 'Highest', value: `${stats.highest}%` },
            { label: 'Pass / Fail', value: `${stats.passCount} / ${stats.failCount}` },
          ].map((s) => (
            <div key={s.label} className="card p-4">
              <div className="text-slate-500 text-xs font-medium">{s.label}</div>
              <div className="text-xl font-bold text-slate-900 mt-1">{s.value}</div>
            </div>
          ))}
        </div>
      )}

      <div className="flex justify-end gap-2">
        <button className="btn-secondary text-xs" onClick={() => exportFile('excel')} disabled={!examId}>Export Excel</button>
        <button className="btn-secondary text-xs" onClick={() => exportFile('pdf')} disabled={!examId}>Export / Print PDF</button>
      </div>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 text-slate-500 text-left border-b border-slate-200">
                <th className="px-4 py-3 font-medium">Admission No.</th>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Class</th>
                <th className="px-4 py-3 font-medium">Tab Switches</th>
                <th className="px-4 py-3 font-medium">Score</th>
                <th className="px-4 py-3 font-medium">%</th>
                <th className="px-4 py-3 font-medium">Result</th>
                <th className="px-4 py-3 font-medium">Submitted</th>
                <th className="px-4 py-3 font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">Loading…</td></tr>
              ) : results.length === 0 ? (
                <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">No submissions yet for this exam.</td></tr>
              ) : (
                results.map((r) => (
                  <tr key={r.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-slate-700">{r.admission_number}</td>
                    <td className="px-4 py-3 text-slate-800">{r.surname} {r.first_name}</td>
                    <td className="px-4 py-3 text-slate-500">{r.class_name || '—'}</td>
                    <td className="px-4 py-3 text-center">{r.tab_switch_count ?? 0}</td>
                    <td className="px-4 py-3 text-slate-700">{r.correct_count}/{r.total_questions}</td>
                    <td className="px-4 py-3 font-medium text-slate-800">{r.percentage}%</td>
                    <td className="px-4 py-3">
                      <span className={`badge ${r.passed ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
                        {r.passed ? 'PASS' : 'FAIL'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-400 text-xs">{r.submitted_at}</td>
                    <td className="px-4 py-3 text-right space-x-1">
                      <button className="btn-ghost !px-2 !py-1.5 text-xs" onClick={() => setReviewAttemptId(r.id)}>Review</button>
                      <button className="btn-ghost !px-2 !py-1.5 text-xs text-red-600" onClick={() => setDeleteTarget(r)}>Reset</button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {absentees.length > 0 && (
        <div className="card p-5">
          <h2 className="font-semibold text-slate-900 mb-3">Did Not Attempt ({absentees.length})</h2>
          <div className="flex flex-wrap gap-2">
            {absentees.map((a) => (
              <span key={a.admission_number} className="badge bg-slate-100 text-slate-600">
                {a.admission_number} — {a.surname} {a.first_name}
              </span>
            ))}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        title="Reset Result"
        message={`Delete this result for ${deleteTarget?.surname} ${deleteTarget?.first_name}? They will be able to retake the exam.`}
        confirmLabel="Reset"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      <Modal open={!!reviewAttemptId} onClose={() => setReviewAttemptId(null)} title="Attempt Review" size="xl">
        {reviewLoading && <div className="text-slate-400">Loading…</div>}
        {!reviewLoading && reviewData && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
              <div><div className="text-slate-400 text-xs">Student</div><div className="font-medium">{reviewData.attempt.student.surname} {reviewData.attempt.student.first_name}</div></div>
              <div><div className="text-slate-400 text-xs">Exam</div><div className="font-medium">{reviewData.attempt.exam.title}</div></div>
              <div><div className="text-slate-400 text-xs">Score</div><div className="font-medium">{reviewData.attempt.score} ({reviewData.attempt.percentage}%)</div></div>
              <div><div className="text-slate-400 text-xs">Status</div><div className="font-medium">{reviewData.attempt.status}</div></div>
            </div>
            <div className="text-xs text-slate-500">Started: {reviewData.attempt.started_at} · Submitted: {reviewData.attempt.submitted_at}</div>
            {reviewData.attempt.negative_marking && <div className="text-xs text-amber-600">Negative marking enabled</div>}
            <div className="space-y-3">
              {reviewData.questions.map((q: any, idx: number) => (
                <div key={q.question_id} className="border border-slate-200 rounded-lg p-3">
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <p className="text-sm font-medium text-slate-900">{idx + 1}. {q.question_text}</p>
                    <span className={`badge ${q.status === 'correct' ? 'bg-emerald-50 text-emerald-700' : q.status === 'incorrect' ? 'bg-red-50 text-red-700' : 'bg-slate-100 text-slate-600'}`}>{q.status}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-1 text-xs mb-2">
                    {(['A', 'B', 'C', 'D'] as const).map((k) => (
                      <div key={k} className={`${q.student_answer === k ? 'font-semibold text-brand-700' : 'text-slate-600'} ${q.correct_option === k ? 'text-emerald-600' : ''}`}>
                        {k}. {q.options[k]}{q.correct_option === k ? ' ✓' : ''}
                      </div>
                    ))}
                  </div>
                  <div className="text-xs text-slate-500">Awarded: {q.awarded_marks} / {q.max_marks} · Student: {q.student_answer || '—'}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
