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

interface ItemAnalysisRow {
  question_id: number;
  question_text: string;
  difficulty: string | null;
  served: number;
  correct: number;
  skipped: number;
  facility_percent: number;
  discrimination: number | null;
  discrimination_label: string | null;
  flag: string | null;
  opt_a: number;
  opt_b: number;
  opt_c: number;
  opt_d: number;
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
  const [tab, setTab] = useState<'results' | 'analysis'>('results');
  const [analysis, setAnalysis] = useState<ItemAnalysisRow[]>([]);
  const [analysisLoading, setAnalysisLoading] = useState(false);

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

  useEffect(() => {
    if (!examId || tab !== 'analysis') return;
    setAnalysisLoading(true);
    api
      .get(`/results/exam/${examId}/item-analysis`)
      .then((res) => setAnalysis(res.data.items))
      .catch((err) => showToast(apiErrorMessage(err), 'error'))
      .finally(() => setAnalysisLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId, tab]);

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
    <div className="page-section">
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
            <div key={s.label} className="card p-3">
              <div className="stat-label">{s.label}</div>
              <div className="stat-value mt-1">{s.value}</div>
            </div>
          ))}
        </div>
      )}

      <div className="flex justify-end gap-2">
        <button className="btn-secondary btn-sm" onClick={() => exportFile('excel')} disabled={!examId}>Export Excel</button>
        <button className="btn-secondary btn-sm" onClick={() => exportFile('pdf')} disabled={!examId}>Export / Print PDF</button>
      </div>

      <div className="flex gap-1 border-b border-slate-200" role="tablist" aria-label="Results views">
        {([['results', 'Results'], ['analysis', 'Item Analysis']] as const).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors duration-150 ease-out ${tab === key ? 'border-brand-700 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'analysis' ? (
        <div className="table-container">
          <table className="table">
            <thead>
              <tr>
                <th>#</th>
                <th>Question</th>
                <th className="text-center">Served</th>
                <th className="text-center">Correct</th>
                <th className="text-center">Facility</th>
                <th className="text-center">Discrimination</th>
                <th className="text-center">A / B / C / D</th>
                <th>Flag</th>
              </tr>
            </thead>
            <tbody>
              {analysisLoading ? (
                <tr><td colSpan={8} className="py-10 text-center text-slate-400">Loading…</td></tr>
              ) : analysis.length === 0 ? (
                <tr><td colSpan={8} className="py-10 text-center text-slate-400">No submitted attempts for this exam yet.</td></tr>
              ) : (
                analysis.map((item, idx) => (
                  <tr key={item.question_id}>
                    <td className="text-slate-500">{idx + 1}</td>
                    <td className="text-slate-800 max-w-md truncate" title={item.question_text}>{item.question_text}</td>
                    <td className="text-center">{item.served}</td>
                    <td className="text-center">{item.correct}</td>
                    <td className="text-center">{item.facility_percent}%</td>
                    <td className="text-center">
                      {item.discrimination === null ? (
                        <span className="text-slate-400">—</span>
                      ) : (
                        <span title={item.discrimination_label || ''}>
                          {item.discrimination} <span className="text-xs text-slate-400">({item.discrimination_label?.replace('_', ' ')})</span>
                        </span>
                      )}
                    </td>
                    <td className="text-center text-xs text-slate-500">{item.opt_a} / {item.opt_b} / {item.opt_c} / {item.opt_d}</td>
                    <td>
                      {item.flag ? (
                        <span className={item.flag === 'very_easy' ? 'badge-neutral' : 'badge-warning'}>
                          {item.flag === 'very_easy' ? 'Very easy' : 'Very hard / check key'}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          <p className="px-4 py-3 text-xs text-slate-500">
            Facility is the percent of students who answered correctly. Discrimination (point-biserial) compares each question with the total score: 0.4+ is very good, 0.3–0.39 good, 0.2–0.29 fair, below 0.2 poor. It needs at least 5 submitted attempts.
          </p>
        </div>
      ) : (
        <div className="table-container">
        <table className="table">
          <thead>
            <tr>
              <th>Admission No.</th>
              <th>Name</th>
              <th>Class</th>
              <th className="text-center">Tab Switches</th>
              <th>Score</th>
              <th>%</th>
              <th>Result</th>
              <th>Submitted</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
              {loading ? (
                <tr><td colSpan={9} className="py-10 text-center text-slate-400">Loading…</td></tr>
              ) : results.length === 0 ? (
                <tr><td colSpan={9} className="py-10 text-center text-slate-400">No submissions yet for this exam.</td></tr>
              ) : (
                results.map((r) => (
                  <tr key={r.id}>
                    <td className="font-mono text-slate-700">{r.admission_number}</td>
                    <td className="text-slate-800">{r.surname} {r.first_name}</td>
                    <td className="text-slate-500">{r.class_name || '—'}</td>
                    <td className="text-center">{r.tab_switch_count ?? 0}</td>
                    <td className="text-slate-700">{r.correct_count}/{r.total_questions}</td>
                    <td className="font-medium text-slate-800">{r.percentage}%</td>
                    <td>
                      <span className={r.passed ? 'badge-success' : 'badge-danger'}>
                        {r.passed ? 'PASS' : 'FAIL'}
                      </span>
                    </td>
                    <td className="text-slate-400 text-xs">{r.submitted_at}</td>
                    <td className="text-right space-x-1">
                      <button className="btn-ghost btn-sm" onClick={() => setReviewAttemptId(r.id)}>Review</button>
                      <button className="btn-ghost btn-sm text-danger-700" onClick={() => setDeleteTarget(r)}>Reset</button>
                    </td>
                  </tr>
                ))
              )}
          </tbody>
        </table>
        </div>
      )}

      {absentees.length > 0 && (
        <div className="card p-5">
          <h2 className="font-semibold text-slate-900 mb-3">Did Not Attempt ({absentees.length})</h2>
          <div className="flex flex-wrap gap-2">
            {absentees.map((a) => (
              <span key={a.admission_number} className="badge-neutral">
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
            {reviewData.attempt.negative_marking && <div className="text-xs text-warning-700">Negative marking enabled</div>}
            <div className="space-y-3">
              {reviewData.questions.map((q: any, idx: number) => (
                <div key={q.question_id} className="border border-slate-200 rounded-lg p-3">
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <p className="text-sm font-medium text-slate-900">{idx + 1}. {q.question_text}</p>
                    <span className={q.status === 'correct' ? 'badge-success' : q.status === 'incorrect' ? 'badge-danger' : 'badge-neutral'}>{q.status}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-1 text-xs mb-2">
                    {(['A', 'B', 'C', 'D'] as const).map((k) => (
                      <div key={k} className={`${q.student_answer === k ? 'font-semibold text-brand-700' : 'text-slate-600'} ${q.correct_option === k ? 'text-success-700' : ''}`}>
                        {k}. {q.options[k]}{q.correct_option === k ? (
                          <svg className="inline ml-1 align-[-2px]" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
                        ) : ''}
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
