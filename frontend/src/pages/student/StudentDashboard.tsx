import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import api, { apiErrorMessage, getStudentToken } from '../../api/client';
import { useStudentAuth } from '../../context/StudentAuthContext';
import { useToast } from '../../context/ToastContext';
import { StudentExamListItem } from '../../types';
import Modal from '../../components/Modal';

export default function StudentDashboard() {
  const { student, logout } = useStudentAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [exams, setExams] = useState<StudentExamListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [instructionsExam, setInstructionsExam] = useState<StudentExamListItem | null>(null);

  const load = () => {
    setLoading(true);
    api.get('/exam-session/available').then((res) => setExams(res.data.exams)).finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    const interval = setInterval(load, 15000);
    return () => clearInterval(interval);
  }, []);

  // Listen for real-time exam release notifications
  useEffect(() => {
    const token = getStudentToken();
    if (!token) return;
    const socket: Socket = io('/', { path: '/socket.io' });
    socket.emit('student:identify', { token });
    socket.on('exam:released', () => {
      load();
    });
    return () => {
      socket.disconnect();
    };
  }, []);

  const handleLogout = () => {
    logout();
    navigate('/student/login');
  };

  const startExam = (exam: StudentExamListItem) => {
    navigate(`/student/exam/${exam.id}`);
  };

  const statusBadge = (exam: StudentExamListItem) => {
    if (exam.attempt_status === 'not_started') return <span className="badge bg-brand-50 text-brand-700">Available</span>;
    if (exam.attempt_status === 'in_progress') return <span className="badge bg-amber-50 text-amber-700">In Progress</span>;
    if (!exam.result) return <span className="badge bg-slate-100 text-slate-600">Completed — result pending</span>;
    return (
      <span className={`badge ${exam.result.passed ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
        {exam.result.passed ? 'Passed' : 'Completed'} — {exam.result.percentage}%
      </span>
    );
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-4 flex items-center justify-between">
        <div>
          <div className="font-semibold text-slate-900">Welcome, {student?.first_name} {student?.surname}</div>
          <div className="text-xs text-slate-500 font-mono">{student?.admission_number}</div>
        </div>
        <button onClick={handleLogout} className="btn-ghost text-sm">Log Out</button>
      </header>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
        <h1 className="text-xl font-bold text-slate-900 mb-1">Your Examinations</h1>
        <p className="text-slate-500 text-sm mb-6">Exams your administrator has published will appear here.</p>

        {loading ? (
          <div className="card p-8 text-center text-slate-400">Loading…</div>
        ) : exams.length === 0 ? (
          <div className="card p-8 text-center text-slate-400">No exams available right now. Check back later.</div>
        ) : (
          <div className="space-y-3">
            {exams.map((exam) => (
              <div key={exam.id} className="card p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-semibold text-slate-900">{exam.title}</h3>
                    {statusBadge(exam)}
                  </div>
                  <div className="text-sm text-slate-500 mt-1 flex flex-wrap gap-x-4 gap-y-1">
                    <span>{exam.subject_name}</span>
                    <span>{exam.scheduled_date} at {exam.scheduled_time}</span>
                    <span>{exam.duration_minutes} min</span>
                    <span>{exam.num_questions} questions</span>
                  </div>
                </div>
                {(exam.attempt_status === 'not_started' || exam.attempt_status === 'in_progress') && exam.is_released && (
                  <button className="btn-primary shrink-0" onClick={() => setInstructionsExam(exam)}>
                    {exam.can_resume ? 'Resume Exam' : 'Start Exam'}
                  </button>
                )}
            {exam.attempt_status === 'not_started' && !exam.is_released && (
                  <span className="badge bg-amber-50 text-amber-700 shrink-0">Waiting for teacher to start</span>
                )}
                {exam.attempt_status !== 'not_started' && exam.attempt_status !== 'in_progress' && exam.attempt_id && exam.result && (
                  <button className="btn-secondary shrink-0" onClick={() => navigate(`/student/review/${exam.attempt_id}`)}>
                    View Detailed Review
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </main>

      <Modal open={!!instructionsExam} onClose={() => setInstructionsExam(null)} title={instructionsExam?.title || 'Exam Instructions'}>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div className="bg-slate-50 rounded-lg px-3 py-2">
              <div className="text-slate-400 text-xs">Duration</div>
              <div className="font-semibold text-slate-800">{instructionsExam?.duration_minutes} minutes</div>
            </div>
            <div className="bg-slate-50 rounded-lg px-3 py-2">
              <div className="text-slate-400 text-xs">Questions</div>
              <div className="font-semibold text-slate-800">{instructionsExam?.num_questions}</div>
            </div>
            <div className="bg-slate-50 rounded-lg px-3 py-2">
              <div className="text-slate-400 text-xs">Pass Mark</div>
              <div className="font-semibold text-slate-800">{instructionsExam?.pass_mark_percent}%</div>
            </div>
            <div className="bg-slate-50 rounded-lg px-3 py-2">
              <div className="text-slate-400 text-xs">Subject</div>
              <div className="font-semibold text-slate-800">{instructionsExam?.subject_name}</div>
            </div>
          </div>

          {instructionsExam?.instructions && (
            <div>
              <div className="label">Instructions</div>
              <p className="text-sm text-slate-600 whitespace-pre-wrap">{instructionsExam.instructions}</p>
            </div>
          )}

          <ul className="text-sm text-slate-600 space-y-1.5 list-disc pl-4">
            <li>The timer starts as soon as you click "Begin Exam" and cannot be paused.</li>
            <li>Your answers are saved automatically as you go.</li>
            <li>The exam will submit automatically when time runs out.</li>
            <li>Do not switch tabs or windows — this may be flagged or cause auto-submission.</li>
          </ul>

          <button className="btn-primary w-full" onClick={() => instructionsExam && startExam(instructionsExam)}>
            Begin Exam
          </button>
        </div>
      </Modal>
    </div>
  );
}
