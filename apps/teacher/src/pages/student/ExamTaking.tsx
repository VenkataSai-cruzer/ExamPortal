import { useEffect, useRef, useState, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import api, { apiErrorMessage, getStudentToken } from '../../api/client';
import { AttemptSession, ExamResult } from '../../types';
import ConfirmDialog from '../../components/ConfirmDialog';
import Modal from '../../components/Modal';
import { useStudentAuth } from '../../context/StudentAuthContext';
import { useToast } from '../../context/ToastContext';

type AnswerState = Record<number, { selected: string | null; flagged: boolean; text: string }>;

export default function ExamTaking() {
  const { examId } = useParams();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { student } = useStudentAuth();
  const studentName = student ? `${student.first_name} ${student.surname}`.trim() : '';
  const identityLine = [studentName, student?.admission_number ? `Roll No. ${student.admission_number}` : '', student?.class_name || '']
    .filter(Boolean).join(' · ');

  const [session, setSession] = useState<AttemptSession | null>(null);
  const [answers, setAnswers] = useState<AnswerState>({});
  const [current, setCurrent] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [waitingForRelease, setWaitingForRelease] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [submitConfirmOpen, setSubmitConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitFailed, setSubmitFailed] = useState(false);
  const [result, setResult] = useState<ExamResult | null>(null);
  const [resultHidden, setResultHidden] = useState(false);
  const [tabWarning, setTabWarning] = useState(false);
  const [teacherWarning, setTeacherWarning] = useState<string | null>(null);
  const [tabSwitchCount, setTabSwitchCount] = useState(0);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'failed' | 'blocked'>('idle');
  // Terminal save failure (400/403): retrying the same answer can never
  // succeed, so it leaves the pending queue and stays visible here until
  // the teacher helps — it must not loop silently or block submission.
  const [saveBlocked, setSaveBlocked] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [pendingCount, setPendingCount] = useState(0);
  const [adaptiveBusy, setAdaptiveBusy] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [timeAnnouncement, setTimeAnnouncement] = useState('');
  const [paused, setPaused] = useState(false);
  const [pauseReason, setPauseReason] = useState<string | null>(null);
  const [markingPending, setMarkingPending] = useState(false);
  const pausedRef = useRef(false);
  const textSaveTimers = useRef<Record<number, number>>({});
  const wasOfflineRef = useRef(false);
  const announcedThresholdsRef = useRef<Set<number>>(new Set());
  const successHeadingRef = useRef<HTMLHeadingElement>(null);

  const socketRef = useRef<Socket | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const submittedRef = useRef(false);
  const examEndedRef = useRef(false);
  const saveInFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  const handleSubmitRef = useRef<(auto?: boolean) => Promise<void>>(async () => {});

  const pendingStorageKey = session ? `cbt_pending_answers_${session.attemptId}` : '';

  const readPending = useCallback(() => {
    if (!pendingStorageKey) return {} as Record<string, { selected: string | null; flagged: boolean; text?: string; clientUpdatedAt: number }>;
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
    async (questionId: number, selected: string | null, flagged: boolean, clientUpdatedAt: number, text?: string) => {
      if (!session || pausedRef.current || submittedRef.current) return;
      // The 5s retry must not stack duplicates of the same pending write
      // while one is still in flight (a newer answer has a newer
      // timestamp and is allowed through).
      const flightKey = `${questionId}:${clientUpdatedAt}`;
      const inFlight = saveInFlightRef.current.get(flightKey);
      // Join the in-flight write instead of duplicating it, so the
      // submit flush waits for it rather than seeing it still pending.
      if (inFlight) return inFlight;
      const run = (async () => {
      setSaveStatus('saving');
      try {
        const saveRes = await api.post(`/exam-session/attempt/${session.attemptId}/answer`, {
          questionId,
          selectedOption: selected,
          ...(text !== undefined ? { textAnswer: text } : {}),
          isFlagged: flagged,
          isSkipped: selected === null && !(text && text.trim()),
          clientUpdatedAt,
        });
        // stale=true: a newer answer for this question is already on the
        // server, so this write is superseded — that is success, not a
        // failure. Clear the matching pending entry instead of retrying
        // it forever and reporting the student offline.
        if (saveRes.data && saveRes.data.saved === false && saveRes.data.stale !== true) {
          throw new Error('Answer was not saved.');
        }
        setIsOnline(true);
        const pending = readPending();
        if (pending[questionId] && pending[questionId].clientUpdatedAt === clientUpdatedAt) {
          delete pending[questionId];
          writePending(pending);
        }
        setSaveStatus('saved');
        window.setTimeout(() => setSaveStatus((prev) => (prev === 'saved' ? 'idle' : prev)), 1500);
      } catch (err: any) {
        if (err?.response?.status === 410) {
          if (!submittedRef.current) handleSubmitRef.current(true);
          return;
        }
        if (err?.response?.data?.code === 'EXAM_PAUSED') {
          // Teacher paused mid-save: keep the answer pending locally;
          // it syncs after resume. This is not a connection failure.
          pausedRef.current = true;
          setPaused(true);
          setPauseReason(err.response.data.pauseReason || null);
          const pending = readPending();
          if (!pending[questionId] || pending[questionId].clientUpdatedAt <= clientUpdatedAt) {
            pending[questionId] = { selected, flagged, text, clientUpdatedAt };
            writePending(pending);
          }
          return;
        }
        if (err?.response?.status === 400 || err?.response?.status === 403) {
          // Terminal: already submitted / locked answer / invalid answer /
          // device mismatch. Retrying the identical write can never
          // succeed, so stop retrying it (drop the matching pending entry;
          // a newer pending answer for the same question is kept and gets
          // its own attempt) and keep the failure visible. The server did
          // respond, so this is not an offline state.
          setIsOnline(true);
          const pending = readPending();
          if (pending[questionId] && pending[questionId].clientUpdatedAt === clientUpdatedAt) {
            delete pending[questionId];
            writePending(pending);
          }
          // An adaptive question that is already locked was finalized
          // successfully; a leftover pending retry hitting the lock is
          // not a student-visible failure.
          const lockedAdaptive = examEndedRef.current || (!!session.adaptive
            && session.questions.some((qq: any) => qq.id === questionId && qq.locked));
          if (!lockedAdaptive) {
            setSaveBlocked(err.response.data?.error || 'This answer could not be saved.');
            setSaveStatus('blocked');
          }
          return;
        }
        // Transient (network drop, 5xx): keep the answer pending and let
        // the retry loop flush it. Never overwrite a newer pending answer
        // with this older failed write.
        setIsOnline(!!err?.response);
        setSaveStatus('failed');
        const pending = readPending();
        if (!pending[questionId] || pending[questionId].clientUpdatedAt <= clientUpdatedAt) {
          pending[questionId] = { selected, flagged, text, clientUpdatedAt };
          writePending(pending);
        }
      }
      })();
      saveInFlightRef.current.set(flightKey, run);
      try {
        await run;
      } finally {
        if (saveInFlightRef.current.get(flightKey) === run) saveInFlightRef.current.delete(flightKey);
      }
    },
    [session, readPending, writePending]
  );

  const queueSave = useCallback(
    (questionId: number, selected: string | null, flagged: boolean, text?: string) => {
      if (!session) return;
      const clientUpdatedAt = Date.now();
      const pending = readPending();
      pending[questionId] = { selected, flagged, text, clientUpdatedAt };
      writePending(pending);
      attemptSave(questionId, selected, flagged, clientUpdatedAt, text);
    },
    [session, readPending, writePending, attemptSave]
  );

  // ---------------- Load / start attempt ----------------
  useEffect(() => {
    setLoading(true);
    setError('');
    api
      .post(`/exam-session/${examId}/start`)
      .then((res) => {
        if (!res.data || !Array.isArray(res.data.questions)) {
          setError('The exam response was incomplete. Please try again.');
          return;
        }
        if (res.data.questions.length === 0) {
          setError('This exam has no questions yet. Please tell your teacher.');
          return;
        }
        setSession(res.data);
        const initial: AnswerState = {};
        res.data.questions.forEach((q: any) => {
          initial[q.id] = { selected: q.selected_option, flagged: q.is_flagged, text: q.text_answer || '' };
        });
        try {
          const pending = JSON.parse(localStorage.getItem(`cbt_pending_answers_${res.data.attemptId}`) || '{}');
          setPendingCount(Object.keys(pending).length);
          Object.entries(pending).forEach(([qid, p]: any) => {
            initial[Number(qid)] = { selected: p.selected, flagged: p.flagged, text: p.text || '' };
          });
        } catch {}
        setAnswers(initial);
        if (res.data.adaptive) {
          const firstUnlocked = res.data.questions.findIndex((q: any) => !q.locked);
          setCurrent(firstUnlocked === -1 ? res.data.questions.length - 1 : firstUnlocked);
        }
        const secondsLeft = typeof res.data.remainingSeconds === 'number'
          ? res.data.remainingSeconds
          : Math.max(0, Math.floor((new Date(res.data.expiresAt).getTime() - Date.now()) / 1000));
        setRemainingSeconds(secondsLeft);
        pausedRef.current = !!res.data.paused;
        setPaused(!!res.data.paused);
        setPauseReason(res.data.pauseReason || null);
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
  }, [examId, loadAttempt]);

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
          if (!res.data || !Array.isArray(res.data.questions) || res.data.questions.length === 0) return;
          setWaitingForRelease(false);
          setSession(res.data);
          const initial: AnswerState = {};
          res.data.questions.forEach((q: any) => {
            initial[q.id] = { selected: q.selected_option, flagged: q.is_flagged, text: q.text_answer || '' };
          });
          setAnswers(initial);
          const secondsLeft = Math.max(0, Math.floor((new Date(res.data.expiresAt).getTime() - Date.now()) / 1000));
          setRemainingSeconds(secondsLeft);
        })
        .catch(() => {});
    };
    socket.on('student:forceLogout', () => {
      try {
        localStorage.removeItem('cbt_assignment_token');
        localStorage.removeItem('cbt_student_token');
        localStorage.removeItem('cbt_student');
      } catch { /* ignore */ }
      navigate('/student/login', { replace: true });
    });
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
    socket.on('student:forceLogout', () => {
      // Faculty ended this session: do NOT submit; answers already saved
      // stay on the server. Clear the assignment token so the login
      // screen cannot auto-log this kiosk straight back in.
      try {
        localStorage.removeItem('cbt_assignment_token');
        localStorage.removeItem('cbt_student_token');
        localStorage.removeItem('cbt_student');
      } catch { /* ignore */ }
      showToast('You were signed out by your teacher. Please raise your hand.');
      navigate('/student/login', { replace: true });
    });
    socket.on('exam:warning', (data: any) => setTeacherWarning(data?.message || 'Please focus on your exam.'));
    socket.on('exam:timeExtended', (data: any) => {
      if (data?.expiresAt) {
        setRemainingSeconds(Math.max(0, Math.floor((new Date(data.expiresAt).getTime() - Date.now()) / 1000)));
      }
      showToast(`Your teacher added ${data?.minutes || ''} minute(s) to your exam time.`);
    });
    socket.on('exam:paused', (data: any) => {
      if (data && data.examId !== undefined && Number(data.examId) !== Number(examId)) return;
      pausedRef.current = true;
      setPaused(true);
      setPauseReason(data?.reason || null);
      setSubmitConfirmOpen(false);
    });
    socket.on('exam:resumed', (data: any) => {
      if (data && data.examId !== undefined && Number(data.examId) !== Number(examId)) return;
      pausedRef.current = false;
      setPaused(false);
      setPauseReason(null);
      showToast('Exam resumed. Your remaining time was restored.');
      // Refresh expiry (extended by the paused duration) + flush pending.
      api.post(`/exam-session/${examId}/start`).then((res) => {
        setSession(res.data);
        if (typeof res.data.remainingSeconds === 'number') setRemainingSeconds(res.data.remainingSeconds);
      }).catch(() => {});
    });
    socket.on('exam:forceSubmitted', () => {
      showToast('Your exam was submitted by your teacher.');
      handleSubmitRef.current(true);
    });
    // End Exam phase 1: send every pending answer, THEN ack. Server
    // finalizes only after acks (or its bounded deadline).
    socket.on('exam:flush-request', async (data: any) => {
      if (!data || Number(data.examId) !== Number(examId)) return;
      try {
        Object.values(textSaveTimers.current).forEach((t) => window.clearTimeout(t));
        const pendingAnswers = Object.entries(readPending()).map(([qid, p]: any) => ({
          questionId: Number(qid), selectedOption: p.selected, isFlagged: p.flagged,
          textAnswer: p.text, clientUpdatedAt: p.clientUpdatedAt }));
        await api.post(`/exam-session/attempt/${session.attemptId}/flush-answers`, { pendingAnswers });
        try { localStorage.removeItem(`cbt_pending_answers_${session.attemptId}`); } catch {}
        setPendingCount(0);
      } catch { return; /* no ack: server reports this PC unconfirmed */ }
      socket.emit('exam:flush-ack', {
        flushId: data.flushId, examId: Number(examId), attemptId: session.attemptId,
      });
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
  // Deliberately NOT gated on isOnline: on a lab LAN the browser can
  // report offline while the teacher PC is reachable (and a failed save
  // sets isOnline=false), so gating on it would strand pending answers
  // forever with no probe ever succeeding to flip it back. The attempt
  // itself is the probe — success sets isOnline=true, failure requeues.
  useEffect(() => {
    if (!session || paused || result || resultHidden) return;
    const flushPending = () => {
      const pending = readPending();
      Object.entries(pending).forEach(([qid, p]: any) => {
        attemptSave(Number(qid), p.selected, p.flagged, p.clientUpdatedAt, p.text);
      });
    };
    flushPending();
    const interval = setInterval(flushPending, 5000);
    return () => clearInterval(interval);
  }, [session, paused, result, resultHidden, readPending, attemptSave]);

  // ---------------- Reconnect synchronization ----------------
  useEffect(() => {
    if (!session) return;
    if (isOnline && wasOfflineRef.current) {
      wasOfflineRef.current = false;
      showToast('Connection restored. Syncing your answers…', 'info');
      (async () => {
        const pending = readPending();
        await Promise.all(
          Object.entries(pending).map(([qid, p]: any) =>
            attemptSave(Number(qid), p.selected, p.flagged, p.clientUpdatedAt, p.text)
          )
        );
        try {
          const res = await api.post(`/exam-session/${examId}/start`);
          setSession(res.data);
          const initial: AnswerState = {};
          res.data.questions.forEach((q: any) => {
            initial[q.id] = { selected: q.selected_option, flagged: q.is_flagged, text: q.text_answer || '' };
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
    if (!session || result || paused) return;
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
  }, [session, result, paused]);

  // Calm, one-time time warnings (instead of announcing every second).
  useEffect(() => {
    if (!session || result || resultHidden) return;
    const thresholds: [number, string][] = [
      [600, '10 minutes remaining.'],
      [300, '5 minutes remaining. Please review any flagged questions.'],
      [60, '1 minute remaining. Your exam will be submitted automatically when time ends.'],
    ];
    const crossed = thresholds.filter(([seconds]) => {
      if (remainingSeconds > seconds + 30) announcedThresholdsRef.current.delete(seconds);
      // Only warn if the exam actually started above this threshold,
      // so a short exam does not open with a warning.
      return remainingSeconds <= seconds && remainingSeconds > 0
        && !announcedThresholdsRef.current.has(seconds)
        && session.durationMinutes * 60 > seconds;
    });
    if (crossed.length > 0) {
      crossed.forEach(([seconds]) => announcedThresholdsRef.current.add(seconds));
      // If resuming late crosses several thresholds at once, say only the
      // most urgent one instead of stacking toasts.
      const [, message] = crossed[crossed.length - 1];
      setTimeAnnouncement(message);
      showToast(message, 'info');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remainingSeconds, session, result, resultHidden]);

  // Move focus to the outcome heading so keyboard / screen-reader users
  // land on the result instead of a vanished submit button.
  useEffect(() => {
    if (result || resultHidden) successHeadingRef.current?.focus();
  }, [result, resultHidden]);

  // ---------------- Anti-cheat: disable copy/paste, warn on tab switch ----------------
  useEffect(() => {
    if (!session || result) return;

    const blockCopyPaste = (e: ClipboardEvent) => e.preventDefault();
    const blockContextMenu = (e: MouseEvent) => e.preventDefault();

    let lastLeaveAt = 0;
    const handleLeave = () => {
      if (submittedRef.current || Date.now() - lastLeaveAt < 2000) return;
      lastLeaveAt = Date.now();
      setTabWarning(true);
      setTabSwitchCount((c) => c + 1);
      api.post(`/exam-session/attempt/${session.attemptId}/heartbeat`, { tabSwitch: true }).catch(() => {});
    };
    const handleVisibility = () => { if (document.hidden) handleLeave(); };

    document.addEventListener('copy', blockCopyPaste);
    document.addEventListener('paste', blockCopyPaste);
    document.addEventListener('cut', blockCopyPaste);
    document.addEventListener('contextmenu', blockContextMenu);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('blur', handleLeave);

    return () => {
      document.removeEventListener('copy', blockCopyPaste);
      document.removeEventListener('paste', blockCopyPaste);
      document.removeEventListener('cut', blockCopyPaste);
      document.removeEventListener('contextmenu', blockContextMenu);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('blur', handleLeave);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, result]);

  // ---------------- Keyboard navigation (arrow keys to move between questions) ----------------
  useEffect(() => {
    if (!session || result) return;
    const handler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      // Never move the question behind an open dialog/warning, and let
      // arrow keys keep their native meaning on focused controls.
      if (submitConfirmOpen || tabWarning || teacherWarning) return;
      if (e.target instanceof HTMLElement && e.target.closest('button, a, [role="dialog"], [role="alertdialog"]')) return;
      if (session.adaptive) return;
      if (e.key === 'ArrowRight' && current < questions.length - 1) setCurrent((c) => c + 1);
      if (e.key === 'ArrowLeft' && current > 0) setCurrent((c) => c - 1);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, result, current, submitConfirmOpen, tabWarning, teacherWarning]);

  // ---------------- Heartbeat (keeps connection tracked, detects server-side expiry) ----------------
  useEffect(() => {
    if (!session || result || resultHidden) return;
    const interval = setInterval(() => {
      api
        .post(`/exam-session/attempt/${session.attemptId}/heartbeat`, {})
        .then(async (res) => {
          setIsOnline(true);
          // Teacher ended the exam / attempt was finalized server-side
          // (submitted, auto_submitted, disconnected) and the socket
          // event was missed: stop writing and go through the normal
          // submit path once, which shows the result / submitted screen
          // instead of leaving the student answering a finished exam
          // whose autosaves all fail. Older servers omit attemptStatus.
          const attemptStatus = res.data.attemptStatus ?? res.data.attempt_status ?? res.data.status;
          const examEnded = res.data.examEnded ?? res.data.exam_ended ?? res.data.ended
            ?? (res.data.flowState === 'ended' || res.data.flow_state === 'ended');
          if ((attemptStatus && attemptStatus !== 'in_progress') || examEnded) {
            if (!examEndedRef.current && !submittedRef.current) {
              examEndedRef.current = true;
              // An ended exam overrides a pause, otherwise submit is
              // blocked by the paused guard forever.
              pausedRef.current = false;
              setPaused(false);
              setPauseReason(null);
              setSubmitConfirmOpen(false);
              showToast('Your exam has ended. Submitting your saved answers…', 'info');
              await handleSubmitRef.current(true);
              // Submit failed (e.g. connection dropped): allow the next
              // heartbeat to try again instead of stranding the student.
              if (!submittedRef.current) examEndedRef.current = false;
            }
            return;
          }
          if (typeof res.data.remainingSeconds === 'number') {
            setRemainingSeconds(res.data.remainingSeconds);
          }
          if (res.data.paused && !pausedRef.current) {
            pausedRef.current = true;
            setPaused(true);
            setPauseReason(res.data.pauseReason || null);
            setSubmitConfirmOpen(false);
          } else if (!res.data.paused && pausedRef.current) {
            pausedRef.current = false;
            setPaused(false);
            setPauseReason(null);
            showToast('Exam resumed. Your remaining time was restored.');
          }
          if (res.data.timeExpired && !submittedRef.current) {
            handleSubmitRef.current(true);
          }
        })
        .catch((err: any) => {
          // A response (even an error) means the server is reachable;
          // only a network failure means offline.
          setIsOnline(!!err?.response);
        });
    }, paused ? 5000 : 20000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, result, resultHidden, paused]);

  const selectOption = (questionId: number, optionKey: string | null) => {
    if (pausedRef.current) return;
    setAnswers((prev) => ({ ...prev, [questionId]: { ...prev[questionId], selected: optionKey } }));
    queueSave(questionId, optionKey, answers[questionId]?.flagged || false);
  };

  // Descriptive answer: update locally at once, autosave debounced.
  const changeText = (questionId: number, text: string) => {
    if (pausedRef.current) return;
    setAnswers((prev) => ({ ...prev, [questionId]: { ...prev[questionId], selected: null, text } }));
    const flagged = answers[questionId]?.flagged || false;
    // Write pending immediately so crash/switch cannot lose text.
    const pending = readPending(); pending[questionId] = { selected:null, flagged, text, clientUpdatedAt: Date.now() }; writePending(pending);
    if (textSaveTimers.current[questionId]) window.clearTimeout(textSaveTimers.current[questionId]);
    textSaveTimers.current[questionId] = window.setTimeout(() => queueSave(questionId, null, flagged, text), 800);
  };

  const toggleFlag = (questionId: number) => {
    if (pausedRef.current) return;
    setAnswers((prev) => {
      const next = { ...prev, [questionId]: { ...prev[questionId], flagged: !prev[questionId]?.flagged } };
      queueSave(questionId, next[questionId].selected, next[questionId].flagged, next[questionId].text);
      return next;
    });
  };

  // Adaptive mode: lock the current answer, step difficulty, load next question.
  const finalizeAdaptive = async (skip = false) => {
    if (!session || adaptiveBusy) return;
    const q = session.questions[current];
    const selected = skip ? null : answers[q.id]?.selected || null;
    const clientUpdatedAt = Date.now();
    setAdaptiveBusy(true);
    try {
      const res = await api.post(`/exam-session/attempt/${session.attemptId}/answer`, {
        questionId: q.id,
        selectedOption: selected,
        isFlagged: false,
        isSkipped: selected === null,
        clientUpdatedAt,
        finalize: true,
      });
      const data = res.data;
      // stale=true here means the server did NOT lock this answer (a
      // newer write exists); advancing would lose the lock step. Keep
      // the pending entry and let the student lock again.
      if (data && data.saved === false) { const staleErr: any = new Error('This answer was not locked yet. Please press Lock Answer again.'); staleErr.stale = true; throw staleErr; }
      setIsOnline(true);
      // The answer is locked on the server: clear its pending entry so
      // the retry loop / submit flush never re-saves a locked question
      // (which would 400 and strand pendingCount). The locked value is
      // what the UI shows, even if the student tapped another option
      // while the lock was in flight.
      const pending = readPending();
      if (pending[q.id]) {
        delete pending[q.id];
        writePending(pending);
      }
      setAnswers((prev) => ({ ...prev, [q.id]: { selected, flagged: false, text: prev[q.id]?.text || '' } }));
      setSaveStatus('saved');
      window.setTimeout(() => setSaveStatus((prev) => (prev === 'saved' ? 'idle' : prev)), 1500);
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
        setAnswers((prev) => ({ ...prev, [data.nextQuestion.id]: { selected: null, flagged: false, text: '' } }));
        setCurrent(session.questions.length);
      }
    } catch (err: any) {
      if (err?.response?.status === 400 || err?.response?.status === 403) {
        // Terminal (already locked/submitted, device mismatch): stop
        // retrying this answer and keep the failure visible.
        setIsOnline(true);
        const pending = readPending();
        if (pending[q.id]) {
          delete pending[q.id];
          writePending(pending);
        }
        setSaveBlocked(err.response.data?.error || 'This answer could not be saved.');
        setSaveStatus('blocked');
      } else if (err?.response?.data?.code === 'EXAM_PAUSED') {
        pausedRef.current = true;
        setPaused(true);
        setPauseReason(err.response.data.pauseReason || null);
      } else {
        // Transient: make sure the selected answer is pending so the
        // retry loop / submit flush cannot lose it.
        setIsOnline(!!err?.response || !!err?.stale);
        const pending = readPending();
        if (!pending[q.id] || pending[q.id].clientUpdatedAt <= clientUpdatedAt) {
          pending[q.id] = { selected, flagged: false, clientUpdatedAt };
          writePending(pending);
        }
        setSaveStatus('failed');
      }
      showToast(apiErrorMessage(err) || 'Could not save this answer. Check the connection and try again.');
    } finally {
      setAdaptiveBusy(false);
    }
  };

  const handleSubmit = async (auto = false) => {
    if (!session || submittedRef.current || pausedRef.current) return;
    setSubmitting(true);
    try {
      // Flush every pending answer before submit; never discard unsaved work.
      Object.values(textSaveTimers.current).forEach((t)=>window.clearTimeout(t));
      for (const [qid,p] of Object.entries(readPending())) {
        await attemptSave(Number(qid), (p as any).selected, (p as any).flagged, (p as any).clientUpdatedAt || Date.now(), (p as any).text);
      }
      if (Object.keys(readPending()).length && !auto) { showToast('Some answers could not be saved yet. Check connection and submit again.','error'); setSubmitting(false); return; }
      submittedRef.current = true;
      // Pending answers ride with submit; server applies them before
      // finalize (auto-submit must never discard the queue).
      const pendingAnswers = Object.entries(readPending()).map(([qid,p]:any)=>({
        questionId:Number(qid), selectedOption:p.selected, isFlagged:p.flagged,
        textAnswer:p.text, clientUpdatedAt:p.clientUpdatedAt }));
      const res = await api.post(`/exam-session/attempt/${session.attemptId}/submit`, { auto, pendingAnswers });
      try { localStorage.removeItem(`cbt_pending_answers_${session.attemptId}`); } catch {}
      setPendingCount(0);
      if (res.data.resultAvailable === false) {
        setMarkingPending(!!res.data.markingPending);
        setResultHidden(true);
      } else {
        setResult(res.data);
      }
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      setSubmitFailed(false);
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
      submittedRef.current = false;
      setSubmitFailed(true);
      if (auto) setTimeout(()=>handleSubmitRef.current(true), 5000);
    } finally {
      setSubmitting(false);
      if (auto || submittedRef.current) setSubmitConfirmOpen(false);
    }
  };
  handleSubmitRef.current = handleSubmit;

  // ---------------- Render states ----------------
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4" role="status" aria-live="polite">
        <div className="text-center">
          <div aria-hidden="true" className="w-10 h-10 border-4 border-brand-600/25 border-t-brand-600 rounded-full animate-spin mx-auto mb-4" />
          <p className="text-gray-600 text-sm font-medium">Loading your exam…</p>
          {identityLine && <p className="text-gray-500 text-xs mt-1">{identityLine}</p>}
        </div>
      </div>
    );
  }

  if (waitingForRelease) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 bg-gray-50">
        <div className="card p-8 max-w-md w-full text-center animate-fade-in">
          <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center mx-auto mb-4">
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#8a6620" strokeWidth="2"><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></svg>
          </div>
          <h1 className="text-xl font-bold text-gray-900">Waiting for your teacher to start</h1>
          {identityLine && <p className="text-gray-700 text-sm font-medium mt-2">{identityLine}</p>}
          <p className="text-gray-600 text-sm mt-2">Please check the name and roll number above are yours, then wait on this screen. There is nothing you need to do yet.</p>
          <p className="text-gray-500 text-xs mt-4" role="status" aria-live="polite">This page will open your exam automatically when your teacher starts it.</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 bg-gray-50">
        <div className="card p-8 max-w-sm w-full text-center" role="alert">
          <h1 className="text-lg font-bold text-gray-900 mb-2">We could not open this exam</h1>
          <p className="text-red-700 text-sm font-medium mb-2">{error}</p>
          <p className="text-gray-600 text-sm mb-5">Your answers so far are safe. Try again, and if this keeps happening, raise your hand and tell your teacher.</p>
          <button className="btn-primary w-full min-h-[44px]" onClick={() => setLoadAttempt((n) => n + 1)}>Try again</button>
        </div>
      </div>
    );
  }

  if (resultHidden) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 bg-gray-50">
        <div className="card p-8 max-w-md w-full text-center animate-fade-in">
          <div className="w-16 h-16 rounded-full mx-auto flex items-center justify-center mb-4 bg-emerald-100">
            <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#26573f" strokeWidth="2.5"><path d="M20 6 9 17l-5-5" /></svg>
          </div>
          <h1 ref={successHeadingRef} tabIndex={-1} className="text-xl font-bold text-gray-900 outline-none">Exam submitted</h1>
          <p className="text-gray-600 text-sm mt-1">{session?.examTitle}</p>
          {identityLine && <p className="text-gray-500 text-xs mt-1">{identityLine}</p>}
          <p className="text-gray-600 text-sm mt-4">{markingPending ? 'Your answers have been recorded. Descriptive answers are waiting for teacher marking — your final result will be available after marking is complete.' : 'Your answers have been recorded. Your result will appear here after your teacher publishes it — you do not need to do anything else.'}</p>
          <button className="btn-primary w-full mt-6 min-h-[44px]" onClick={() => { try { localStorage.removeItem('cbt_assignment_token'); localStorage.removeItem('cbt_student_token'); localStorage.removeItem('cbt_student'); } catch {} (window as any).kiosk?.closeKiosk?.(); navigate('/student/dashboard'); }}>Done — close kiosk</button>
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
              <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#2e6b4f" strokeWidth="2.5"><path d="M20 6 9 17l-5-5" /></svg>
            ) : (
              <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#9b2c2c" strokeWidth="2.5"><path d="M18 6 6 18M6 6l12 12" /></svg>
            )}
          </div>
          <h1 ref={successHeadingRef} tabIndex={-1} className="text-xl font-bold text-gray-900 outline-none">Exam submitted</h1>
          <p className="text-gray-600 text-sm mt-1">{session?.examTitle}</p>
          {identityLine && <p className="text-gray-500 text-xs mt-1">{identityLine}</p>}
          {result.submittedAt && (
            <p className="text-gray-500 text-xs mt-1">
              Submitted at {new Date(result.submittedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
            </p>
          )}

          <div className="text-4xl font-extrabold text-gray-900 mt-5">{result.percentage}%</div>
          <div className={`badge mt-2 ${result.passed ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
            {result.passed ? 'PASS' : 'FAIL'}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6 text-sm">
            <div className="bg-gray-50 rounded-lg py-2.5">
              <div className="font-bold text-gray-800">{result.totalQuestions}</div>
              <div className="text-gray-600 text-xs">Total</div>
            </div>
            <div className="bg-emerald-50 rounded-lg py-2.5">
              <div className="font-bold text-emerald-700">{result.correctAnswers}</div>
              <div className="text-emerald-700 text-xs">Correct</div>
            </div>
            <div className="bg-red-50 rounded-lg py-2.5">
              <div className="font-bold text-red-700">{result.wrongAnswers}</div>
              <div className="text-red-600 text-xs">Wrong</div>
            </div>
            <div className="bg-gray-50 rounded-lg py-2.5">
              <div className="font-bold text-gray-800">{result.skipped}</div>
              <div className="text-gray-600 text-xs">Skipped</div>
            </div>
          </div>

          <button className="btn-primary w-full mt-6 min-h-[44px]" onClick={() => navigate('/student/dashboard')}>
            Back to my exams
          </button>
          {session?.attemptId && (
            <button className="btn-secondary w-full mt-2 min-h-[44px]" onClick={() => navigate(`/student/review/${session.attemptId}`)}>
              View Detailed Review
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!session || !Array.isArray(session.questions) || session.questions.length === 0 || !session.questions[current]) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 bg-gray-50">
        <div className="card p-8 max-w-sm w-full text-center" role="alert">
          <h1 className="text-lg font-bold text-gray-900 mb-2">We could not open this exam</h1>
          <p className="text-gray-600 text-sm mb-5">No exam questions were loaded. Your answers so far are safe. Try again, and if this keeps happening, raise your hand and tell your teacher.</p>
          <button className="btn-primary w-full min-h-[44px] mb-2" onClick={() => { setCurrent(0); setLoadAttempt((n) => n + 1); }}>Try again</button>
          <button className="btn-secondary w-full min-h-[44px]" onClick={() => navigate('/student/dashboard')}>Back to my exams</button>
        </div>
      </div>
    );
  }

  const questions = session.questions;
  const q = questions[current];
  const ans = answers[q.id] || { selected: null, flagged: false, text: '' };

  const answeredCount = Object.values(answers).filter((a) => a.selected || (a.text && a.text.trim())).length;
  const flaggedCount = Object.values(answers).filter((a) => a.flagged).length;

  const hours = Math.floor(remainingSeconds / 3600);
  const mins = String(Math.floor((remainingSeconds % 3600) / 60)).padStart(2, '0');
  const secs = String(remainingSeconds % 60).padStart(2, '0');
  const timerText = hours > 0 ? `${hours}:${mins}:${secs}` : `${mins}:${secs}`;
  const timerLabel = hours > 0
    ? `${hours} hour${hours !== 1 ? 's' : ''}, ${Number(mins)} minutes, ${Number(secs)} seconds remaining`
    : `${Number(mins)} minutes, ${Number(secs)} seconds remaining`;
  const lowTime = remainingSeconds < 120;
  const warningTime = !lowTime && remainingSeconds <= 600;
  const unansweredIdx = questions
    .map((qq, idx) => ((answers[qq.id]?.selected || (answers[qq.id]?.text && answers[qq.id].text!.trim())) ? -1 : idx))
    .filter((idx) => idx >= 0);
  const unansweredCount = unansweredIdx.length;

  // A question can be answered AND flagged AND current at once; keep all
  // three visible instead of letting one state hide the others.
  const paletteLabel = (idx: number) => {
    const a = answers[questions[idx].id];
    const parts = [(a?.selected || (a?.text && a.text.trim())) ? 'answered' : 'unanswered'];
    if (a?.flagged) parts.push('flagged for review');
    if (idx === current) parts.push('current question');
    return `Question ${idx + 1}, ${parts.join(', ')}`;
  };
  const paletteClass = (idx: number) => {
    const a = answers[questions[idx].id];
    const base = (a?.selected || (a?.text && a.text.trim()))
      ? 'bg-emerald-100 text-emerald-900'
      : a?.flagged
        ? 'bg-amber-100 text-amber-900'
        : 'bg-gray-100 text-gray-700';
    const flaggedRing = a?.flagged && (a?.selected || (a?.text && a.text.trim())) ? ' ring-2 ring-inset ring-amber-500' : '';
    const currentRing = idx === current ? ' ring-2 ring-brand-600 ring-offset-1 font-extrabold underline underline-offset-2' : '';
    return base + flaggedRing + currentRing;
  };
  const saveText = saveBlocked
    ? 'An answer could not be saved — tell your teacher'
    : saveStatus === 'saving'
      ? 'Saving…'
      : saveStatus === 'failed' || pendingCount > 0
        ? `${pendingCount || 1} answer${(pendingCount || 1) !== 1 ? 's' : ''} waiting to sync — kept safely on this PC`
        : 'All answers saved';

  return (
    <div ref={containerRef} className="min-h-screen bg-gray-50 select-none" onCopy={(e) => e.preventDefault()} onPaste={(e) => e.preventDefault()}>
      {/* Skip-to-content link for keyboard users */}
      <a href="#question-panel" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3 focus:py-2 focus:bg-white focus:rounded focus:shadow focus:text-brand-700 focus:text-sm focus:font-medium">
        Skip to question
      </a>

      {/* Top bar */}
      <div className="bg-white border-b border-gray-200 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 sticky top-0 z-20" role="banner">
        <div className="min-w-0 flex-1">
          <h1 className="font-semibold text-gray-900 truncate text-base">{session.examTitle}</h1>
          {identityLine && <div className="text-xs text-gray-600 truncate">{identityLine}</div>}
          <div className="text-xs text-gray-600">
            Question {session.adaptive ? (session.answeredCount || 0) + 1 : current + 1} of {session.adaptive ? session.totalQuestions : questions.length}
            {session.adaptive && (
              <span className="ml-2 px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 font-semibold capitalize">
                {q.difficulty || session.currentDifficulty} level
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1.5 rounded-full ${isOnline ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}
            role="status"
          >
            <span aria-hidden="true" className={`w-2 h-2 rounded-full ${isOnline ? 'bg-emerald-600' : 'bg-red-600'}`} />
            {isOnline ? 'Connected' : 'Offline'}
          </span>
          <span className="text-xs text-gray-600" role="status" aria-live="polite">
            {saveText}
          </span>
          <div
            className={`font-mono font-bold text-lg px-4 py-1.5 rounded-lg tabular-nums ${lowTime ? 'bg-red-100 text-red-800' : warningTime ? 'bg-amber-100 text-amber-900' : 'bg-brand-50 text-brand-800'}`}
            role="timer"
            aria-label={`Time remaining: ${timerLabel}`}
          >
            <span aria-hidden="true">{timerText}</span>
          </div>
        </div>
      </div>
      {/* One polite announcement at 10 / 5 / 1 minutes, not every second. */}
      <p className="sr-only" role="status" aria-live="polite">{timeAnnouncement}</p>
      {!isOnline && (
        <div className="bg-amber-50 text-amber-900 text-sm px-4 sm:px-6 py-2.5 border-b border-amber-200" role="alert">
          Connection lost — please keep answering. Your answers are kept safely on this PC and will sync automatically when the connection returns. Tell your teacher if this message stays for more than a few minutes.
        </div>
      )}
      {saveBlocked && (
        <div className="bg-red-50 text-red-900 text-sm px-4 sm:px-6 py-2.5 border-b border-red-200" role="alert">
          An answer could not be saved: {saveBlocked} It will not keep retrying — please raise your hand and tell your teacher. Your other answers keep saving.
        </div>
      )}

      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 grid lg:grid-cols-[1fr_260px] gap-6">
        {/* Question panel */}
        <main id="question-panel" tabIndex={-1} className="card p-4 sm:p-6 outline-none">
          <div className="flex items-start justify-between gap-4 mb-5">
            <h2 className="text-gray-900 font-medium leading-relaxed text-base" id={`q-text-${q.id}`}>
              <span className="text-gray-600 font-semibold mr-2">Q{current + 1}.</span>{q.question_text}
            </h2>
            <button
              onClick={() => toggleFlag(q.id)}
              aria-pressed={ans.flagged}
              aria-label={ans.flagged ? 'Remove flag from this question' : 'Flag this question for review'}
              className={`shrink-0 btn min-h-[44px] ${ans.flagged ? 'bg-amber-100 text-amber-900' : 'bg-gray-100 text-gray-700'} !px-3 text-xs`}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill={ans.flagged ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><path d="M4 22V15" /></svg>
              {ans.flagged ? 'Flagged' : 'Flag'}
            </button>
          </div>

          {q.question_type === 'descriptive' ? (
            <div>
              <label className="sr-only" htmlFor={`text-answer-${q.id}`}>Write your answer</label>
              <textarea
                id={`text-answer-${q.id}`}
                className="input w-full"
                rows={10}
                value={ans.text || ''}
                disabled={paused}
                maxLength={20000}
                placeholder="Write your answer here. It saves automatically."
                onChange={(e) => changeText(q.id, e.target.value)}
              />
              <div className="flex justify-between text-xs text-gray-600 mt-1.5">
                <span>Descriptive question — marked by your teacher after the exam.</span>
                <span>{(ans.text || '').trim() ? `${(ans.text || '').trim().split(/\s+/).length} words` : '0 words'} · {(ans.text || '').length}/20000</span>
              </div>
            </div>
          ) : (
          <fieldset aria-labelledby={`q-text-${q.id}`}>
            <legend className="sr-only">Choose an answer</legend>
            <div className="space-y-2.5">
              {q.options.map((opt, optIdx) => (
                <label
                  key={opt.key}
                  className={`w-full px-4 py-3 min-h-[52px] rounded-lg border transition-colors flex items-center gap-3 cursor-pointer focus-within:ring-2 focus-within:ring-brand-500 focus-within:ring-offset-2 ${
                    ans.selected === opt.key ? 'border-brand-600 bg-brand-50' : 'border-gray-300 hover:border-gray-400 hover:bg-gray-50'
                  }`}
                >
                  <input
                    type="radio"
                    name={`question-${q.id}`}
                    value={opt.key}
                    checked={ans.selected === opt.key}
                    onChange={() => selectOption(q.id, opt.key)}
                    className="sr-only"
                  />
                  <span className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-semibold shrink-0 ${ans.selected === opt.key ? 'bg-brand-600 text-white' : 'bg-gray-100 text-gray-700'}`} aria-hidden="true">
                    {String.fromCharCode(65 + optIdx)}
                  </span>
                  <span className="text-sm text-gray-900">{opt.text}</span>
                  {ans.selected === opt.key && <span className="ml-auto text-xs font-semibold text-brand-800">Selected</span>}
                </label>
              ))}
            </div>
          </fieldset>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 mt-6 pt-5 border-t border-gray-200">
            <button className="btn-secondary min-h-[44px]" disabled={current === 0 || !!session.adaptive} onClick={() => setCurrent((c) => c - 1)}>
              Previous
            </button>
            <div className="flex flex-wrap gap-2">
              {!session.adaptive && ans.selected && (
                <button className="btn-ghost min-h-[44px]" onClick={() => selectOption(q.id, null)}>
                  Clear answer
                </button>
              )}
              <button
                className="btn-ghost min-h-[44px]"
                disabled={adaptiveBusy || (!session.adaptive && current >= questions.length - 1)}
                onClick={() => {
                  if (session.adaptive) { finalizeAdaptive(true); return; }
                  // Skip only moves on; it never erases a chosen answer.
                  if (current < questions.length - 1) setCurrent((c) => c + 1);
                }}
              >
                Skip for now
              </button>
              {session.adaptive ? (
                <button className="btn-primary min-h-[44px]" disabled={adaptiveBusy || !ans.selected} onClick={() => finalizeAdaptive(false)}>
                  {adaptiveBusy ? 'Saving…' : 'Lock Answer & Next'}
                </button>
              ) : current < questions.length - 1 ? (
                <button className="btn-primary min-h-[44px]" onClick={() => setCurrent((c) => c + 1)}>Next question</button>
              ) : (
                <button className="btn-primary min-h-[44px]" onClick={() => setSubmitConfirmOpen(true)}>Review &amp; finish</button>
              )}
            </div>
          </div>
        </main>

        {/* Palette */}
        <aside className="card p-5 h-fit lg:sticky lg:top-24" aria-label="Question navigator">
          <h2 className="text-sm font-semibold text-gray-900 mb-2">Your progress</h2>
          <div
            className="h-2 rounded-full bg-gray-200 overflow-hidden mb-2"
            role="progressbar"
            aria-label="Questions answered"
            aria-valuemin={0}
            aria-valuemax={questions.length}
            aria-valuenow={answeredCount}
            aria-valuetext={`${answeredCount} of ${questions.length} answered`}
          >
            <div className="h-full bg-emerald-600 transition-all" style={{ width: `${questions.length ? (answeredCount / questions.length) * 100 : 0}%` }} />
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-700 mb-3">
            <span>{answeredCount} answered</span>
            <span>{unansweredCount} unanswered</span>
            <span>{flaggedCount} flagged</span>
          </div>
          {session.adaptive && (
            <div className="text-sm text-gray-600 mb-5">
              Level: <span className="font-semibold capitalize">{session.currentDifficulty}</span> · Answers lock when you move on.
            </div>
          )}
          <div className="grid grid-cols-5 sm:grid-cols-8 lg:grid-cols-5 gap-2 mb-5">
            {questions.map((qq, idx) => (
              <button
                key={qq.id}
                type="button"
                disabled={!!session.adaptive}
                title={session.adaptive ? 'Adaptive exam: answers lock as you move on' : paletteLabel(idx)}
                onClick={() => { if (!session.adaptive) setCurrent(idx); }}
                aria-label={paletteLabel(idx)}
                aria-current={idx === current ? 'true' : undefined}
                className={`relative min-w-[44px] min-h-[44px] w-full rounded-lg text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-70 ${paletteClass(idx)}`}
              >
                {idx + 1}
                {answers[qq.id]?.flagged && (
                  <span aria-hidden="true" className="absolute top-0.5 right-1 text-[10px] leading-none text-amber-700">⚑</span>
                )}
              </button>
            ))}
          </div>
          <p className="text-xs text-gray-600 mb-5">Green answered · ⚑ flagged · Outline current</p>
          <button className="btn-primary w-full min-h-[48px]" onClick={() => setSubmitConfirmOpen(true)}>
            Review &amp; finish exam
          </button>
        </aside>
      </div>

      {submitFailed && !result && (
        <div role="alert" className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 bg-red-700 text-white px-4 py-3 rounded-lg shadow flex items-center gap-3">
          <span className="text-sm font-medium">Submit did not reach the Teacher. Your answers are saved on this PC.</span>
          <button className="bg-white text-red-700 font-semibold px-3 py-1.5 rounded" disabled={submitting} onClick={()=>handleSubmit(false)}>{submitting?'Retrying…':'Retry submit'}</button>
        </div>
      )}
      <ConfirmDialog
        open={submitConfirmOpen}
        title="Submit your exam?"
        message={[
          `Answered: ${answeredCount} of ${questions.length}.`,
          unansweredCount > 0
            ? `Unanswered: ${unansweredCount} (question${unansweredCount !== 1 ? 's' : ''} ${unansweredIdx.slice(0, 12).map((i) => i + 1).join(', ')}${unansweredIdx.length > 12 ? ', …' : ''}). These will be marked as skipped.`
            : 'Every question has an answer.',
          flaggedCount > 0 ? `Flagged for review: ${flaggedCount}.` : '',
          !isOnline || pendingCount > 0
            ? 'Some answers are still syncing from this PC. If you can, wait for “All answers saved” before submitting.'
            : '',
          'Once you submit, you cannot change your answers.',
        ].filter(Boolean).join('\n')}
        confirmLabel={submitting ? 'Submitting…' : 'Submit exam'}
        cancelLabel="Keep answering"
        danger={unansweredCount > 0}
        busy={submitting}
        onConfirm={() => handleSubmit(false)}
        onCancel={() => setSubmitConfirmOpen(false)}
      />

      {paused && !result && !resultHidden && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-900/80 px-4" role="alertdialog" aria-label="Exam paused">
          <div className="card p-8 max-w-md w-full text-center">
            <div className="w-14 h-14 rounded-full bg-amber-100 flex items-center justify-center mx-auto mb-4">
              <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#8a6620" strokeWidth="2.5"><path d="M9 5v14M15 5v14" /></svg>
            </div>
            <h2 className="text-xl font-bold text-gray-900">Exam Paused</h2>
            <p className="text-sm text-gray-500 mt-2">
              Your teacher has paused this exam{pauseReason ? `: ${pauseReason}` : ''}.
              Your timer is frozen at <span className="font-mono font-semibold text-gray-800">{mins}:{secs}</span> and
              your answers are saved. Please wait quietly — the exam will continue from here.
            </p>
            <p className="text-xs text-gray-400 mt-4">This screen updates automatically when your teacher resumes the exam.</p>
          </div>
        </div>
      )}

      <Modal
        open={!!teacherWarning}
        onClose={() => setTeacherWarning(null)}
        title="Message from your teacher"
        size="sm"
        hideClose
        alert
      >
        <p className="text-sm text-gray-700 leading-relaxed">{teacherWarning}</p>
        <p className="text-sm text-gray-600 mt-2">Your answers and remaining time are unchanged.</p>
        <button data-autofocus className="btn-primary w-full mt-5 min-h-[48px]" onClick={() => setTeacherWarning(null)}>
          Return to exam
        </button>
      </Modal>

      <Modal
        open={tabWarning}
        onClose={() => setTabWarning(false)}
        title="Please stay on this screen"
        size="sm"
        hideClose
        alert
      >
        <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center mb-3">
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#6f511a" strokeWidth="2"><path d="M12 9v4M12 17h.01" /><path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L14.7 3.86a2 2 0 0 0-3.4 0Z" /></svg>
        </div>
        <p className="text-sm text-gray-700 leading-relaxed">
          It looks like you left the exam window. This has been noted for your teacher
          ({tabSwitchCount} time{tabSwitchCount !== 1 ? 's' : ''} so far) — your answers are still saved.
        </p>
        <p className="text-sm text-gray-600 mt-2">
          Please stay on this screen for the rest of the exam. If something opened by accident,
          or you need help, raise your hand and tell your teacher.
        </p>
        <button data-autofocus className="btn-primary w-full mt-5 min-h-[48px]" onClick={() => setTabWarning(false)}>
          Return to exam
        </button>
      </Modal>
    </div>
  );
}
