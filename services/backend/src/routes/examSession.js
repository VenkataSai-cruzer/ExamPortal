const express = require('express');
const db = require('../db/db');
const { requireStudent } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { finalizeAttempt } = require('../utils/finalizeAttempt');
const { recordExamEvent } = require('../utils/examEvents');
const { nextDifficulty, higherDifficulty, pickNextQuestion } = require('../utils/adaptive');
const { ensureSnapshot, snapshotForAttempt, questionSource, marksSource } = require('../utils/examSnapshot');
const { isImportRunning } = require('../services/importActivity');
const { getPresence, confirmPresence } = require('../utils/presence');

const router = express.Router();
router.use(requireStudent);

function getDeviceBinding(req, examId) {
  const decoded = req.student;
  if (!decoded.deviceId || !decoded.deviceSessionId) return null;
  const session = db.prepare('SELECT * FROM device_sessions WHERE id = ?').get(decoded.deviceSessionId);
  if (!session || session.student_id !== decoded.id) return null;
  if (examId && session.exam_id !== Number(examId)) return null;
  if (!['pending', 'active'].includes(session.status)) return null;
  if (new Date(session.expires_at) < new Date()) return null;
  const device = db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(session.device_id);
  if (!device || !device.is_active || !device.approved) return null;
  if (device.device_id !== decoded.deviceId) return null;
  if (decoded.examId && Number(decoded.examId) !== session.exam_id) return null;
  return { session, device, deviceId: device.device_id, examId: session.exam_id, sessionId: session.id };
}

function rejectBinding(req, res, reason) {
  try { logActivity(req.student.admissionNumber || 'student', 'EXAM_AUTH_REJECTED', reason, req.ip); } catch (e) {}
  return res.status(403).json({ error: 'Device assignment required or invalid.' });
}

// End Exam stops every device session, so the binding is gone exactly
// when the PR #97 client needs heartbeat attemptStatus/examEnded (and
// its follow-up idempotent submit) to reach the submitted screen after
// a missed socket event. Those two calls stay allowed for the student's
// OWN finished attempt (or ended exam) when the token still carries
// that student's device session for this exam — the session row is
// stopped, not someone else's. A plain password login (no device
// claims) stays blocked, and writing paths keep the live binding.
// No answers can change either way; the submit result is still gated
// by results visibility.
function attemptClosed(req, attempt) {
  const decoded = req.student;
  if (!decoded.deviceId || !decoded.deviceSessionId) return false;
  const session = db.prepare('SELECT * FROM device_sessions WHERE id = ?').get(decoded.deviceSessionId);
  if (!session || session.student_id !== decoded.id) return false;
  if (session.exam_id !== attempt.exam_id || session.device_id !== decoded.deviceId) return false;
  if (attempt.device_id && attempt.device_id !== decoded.deviceId) return false;
  if (attempt.status !== 'in_progress') return true;
  const exam = db.prepare('SELECT flow_state FROM exams WHERE id = ?').get(attempt.exam_id);
  return !!exam && exam.flow_state === 'ended';
}

function resultsVisible(exam) {
  return exam.results_visibility === 'immediate' || !!exam.results_published;
}

const isPaused = (exam) => !!(exam && exam.paused_at);
// Frozen remaining time while paused: expiry minus the pause moment,
// so the student's clock genuinely stops instead of counting down.
function remainingSecondsFor(attempt, exam) {
  const end = isPaused(exam) ? new Date(exam.paused_at).getTime() : Date.now();
  return Math.max(0, Math.floor((new Date(attempt.expires_at).getTime() - end) / 1000));
}
function pausedResponse(res, exam) {
  return res.status(409).json({
    error: 'Your teacher has paused this exam. Your timer is frozen and your answers are saved. Please wait.',
    code: 'EXAM_PAUSED', paused: true, pauseReason: exam.pause_reason || null,
  });
}

function shuffleArray(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// List published exams available to this student, with attempt status
router.get('/available', (req, res) => {
  // Visibility is class-based: a published exam for the student's class must be
  // shown (with a waiting state until the teacher releases it) even before a
  // device seating assignment / assignment token exists. Entry still requires a
  // valid device binding (enforced by /:examId/start).
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(req.student.id);
  if (!student) return res.status(404).json({ error: 'Student not found.' });

  // Kiosk lobby (device-bound session): show ONLY the current exam
  // assigned to THIS PC. Class-wide listing showed old/other-PC exam
  // cards (e.g. TEST on PC-001 beside the real exam on PC-002).
  const binding = getDeviceBinding(req);
  const exams = db
    .prepare(
      `SELECT e.*, s.name as subject_name, c.name as class_name
       FROM exams e
       LEFT JOIN subjects s ON s.id = e.subject_id
       LEFT JOIN classes c ON c.id = e.class_id
       WHERE e.is_published = 1 AND (e.class_id IS NULL OR e.class_id = ?)
       ORDER BY e.scheduled_date ASC, e.scheduled_time ASC`
    )
    .all(student.class_id)
    .filter((e) => !binding || e.id === binding.examId);

  const withStatus = exams.map((e) => {
    const attempt = db.prepare('SELECT * FROM exam_attempts WHERE exam_id = ? AND student_id = ?').get(e.id, student.id);
    // Assigned system for the kiosk lobby identity screen (own seat only).
    const seat = binding
      ? db.prepare(`SELECT kd.system_number, kd.hostname, kd.lab_row, kd.lab_seat
          FROM seating_assignments sa JOIN seating_plans sp ON sp.id = sa.plan_id AND sp.status = 'locked'
          LEFT JOIN kiosk_devices kd ON kd.device_id = sa.device_id
          WHERE sp.exam_id = ? AND sa.student_id = ? AND sa.device_id = ?
          ORDER BY sp.id DESC LIMIT 1`).get(e.id, student.id, binding.deviceId)
      : db.prepare(`SELECT kd.system_number, kd.hostname, kd.lab_row, kd.lab_seat
          FROM seating_assignments sa JOIN seating_plans sp ON sp.id = sa.plan_id
          LEFT JOIN kiosk_devices kd ON kd.device_id = sa.device_id
          WHERE sp.exam_id = ? AND sa.student_id = ? ORDER BY sp.id DESC LIMIT 1`).get(e.id, student.id);
    let presence = getPresence(db, e.id, student.id);
    // Presence is automatic: the assigned PC showing this student's
    // lobby is the proof, no "I am present" tap. Only a valid device
    // binding for this exam counts, and a faculty absent mark is
    // never auto-overridden — the teacher undoes it in Live Monitor.
    // Also re-confirm when already confirmed: the lobby poll is the
    // proof for THIS launch (a second Start Kiosk must not inherit
    // the previous launch's confirmation). Absent marks stand.
    if ((!presence || presence.status === 'confirmed')
        && (!attempt || attempt.status === 'in_progress')) {
      const flow = e.flow_state || (e.is_released ? 'live' : 'seating_published');
      const binding = ['seating_published', 'kiosk_lobby', 'live'].includes(flow)
        ? getDeviceBinding(req, e.id) : null;
      if (binding) {
        const confirmed = confirmPresence(db, {
          examId: e.id, studentId: student.id, deviceId: binding.deviceId,
        });
        presence = confirmed.row;
        require('../utils/launchState').markLobbyReady(db, e.id, binding.deviceId);
        if (confirmed.changed) {
          logActivity(req.student.admissionNumber, 'IDENTITY_CONFIRMED',
            `exam=${e.id} system=${binding.device.system_number || binding.deviceId} (lobby connected)`, req.ip);
          recordExamEvent(req, {
            examId: e.id, attemptId: attempt?.id || null, studentId: student.id,
            type: 'identity_confirmed',
            detail: 'Present in lobby on assigned system',
          });
        }
      }
    }
    return {
      id: e.id,
      title: e.title,
      subject_name: e.subject_name,
      class_name: e.class_name,
      scheduled_date: e.scheduled_date,
      scheduled_time: e.scheduled_time,
      duration_minutes: e.duration_minutes,
      num_questions: e.num_questions,
      pass_mark_percent: e.pass_mark_percent,
      instructions: e.instructions,
      is_released: !!e.is_released,
      is_paused: isPaused(e),
      flow_state: e.flow_state || (e.is_released ? 'live' : 'seating_published'),
      system_number: seat?.system_number || null,
      lab_row: seat?.lab_row ?? null,
      lab_seat: seat?.lab_seat ?? null,
      // Lobby identity: 'confirmed' | 'absent' | 'not_confirmed'.
      // An existing attempt means the student is evidently present.
      identity_status: presence ? presence.status : (attempt ? 'confirmed' : 'not_confirmed'),
      identity_confirmed_at: presence?.confirmed_at || null,
      attempt_status: attempt ? attempt.status : 'not_started',
      attempt_id: attempt ? attempt.id : null,
      can_resume: attempt && attempt.status === 'in_progress',
      marking_status: attempt ? attempt.marking_status || 'not_required' : 'not_required',
      result: attempt && attempt.status !== 'in_progress' && resultsVisible(e)
        ? (attempt.marking_status === 'pending'
          ? { markingPending: true }
          : { score: attempt.score, percentage: attempt.percentage, passed: !!attempt.passed })
        : null,
    };
  });

  res.json({ exams: withStatus });
});

// Lobby presence is automatic (see /available): the assigned PC
// showing the student's lobby confirms presence, no tap needed. This
// endpoint is kept for older kiosk builds; it requires the same
// device binding as starting and is idempotent. It never overrides
// a faculty absent mark — the teacher undoes that in Live Monitor.
router.post('/:examId/confirm-presence', (req, res) => {
  const binding = getDeviceBinding(req, req.params.examId);
  if (!binding) return rejectBinding(req, res, 'confirm-presence without binding');
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.examId);
  if (!exam || !exam.is_published) return res.status(404).json({ error: 'Exam not found or not available.' });
  if (binding.examId !== Number(exam.id)) return rejectBinding(req, res, 'exam mismatch');
  const flow = exam.flow_state || (exam.is_released ? 'live' : 'seating_published');
  if (!['seating_published', 'kiosk_lobby', 'live'].includes(flow)) {
    return res.status(409).json({ error: 'This exam is not in the lobby right now. Please wait for your teacher.' });
  }
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(req.student.id);
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  if (exam.class_id && student.class_id !== exam.class_id) {
    return res.status(403).json({ error: 'This exam is not assigned to your class.' });
  }
  const attempt = db.prepare('SELECT * FROM exam_attempts WHERE exam_id = ? AND student_id = ?').get(exam.id, student.id);
  if (attempt && attempt.status !== 'in_progress') {
    return res.status(409).json({ error: 'You have already completed this exam.' });
  }
  const existing = getPresence(db, exam.id, student.id);
  if (existing && existing.status === 'absent') {
    return res.status(403).json({
      error: 'You are marked absent for this exam. Please tell your teacher.',
      code: 'MARKED_ABSENT',
    });
  }
  const { row, changed } = confirmPresence(db, {
    examId: exam.id, studentId: student.id, deviceId: binding.deviceId,
  });
  require('../utils/launchState').markLobbyReady(db, exam.id, binding.deviceId);
  if (changed) {
    logActivity(req.student.admissionNumber, 'IDENTITY_CONFIRMED',
      `exam=${exam.id} system=${binding.device.system_number || binding.deviceId} (lobby connected)`, req.ip);
    recordExamEvent(req, {
      examId: exam.id, attemptId: attempt?.id || null, studentId: student.id,
      type: 'identity_confirmed',
      detail: 'Present in lobby on assigned system',
    });
  }
  res.json({
    ok: true,
    identity_status: 'confirmed',
    confirmed_at: row?.confirmed_at || null,
    name: [student.surname, student.first_name].filter(Boolean).join(' '),
    admission_number: student.admission_number,
    system_number: binding.device.system_number || null,
    lab_row: binding.device.lab_row ?? null,
    lab_seat: binding.device.lab_seat ?? null,
    message: 'Please wait for your teacher to start the exam.',
  });
});

// Start (or resume) an exam attempt
router.post('/:examId/start', (req, res) => {
  // Student import writes are kept off the exam path, and a new attempt is not
  // started while an import is being confirmed. Requests that arrive during an
  // import are served as soon as the event loop yields (see importActivity.js).
  if (isImportRunning()) {
    return res.status(503).json({
      error: 'The server is finishing a staff import. Please start the exam again in a moment.',
      code: 'IMPORT_IN_PROGRESS',
      retryable: true,
    });
  }
  const binding = getDeviceBinding(req, req.params.examId);
  if (!binding) return rejectBinding(req, res, 'start without binding');
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.examId);
  if (!exam || !exam.is_published) return res.status(404).json({ error: 'Exam not found or not available.' });
  if (binding.examId !== Number(exam.id)) return rejectBinding(req, res, 'exam mismatch');
  const studentRow = db.prepare('SELECT class_id FROM students WHERE id = ?').get(req.student.id);
  if (exam.class_id && studentRow && studentRow.class_id !== exam.class_id) {
    return res.status(403).json({ error: 'This exam is not assigned to your class.' });
  }

  // Teacher must have released the exam before students can begin.
  // Backward compat: exams released before this workflow (is_released=1) are allowed.
  // In-progress attempts can always resume regardless of release state.
  const existingAttempt = db.prepare('SELECT * FROM exam_attempts WHERE exam_id = ? AND student_id = ?').get(exam.id, req.student.id);
  if (existingAttempt) {
    if (existingAttempt.device_id && existingAttempt.device_id !== binding.deviceId) {
      logActivity(req.student.admissionNumber, 'EXAM_AUTH_REJECTED', 'attempt device mismatch', req.ip);
      return res.status(403).json({ error: 'This exam attempt is bound to a different device.' });
    }
    if (!existingAttempt.device_id) {
      db.prepare('UPDATE exam_attempts SET device_id = ?, device_session_id = ? WHERE id = ?').run(binding.deviceId, binding.sessionId, existingAttempt.id);
    }
  }
  if (!existingAttempt && !exam.is_released) {
    return res.status(403).json({ error: 'This exam has not been started by your teacher yet. Please wait.' });
  }
  // Marked absent by faculty: the teacher undoes the absent mark in
  // Live Monitor (late arrival), then the lobby confirms presence.
  if (!existingAttempt) {
    const presence = getPresence(db, exam.id, req.student.id);
    if (presence && presence.status === 'absent') {
      return res.status(403).json({
        error: 'You are marked absent for this exam. Please tell your teacher.',
        code: 'MARKED_ABSENT',
      });
    }
  }
  // A new attempt must not start (and burn timer) during a pause.
  // Students already writing resume into the paused screen instead.
  if (!existingAttempt && isPaused(exam)) return pausedResponse(res, exam);

  let attempt = existingAttempt;

  if (attempt) {
    if (attempt.status !== 'in_progress') {
      return res.status(400).json({ error: 'You have already completed this exam.' });
    }
    if (!isPaused(exam) && new Date(attempt.expires_at) < new Date()) {
      // Time already up - auto submit now
      return res.status(410).json({ error: 'Your time for this exam has expired.', shouldSubmit: true, attemptId: attempt.id });
    }
    // Resume existing attempt (paused screen if the exam is paused)
    return res.json(buildAttemptPayload(attempt, exam));
  }

  // New attempt: draw from the release snapshot (immutable question set)
  // so later bank edits cannot change what this student is scored against.
  // Legacy fallback keeps the live pool for exams released before snapshots.
  const snap = ensureSnapshot(exam.id);
  const snapshotQuestions = snap ? snap.payload.questions : [];
  const livePool = snapshotQuestions.length
    ? []
    : db.prepare('SELECT question_id FROM exam_questions WHERE exam_id = ?').all(exam.id).map((r) => r.question_id);
  const poolCount = snapshotQuestions.length || livePool.length;
  if (poolCount < exam.num_questions) {
    return res.status(400).json({ error: 'This exam does not have enough questions configured. Please contact your administrator.' });
  }

  let orderedIds;
  if (exam.adaptive) {
    const poolWithDifficulty = snapshotQuestions.length
      ? snapshotQuestions.filter((q) => (q.question_type || 'mcq') === 'mcq').map((q) => ({ id: q.id, difficulty: q.difficulty }))
      : db.prepare(
          `SELECT q.id, q.difficulty FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
           WHERE eq.exam_id = ? AND COALESCE(q.question_type,'mcq') = 'mcq'`
        ).all(exam.id);
    const first = pickNextQuestion(poolWithDifficulty, [], 'easy');
    if (!first) return res.status(400).json({ error: 'This exam does not have enough questions configured. Please contact your administrator.' });
    orderedIds = [first.id];
  } else {
    const ids = snapshotQuestions.length ? snapshotQuestions.map((q) => q.id) : livePool;
    if (exam.question_delivery === 'random') {
      // Random per student: unique subset of the pool, drawn now and
      // frozen in question_order so resume/reassign keep the same set.
      orderedIds = shuffleArray([...new Set(ids)]).slice(0, exam.num_questions);
    } else {
      // Same for all: identical set for every student (deterministic
      // pool order); shuffle only changes display order, never the set.
      const sameSet = [...new Set(ids)].sort((a, b) => a - b).slice(0, exam.num_questions);
      orderedIds = exam.shuffle_questions ? shuffleArray(sameSet) : sameSet;
    }
  }

  const now = new Date();
  // Common timer: everyone ends together. Late joiner gets remaining
  // time to the common end, not a fresh full duration.
  const commonEnd = exam.common_ends_at ? new Date(exam.common_ends_at) : null;
  if (commonEnd && commonEnd <= now) {
    return res.status(410).json({ error: 'This exam has ended for everyone. Please tell your teacher.', shouldSubmit: false });
  }
  const expiresAt = commonEnd || new Date(now.getTime() + exam.duration_minutes * 60000);

  const insertAttempt = db.transaction(() => {
    const result = db
      .prepare(
        `INSERT INTO exam_attempts (exam_id, student_id, question_order, expires_at, status, device_id, device_session_id, snapshot_id)
         VALUES (?, ?, ?, ?, 'in_progress', ?, ?, ?)`
      )
      .run(exam.id, req.student.id, JSON.stringify(orderedIds), expiresAt.toISOString(), binding.deviceId, binding.sessionId, snap ? snap.id : null);

    const attemptId = result.lastInsertRowid;
    const insertAnswer = db.prepare('INSERT INTO attempt_answers (attempt_id, question_id) VALUES (?, ?)');
    for (const qid of orderedIds) insertAnswer.run(attemptId, qid);

    return attemptId;
  });

  let attemptId;
  try {
    attemptId = insertAttempt();
  } catch (err) {
    if (!/UNIQUE constraint failed/i.test(err.message || '')) {
      console.error(err);
      return res.status(500).json({ error: 'Failed to start exam attempt.' });
    }
    attempt = db.prepare('SELECT * FROM exam_attempts WHERE exam_id = ? AND student_id = ?').get(exam.id, req.student.id);
    if (!attempt) return res.status(500).json({ error: 'Failed to load exam attempt.' });
    if (attempt.status !== 'in_progress') return res.status(400).json({ error: 'You have already completed this exam.' });
    if (!isPaused(exam) && new Date(attempt.expires_at) < new Date()) {
      return res.status(410).json({ error: 'Your time for this exam has expired.', shouldSubmit: true, attemptId: attempt.id });
    }
    return res.json(buildAttemptPayload(attempt, exam));
  }
  attempt = db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(attemptId);

  logActivity(req.student.admissionNumber, 'EXAM_STARTED', `exam=${exam.id}`, req.ip);
  recordExamEvent(req, { examId: exam.id, attemptId, studentId: req.student.id, type: 'exam_started' });
  res.json(buildAttemptPayload(attempt, exam));
});

function buildAttemptPayload(attempt, exam) {
  const questionIds = JSON.parse(attempt.question_order);
  const optionOrderMap = attempt.option_order ? JSON.parse(attempt.option_order) : {};
  // Snapshot-first question source: attempts bound to a release snapshot
  // render exactly the frozen question text/options; legacy attempts fall
  // back to the live rows they were always scored against.
  const snap = snapshotForAttempt(attempt);
  const qAt = questionSource(snap ? snap.payload : null);

  const questions = questionIds.map((qid) => {
    const q = qAt(qid);
    if (!q) return null;
    let options = [
      { key: 'A', text: q.option_a },
      { key: 'B', text: q.option_b },
      { key: 'C', text: q.option_c },
      { key: 'D', text: q.option_d },
    ];

    if (exam.shuffle_options && (q.question_type || 'mcq') !== 'descriptive') {
      if (!optionOrderMap[qid]) {
        optionOrderMap[qid] = shuffleArray(['A', 'B', 'C', 'D']);
      }
      const order = optionOrderMap[qid];
      options = order.map((key) => options.find((o) => o.key === key));
    }

    const answer = db.prepare('SELECT * FROM attempt_answers WHERE attempt_id = ? AND question_id = ?').get(attempt.id, qid);

    const descriptive = (q.question_type || 'mcq') === 'descriptive';
    return {
      id: q.id,
      question_text: q.question_text,
      question_type: descriptive ? 'descriptive' : 'mcq',
      // Descriptive questions have no options; model_answer is a teacher
      // marking guide and is deliberately never included here.
      options: descriptive ? [] : options,
      selected_option: answer ? answer.selected_option : null,
      text_answer: answer ? answer.text_answer || '' : '',
      is_flagged: answer ? !!answer.is_flagged : false,
      difficulty: q.difficulty || 'medium',
      locked: answer ? !!answer.locked : false,
    };
  }).filter(Boolean);

  // Persist option order so it stays stable across refresh/resume
  if (exam.shuffle_options && !attempt.option_order) {
    db.prepare('UPDATE exam_attempts SET option_order = ? WHERE id = ?').run(JSON.stringify(optionOrderMap), attempt.id);
  }

  return {
    attemptId: attempt.id,
    examTitle: exam.title,
    durationMinutes: exam.duration_minutes,
    expiresAt: attempt.expires_at,
    paused: isPaused(exam),
    pauseReason: exam.pause_reason || null,
    remainingSeconds: remainingSecondsFor(attempt, exam),
    startedAt: attempt.started_at,
    instructions: exam.instructions,
    adaptive: !!exam.adaptive,
    currentDifficulty: attempt.current_difficulty || 'easy',
    difficultyReached: attempt.difficulty_reached || 'easy',
    totalQuestions: exam.adaptive ? exam.num_questions : questions.length,
    answeredCount: questions.filter((q) => q.locked).length,
    questions,
  };
}

// Autosave a single answer
router.post('/attempt/:attemptId/answer', (req, res) => {
  const { questionId, selectedOption, textAnswer, isFlagged, isSkipped, clientUpdatedAt, finalize } = req.body;
  const attempt = db.prepare('SELECT * FROM exam_attempts WHERE id = ? AND student_id = ?').get(req.params.attemptId, req.student.id);
  if (!attempt) return res.status(404).json({ error: 'Attempt not found.' });
  const binding = getDeviceBinding(req, attempt.exam_id);
  if (!binding) return rejectBinding(req, res, 'answer without binding');
  if (attempt.device_id && attempt.device_id !== binding.deviceId) {
    logActivity(req.student.admissionNumber, 'EXAM_AUTH_REJECTED', 'answer device mismatch', req.ip);
    return res.status(403).json({ error: 'Device mismatch.' });
  }
  if (!attempt.device_id) {
    db.prepare('UPDATE exam_attempts SET device_id = ?, device_session_id = ? WHERE id = ?').run(binding.deviceId, binding.sessionId, attempt.id);
  }
  if (attempt.status !== 'in_progress') return res.status(400).json({ error: 'This exam has already been submitted.' });
  const examRowForPause = db.prepare('SELECT paused_at, pause_reason FROM exams WHERE id = ?').get(attempt.exam_id);
  if (isPaused(examRowForPause)) return pausedResponse(res, examRowForPause);
  if (new Date(attempt.expires_at) < new Date()) return res.status(410).json({ error: 'Time expired.', shouldSubmit: true });

  const existingAnswer = db.prepare('SELECT * FROM attempt_answers WHERE attempt_id = ? AND question_id = ?').get(req.params.attemptId, questionId);
  if (!existingAnswer) return res.status(404).json({ error: 'Question not found in attempt.' });
  if (existingAnswer.locked) return res.status(400).json({ error: 'This answer is locked and cannot be changed.' });

  const normalizedOption = selectedOption === '' || selectedOption === undefined ? null : selectedOption;
  if (normalizedOption !== null && !['A', 'B', 'C', 'D'].includes(normalizedOption)) {
    return res.status(400).json({ error: 'Invalid selected option.' });
  }
  // Descriptive text answer: bounded length, stored verbatim (rendered
  // as text everywhere; never interpreted as HTML).
  let normalizedText = null;
  if (textAnswer !== undefined) {
    if (typeof textAnswer !== 'string') return res.status(400).json({ error: 'textAnswer must be text.' });
    if (textAnswer.length > 20000) return res.status(400).json({ error: 'Answer is too long (20,000 characters maximum).' });
    normalizedText = textAnswer;
  }
  const hasAnswer = normalizedOption !== null || !!(normalizedText && normalizedText.trim());
  // Clamp the client clock: a far-future timestamp must not poison the
  // stale-write guard and silently drop every later autosave.
  const nowMs = Date.now();
  const clientMs = Number(clientUpdatedAt);
  const effectiveClientMs = Number.isFinite(clientMs) && clientMs > 0
    ? Math.min(clientMs, nowMs + 5 * 60 * 1000)
    : nowMs;

  // Prevent older delayed requests from overwriting newer answers.
  if (existingAnswer.client_updated_at && effectiveClientMs < Number(existingAnswer.client_updated_at)) {
    return res.json({ saved: false, stale: true });
  }

  db.prepare(
    `UPDATE attempt_answers SET selected_option = ?, is_flagged = ?, is_skipped = ?,
     text_answer = CASE WHEN ? IS NOT NULL THEN ? ELSE text_answer END,
     answered_at = CASE WHEN ? THEN datetime('now') ELSE answered_at END,
     client_updated_at = ?
     WHERE attempt_id = ? AND question_id = ?`
  ).run(
    normalizedOption,
    isFlagged ? 1 : 0,
    isSkipped || !hasAnswer ? 1 : 0,
    normalizedText,
    normalizedText,
    hasAnswer ? 1 : 0,
    String(effectiveClientMs),
    req.params.attemptId,
    questionId
  );

  db.prepare(`UPDATE exam_attempts SET last_seen_at = datetime('now') WHERE id = ?`).run(req.params.attemptId);

  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(attempt.exam_id);
  if (exam && exam.adaptive && finalize) {
    // Snapshot-first: correctness and the next-question pool both come from
    // the release snapshot, never from a question bank row that may have
    // been edited after release.
    const snap = snapshotForAttempt(attempt);
    const qAt = questionSource(snap ? snap.payload : null);
    const question = qAt(questionId);
    const wasCorrect = !!normalizedOption && question && question.correct_option === normalizedOption;
    const current = attempt.current_difficulty || 'easy';
    const next = nextDifficulty(current, wasCorrect);
    const reached = higherDifficulty(attempt.difficulty_reached || 'easy', next);
    db.prepare('UPDATE attempt_answers SET locked = 1 WHERE attempt_id = ? AND question_id = ?')
      .run(req.params.attemptId, questionId);
    db.prepare('UPDATE exam_attempts SET current_difficulty = ?, difficulty_reached = ? WHERE id = ?')
      .run(next, reached, req.params.attemptId);

    const servedIds = JSON.parse(attempt.question_order);
    const answeredCount = db.prepare('SELECT COUNT(*) AS c FROM attempt_answers WHERE attempt_id = ? AND locked = 1').get(req.params.attemptId).c;
    if (answeredCount >= exam.num_questions) {
      return res.json({ saved: true, adaptive: true, complete: true, currentDifficulty: next, difficultyReached: reached, answeredCount, totalQuestions: exam.num_questions });
    }
    const poolWithDifficulty = snap
      ? snap.payload.questions.filter((q) => (q.question_type || 'mcq') === 'mcq').map((q) => ({ id: q.id, difficulty: q.difficulty }))
      : db.prepare(
          `SELECT q.id, q.difficulty FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
           WHERE eq.exam_id = ? AND COALESCE(q.question_type,'mcq') = 'mcq'`
        ).all(exam.id);
    const nextQuestionRow = pickNextQuestion(poolWithDifficulty, servedIds, next);
    if (!nextQuestionRow) {
      return res.json({ saved: true, adaptive: true, complete: true, currentDifficulty: next, difficultyReached: reached, answeredCount, totalQuestions: exam.num_questions });
    }
    servedIds.push(nextQuestionRow.id);
    db.prepare('UPDATE exam_attempts SET question_order = ? WHERE id = ?').run(JSON.stringify(servedIds), req.params.attemptId);
    db.prepare('INSERT OR IGNORE INTO attempt_answers (attempt_id, question_id) VALUES (?, ?)').run(req.params.attemptId, nextQuestionRow.id);
    const freshAttempt = db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(req.params.attemptId);
    const payload = buildAttemptPayload(freshAttempt, exam);
    const nextQuestion = payload.questions.find((q) => q.id === nextQuestionRow.id);
    return res.json({ saved: true, adaptive: true, complete: false, currentDifficulty: next, difficultyReached: reached, answeredCount, totalQuestions: exam.num_questions, nextQuestion });
  }

  res.json({ saved: true });
});

// Heartbeat / tab-switch tracking
router.post('/attempt/:attemptId/heartbeat', (req, res) => {
  const { tabSwitch } = req.body;
  const attempt = db.prepare('SELECT * FROM exam_attempts WHERE id = ? AND student_id = ?').get(req.params.attemptId, req.student.id);
  if (!attempt) return res.status(404).json({ error: 'Attempt not found.' });
  const binding = getDeviceBinding(req, attempt.exam_id);
  if (!binding && !attemptClosed(req, attempt)) return rejectBinding(req, res, 'heartbeat without binding');
  if (binding && attempt.device_id && attempt.device_id !== binding.deviceId) {
    return res.status(403).json({ error: 'Device mismatch.' });
  }

  if (tabSwitch && attempt.status === 'in_progress') {
    db.prepare('UPDATE exam_attempts SET tab_switch_count = tab_switch_count + 1 WHERE id = ?').run(req.params.attemptId);
    recordExamEvent(req, {
      examId: attempt.exam_id, attemptId: attempt.id, studentId: req.student.id,
      type: 'tab_switch', detail: 'Student left the exam window',
    });
  }
  db.prepare(`UPDATE exam_attempts SET last_seen_at = datetime('now') WHERE id = ?`).run(req.params.attemptId);

  const updated = db.prepare('SELECT tab_switch_count, expires_at, status FROM exam_attempts WHERE id = ?').get(req.params.attemptId);
  const exam = db.prepare('SELECT paused_at, pause_reason, flow_state FROM exams WHERE id = ?').get(attempt.exam_id);
  const paused = isPaused(exam);
  const remainingSeconds = remainingSecondsFor(updated, exam);
  res.json({
    tabSwitchCount: updated.tab_switch_count, expiresAt: updated.expires_at,
    timeExpired: !paused && new Date(updated.expires_at) < new Date(),
    remainingSeconds, paused, pauseReason: exam ? exam.pause_reason || null : null,
    // PR #97 client: a finished attempt / ended exam missed over the
    // socket must still route the student to the submitted screen on
    // the next heartbeat instead of leaving them writing a dead exam.
    attemptStatus: updated.status,
    examEnded: !!exam && exam.flow_state === 'ended',
    flowState: exam ? exam.flow_state || null : null,
    serverTime: Date.now(),
  });
});

// Apply pending (not-yet-autosaved) answers: newer clientUpdatedAt
// only, answered before expiry, received within 60s grace, locked
// answers untouched. Shared by submit and End Exam flush.
function applyPendingAnswers(attempt, pendingAnswers) {
  if (attempt.status !== 'in_progress' || !Array.isArray(pendingAnswers)) return 0;
  const expiresMs = new Date(attempt.expires_at).getTime();
  let applied = 0;
  db.transaction(() => {
    for (const pa of pendingAnswers.slice(0, 500)) {
      const qid = Number(pa.questionId); if (!qid) continue;
      const clientMs = Number(pa.clientUpdatedAt) || Date.now();
      if (clientMs > expiresMs + 5000) continue;
      if (Date.now() > expiresMs + 60000 && clientMs > expiresMs) continue;
      const existing = db.prepare('SELECT * FROM attempt_answers WHERE attempt_id=? AND question_id=?').get(attempt.id, qid);
      if (!existing || existing.locked) continue;
      if (existing.client_updated_at && clientMs < Number(existing.client_updated_at)) continue;
      const opt = ['A','B','C','D'].includes(pa.selectedOption) ? pa.selectedOption : null;
      const text = typeof pa.textAnswer === 'string' ? pa.textAnswer.slice(0,20000) : null;
      db.prepare(`UPDATE attempt_answers SET selected_option=?, is_flagged=?,
        text_answer=CASE WHEN ? IS NOT NULL THEN ? ELSE text_answer END,
        answered_at=datetime('now'), client_updated_at=? WHERE attempt_id=? AND question_id=?`)
        .run(opt, pa.isFlagged?1:0, text, text, String(Math.min(clientMs, Date.now()+300000)), attempt.id, qid);
      applied++;
    }
  })();
  return applied;
}

// End Exam phase 1 flush: teacher asked every PC to send pending
// answers before finalize. Does NOT finalize; client acks over socket
// after this succeeds. Allowed while paused (answers were made before
// the pause; ending a paused exam must not lose them).
router.post('/attempt/:attemptId/flush-answers', (req, res) => {
  const attempt = db.prepare('SELECT * FROM exam_attempts WHERE id = ? AND student_id = ?').get(req.params.attemptId, req.student.id);
  if (!attempt) return res.status(404).json({ error: 'Attempt not found.' });
  const binding = getDeviceBinding(req, attempt.exam_id);
  if (!binding && !attemptClosed(req, attempt)) return rejectBinding(req, res, 'flush without binding');
  if (binding && attempt.device_id && attempt.device_id !== binding.deviceId) {
    return res.status(403).json({ error: 'Device mismatch.' });
  }
  const applied = applyPendingAnswers(attempt, req.body?.pendingAnswers);
  res.json({ flushed: true, applied, attemptId: attempt.id, examId: attempt.exam_id });
});

// Submit / finish exam (manual or auto on timeout)
router.post('/attempt/:attemptId/submit', (req, res) => {
  const { auto } = req.body;
  const attempt = db.prepare('SELECT * FROM exam_attempts WHERE id = ? AND student_id = ?').get(req.params.attemptId, req.student.id);
  if (!attempt) return res.status(404).json({ error: 'Attempt not found.' });
  const binding = getDeviceBinding(req, attempt.exam_id);
  if (!binding && !attemptClosed(req, attempt)) return rejectBinding(req, res, 'submit without binding');
  if (binding && attempt.device_id && attempt.device_id !== binding.deviceId) {
    return res.status(403).json({ error: 'Device mismatch.' });
  }

  const examForPause = db.prepare('SELECT paused_at, pause_reason FROM exams WHERE id = ?').get(attempt.exam_id);
  if (attempt.status === 'in_progress' && isPaused(examForPause)) return pausedResponse(res, examForPause);
  // Flush-before-finalize: pending answers ride with submit and are
  // applied BEFORE scoring (see applyPendingAnswers).
  applyPendingAnswers(attempt, req.body?.pendingAnswers);
  const wasInProgress = attempt.status === 'in_progress';
  const updatedAttempt = finalizeAttempt(attempt.id, !!auto);

  if (wasInProgress) {
    logActivity(req.student.admissionNumber, auto ? 'EXAM_AUTO_SUBMITTED' : 'EXAM_SUBMITTED', `exam=${attempt.exam_id} score=${updatedAttempt.correct_count}/${updatedAttempt.total_questions}`, req.ip);
    recordExamEvent(req, {
      examId: attempt.exam_id, attemptId: attempt.id, studentId: req.student.id,
      type: auto ? 'exam_auto_submitted' : 'exam_submitted',
    });
  }

  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(updatedAttempt.exam_id);
  const visible = resultsVisible(exam);

  if (!visible || updatedAttempt.marking_status === 'pending') {
    return res.json({
      submitted: true,
      resultAvailable: false,
      markingPending: updatedAttempt.marking_status === 'pending',
      message: updatedAttempt.marking_status === 'pending'
        ? 'Your exam has been submitted. Descriptive answers are waiting for teacher marking; your final result will be available after marking.'
        : 'Your exam has been submitted. Results will be available after publication.',
      submittedAt: updatedAttempt.submitted_at,
    });
  }

  res.json({ ...buildResultPayload(updatedAttempt), resultAvailable: true });
});

function buildResultPayload(attempt) {
  return {
    score: attempt.correct_count,
    totalQuestions: attempt.total_questions,
    correctAnswers: attempt.correct_count,
    wrongAnswers: attempt.wrong_count,
    skipped: attempt.skipped_count,
    percentage: attempt.percentage,
    passed: !!attempt.passed,
    submittedAt: attempt.submitted_at,
  };
}

// Student read-only detailed result review (after submission and publication)
router.get('/attempt/:attemptId/review', (req, res) => {
  const attempt = db.prepare(
    `SELECT a.*, e.title as exam_title, e.negative_marking, e.results_visibility, e.results_published, e.pass_mark_percent, e.flow_state, e.is_released
     FROM exam_attempts a JOIN exams e ON e.id = a.exam_id
     WHERE a.id = ? AND a.student_id = ?`
  ).get(req.params.attemptId, req.student.id);
  if (!attempt) return res.status(404).json({ error: 'Attempt not found.' });
  if (attempt.status === 'in_progress') return res.status(400).json({ error: 'Exam not yet submitted.' });

  const resultsVisible = attempt.results_visibility === 'immediate' || !!attempt.results_published;
  if (!resultsVisible) return res.status(403).json({ error: 'Results have not been published yet.' });

  const questionIds = JSON.parse(attempt.question_order || '[]');
  const snap = snapshotForAttempt(attempt);
  const qAt = questionSource(snap ? snap.payload : null);
  const marksByQ = marksSource(snap ? snap.payload : null, attempt.exam_id);
  const answers = db.prepare('SELECT * FROM attempt_answers WHERE attempt_id = ?').all(attempt.id);
  const ansMap = {};
  for (const a of answers) ansMap[a.question_id] = a;

  const questions = questionIds.map((qid) => {
    const q = qAt(qid);
    if (!q) return null;
    const ans = ansMap[qid];
    const maxMarks = marksByQ[qid] || 1;
    const descriptive = (q.question_type || 'mcq') === 'descriptive';
    let awarded = 0;
    let status = 'unanswered';
    if (descriptive) {
      if (ans && ans.manual_marks !== null && ans.manual_marks !== undefined) {
        awarded = ans.manual_marks; status = 'marked';
      } else if (ans && ans.text_answer && ans.text_answer.trim()) status = 'marking_pending';
    } else if (ans && ans.selected_option) {
      if (q.correct_option === ans.selected_option) { awarded = maxMarks; status = 'correct'; }
      else { status = 'incorrect'; if (attempt.negative_marking) awarded = -maxMarks; }
    }
    // While the exam is still live for other students, an early
    // finisher must not learn the answer key: correct_option directly,
    // or status/awarded marks combined with their own selected option,
    // would reveal it for sharing in the lab. Full review unlocks when
    // the teacher ends the exam (manual result publishing already
    // requires the ended state; this closes the 'immediate' path).
    const examStillLive = attempt.flow_state === 'live' || (!attempt.flow_state && !!attempt.is_released);
    if (examStillLive) {
      return {
        question_id: q.id,
        question_text: q.question_text,
        question_type: descriptive ? 'descriptive' : 'mcq',
        options: descriptive ? {} : { A: q.option_a, B: q.option_b, C: q.option_c, D: q.option_d },
        student_answer: ans ? ans.selected_option : null,
        text_answer: ans ? ans.text_answer || '' : '',
        manual_feedback: null,
        awarded_marks: null,
        max_marks: maxMarks,
        status: ans && (ans.selected_option || (ans.text_answer && ans.text_answer.trim())) ? 'submitted' : 'unanswered',
      };
    }
    const item = {
      question_id: q.id,
      question_text: q.question_text,
      question_type: descriptive ? 'descriptive' : 'mcq',
      options: descriptive ? {} : { A: q.option_a, B: q.option_b, C: q.option_c, D: q.option_d },
      student_answer: ans ? ans.selected_option : null,
      text_answer: ans ? ans.text_answer || '' : '',
      manual_feedback: ans ? ans.manual_feedback || null : null,
      awarded_marks: awarded,
      max_marks: maxMarks,
      status,
    };
    // correct answers permitted because results are visible and the
    // exam has ended (MCQ only; the descriptive model answer stays a
    // teacher marking guide)
    if (!descriptive) item.correct_option = q.correct_option;
    return item;
  }).filter(Boolean);

  res.json({
    attempt: {
      id: attempt.id,
      exam_title: attempt.exam_title,
      status: attempt.status,
      started_at: attempt.started_at,
      submitted_at: attempt.submitted_at,
      score: attempt.score,
      total_questions: attempt.total_questions,
      correct_count: attempt.correct_count,
      wrong_count: attempt.wrong_count,
      skipped_count: attempt.skipped_count,
      percentage: attempt.percentage,
      passed: !!attempt.passed,
      negative_marking: !!attempt.negative_marking,
      marking_status: attempt.marking_status || 'not_required',
      total_marks: attempt.total_marks,
    },
    questions,
  });
});

module.exports = router;
