import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import api, { getStudentToken } from '../../api/client';
import { useStudentAuth } from '../../context/StudentAuthContext';
import { StudentExamListItem } from '../../types';
import ConfirmDialog from '../../components/ConfirmDialog';

// Student kiosk lobby. One clean card per exam: who you are, which
// system, which exam, and one status line. Presence is automatic —
// this assigned PC showing the lobby is what the teacher sees in
// Live Monitor, so there is nothing for the student to tap while
// waiting.
export default function StudentDashboard() {
  const { student, logout } = useStudentAuth();
  const navigate = useNavigate();
  const [exams, setExams] = useState<StudentExamListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState<number | null>(null);
  const [loadError, setLoadError] = useState('');
  const [connected, setConnected] = useState<boolean | null>(null);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const socketRef = useRef<Socket | null>(null);
  const hasLoadedRef = useRef(false);

  // Background refreshes are silent: no spinner replacing the card
  // every poll, and a failed refresh keeps the last good list
  // instead of claiming "no exams scheduled".
  const load = () => {
    if (!hasLoadedRef.current) setLoading(true);
    api.get('/exam-session/available')
      .then((res) => {
        setExams(res.data.exams);
        setLoadError('');
        setConnected(true);
        hasLoadedRef.current = true;
      })
      .catch(() => {
        setConnected(false);
        if (!hasLoadedRef.current) {
          setLoadError('We could not reach the exam server. Please stay on this screen — this page retries automatically. Tell your teacher if it does not clear in a few minutes.');
        }
      })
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
    socket.on('student:forceLogout', () => {
      // Clear the assignment token too, or the login screen would
      // auto-log this kiosk straight back in.
      try { localStorage.removeItem('cbt_assignment_token'); } catch { /* ignore */ }
      logout();
      navigate('/student/login', { replace: true });
    });
    socketRef.current = socket;
    return () => { socket.disconnect(); };
  }, []);

  const startExam = (exam: StudentExamListItem) => {
    setStarting(exam.id);
    navigate(`/student/exam/${exam.id}`);
  };

  const availableExams = exams.filter(
    (e) => e.attempt_status === 'not_started' || e.attempt_status === 'in_progress'
  );
  const doneExams = exams.filter(
    (e) => e.attempt_status !== 'not_started' && e.attempt_status !== 'in_progress'
  );
  const studentName = [student?.first_name, student?.surname].filter(Boolean).join(' ');

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      {/* Top bar — product, connection, log out. Nothing else. */}
      <header className="bg-white border-b border-gray-200">
        <div className="max-w-xl mx-auto px-5 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <span aria-hidden="true" className="w-7 h-7 rounded-md bg-brand-600 text-white flex items-center justify-center text-sm font-bold shrink-0">P</span>
            <span className="font-bold text-gray-900">Proctify</span>
            <span className="text-sm text-gray-500 hidden sm:inline">Student Kiosk</span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <span className="text-xs text-gray-600" role="status" aria-live="polite">
              <span aria-hidden="true" className={`inline-block w-2 h-2 rounded-full mr-1.5 ${connected === null ? 'bg-gray-300' : connected ? 'bg-emerald-600' : 'bg-red-600'}`} />
              {connected === null ? 'Checking connection…' : connected ? 'Connected' : 'Reconnecting…'}
            </span>
            <button
              onClick={() => {
                if (exams.some((e) => e.attempt_status === 'in_progress')) setLogoutConfirmOpen(true);
                else logout();
              }}
              className="btn-ghost text-sm min-h-[44px]"
            >
              Log out
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-xl mx-auto px-4 py-10">
        {loadError && (
          <div className="bg-amber-50 border border-amber-200 text-amber-900 text-sm rounded-lg px-4 py-3 mb-5" role="alert">
            {loadError}
            <button className="btn-secondary btn-sm ml-3 min-h-[36px]" onClick={load}>Retry now</button>
          </div>
        )}

        {loading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-4" role="status" aria-live="polite">
            <div aria-hidden="true" className="w-8 h-8 border-4 border-brand-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-gray-600 text-sm">Checking for your exams…</p>
          </div>
        ) : availableExams.length === 0 && doneExams.length === 0 ? (
          <section className="bg-white border border-gray-200 rounded-lg shadow-sm px-6 py-10 text-center" aria-label="No exams">
            <p className="text-gray-900 font-semibold">No exams scheduled yet</p>
            <p className="text-gray-600 text-sm mt-1">
              {studentName ? `${studentName} · ` : ''}Roll No. {student?.admission_number}
            </p>
            <p className="text-gray-600 text-sm mt-3">Stay on this screen — your exam will appear here automatically.</p>
          </section>
        ) : (
          <div className="space-y-5">
            {availableExams.map((exam) => {
              const inProgress = exam.attempt_status === 'in_progress';
              const waiting = !exam.is_released && !inProgress;
              const absent = exam.identity_status === 'absent' && !inProgress;
              return (
                <article
                  key={exam.id}
                  aria-labelledby={`exam-title-${exam.id}`}
                  className="bg-white border border-gray-200 rounded-lg shadow-sm overflow-hidden"
                >
                  {/* Exam */}
                  <div className="px-6 pt-6 pb-5 border-b border-gray-100">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <h1 id={`exam-title-${exam.id}`} className="text-xl font-bold text-gray-900 leading-snug">{exam.title}</h1>
                        <p className="text-sm text-gray-600 mt-1">
                          {[exam.subject_name, exam.class_name].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      {exam.system_number && (
                        <span className="shrink-0 text-sm font-semibold text-brand-700 bg-brand-50 border border-brand-100 rounded-md px-2.5 py-1">
                          {exam.system_number}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Student + exam facts, tidy rows */}
                  <dl className="px-6 py-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
                    <div>
                      <dt className="text-xs font-semibold uppercase tracking-wide text-gray-500">Student</dt>
                      <dd className="text-gray-900 font-medium mt-0.5">{studentName || '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-xs font-semibold uppercase tracking-wide text-gray-500">Roll number</dt>
                      <dd className="text-gray-900 font-medium font-mono mt-0.5">{student?.admission_number || '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-xs font-semibold uppercase tracking-wide text-gray-500">Section</dt>
                      <dd className="text-gray-900 font-medium mt-0.5">{exam.class_name || student?.class_name || '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-xs font-semibold uppercase tracking-wide text-gray-500">System</dt>
                      <dd className="text-gray-900 font-medium mt-0.5">
                        {exam.system_number || '—'}
                        {exam.lab_row ? <span className="text-gray-600 font-normal"> · Row {exam.lab_row}, Seat {exam.lab_seat || '-'}</span> : null}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-semibold uppercase tracking-wide text-gray-500">Duration</dt>
                      <dd className="text-gray-900 font-medium mt-0.5">{exam.duration_minutes} minutes</dd>
                    </div>
                    <div>
                      <dt className="text-xs font-semibold uppercase tracking-wide text-gray-500">Questions</dt>
                      <dd className="text-gray-900 font-medium mt-0.5">{exam.num_questions}</dd>
                    </div>
                  </dl>

                  {exam.instructions && (
                    <p className="px-6 pb-4 text-sm text-gray-600">{exam.instructions}</p>
                  )}

                  {/* One status line / one action */}
                  <div className="px-6 py-5 bg-gray-50 border-t border-gray-100">
                    {absent ? (
                      <p className="text-sm font-medium text-amber-900" role="alert">
                        You are marked absent for this exam. Please tell your teacher.
                      </p>
                    ) : waiting ? (
                      <p className="flex items-center gap-2.5 text-sm font-medium text-gray-800" role="status">
                        <span aria-hidden="true" className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse shrink-0" />
                        Waiting for your teacher to start the exam
                      </p>
                    ) : (
                      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                        <button
                          className="btn-primary px-8 py-3 text-base min-h-[52px] w-full sm:w-auto"
                          disabled={starting === exam.id}
                          aria-label={`${inProgress ? 'Resume' : 'Start'} ${exam.title}`}
                          onClick={() => startExam(exam)}
                        >
                          {starting === exam.id ? 'Opening…' : inProgress ? 'Resume Exam' : 'Start Exam'}
                        </button>
                        {inProgress && (
                          <p className="text-sm text-gray-600">Your saved answers are kept.</p>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}

            {doneExams.length > 0 && (
              <section aria-label="Completed exams" className="space-y-2">
                <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wider px-1">Completed</h2>
                {doneExams.map((exam) => (
                  <div key={exam.id} className="bg-white rounded-lg border border-gray-200 px-5 py-4 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-gray-800 truncate">{exam.title}</div>
                      <div className="text-xs text-gray-600 mt-0.5">{exam.subject_name}</div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      {exam.result?.markingPending ? (
                        <span className="badge badge-warning">Marking pending</span>
                      ) : exam.result && (
                        <span className={`text-sm font-semibold ${exam.result.passed ? 'text-emerald-700' : 'text-red-700'}`}>
                          {exam.result.percentage}% · {exam.result.passed ? 'Pass' : 'Fail'}
                        </span>
                      )}
                      {exam.attempt_id && exam.result && !exam.result.markingPending && (
                        <button
                          className="btn-secondary text-sm min-h-[44px]"
                          aria-label={`Review ${exam.title}`}
                          onClick={() => navigate(`/student/review/${exam.attempt_id}`)}
                        >
                          Review
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </section>
            )}
          </div>
        )}
      </main>

      <ConfirmDialog
        open={logoutConfirmOpen}
        title="Log out during your exam?"
        message="Your saved answers will be kept, but you will need your teacher's help to sign in again on this system."
        confirmLabel="Log out"
        cancelLabel="Stay signed in"
        onConfirm={() => { setLogoutConfirmOpen(false); logout(); (window as any).kiosk?.closeKiosk?.(); }}
        onCancel={() => setLogoutConfirmOpen(false)}
      />
    </div>
  );
}
