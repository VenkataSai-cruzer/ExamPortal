import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import api, { getStudentToken } from '../../api/client';
import { useStudentAuth } from '../../context/StudentAuthContext';
import { StudentExamListItem } from '../../types';
import ConfirmDialog from '../../components/ConfirmDialog';

export default function StudentDashboard() {
  const { student, logout } = useStudentAuth();
  const navigate = useNavigate();
  const [exams, setExams] = useState<StudentExamListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [confirmError, setConfirmError] = useState<Record<number, string>>({});
  const [loadError, setLoadError] = useState('');
  const [connected, setConnected] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const socketRef = useRef<Socket | null>(null);
  const hasLoadedRef = useRef(false);

  // Background refreshes are silent: no spinner replacing the list every
  // poll, and a failed refresh keeps the last good list instead of
  // claiming "no exams scheduled".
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

  const startExam = async (exam: StudentExamListItem) => {
    setStarting(exam.id);
    navigate(`/student/exam/${exam.id}`);
  };

  // Lobby identity confirm on this assigned PC (no phones in the lab).
  const confirmPresence = async (exam: StudentExamListItem) => {
    setConfirming(exam.id);
    setConfirmError((prev) => ({ ...prev, [exam.id]: '' }));
    try {
      const res = await api.post(`/exam-session/${exam.id}/confirm-presence`, {});
      setExams((prev) => prev.map((e) => (e.id === exam.id
        ? { ...e, identity_status: 'confirmed' as const, identity_confirmed_at: res.data.confirmed_at }
        : e)));
    } catch (err: any) {
      setConfirmError((prev) => ({
        ...prev,
        [exam.id]: err?.response?.data?.error || 'Could not confirm. Stay on this screen and tell your teacher.',
      }));
    } finally {
      setConfirming(null);
    }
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
            <div aria-hidden="true" className="w-12 h-12 rounded-full bg-indigo-600 flex items-center justify-center text-white text-lg font-bold select-none shrink-0">
              {(student?.first_name?.[0] || '?').toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="text-lg font-bold text-gray-900 truncate">
                {student?.first_name} {student?.surname}
              </div>
              <div className="text-sm text-gray-600">
                Roll No. <span className="font-mono">{student?.admission_number}</span>
                {student?.class_name ? <> · {student.class_name}</> : null}
              </div>
              <div className="text-xs text-gray-600 mt-0.5">Please check this is you before starting.</div>
            </div>
          </div>
          <button
            onClick={() => {
              if (exams.some((e) => e.attempt_status === 'in_progress')) setLogoutConfirmOpen(true);
              else logout();
            }}
            className="btn-ghost text-sm min-h-[44px] shrink-0"
          >
            Log out
          </button>
        </div>
      </header>

      {/* Main content */}
      <main className="flex-1 max-w-2xl w-full mx-auto px-4 py-10">
        <h1 className="text-xl font-bold text-gray-900 mb-1">My exams</h1>
        <p className="text-sm text-gray-600 mb-6" role="status" aria-live="polite">
          <span aria-hidden="true" className={`inline-block w-2 h-2 rounded-full mr-1.5 ${connected ? 'bg-emerald-600' : 'bg-red-600'}`} />
          {connected ? 'Connected to the exam server' : 'Not connected — retrying automatically'}
        </p>
        {loadError && (
          <div className="bg-amber-50 border border-amber-200 text-amber-900 text-sm rounded-xl px-4 py-3 mb-6" role="alert">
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
          <div className="text-center py-20">
            <div className="w-14 h-14 rounded-full bg-gray-100 flex items-center justify-center mx-auto mb-4">
              <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth="1.5">
                <path d="M12 20h9M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
              </svg>
            </div>
            <p className="text-gray-600 font-medium">No exams scheduled yet.</p>
            <p className="text-gray-600 text-sm mt-1">Your teacher will start the exam shortly. Stay on this screen — this page refreshes automatically.</p>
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
                    <article key={exam.id} aria-labelledby={`exam-title-${exam.id}`} className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div>
                          <h2 id={`exam-title-${exam.id}`} className="text-base font-bold text-gray-900">{exam.title}</h2>
                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-600 mt-1">
                            <span>{exam.subject_name}</span>
                            <span>{exam.scheduled_date} {exam.scheduled_time}</span>
                            <span>{exam.duration_minutes} min</span>
                            <span>{exam.num_questions} questions</span>
                            {exam.system_number && <span className="font-semibold text-gray-700">System {exam.system_number}{exam.lab_row ? ` · Row ${exam.lab_row}, Seat ${exam.lab_seat || '-'}` : ''}</span>}
                          </div>
                          <div className="mt-3 text-sm text-gray-700 bg-gray-50 rounded-lg px-3 py-2">
                            <div><b>{student?.first_name} {student?.surname}</b> · Roll No. <span className="font-mono">{student?.admission_number}</span>{exam.system_number ? <> · Assigned system <b>{exam.system_number}</b></> : null}</div>
                            <div className="mt-1">
                              {exam.identity_status === 'absent'
                                ? 'You are marked absent for this exam. If this is you, tap "I am present" — or tell your teacher.'
                                : exam.identity_status === 'confirmed'
                                  ? 'Presence confirmed on this system.'
                                  : waiting
                                    ? 'Please verify this is your identity and system, then tap "I am present" and wait here — your teacher will start the exam.'
                                    : 'Please verify this is your identity and system, then tap "I am present" before you start.'}
                            </div>
                            {confirmError[exam.id] && (
                              <div className="mt-1 text-red-700" role="alert">{confirmError[exam.id]}</div>
                            )}
                            {exam.instructions && <div className="mt-1 text-gray-600">{exam.instructions}</div>}
                          </div>
                        </div>

                        {exam.identity_status !== 'confirmed' && !inProgress ? (
                          <div className="flex flex-col items-stretch gap-2 shrink-0">
                            <button
                              className="btn-primary px-8 py-3 text-base min-h-[52px]"
                              disabled={confirming === exam.id}
                              aria-label={`Confirm I am present for ${exam.title}`}
                              onClick={() => confirmPresence(exam)}
                            >
                              {confirming === exam.id ? 'Confirming…' : 'I am present — this is me'}
                            </button>
                            <span className="text-xs text-gray-600 text-center">
                              {exam.identity_status === 'absent' ? 'Marked absent — confirm if you are here' : 'Confirm on your assigned system'}
                            </span>
                          </div>
                        ) : waiting ? (
                          <div className="flex items-center gap-2 text-emerald-900 bg-emerald-50 px-4 py-2 rounded-xl text-sm font-medium shrink-0" role="status">
                            <div aria-hidden="true" className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse" />
                            Present ✓ — waiting, your teacher will start the exam
                          </div>
                        ) : (
                          <button
                            className="btn-primary shrink-0 px-8 py-3 text-base min-h-[52px]"
                            disabled={starting === exam.id}
                            aria-label={`${inProgress ? 'Resume' : 'Start'} ${exam.title}`}
                            onClick={() => startExam(exam)}
                          >
                            {starting === exam.id ? 'Opening…' : inProgress ? 'Resume Exam' : 'Start Exam'}
                          </button>
                        )}
                      </div>

                      {inProgress && (
                        <div className="mt-3 pt-3 border-t border-gray-200 text-sm text-amber-900 bg-amber-50 rounded-lg px-3 py-2">
                          You have an exam in progress. Your saved answers are kept — choose Resume to continue where you left off.
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}

            {/* Completed exams */}
            {doneExams.length > 0 && (
              <div className="space-y-2">
                <h2 className="text-xs font-semibold text-gray-600 uppercase tracking-wider px-1">Completed</h2>
                {doneExams.map((exam) => (
                  <div key={exam.id} className="bg-white rounded-xl border border-gray-100 px-5 py-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-gray-700">{exam.title}</div>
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
              </div>
            )}

          </div>
        )}
      </main>
      <ConfirmDialog
        open={logoutConfirmOpen}
        title="Log out during your exam?"
        message="You have an exam in progress. Your saved answers will be kept, but you will need your teacher's help to sign in again on this system."
        confirmLabel="Log out"
        cancelLabel="Stay signed in"
        onConfirm={() => { setLogoutConfirmOpen(false); logout(); }}
        onCancel={() => setLogoutConfirmOpen(false)}
      />
    </div>
  );
}
