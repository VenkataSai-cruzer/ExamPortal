import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api, { apiErrorMessage } from '../../api/client';
import { useToast } from '../../context/ToastContext';

interface ReviewQuestion {
  question_id: number;
  question_text: string;
  options: { A: string; B: string; C: string; D: string };
  student_answer: string | null;
  correct_option?: string;
  awarded_marks: number;
  max_marks: number;
  status: 'correct' | 'incorrect' | 'unanswered';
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
  };
  questions: ReviewQuestion[];
}

export default function ResultReview() {
  const { attemptId } = useParams();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [data, setData] = useState<ReviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!attemptId) return;
    api
      .get(`/exam-session/attempt/${attemptId}/review`)
      .then((res) => setData(res.data))
      .catch((err) => setError(apiErrorMessage(err)))
      .finally(() => setLoading(false));
  }, [attemptId]);

  if (loading) return <div className="min-h-screen flex items-center justify-center text-slate-400">Loading review…</div>;
  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="card p-8 max-w-sm text-center">
          <p className="text-red-600 font-medium mb-4">{error}</p>
          <button className="btn-primary" onClick={() => navigate('/student/dashboard')}>Back to Dashboard</button>
        </div>
      </div>
    );
  }
  if (!data) return null;

  const { attempt, questions } = data;

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-4 flex items-center justify-between">
        <div>
          <div className="font-semibold text-slate-900">{attempt.exam_title}</div>
          <div className="text-xs text-slate-500">Detailed Result Review</div>
        </div>
        <button onClick={() => navigate('/student/dashboard')} className="btn-ghost text-sm">Back</button>
      </header>
      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-8 space-y-4">
        <div className="card p-5 grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
          <div><div className="text-slate-400 text-xs">Score</div><div className="font-bold text-slate-800">{attempt.score}/{attempt.total_questions}</div></div>
          <div><div className="text-slate-400 text-xs">Percentage</div><div className="font-bold text-slate-800">{attempt.percentage}%</div></div>
          <div><div className="text-slate-400 text-xs">Result</div><div className={`font-bold ${attempt.passed ? 'text-emerald-700' : 'text-red-700'}`}>{attempt.passed ? 'PASS' : 'FAIL'}</div></div>
          <div><div className="text-slate-400 text-xs">Negative marking</div><div className="font-bold text-slate-800">{attempt.negative_marking ? 'Yes' : 'No'}</div></div>
        </div>

        {questions.map((q, idx) => (
          <div key={q.question_id} className="card p-5">
            <div className="flex items-start justify-between gap-3 mb-3">
              <p className="text-slate-900 font-medium">{idx + 1}. {q.question_text}</p>
              <span className={`badge ${q.status === 'correct' ? 'bg-emerald-50 text-emerald-700' : q.status === 'incorrect' ? 'bg-red-50 text-red-700' : 'bg-slate-100 text-slate-600'}`}>
                {q.status}
              </span>
            </div>
            <div className="space-y-1.5 mb-3">
              {(['A', 'B', 'C', 'D'] as const).map((k) => (
                <div key={k} className={`px-3 py-2 rounded-lg border text-sm ${q.student_answer === k ? 'border-brand-500 bg-brand-50' : 'border-slate-200'}`}>
                  <span className="font-semibold mr-2">{k}.</span>{q.options[k]}
                  {q.correct_option === k && <span className="ml-2 text-emerald-600 text-xs font-medium">(correct)</span>}
                </div>
              ))}
            </div>
            <div className="flex gap-4 text-xs text-slate-500">
              <span>Your answer: <b>{q.student_answer || '—'}</b></span>
              <span>Awarded: <b>{q.awarded_marks}</b> / {q.max_marks}</span>
            </div>
          </div>
        ))}
      </main>
    </div>
  );
}