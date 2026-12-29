import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiErrorMessage, downloadAuthenticated } from '../../api/client';
import { Exam } from '../../types';
import { useToast } from '../../context/ToastContext';
import ConfirmDialog from '../../components/ConfirmDialog';
import Modal from '../../components/Modal';
import { useAdminAuth } from '../../context/AdminAuthContext';
import { formatDbDateTime } from '../../utils/dateTime';
import { defaultResultsExamId, displayExamTitle, examStageLabel, sortExamsByRecency, ExamListRow } from '../../utils/examSelection';

interface ResultRow {
  id: number; student_id: number; admission_number: string; surname: string; first_name: string;
  class_name: string | null; system_number: string | null; correct_count: number; total_questions: number;
  score: number; total_marks: number | null; marking_status?: string;
  percentage: number; passed: number; submitted_at: string; tab_switch_count: number;
}
interface Stats { totalAttempts: number; scoredAttempts?: number; markingPending?: number; highest: number; lowest: number; average: number; passCount: number; failCount: number; }
interface ItemRow {
  question_id: number; question_text: string; difficulty: string | null;
  question_type?: string; marked?: number;
  served: number; correct: number; skipped: number; facility_percent: number;
  discrimination: number | null; discrimination_label: string | null; flag: string | null;
  correct_option: string | null;
  opt_a: number; opt_b: number; opt_c: number; opt_d: number;
}

type ExamRow = ExamListRow;

export default function Results() {
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [exams, setExams] = useState<ExamRow[]>([]);
  const [resultSearch, setResultSearch] = useState('');
  const [examId, setExamId] = useState(searchParams.get('examId') || searchParams.get('exam_id') || '');
  const [results, setResults] = useState<ResultRow[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [absentees, setAbsentees] = useState<{ admission_number: string; surname: string; first_name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<ResultRow | null>(null);
  const [reviewAttemptId, setReviewAttemptId] = useState<number | null>(null);
  const [reviewData, setReviewData] = useState<any>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [tab, setTab] = useState<'results' | 'analysis'>('results');
  const [analysis, setAnalysis] = useState<ItemRow[]>([]);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [regradeTarget, setRegradeTarget] = useState<ItemRow | null>(null);
  const [regradeOption, setRegradeOption] = useState('A');
  const [regradeReason, setRegradeReason] = useState('');
  const [loadError, setLoadError] = useState('');
  const [examsLoading, setExamsLoading] = useState(true);
  const [busyAction, setBusyAction] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const [markInputs, setMarkInputs] = useState<Record<number, { marks: string; feedback: string }>>({});
  const [markingBusy, setMarkingBusy] = useState(false);
  const resultsSeq = useRef(0);
  const { admin } = useAdminAuth();
  const isAdmin = admin?.role === 'admin';

  useEffect(() => {
    api.get('/exams').then((res) => {
      const list: ExamRow[] = sortExamsByRecency(res.data.exams || []);
      setExams(list);
      // Keep a valid deep-link (?examId=); otherwise open the most
      // recently conducted ended exam (shared default with Certificates).
      if (!examId && !list.some((e) => String(e.id) === String(examId))) setExamId(defaultResultsExamId(list)); else if (examId && !list.some((e) => String(e.id) === String(examId))) setLoadError('That exam link does not match an exam. Choose an exam above.');
      if (list.length === 0) setLoading(false);
    }).catch((err) => { setLoadError(apiErrorMessage(err)); setLoading(false); })
      .finally(() => setExamsLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadResults = () => {
    if (!examId) return;
    const seq = ++resultsSeq.current;
    setLoading(true);
    api.get(`/results/exam/${examId}`).then((res) => {
      if (seq !== resultsSeq.current) return; // stale exam switch
      setResults(res.data.results); setStats(res.data.stats); setAbsentees(res.data.absentees);
      setLoadError('');
    }).catch((err) => { if (seq === resultsSeq.current) setLoadError(apiErrorMessage(err)); })
      .finally(() => { if (seq === resultsSeq.current) setLoading(false); });
  };

  useEffect(() => {
    if (!examId || examsLoading || !exams.some((e) => String(e.id) === examId)) return;
    setSearchParams({ examId }, { replace: true });
    // Never show the previous exam's figures while the next one loads.
    setResults([]); setStats(null); setAbsentees([]); setAnalysis([]);
    loadResults();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId, examsLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!reviewAttemptId) { setReviewData(null); setReviewError(''); return; }
    setReviewLoading(true);
    setReviewData(null);
    setReviewError('');
    api.get(`/results/attempt/${reviewAttemptId}/review`)
      .then((res) => {
        setReviewData(res.data);
        const inputs: Record<number, { marks: string; feedback: string }> = {};
        for (const q of res.data.questions || []) {
          if (q.question_type === 'descriptive') {
            inputs[q.question_id] = {
              marks: q.manual_marks === null || q.manual_marks === undefined ? '' : String(q.manual_marks),
              feedback: q.manual_feedback || '',
            };
          }
        }
        setMarkInputs(inputs);
      })
      .catch((err) => setReviewError(apiErrorMessage(err)))
      .finally(() => setReviewLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewAttemptId]);

  useEffect(() => {
    if (!examId || tab !== 'analysis') return;
    setAnalysisLoading(true);
    api.get(`/results/exam/${examId}/item-analysis`)
      .then((res) => setAnalysis(res.data.items))
      .catch((err) => showToast(apiErrorMessage(err), 'error'))
      .finally(() => setAnalysisLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId, tab]);

  const handleDelete = async () => {
    if (!deleteTarget || busyAction) return;
    setBusyAction(true);
    try {
      await api.delete(`/results/attempt/${deleteTarget.id}`);
      showToast('Result deleted. Student can retake the exam.');
      setDeleteTarget(null);
      loadResults();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setBusyAction(false); }
  };

  const handleRegrade = async () => {
    if (!regradeTarget || !regradeReason.trim() || busyAction) return;
    setBusyAction(true);
    try {
      const res = await api.post(`/results/exam/${examId}/regrade`, {
        questionId: regradeTarget.question_id, correctOption: regradeOption, reason: regradeReason.trim(),
      });
      showToast(res.data.message || 'Answer key corrected and attempts regraded.');
      setRegradeTarget(null); setRegradeReason('');
      const [r, i] = await Promise.all([
        api.get(`/results/exam/${examId}`), api.get(`/results/exam/${examId}/item-analysis`),
      ]);
      setResults(r.data.results); setStats(r.data.stats); setAbsentees(r.data.absentees); setAnalysis(i.data.items);
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setBusyAction(false); }
  };

  const visibleResults = results.filter((r) =>
    !resultSearch.trim() ||
    `${r.admission_number} ${r.surname} ${r.first_name}`.toLowerCase().includes(resultSearch.trim().toLowerCase()));
  const saveMarking = async () => {
    if (!reviewAttemptId || !reviewData) return;
    const descriptive = (reviewData.questions || []).filter((q: any) => q.question_type === 'descriptive');
    const marks = [];
    for (const q of descriptive) {
      const input = markInputs[q.question_id];
      if (!input || input.marks === '') {
        showToast(`Enter marks for every descriptive answer (0–${q.max_marks}), including 0 for blank answers.`, 'error');
        return;
      }
      const value = Number(input.marks);
      if (!Number.isFinite(value) || value < 0 || value > q.max_marks) {
        showToast(`Marks must be between 0 and ${q.max_marks}.`, 'error');
        return;
      }
      marks.push({ questionId: q.question_id, marks: value, feedback: input.feedback.trim() || undefined });
    }
    setMarkingBusy(true);
    try {
      const res = await api.post(`/results/attempt/${reviewAttemptId}/mark`, { marks });
      showToast(res.data.message);
      const [review, list] = await Promise.all([
        api.get(`/results/attempt/${reviewAttemptId}/review`),
        api.get(`/results/exam/${examId}`),
      ]);
      setReviewData(review.data);
      setResults(list.data.results); setStats(list.data.stats); setAbsentees(list.data.absentees);
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setMarkingBusy(false); }
  };

  const [exporting, setExporting] = useState<'excel' | 'pdf' | ''>('');
  const exportFile = async (type: 'excel' | 'pdf') => {
    if (!examId || exporting) return;
    setExporting(type);
    try {
      // Authenticated blob download: window.open cannot send the Bearer
      // header, so it used to fail with "No token provided."
      await downloadAuthenticated(
        `/results/exam/${examId}/export/${type}`,
        `results.${type === 'excel' ? 'xlsx' : 'pdf'}`,
      );
      showToast(`Results ${type === 'excel' ? 'Excel' : 'PDF'} downloaded.`);
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setExporting(''); }
  };

  return (
    <div className="page-section max-w-6xl">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Results</h1>
          <p className="page-subtitle">Marks, PDF/Excel, certificates. Send to faculty from Receive Exam. <a className="text-brand-600 hover:underline" href={examId ? `/admin/certificates?examId=${examId}` : '/admin/certificates'}>Certificates</a> · <a className="text-brand-600 hover:underline" href="/admin/reports">Reports</a></p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select className="input w-56" aria-label="Select exam" value={examId} onChange={(e) => setExamId(e.target.value)}>
            {exams.length === 0 && <option value="">{examsLoading ? 'Loading exams…' : 'No exams yet'}</option>}
            {exams.map((e) => <option key={e.id} value={e.id}>{displayExamTitle(e)} — {examStageLabel(e)}</option>)}
          </select>
          <button className="btn-secondary btn-sm" onClick={() => exportFile('excel')} disabled={!examId || loading || results.length === 0 || !!exporting} title={results.length === 0 ? 'No results to export yet' : undefined}>{exporting === 'excel' ? 'Exporting…' : 'Export Excel'}</button>
          <button className="btn-secondary btn-sm" onClick={() => exportFile('pdf')} disabled={!examId || loading || results.length === 0 || !!exporting} title={results.length === 0 ? 'No results to export yet' : undefined}>{exporting === 'pdf' ? 'Exporting…' : 'Export PDF'}</button>
        </div>
      </div>

      {/* Stats strip */}
      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: 'Submitted attempts', value: stats.totalAttempts },
            { label: 'Average (submitted)', value: (stats.scoredAttempts ?? stats.totalAttempts) ? `${stats.average}%` : '—' },
            { label: 'Highest', value: (stats.scoredAttempts ?? stats.totalAttempts) ? `${stats.highest}%` : '—' },
            { label: 'Pass / Fail', value: `${stats.passCount} / ${stats.failCount}` },
          ].map((s) => (
            <div key={s.label} className="card p-4">
              <div className="text-xs font-medium text-gray-500">{s.label}</div>
              <div className="text-2xl font-bold text-gray-900 tabular-nums mt-1">{s.value}</div>
            </div>
          ))}
        </div>
      )}

      {loadError && (
        <div className="card p-3 flex flex-wrap items-center justify-between gap-3 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
          <span>Could not load results: {loadError}</span>
          <button className="btn-secondary btn-sm" onClick={loadResults}>Try again</button>
        </div>
      )}
      {!examsLoading && exams.length === 0 && !loadError && (
        <p className="text-sm text-gray-400">No exams yet. Create and run an exam first — results will appear here.</p>
      )}

      {tab === 'results' && (
        <div className="flex flex-wrap items-center gap-2">
          <input className="input max-w-xs" placeholder="Search registration no. or name…" aria-label="Search results" value={resultSearch} onChange={(e) => setResultSearch(e.target.value)} />
          {resultSearch && (
            <>
              <span className="text-xs text-gray-400">{visibleResults.length} of {results.length} shown</span>
              <button className="btn-ghost btn-sm" onClick={() => setResultSearch('')}>Clear search</button>
            </>
          )}
        </div>
      )}
      {results.some((r) => r.marking_status === 'pending') && (
        <div className="card p-3 bg-amber-50 border-amber-200/60 text-amber-900 text-sm">
          <span className="font-semibold">{results.filter((r) => r.marking_status === 'pending').length} attempt(s) waiting for manual marking.</span>{' '}
          Open Review on each student, award marks for descriptive answers, then publish results / generate certificates.
          Scores shown for those students are provisional.
        </div>
      )}

      {/* Tabs */}
      <div className="page-tabs flex gap-0 border-b border-gray-200 overflow-x-auto" role="tablist" aria-label="Results views">
        {([['results', 'Results'], ['analysis', 'Advanced: question analysis']] as const).map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors duration-150 ${tab === key ? 'border-gray-900 text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'analysis' ? (
        <div className="table-container">
          <table className="table">
            <thead>
              <tr>
                <th>#</th><th>Question</th><th className="text-center">Served</th>
                <th className="text-center">Correct</th><th className="text-center">Facility</th>
                <th className="text-center">Discrimination</th><th className="text-center">A/B/C/D</th><th>Flag</th><th />
              </tr>
            </thead>
            <tbody>
              {analysisLoading ? (
                <tr><td colSpan={9} className="py-10 text-center text-gray-400 text-sm">Loading…</td></tr>
              ) : analysis.length === 0 ? (
                <tr><td colSpan={9} className="py-12 text-center text-gray-400 text-sm">No submitted attempts yet.</td></tr>
              ) : analysis.map((item, idx) => (
                <tr key={item.question_id}>
                  <td className="text-gray-400">{idx + 1}</td>
                  <td className="max-w-xs truncate text-gray-800" title={item.question_text}>{item.question_text}</td>
                  <td className="text-center tabular-nums">{item.served}</td>
                  <td className="text-center tabular-nums">{item.question_type === 'descriptive' ? `${item.marked || 0} marked` : item.correct}</td>
                  <td className="text-center tabular-nums">{item.question_type === 'descriptive' && !(item.marked) ? '—' : `${item.facility_percent}%`}</td>
                  <td className="text-center text-xs">{item.discrimination === null ? <span className="text-gray-400">—</span> : `${item.discrimination} (${item.discrimination_label?.replace('_', ' ')})`}</td>
                  <td className="text-center text-xs text-gray-500 tabular-nums">{item.question_type === 'descriptive' ? 'Descriptive' : `${item.opt_a}/${item.opt_b}/${item.opt_c}/${item.opt_d}`}</td>
                  <td>{item.flag ? <span className={`badge ${item.flag === 'very_easy' ? 'badge-neutral' : 'badge-warning'}`}>{item.flag === 'very_easy' ? 'Very easy' : 'Review key'}</span> : <span className="text-gray-300">—</span>}</td>
                  <td className="text-right">{item.question_type === 'descriptive'
                    ? <span className="text-xs text-gray-400">Manual marking</span>
                    : isAdmin
                    ? <button className="btn-ghost btn-sm" onClick={() => { setRegradeTarget(item); setRegradeOption(item.correct_option || 'A'); }}>Fix key</button>
                    : <span className="text-xs text-gray-400" title="Only admin can correct answer keys">Admin only</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-5 py-3 text-xs text-gray-400 border-t border-gray-100">
            Facility = % correct. Discrimination (point-biserial): 0.4+ very good, 0.3–0.39 good, 0.2–0.29 fair, below 0.2 poor. Requires ≥5 submissions.
          </p>
        </div>
      ) : (
        <div className="table-container">
          <table className="table">
            <thead>
              <tr>
                <th>Registration no.</th><th>Name</th><th>Section</th><th>Assigned System</th>
                <th className="text-center">Tab switches</th><th>Score</th>
                <th>%</th><th>Result</th><th>Submitted</th><th />
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={10} className="py-10 text-center text-gray-400 text-sm">Loading…</td></tr>
              ) : results.length === 0 ? (
                <tr><td colSpan={10} className="py-12 text-center text-gray-400 text-sm">{loadError ? 'Results could not be loaded.' : 'No submissions for this exam yet.'}</td></tr>
              ) : visibleResults.length === 0 ? (
                <tr><td colSpan={10} className="py-12 text-center text-gray-400 text-sm">No results match “{resultSearch}”. Clear the search to see all {results.length} results.</td></tr>
              ) : visibleResults.map((r) => (
                <tr key={r.id}>
                  <td className="font-mono text-xs text-gray-700">{r.admission_number}</td>
                  <td className="font-medium text-gray-900">{r.surname} {r.first_name}</td>
                  <td className="text-gray-500">{r.class_name || '—'}</td>
                  <td className="font-mono text-xs text-gray-700">{r.system_number || '—'}</td>
                  <td className="text-center tabular-nums">{r.tab_switch_count ?? 0}</td>
                  <td className="tabular-nums text-gray-700">
                    {r.total_marks !== null && r.total_marks !== undefined ? `${r.score}/${r.total_marks}` : `${r.correct_count}/${r.total_questions}`}
                  </td>
                  <td className="font-semibold tabular-nums text-gray-900">{r.marking_status === 'pending' ? '—' : `${r.percentage}%`}</td>
                  <td>{r.marking_status === 'pending'
                    ? <span className="badge badge-warning">Marking pending</span>
                    : <span className={`badge ${r.passed ? 'badge-success' : 'badge-danger'}`}>{r.passed ? 'Pass' : 'Fail'}</span>}</td>
                  <td className="text-xs text-gray-400 whitespace-nowrap">{formatDbDateTime(r.submitted_at)}</td>
                  <td className="text-right">
                    <div className="flex justify-end gap-1">
                      <button className={`btn-ghost btn-sm ${r.marking_status === 'pending' ? 'font-semibold text-amber-700' : ''}`} onClick={() => setReviewAttemptId(r.id)}>
                        {r.marking_status === 'pending' ? 'Mark' : 'Review'}
                      </button>
                      <button className="btn-ghost btn-sm text-red-600 hover:bg-red-50" onClick={() => setDeleteTarget(r)}>Reset</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {absentees.length > 0 && (
        <div className="card p-5">
          <div className="text-sm font-semibold text-gray-900">Did not attempt ({absentees.length})</div>
          <p className="text-xs text-gray-400 mt-1 mb-3">Active students in this exam's section (or on the locked seating plan) with no attempt. Students in other sections and inactive students are not counted here.</p>
          <div className="flex flex-wrap gap-2">
            {absentees.map((a) => (
              <span key={a.admission_number} className="badge badge-neutral">
                {a.admission_number} — {a.surname} {a.first_name}
              </span>
            ))}
          </div>
        </div>
      )}

      <Modal open={!!regradeTarget} onClose={() => setRegradeTarget(null)} title="Correct Answer Key & Regrade">
        {regradeTarget && (
          <div className="space-y-4">
            <p className="text-sm text-gray-700">{regradeTarget.question_text}</p>
            <p className="text-xs text-gray-500">Current key: {regradeTarget.correct_option} · Facility {regradeTarget.facility_percent}%. All submitted attempts will be regraded. Issued certificates keep signed values — reissue if scores change.</p>
            <label className="block text-sm">Correct option
              <select className="input mt-1" value={regradeOption} onChange={(e) => setRegradeOption(e.target.value)}>
                {['A','B','C','D'].map((o) => <option key={o} value={o}>{o}</option>)}
              </select></label>
            <label className="block text-sm">Reason (required, audit-logged)
              <input className="input mt-1" value={regradeReason} onChange={(e) => setRegradeReason(e.target.value)} placeholder="e.g. Key was B, verified from textbook" /></label>
            {regradeOption === regradeTarget.correct_option && (
              <p className="text-xs text-amber-700">That is already the current key — choose a different option to regrade.</p>
            )}
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setRegradeTarget(null)} disabled={busyAction}>Cancel</button>
              <button className="btn-primary" disabled={busyAction || !regradeReason.trim() || regradeOption === regradeTarget.correct_option} onClick={handleRegrade}>{busyAction ? 'Regrading…' : 'Regrade all attempts'}</button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog open={!!deleteTarget} title="Reset result"
        message={`Delete this result for ${deleteTarget?.surname} ${deleteTarget?.first_name}? They can retake the exam.`}
        confirmLabel="Reset" busy={busyAction} onConfirm={handleDelete} onCancel={() => setDeleteTarget(null)} />

      <Modal open={!!reviewAttemptId} onClose={() => setReviewAttemptId(null)} title="Attempt review" size="xl">
        {reviewLoading && <p className="text-gray-400 text-sm">Loading attempt…</p>}
        {!reviewLoading && reviewError && (
          <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200/30 rounded-lg px-3 py-2">
            Could not load this attempt: {reviewError}
          </div>
        )}
        {!reviewLoading && reviewData && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
              <div><div className="text-xs text-gray-400">Student</div><div className="font-medium">{reviewData.attempt.student.surname} {reviewData.attempt.student.first_name}</div></div>
              <div><div className="text-xs text-gray-400">Exam</div><div className="font-medium">{reviewData.attempt.exam.title}</div></div>
              <div><div className="text-xs text-gray-400">Score</div><div className="font-medium">
                {reviewData.attempt.score}{reviewData.attempt.total_marks != null ? `/${reviewData.attempt.total_marks}` : ''}
                {reviewData.attempt.marking_status === 'pending' ? ' (provisional — marking pending)' : ` (${reviewData.attempt.percentage}%)`}
              </div></div>
              <div><div className="text-xs text-gray-400">Status</div><div className="font-medium capitalize">{reviewData.attempt.status}</div></div>
            </div>
            <div className="text-xs text-gray-400">Started: {formatDbDateTime(reviewData.attempt.started_at)} · Submitted: {formatDbDateTime(reviewData.attempt.submitted_at)}</div>
            <div className="space-y-3">
              {reviewData.questions.map((q: any, idx: number) => (
                <div key={q.question_id} className="border border-gray-200 rounded-xl p-4">
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <p className="text-sm text-gray-900 font-medium">{idx + 1}. {q.question_text}</p>
                    <span className={`badge shrink-0 ${q.status === 'correct' || q.status === 'marked' ? 'badge-success' : q.status === 'incorrect' ? 'badge-danger' : q.status === 'marking_pending' ? 'badge-warning' : 'badge-neutral'}`}>
                      {q.status === 'marking_pending' ? 'marking pending' : q.status}
                    </span>
                  </div>
                  {q.question_type === 'descriptive' ? (
                    <div className="space-y-3">
                      <div className="bg-gray-50 border border-gray-100 rounded-lg p-3 text-sm text-gray-800 whitespace-pre-wrap">
                        {q.text_answer && q.text_answer.trim() ? q.text_answer : <span className="text-gray-400 italic">No answer written.</span>}
                      </div>
                      {q.model_answer && (
                        <div className="text-xs text-gray-500 bg-brand-50/60 border border-brand-100 rounded-lg p-3 whitespace-pre-wrap">
                          <span className="font-semibold text-brand-700">Model answer / marking guide: </span>{q.model_answer}
                        </div>
                      )}
                      <div className="flex flex-wrap items-end gap-3">
                        <label className="text-sm">Marks (0–{q.max_marks})
                          <input type="number" min={0} max={q.max_marks} step="0.5" className="input mt-1 w-28"
                            value={markInputs[q.question_id]?.marks ?? ''}
                            onChange={(e) => setMarkInputs((prev) => ({ ...prev, [q.question_id]: { marks: e.target.value, feedback: prev[q.question_id]?.feedback || '' } }))} />
                        </label>
                        <label className="text-sm flex-1 min-w-52">Feedback <span className="text-gray-400 font-normal">(optional, shown to student)</span>
                          <input className="input mt-1" value={markInputs[q.question_id]?.feedback ?? ''}
                            onChange={(e) => setMarkInputs((prev) => ({ ...prev, [q.question_id]: { marks: prev[q.question_id]?.marks || '', feedback: e.target.value } }))} />
                        </label>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 gap-1.5 text-xs mb-2">
                        {(['A','B','C','D'] as const).map((k) => (
                          <div key={k} className={`${q.student_answer === k ? 'font-semibold text-brand-700' : 'text-gray-600'} ${q.correct_option === k ? 'text-emerald-700' : ''}`}>
                            {k}. {q.options[k]}{q.correct_option === k ? ' ✓' : ''}
                          </div>
                        ))}
                      </div>
                      <div className="text-xs text-gray-400">Marks: {q.awarded_marks}/{q.max_marks} · Answer: {q.student_answer || '—'}</div>
                    </>
                  )}
                </div>
              ))}
            </div>

            {reviewData.questions.some((q: any) => q.question_type === 'descriptive') && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4">
                <p className="text-xs text-gray-400 max-w-md">
                  Saving marks recomputes the final score. Results can be published and certificates
                  generated once every descriptive answer is marked.
                </p>
                <button className="btn-primary" disabled={markingBusy} onClick={saveMarking}>
                  {markingBusy ? 'Saving…' : 'Save marks'}
                </button>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
