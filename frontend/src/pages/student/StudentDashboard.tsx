import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import api, { getStudentToken } from '../../api/client';
import { useStudentAuth } from '../../context/StudentAuthContext';
import { StudentExamListItem } from '../../types';

export default function StudentDashboard() {
  const { student, logout } = useStudentAuth();
  const navigate = useNavigate();
  const [exams, setExams] = useState<StudentExamListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState<number | null>(null);
  const socketRef = useRef<Socket | null>(null);

  const load = () => {
    setLoading(true);
    api.get('/exam-session/available')
      .then((res) => setExams(res.data.exams))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    const interval = setInterval(load, 10000);
    return () => clearInterval(interval);
  }, []);

  // Listen for real-time exam release
  useEffect(() => {
    const token = getStudentToken();
    if (!token) return;
    const socket: Socket = io('/', { path: '/socket.io' });
    socket.emit('student:identify', { token });
    socket.on('exam:released', load);
    socket.on('exam:ended', load);
    socketRef.current = socket;
    return () => { socket.disconnect(); };
  }, []);

  const startExam = async (exam: StudentExamListItem) => {
    setStarting(exam.id);
    navigate(`/student/exam/${exam.id}`);
  };

  const availableExams = exams.filter(
    (e) => e.attempt_status === 'not_started' || e.attempt_status === 'in_progress'
  );
  const doneExams = exams.filter(
    (e) => e.attempt_status !== 'not_started' && e.attempt_status !== 'in_progress'
  );

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">

      {/* Header — student identity card */}
      <header className="bg-white border-b border-gray-200 px-6 py-5">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-full bg-indigo-600 flex items-center justify-center text-white text-lg font-bold select-none">
              {(student?.first_name?.[0] || '?').toUpperCase()}
            </div>
            <div>
              <div className="text-lg font-bold text-gray-900">
                {student?.first_name} {student?.surname}
              </div>
              <div className="text-sm font-mono text-gray-500">{student?.admission_number}</div>
            </div>
          </div>
          <button
            onClick={() => { logout(); }}
            className="text-xs text-gray-400 hover:text-gray-600 transition-colors"
          >
            Log out
          </button>
        </div>
      </header>

      {/* Main content */}
      <main className="flex-1 max-w-2xl w-full mx-auto px-4 py-10">

        {loading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-4">
            <div className="w-8 h-8 border-4 border-brand-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-gray-500 text-sm">Checking for exams…</p>
          </div>

        ) : availableExams.length === 0 && doneExams.length === 0 ? (
          <div className="text-center py-20">
            <div className="w-14 h-14 rounded-full bg-gray-100 flex items-center justify-center mx-auto mb-4">
              <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="1.5">
                <path d="M12 20h9M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
              </svg>
            </div>
            <p className="text-gray-600 font-medium">No exams scheduled yet.</p>
            <p className="text-gray-400 text-sm mt-1">Your teacher will start the exam shortly. This page refreshes automatically.</p>
          </div>

        ) : (
          <div className="space-y-6">

            {/* Available / in-progress exams */}
            {availableExams.length > 0 && (
              <div className="space-y-3">
                {availableExams.map((exam) => {
                  const inProgress = exam.attempt_status === 'in_progress';
                  const waiting = !exam.is_released;
                  return (
                    <div key={exam.id} className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div>
                          <h2 className="text-base font-bold text-gray-900">{exam.title}</h2>
                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-500 mt-1">
                            <span>{exam.subject_name}</span>
                            <span>{exam.scheduled_date} {exam.scheduled_time}</span>
                            <span>{exam.duration_minutes} min</span>
                            <span>{exam.num_questions} questions</span>
                            {exam.system_number && <span className="font-semibold text-gray-700">System {exam.system_number}{exam.lab_row ? ` · Row ${exam.lab_row}, Seat ${exam.lab_seat || '-'}` : ''}</span>}
                          </div>
                          {waiting && (
                            <div className="mt-3 text-sm text-gray-600 bg-gray-50 rounded-lg px-3 py-2">
                              <div><b>{student?.first_name} {student?.surname}</b> · Roll No. <span className="font-mono">{student?.admission_number}</span>{exam.system_number ? <> · Assigned system <b>{exam.system_number}</b></> : null}</div>
                              <div className="mt-1">Verify this is your identity and system. Wait here — your teacher will start the exam.</div>
                              {exam.instructions && <div className="mt-1 text-gray-500">{exam.instructions}</div>}
                              <div className="mt-1 text-emerald-600">Connected to exam server</div>
                            </div>
                          )}
                        </div>

                        {waiting ? (
                          <div className="flex items-center gap-2 text-amber-600 bg-amber-50 px-4 py-2 rounded-xl text-sm font-medium shrink-0">
                            <div className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                            Waiting — teacher will start exam
                          </div>
                        ) : (
                          <button
                            className="btn-primary shrink-0 px-8 py-3 text-base"
                            disabled={starting === exam.id}
                            onClick={() => startExam(exam)}
                          >
                            {starting === exam.id ? 'Opening…' : inProgress ? 'Resume Exam' : 'Start Exam'}
                          </button>
                        )}
                      </div>

                      {inProgress && (
                        <div className="mt-3 pt-3 border-t border-gray-100 text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
                          You have an exam in progress. Click Resume to continue where you left off.
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Completed exams */}
            {doneExams.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1">Completed</h3>
                {doneExams.map((exam) => (
                  <div key={exam.id} className="bg-white rounded-xl border border-gray-100 px-5 py-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-gray-700">{exam.title}</div>
                      <div className="text-xs text-gray-400 mt-0.5">{exam.subject_name}</div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      {exam.result && (
                        <span className={`text-sm font-semibold ${exam.result.passed ? 'text-emerald-600' : 'text-red-500'}`}>
                          {exam.result.percentage}%
                        </span>
                      )}
                      {exam.attempt_id && exam.result && (
                        <button
                          className="btn-secondary text-xs"
                          onClick={() => navigate(`/student/review/${exam.attempt_id}`)}
                        >
                          Review
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

          </div>
        )}
      </main>
    </div>
  );
}
