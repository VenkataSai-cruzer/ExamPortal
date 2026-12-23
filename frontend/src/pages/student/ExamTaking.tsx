import { useEffect, useRef, useState, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import api, { apiErrorMessage, getStudentToken } from '../../api/client';
import { AttemptSession, ExamResult } from '../../types';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useToast } from '../../context/ToastContext';

type AnswerState = Record<number, { selected: string | null; flagged: boolean }>;

export default function ExamTaking() {
  const { examId } = useParams();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [session, setSession] = useState<AttemptSession | null>(null);
  const [answers, setAnswers] = useState<AnswerState>({});
  const [current, setCurrent] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [waitingForRelease, setWaitingForRelease] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [submitConfirmOpen, setSubmitConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ExamResult | null>(null);
  const [resultHidden, setResultHidden] = useState(false);
  const [tabWarning, setTabWarning] = useState(false);
  const [teacherWarning, setTeacherWarning] = useState<string | null>(null);
  const [tabSwitchCount, setTabSwitchCount] = useState(0);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [pendingCount, setPendingCount] = useState(0);
  const [adaptiveBusy, setAdaptiveBusy] = useState(false);
  const wasOfflineRef = useRef(false);

  const socketRef = useRef<Socket | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const submittedRef = useRef(false);
  const handleSubmitRef = useRef<(auto?: boolean) => Promise<void>>(async () => {});

  const pendingStorageKey = session ? `cbt_pending_answers_${session.attemptId}` : '';

  const readPending = useCallback(() => {
    if (!pendingStorageKey) return {} as Record<string, { selected: string | null; flagged: boolean; clientUpdatedAt: number }>;
    try {
      return JSON.parse(localStorage.getItem(pendingStorageKey) || '{}');
    } catch {
      return {};
    }
  }, [pendingStorageKey]);

  const writePending = useCallback((pending: Record<string, any>) => {
    if (!pendingStorageKey) return;
    localStorage.setItem(pendingStorageKey, JSON.stringify(pending));
    setPendingCount(Object.keys(pending).length);
  }, [pendingStorageKey]);

  const attemptSave = useCallback(
    async (questionId: number, selected: string | null, flagged: boolean, clientUpdatedAt: number) => {
      if (!session) return;
      setSaveStatus('saving');
      try {
        await api.post(`/exam-session/attempt/${session.attemptId}/answer`, {
          questionId,
          selectedOption: selected,
          isFlagged: flagged,
          isSkipped: selected === null,
          clientUpdatedAt,
        });
        setIsOnline(true);
        const pending = readPending();
        if (pending[questionId] && pending[questionId].clientUpdatedAt === clientUpdatedAt) {
          delete pending[questionId];
          writePending(pending);
        }
        setSaveStatus('saved');
        window.setTimeout(() => setSaveStatus('idle'), 1500);
      } catch (err: any) {
        if (err?.response?.status === 410) {
          if (!submittedRef.current) handleSubmitRef.current(true);
          return;
        }
        setIsOnline(false);
        setSaveStatus('failed');
        const pending = readPending();
        pending[questionId] = { selected, flagged, clientUpdatedAt };
        writePending(pending);
      }
    },
    [session, readPending, writePending]
  );

  const queueSave = useCallback(
    (questionId: number, selected: string | null, flagged: boolean) => {
      if (!session) return;
      const clientUpdatedAt = Date.now();
      const pending = readPending();
      pending[questionId] = { selected, flagged, clientUpdatedAt };
      writePending(pending);
      attemptSave(questionId, selected, flagged, clientUpdatedAt);
    },
    [session, readPending, writePending, attemptSave]
  );

  // ---------------- Load / start attempt ----------------
  useEffect(() => {
    api
      .post(`/exam-session/${examId}/start`)
      .then((res) => {
        setSession(res.data);
        const initial: AnswerState = {};
        res.data.questions.forEach((q: any) => {
          initial[q.id] = { selected: q.selected_option, flagged: q.is_flagged };
        });
        try {
          const pending = JSON.parse(localStorage.getItem(`cbt_pending_answers_${res.data.attemptId}`) || '{}');
          Object.entries(pending).forEach(([qid, p]: any) => {
            initial[Number(qid)] = { selected: p.selected, flagged: p.flagged };
          });
        } catch {}
        setAnswers(initial);
        if (res.data.adaptive) {
          const firstUnlocked = res.data.questions.findIndex((q: any) => !q.locked);
          setCurrent(firstUnlocked === -1 ? res.data.questions.length - 1 : firstUnlocked);
        }
        const secondsLeft = Math.max(0, Math.floor((new Date(res.data.expiresAt).getTime() - Date.now()) / 1000));
        setRemainingSeconds(secondsLeft);
      })
      .catch((err) => {
        const msg = apiErrorMessage(err);
        if (msg.includes('has not been started by your teacher')) {
          setWaitingForRelease(true);
        } else {
          setError(msg);
        }
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId]);

  // ---------------- Listen for exam release while waiting ----------------
  useEffect(() => {
    if (!waitingForRelease) return;
    const token = getStudentToken();
    if (!token) return;
    const socket = io('/', { path: '/socket.io' });
    socket.emit('student:identify', { token, examId: Number(examId) });
    const tryStart = () => {
      api
        .post(`/exam-session/${examId}/start`)
        .then((res) => {
          setWaitingForRelease(false);
          setSession(res.data);
          const initial: AnswerState = {};
          res.data.questions.forEach((q: any) => {
            initial[q.id] = { selected: q.selected_option, flagged: q.is_flagged };
          });
          setAnswers(initial);
          const secondsLeft = Math.max(0, Math.floor((new Date(res.data.expiresAt).getTime() - Date.now()) / 1000));
          setRemainingSeconds(secondsLeft);
        })
        .catch(() => {});
    };
    socket.on('exam:released', (data: any) => {
      if (!data || data.examId === Number(examId)) {
        tryStart();
      }
    });
    // Also poll as fallback
    const interval = setInterval(tryStart, 5000);
    return () => {
      socket.disconnect();
      clearInterval(interval);
    };
  }, [waitingForRelease, examId]);

  // ---------------- Socket presence + fullscreen on load ----------------
  useEffect(() => {
    if (!session) return;
    const token = getStudentToken();
    const socket = io('/', { path: '/socket.io' });
    socketRef.current = socket;
    socket.emit('student:identify', { token, examId });
    socket.emit('student:examStarted', { examId, examTitle: session.examTitle });
    socket.on('exam:warning', (data: any) => setTeacherWarning(data?.message || 'Please focus on your exam.'));
    socket.on('exam:timeExtended', (data: any) => {
      if (data?.expiresAt) {
        setRemainingSeconds(Math.max(0, Math.floor((new Date(data.expiresAt).getTime() - Date.now()) / 1000)));
      }
      showToast(`Your teacher added ${data?.minutes || ''} minute(s) to your exam time.`);
    });
    socket.on('exam:forceSubmitted', () => {
      showToast('Your exam was submitted by your teacher.');
      handleSubmitRef.current(true);
    });

    // Attempt fullscreen (best-effort; browsers may block without a user gesture)
    const el = containerRef.current;
    if (el && el.requestFullscreen) {
      el.requestFullscreen().catch(() => {});
    }

    return () => {
      socket.disconnect();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  // ---------------- Connection monitoring ----------------
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // ---------------- Retry pending saves ----------------
  useEffect(() => {
    if (!session || !isOnline) return;
    const interval = setInterval(() => {
      const pending = readPending();
      Object.entries(pending).forEach(([qid, p]: any) => {
        attemptSave(Number(qid), p.selected, p.flagged, p.clientUpdatedAt);
      });
    }, 5000);
    return () => clearInterval(interval);
  }, [session, isOnline, readPending, attemptSave]);

  // ---------------- Reconnect synchronization ----------------
  useEffect(() => {
    if (!session) return;
    if (isOnline && wasOfflineRef.current) {
      wasOfflineRef.current = false;
      (async () => {
        const pending = readPending();
        await Promise.all(
          Object.entries(pending).map(([qid, p]: any) =>
            attemptSave(Number(qid), p.selected, p.flagged, p.clientUpdatedAt)
          )
        );
        try {
          const res = await api.post(`/exam-session/${examId}/start`);
          setSession(res.data);
          const initial: Record<number, { selected: string | null; flagged: boolean }> = {};
          res.data.questions.forEach((q: any) => {
            initial[q.id] = { selected: q.selected_option, flagged: q.is_flagged };
          });
          setAnswers((prev) => ({ ...initial, ...prev }));
          const secondsLeft = Math.max(0, Math.floor((new Date(res.data.expiresAt).getTime() - Date.now()) / 1000));
          setRemainingSeconds(secondsLeft);
        } catch {
          // ignore; will retry later
        }
      })();
    } else if (!isOnline) {
      wasOfflineRef.current = true;
    }
  }, [isOnline, session, examId, readPending, attemptSave]);

  // ---------------- Timer ----------------
  useEffect(() => {
    if (!session || result) return;
    const interval = setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          handleSubmit(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, result]);

  // ---------------- Anti-cheat: disable copy/paste, warn on tab switch ----------------
  useEffect(() => {
    if (!session || result) return;

    const blockCopyPaste = (e: ClipboardEvent) => e.preventDefault();
    const blockContextMenu = (e: MouseEvent) => e.preventDefault();

    const handleVisibility = () => {
      if (document.hidden && !submittedRef.current) {
        setTabWarning(true);
        setTabSwitchCount((c) => c + 1);
        api.post(`/exam-session/attempt/${session.attemptId}/heartbeat`, { tabSwitch: true }).catch(() => {});
      }
    };

    document.addEventListener('copy', blockCopyPaste);
    document.addEventListener('paste', blockCopyPaste);
    document.addEventListener('cut', blockCopyPaste);
    document.addEventListener('contextmenu', blockContextMenu);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      document.removeEventListener('copy', blockCopyPaste);
      document.removeEventListener('paste', blockCopyPaste);
      document.removeEventListener('cut', blockCopyPaste);
      document.removeEventListener('contextmenu', blockContextMenu);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, result]);

  // ---------------- Keyboard navigation (arrow keys to move between questions) ----------------
  useEffect(() => {
    if (!session || result) return;
    const handler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (session.adaptive) return;
      if (e.key === 'ArrowRight' && current < questions.length - 1) setCurrent((c) => c + 1);
      if (e.key === 'ArrowLeft' && current > 0) setCurrent((c) => c - 1);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, result, current]);

  // ---------------- Heartbeat (keeps connection tracked, detects server-side expiry) ----------------
  useEffect(() => {
    if (!session || result) return;
    const interval = setInterval(() => {
      api
        .post(`/exam-session/attempt/${session.attemptId}/heartbeat`, {})
        .then((res) => {
          setIsOnline(true);
          if (typeof res.data.remainingSeconds === 'number') {
            setRemainingSeconds(res.data.remainingSeconds);
          }
          if (res.data.timeExpired && !submittedRef.current) {
            handleSubmit(true);
          }
        })
        .catch(() => {
          setIsOnline(false);
        });
    }, 20000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, result]);

  const selectOption = (questionId: number, optionKey: string) => {
    setAnswers((prev) => ({ ...prev, [questionId]: { ...prev[questionId], selected: optionKey } }));
    queueSave(questionId, optionKey, answers[questionId]?.flagged || false);
  };

  const toggleFlag = (questionId: number) => {
    setAnswers((prev) => {
      const next = { ...prev, [questionId]: { ...prev[questionId], flagged: !prev[questionId]?.flagged } };
      queueSave(questionId, next[questionId].selected, next[questionId].flagged);
      return next;
    });
  };

  // Adaptive mode: lock the current answer, step difficulty, load next question.
  const finalizeAdaptive = async (skip = false) => {
    if (!session || adaptiveBusy) return;
    const q = session.questions[current];
    const selected = skip ? null : answers[q.id]?.selected || null;
    setAdaptiveBusy(true);
    try {
      const res = await api.post(`/exam-session/attempt/${session.attemptId}/answer`, {
        questionId: q.id,
        selectedOption: selected,
        isFlagged: false,
        isSkipped: selected === null,
        clientUpdatedAt: Date.now(),
        finalize: true,
      });
      const data = res.data;
      setSession((prev) => {
        if (!prev) return prev;
        const questions = prev.questions.map((qq) => (qq.id === q.id ? { ...qq, locked: true } : qq));
        if (data.nextQuestion && !questions.some((qq) => qq.id === data.nextQuestion.id)) {
          questions.push(data.nextQuestion);
        }
        return { ...prev, questions, currentDifficulty: data.currentDifficulty, difficultyReached: data.difficultyReached, answeredCount: data.answeredCount };
      });
      if (data.complete) {
        setSubmitConfirmOpen(true);
      } else if (data.nextQuestion) {
        setAnswers((prev) => ({ ...prev, [data.nextQuestion.id]: { selected: null, flagged: false } }));
        setCurrent(session.questions.length);
      }
    } catch (err: any) {
      showToast(apiErrorMessage(err) || 'Could not save this answer. Check the connection and try again.');
    } finally {
      setAdaptiveBusy(false);
    }
  };

  const handleSubmit = async (auto = false) => {
    if (!session || submittedRef.current) return;
    submittedRef.current = true;
    setSubmitting(true);
    try {
      const res = await api.post(`/exam-session/attempt/${session.attemptId}/submit`, { auto });
      try { localStorage.removeItem(`cbt_pending_answers_${session.attemptId}`); } catch {}
      if (res.data.resultAvailable === false) {
        setResultHidden(true);
      } else {
        setResult(res.data);
      }
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
      submittedRef.current = false;
    } finally {
      setSubmitting(false);
      setSubmitConfirmOpen(false);
    }
  };
  handleSubmitRef.current = handleSubmit;

  // ---------------- Render states ----------------
  if (loading) {
    return <div className="min-h-screen flex items-center justify-center text-gray-400">Loading exam…</div>;
  }

  if (waitingForRelease) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 bg-gray-50">
        <div className="card p-8 max-w-md w-full text-center animate-fade-in">
          <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center mx-auto mb-4">
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#d97706" strokeWidth="2"><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></svg>
          </div>
          <h1 className="text-xl font-bold text-gray-900">Waiting for Teacher</h1>
          <p className="text-gray-500 text-sm mt-2">Your teacher has not started this exam yet. Please wait on this screen.</p>
          <p className="text-gray-400 text-xs mt-4">This page will update automatically when the exam starts.</p>
          <button className="btn-ghost w-full mt-6" onClick={() => navigate('/student/dashboard')}>Back to Dashboard</button>
        </div>
      </div>
    );
  }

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

  if (resultHidden) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 bg-gray-50">
        <div className="card p-8 max-w-md w-full text-center animate-fade-in">
          <h1 className="text-xl font-bold text-gray-900">Exam Submitted</h1>
          <p className="text-gray-500 text-sm mt-2">{session?.examTitle}</p>
          <p className="text-gray-600 text-sm mt-4">Your answers have been recorded. Results will be available after publication by your administrator.</p>
          <button className="btn-primary w-full mt-6" onClick={() => navigate('/student/dashboard')}>Back to Dashboard</button>
        </div>
      </div>
    );
  }

  if (result) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 bg-gray-50">
        <div className="card p-8 max-w-md w-full text-center animate-fade-in">
          <div className={`w-16 h-16 rounded-full mx-auto flex items-center justify-center mb-4 ${result.passed ? 'bg-emerald-100' : 'bg-red-100'}`}>
            {result.passed ? (
              <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#059669" strokeWidth="2.5"><path d="M20 6 9 17l-5-5" /></svg>
            ) : (
              <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#dc2626" strokeWidth="2.5"><path d="M18 6 6 18M6 6l12 12" /></svg>
            )}
          </div>
          <h1 className="text-xl font-bold text-gray-900">{result.passed ? 'Well done!' : 'Exam Submitted'}</h1>
          <p className="text-gray-500 text-sm mt-1">{session?.examTitle}</p>

          <div className="text-4xl font-extrabold text-gray-900 mt-5">{result.percentage}%</div>
          <div className={`badge mt-2 ${result.passed ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
            {result.passed ? 'PASS' : 'FAIL'}
          </div>

          <div className="grid grid-cols-3 gap-3 mt-6 text-sm">
            <div className="bg-gray-50 rounded-lg py-2.5">
              <div className="font-bold text-gray-800">{result.totalQuestions}</div>
              <div className="text-gray-400 text-xs">Total</div>
            </div>
            <div className="bg-emerald-50 rounded-lg py-2.5">
              <div className="font-bold text-emerald-700">{result.correctAnswers}</div>
              <div className="text-emerald-500 text-xs">Correct</div>
            </div>
            <div className="bg-red-50 rounded-lg py-2.5">
              <div className="font-bold text-red-700">{result.wrongAnswers}</div>
              <div className="text-red-500 text-xs">Wrong</div>
            </div>
          </div>

          <button className="btn-primary w-full mt-6" onClick={() => navigate('/student/dashboard')}>
            Back to Dashboard
          </button>
          {session?.attemptId && (
            <button className="btn-secondary w-full mt-2" onClick={() => navigate(`/student/review/${session.attemptId}`)}>
              View Detailed Review
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!session) return null;

  const questions = session.questions;
  const q = questions[current];
  const ans = answers[q.id] || { selected: null, flagged: false };

  const answeredCount = Object.values(answers).filter((a) => a.selected).length;
  const flaggedCount = Object.values(answers).filter((a) => a.flagged).length;

  const mins = String(Math.floor(remainingSeconds / 60)).padStart(2, '0');
  const secs = String(remainingSeconds % 60).padStart(2, '0');
  const lowTime = remainingSeconds < 120;

  const questionStatus = (idx: number) => {
    const qq = questions[idx];
    const a = answers[qq.id];
    if (idx === current) return 'current';
    if (a?.selected) return 'answered';
    if (a?.flagged) return 'flagged';
    return 'unanswered';
  };

  const statusStyles: Record<string, string> = {
    current: 'bg-indigo-600 text-white ring-2 ring-indigo-300',
    answered: 'bg-emerald-100 text-emerald-800',
    flagged: 'bg-amber-100 text-amber-800',
    unanswered: 'bg-gray-100 text-gray-500',
  };

  return (
    <div ref={containerRef} className="min-h-screen bg-gray-50 select-none" onCopy={(e) => e.preventDefault()} onPaste={(e) => e.preventDefault()}>
      {/* Skip-to-content link for keyboard users */}
      <a href="#question-panel" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3 focus:py-2 focus:bg-white focus:rounded focus:shadow focus:text-indigo-700 focus:text-sm focus:font-medium">
        Skip to question
      </a>

      {/* Top bar */}
      <div className="bg-white border-b border-gray-200 px-4 sm:px-6 py-3 flex items-center justify-between sticky top-0 z-20" role="banner">
        <div className="min-w-0">
          <div className="font-semibold text-gray-900 truncate">{session.examTitle}</div>
          <div className="text-xs text-gray-400" aria-live="polite" aria-atomic="true">
            Question {session.adaptive ? (session.answeredCount || 0) + 1 : current + 1} of {session.adaptive ? session.totalQuestions : questions.length}
            {session.adaptive && (
              <span className="ml-2 px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-semibold capitalize">
                {q.difficulty || session.currentDifficulty} level
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-gray-400 hidden sm:inline" aria-live="polite">
            {saveStatus === 'saving' ? 'Saving…' : saveStatus === 'saved' ? 'Saved' : saveStatus === 'failed' ? 'Save failed' : ''}
            {pendingCount > 0 ? ` (${pendingCount} pending)` : ''}
          </span>
          <div
            className={`font-mono font-bold text-lg px-4 py-1.5 rounded-lg ${lowTime ? 'bg-red-50 text-red-600' : 'bg-indigo-50 text-indigo-700'}`}
            role="timer"
            aria-label={`Time remaining: ${mins} minutes ${secs} seconds`}
            aria-live={lowTime ? 'assertive' : 'off'}
            aria-atomic="true"
          >
            {mins}:{secs}
          </div>
        </div>
      </div>
      {!isOnline && (
        <div className="bg-red-50 text-red-700 text-sm px-4 py-2 border-b border-red-100">
          Connection lost. Your answers are kept locally and will sync automatically when the connection returns.
        </div>
      )}

      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 grid lg:grid-cols-[1fr_260px] gap-6">
        {/* Question panel */}
        <main id="question-panel" className="card p-6" role="main" aria-label={`Question ${current + 1}: ${q.question_text}`}>
          <div className="flex items-start justify-between gap-4 mb-5">
            <p className="text-gray-900 font-medium leading-relaxed" id={`q-text-${q.id}`}>{q.question_text}</p>
            <button
              onClick={() => toggleFlag(q.id)}
              aria-pressed={ans.flagged}
              aria-label={ans.flagged ? 'Remove flag from this question' : 'Flag this question for review'}
              className={`shrink-0 btn ${ans.flagged ? 'bg-amber-100 text-amber-700' : 'bg-gray-100 text-gray-500'} !px-2.5 !py-1.5 text-xs`}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill={ans.flagged ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><path d="M4 22V15" /></svg>
              {ans.flagged ? 'Flagged' : 'Flag'}
            </button>
          </div>

          <fieldset aria-labelledby={`q-text-${q.id}`}>
            <legend className="sr-only">Choose an answer</legend>
            <div className="space-y-2.5">
              {q.options.map((opt) => (
                <button
                  key={opt.key}
                  onClick={() => selectOption(q.id, opt.key)}
                  aria-pressed={ans.selected === opt.key}
                  aria-label={`Option ${opt.key}: ${opt.text}`}
                  className={`w-full text-left px-4 py-3 rounded-lg border transition-colors flex items-center gap-3 ${
                    ans.selected === opt.key ? 'border-indigo-500 bg-indigo-50' : 'border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                  }`}
                >
                  <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-semibold shrink-0 ${ans.selected === opt.key ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-500'}`} aria-hidden="true">
                    {opt.key}
                  </span>
                  <span className="text-sm text-gray-800">{opt.text}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <div className="flex items-center justify-between mt-6 pt-5 border-t border-gray-100">
            <button className="btn-secondary" disabled={current === 0 || !!session.adaptive} onClick={() => setCurrent((c) => c - 1)}>
              Previous
            </button>            <div className="flex gap-2">
              <button
                className="btn-ghost"
                disabled={adaptiveBusy}
                onClick={() => {
                  if (session.adaptive) { finalizeAdaptive(true); return; }
                  if (ans.selected) selectOption(q.id, '');
                  if (current < questions.length - 1) setCurrent((c) => c + 1);
                }}
              >
                Skip
              </button>
              {session.adaptive ? (
                <button className="btn-primary" disabled={adaptiveBusy || !ans.selected} onClick={() => finalizeAdaptive(false)}>
                  {adaptiveBusy ? 'Saving…' : 'Lock Answer & Next'}
                </button>
              ) : current < questions.length - 1 ? (
                <button className="btn-primary" onClick={() => setCurrent((c) => c + 1)}>Next</button>
              ) : (
                <button className="btn-primary" onClick={() => setSubmitConfirmOpen(true)}>Finish Exam</button>
              )}
            </div>
          </div>
        </main>

        {/* Palette */}
        <aside className="card p-5 h-fit lg:sticky lg:top-20" aria-label="Question navigator">
          <div className="flex justify-between text-xs text-gray-500 mb-3">
            <span>{answeredCount} answered</span>
            <span>{flaggedCount} flagged</span>
          </div>
          {session.adaptive && (
            <div className="text-sm text-gray-600 mb-5">
              Adaptive exam: questions get harder as you answer correctly.
              Current level: <span className="font-semibold capitalize">{session.currentDifficulty}</span>
              {' '}· Highest reached: <span className="font-semibold capitalize">{session.difficultyReached}</span>.
              Answers lock once you move on.
            </div>
          )}
          <div className="grid grid-cols-5 gap-2 mb-5">
            {questions.map((qq, idx) => (
              <button
                key={qq.id}
                onClick={() => { if (!session.adaptive) setCurrent(idx); }}
                aria-label={`Question ${idx + 1}: ${questionStatus(idx)}`}
                aria-current={idx === current ? 'true' : undefined}
                className={`w-9 h-9 rounded-lg text-xs font-semibold transition-colors ${statusStyles[questionStatus(idx)]}`}
              >
                {idx + 1}
              </button>
            ))}
          </div>
          <div className="space-y-1.5 text-xs text-gray-500 mb-5">
            <div className="flex items-center gap-2"><span className="w-3 h-3 rounded bg-emerald-100" /> Answered</div>
            <div className="flex items-center gap-2"><span className="w-3 h-3 rounded bg-amber-100" /> Flagged</div>
            <div className="flex items-center gap-2"><span className="w-3 h-3 rounded bg-gray-100" /> Unanswered</div>
          </div>
          <button className="btn-primary w-full" onClick={() => setSubmitConfirmOpen(true)}>
            Finish Exam
          </button>
        </aside>
      </div>

      <ConfirmDialog
        open={submitConfirmOpen}
        title="Submit Exam"
        message={`You have answered ${answeredCount} of ${questions.length} questions. Once submitted, you cannot make further changes. Submit now?`}
        confirmLabel={submitting ? 'Submitting…' : 'Submit'}
        danger={false}
        onConfirm={() => handleSubmit(false)}
        onCancel={() => setSubmitConfirmOpen(false)}
      />

      {teacherWarning && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/60 px-4">
          <div className="card p-6 max-w-sm text-center">
            <h3 className="font-semibold text-gray-900">Message from your teacher</h3>
            <p className="text-sm text-gray-500 mt-1">{teacherWarning}</p>
            <button className="btn-primary w-full mt-4" onClick={() => setTeacherWarning(null)}>Return to Exam</button>
          </div>
        </div>
      )}

      {tabWarning && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/60 px-4">
          <div className="card p-6 max-w-sm text-center">
            <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center mx-auto mb-3">
              <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#d97706" strokeWidth="2"><path d="M12 9v4M12 17h.01" /><path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L14.7 3.86a2 2 0 0 0-3.4 0Z" /></svg>
            </div>
            <h3 className="font-semibold text-gray-900">Tab switch detected</h3>
            <p className="text-sm text-gray-500 mt-1">
              Leaving the exam window is recorded ({tabSwitchCount} time{tabSwitchCount !== 1 ? 's' : ''}). Repeated switching may result in automatic submission.
            </p>
            <button className="btn-primary w-full mt-4" onClick={() => setTabWarning(false)}>Return to Exam</button>
          </div>
        </div>
      )}
    </div>
  );
}
