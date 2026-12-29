import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api, { apiErrorMessage } from '../../api/client';

interface ReviewQuestion {
  question_id: number;
  question_text: string;
  question_type?: 'mcq' | 'descriptive';
  options: { A?: string; B?: string; C?: string; D?: string };
  student_answer: string | null;
  text_answer?: string;
  manual_feedback?: string | null;
  correct_option?: string;
  awarded_marks: number;
  max_marks: number;
  status: 'correct' | 'incorrect' | 'unanswered' | 'marked' | 'marking_pending';
}

interface ReviewData {
  attempt: {
    exam_title: string;
    status: string;
    started_at: string;
    submitted_at: string;
    score: number;
    total_questions: number;
    correct_count: number;
    wrong_count: number;
    skipped_count: number;
    percentage: number;
    passed: boolean;
    negative_marking: boolean;
    marking_status?: string;
    total_marks?: number | null;
  };
  questions: ReviewQuestion[];
}

export default function ResultReview() {
  const { attemptId } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<ReviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    if (!attemptId) { setError('No attempt was specified.'); setLoading(false); return; }
    setLoading(true); setError('');
    api
      .get(`/exam-session/attempt/${attemptId}/review`)
      .then((res) => {
        if (!res.data?.attempt || !Array.isArray(res.data.questions)) {
          setError('The review response was incomplete. Please try again.');
          return;
        }
        setData(res.data);
      })
      .catch((err) => setError(apiErrorMessage(err)))
      .finally(() => setLoading(false));
  }, [attemptId, loadAttempt]);

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4" role="status" aria-live="polite">
      <p className="text-gray-600 text-sm font-medium">Loading your review…</p>
    </div>
  );
  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="card p-8 max-w-sm w-full text-center" role="alert">
          <h1 className="text-lg font-bold text-gray-900 mb-2">Review not available</h1>
          <p className="text-red-700 text-sm font-medium mb-5">{error}</p>
          <button className="btn-primary w-full min-h-[44px] mb-2" onClick={() => setLoadAttempt((n) => n + 1)}>Try again</button>
          <button className="btn-secondary w-full min-h-[44px]" onClick={() => navigate('/student/dashboard')}>Back to my exams</button>
        </div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="card p-8 max-w-sm w-full text-center" role="alert">
          <h1 className="text-lg font-bold text-gray-900 mb-2">Review not available</h1>
          <p className="text-gray-600 text-sm mb-5">No review data was returned. Please try again, or tell your teacher.</p>
          <button className="btn-primary w-full min-h-[44px] mb-2" onClick={() => setLoadAttempt((n) => n + 1)}>Try again</button>
          <button className="btn-secondary w-full min-h-[44px]" onClick={() => navigate('/student/dashboard')}>Back to my exams</button>
        </div>
      </div>
    );
  }

  const { attempt, questions } = data;

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white border-b border-gray-200 px-4 sm:px-6 py-4 flex items-center justify-between">
        <div>
          <h1 className="font-semibold text-gray-900">{attempt.exam_title}</h1>
          <div className="text-xs text-gray-600">Detailed result review</div>
        </div>
        <button onClick={() => navigate('/student/dashboard')} className="btn-ghost text-sm min-h-[44px]" aria-label="Back to my exams">Back</button>
      </header>
      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-8 space-y-4">
        <div className="card p-5 grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
          <div><div className="text-gray-600 text-xs">Score</div><div className="font-bold text-gray-800">{attempt.score}/{attempt.total_marks ?? attempt.total_questions}</div></div>
          <div><div className="text-gray-600 text-xs">Percentage</div><div className="font-bold text-gray-800">{attempt.marking_status === 'pending' ? '—' : `${attempt.percentage}%`}</div></div>
          <div><div className="text-gray-600 text-xs">Result</div>{attempt.marking_status === 'pending'
            ? <div className="font-bold text-amber-700">Marking pending</div>
            : <div className={`font-bold ${attempt.passed ? 'text-emerald-700' : 'text-red-700'}`}>{attempt.passed ? 'PASS' : 'FAIL'}</div>}</div>
          <div><div className="text-gray-600 text-xs">Negative marking</div><div className="font-bold text-gray-800">{attempt.negative_marking ? 'Yes' : 'No'}</div></div>
        </div>

        {questions.map((q, idx) => (
          <div key={q.question_id} className="card p-5">
            <div className="flex items-start justify-between gap-3 mb-3">
              <p className="text-gray-900 font-medium">{idx + 1}. {q.question_text}</p>
              <span className={`badge ${q.status === 'correct' || q.status === 'marked' ? 'bg-emerald-50 text-emerald-700' : q.status === 'incorrect' ? 'bg-red-50 text-red-700' : q.status === 'marking_pending' ? 'bg-amber-50 text-amber-700' : 'bg-gray-100 text-gray-600'}`}>
                {q.status === 'marking_pending' ? 'marking pending' : q.status}
              </span>
            </div>
            {q.question_type === 'descriptive' ? (
              <div className="space-y-3 mb-3">
                <div className="bg-gray-50 border border-gray-100 rounded-lg p-3 text-sm text-gray-800 whitespace-pre-wrap">
                  {q.text_answer && q.text_answer.trim() ? q.text_answer : <span className="text-gray-600 italic">No answer written.</span>}
                </div>
                {q.manual_feedback && (
                  <div className="text-sm text-gray-600"><span className="font-semibold">Teacher feedback:</span> {q.manual_feedback}</div>
                )}
              </div>
            ) : (
              <div className="space-y-1.5 mb-3">
                {(['A', 'B', 'C', 'D'] as const).map((k) => (
                  <div key={k} className={`px-3 py-2 rounded-lg border text-sm ${q.student_answer === k ? 'border-brand-500 bg-brand-50' : 'border-gray-200'}`}>
                    <span className="font-semibold mr-2">{k}.</span>{q.options[k]}
                    {q.correct_option === k && <span className="ml-2 text-emerald-600 text-xs font-medium">(correct)</span>}
                  </div>
                ))}
              </div>
            )}
            <div className="flex gap-4 text-xs text-gray-500">
              {q.question_type !== 'descriptive' && <span>Your answer: <b>{q.student_answer || '—'}</b></span>}
              <span>Awarded: <b>{q.status === 'marking_pending' ? '—' : q.awarded_marks}</b> / {q.max_marks}</span>
            </div>
          </div>
        ))}
      </main>
    </div>
  );
}