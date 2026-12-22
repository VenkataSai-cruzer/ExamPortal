const express = require('express');
const db = require('../db/db');
const { requireAdmin } = require('../middleware/auth');
const { assignedSubjectIds, requireExamAccess } = require('../utils/facultyScope');

// Live monitoring for teachers: who is writing, progress, flags, event feed.
// Faculty (admin + teacher) access; the page polls this snapshot and also
// receives 'live:event' socket pushes for instant alerts.
const router = express.Router();
router.use(requireAdmin);

// Exams that are published/released or have attempts, newest first.
router.get('/exams', (req, res) => {
  const rows = db.prepare(
    `SELECT e.id, e.title, e.subject_id, e.scheduled_date, e.scheduled_time, e.duration_minutes,
            e.is_published, e.is_released,
            (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id) AS attempt_count,
            (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id AND a.status = 'in_progress') AS in_progress_count
     FROM exams e
     WHERE e.is_published = 1 OR EXISTS (SELECT 1 FROM exam_attempts a WHERE a.exam_id = e.id)
     ORDER BY e.id DESC
     LIMIT 50`
  ).all();
  const scope = assignedSubjectIds(req.admin);
  res.json({ exams: scope === null ? rows : rows.filter((e) => scope.includes(e.subject_id)) });
});

// Full live snapshot for one exam.
router.get('/exams/:examId', (req, res) => {
  const exam = db.prepare(
    `SELECT id, title, subject_id, scheduled_date, scheduled_time, duration_minutes,
            is_published, is_released, num_questions, adaptive
     FROM exams WHERE id = ?`
  ).get(req.params.examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;

  const attempts = db.prepare(
    `SELECT a.id AS attempt_id, a.status, a.started_at, a.expires_at, a.submitted_at,
            a.tab_switch_count, a.device_id, a.last_seen_at, a.total_questions,
            a.current_difficulty, a.difficulty_reached,
            s.id AS student_id, s.admission_number, s.surname, s.first_name,
            (SELECT COUNT(*) FROM attempt_answers aa
              WHERE aa.attempt_id = a.id AND aa.selected_option IS NOT NULL) AS answered_count,
            (SELECT COUNT(*) FROM attempt_answers aa
              WHERE aa.attempt_id = a.id AND aa.is_flagged = 1) AS flagged_count
     FROM exam_attempts a
     JOIN students s ON s.id = a.student_id
     WHERE a.exam_id = ?
     ORDER BY s.surname, s.first_name`
  ).all(req.params.examId);

  const now = Date.now();
  const students = attempts.map((a) => ({
    ...a,
    name: [a.surname, a.first_name].filter(Boolean).join(' '),
    remaining_seconds: a.status === 'in_progress'
      ? Math.max(0, Math.floor((new Date(a.expires_at).getTime() - now) / 1000))
      : 0,
    // No heartbeat for 60s while in progress = probably disconnected.
    stale: a.status === 'in_progress' && a.last_seen_at
      ? now - new Date(a.last_seen_at.replace(' ', 'T') + 'Z').getTime() > 60000
      : false,
  }));

  const summary = {
    total: students.length,
    in_progress: students.filter((s) => s.status === 'in_progress').length,
    submitted: students.filter((s) => s.status === 'submitted' || s.status === 'auto_submitted').length,
    flagged: students.filter((s) => s.tab_switch_count > 0).length,
    stale: students.filter((s) => s.stale).length,
  };

  const events = db.prepare(
    `SELECT ev.id, ev.type, ev.detail, ev.created_at, ev.attempt_id,
            s.admission_number, s.surname, s.first_name
     FROM exam_events ev
     LEFT JOIN students s ON s.id = ev.student_id
     WHERE ev.exam_id = ?
     ORDER BY ev.id DESC
     LIMIT 100`
  ).all(req.params.examId);

  res.json({ exam, summary, students, events, server_time: now });
});

// ---------------- Teacher controls ----------------
// Warn / extend time / force-submit a single student. A reason is
// mandatory and everything is audit-logged: real platforms treat these
// as accountable invigilator actions, not silent clicks.
const { logActivity } = require('../utils/activityLog');
const { recordExamEvent } = require('../utils/examEvents');
const { finalizeAttempt } = require('../utils/finalizeAttempt');

function loadAttemptForControl(req, res) {
  const attempt = db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(req.params.attemptId);
  if (!attempt) { res.status(404).json({ error: 'Attempt not found.' }); return null; }
  const reason = String((req.body && req.body.reason) || '').trim();
  if (!reason) { res.status(400).json({ error: 'A reason is required for this action.' }); return null; }
  return { attempt, reason };
}

router.post('/attempts/:attemptId/warn', (req, res) => {
  const loaded = loadAttemptForControl(req, res);
  if (!loaded) return;
  const { attempt, reason } = loaded;
  const message = String(req.body.message || 'Please focus on your exam.').trim().slice(0, 300);
  recordExamEvent(req, {
    examId: attempt.exam_id, attemptId: attempt.id, studentId: attempt.student_id,
    type: 'teacher_warning', detail: `${message} (reason: ${reason})`,
  });
  logActivity(req.admin.username, 'TEACHER_WARNING', `attempt=${attempt.id} reason=${reason}`, req.ip);
  const io = req.app.get('io');
  if (io) io.to(`student:${attempt.student_id}`).emit('exam:warning', { message });
  res.json({ ok: true });
});

router.post('/attempts/:attemptId/extend', (req, res) => {
  const loaded = loadAttemptForControl(req, res);
  if (!loaded) return;
  const { attempt, reason } = loaded;
  if (attempt.status !== 'in_progress') return res.status(400).json({ error: 'Attempt is not in progress.' });
  const minutes = Number(req.body.minutes);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 120) {
    return res.status(400).json({ error: 'Minutes must be between 1 and 120.' });
  }
  const newExpiry = new Date(new Date(attempt.expires_at).getTime() + minutes * 60000).toISOString();
  db.prepare('UPDATE exam_attempts SET expires_at = ? WHERE id = ?').run(newExpiry, attempt.id);
  recordExamEvent(req, {
    examId: attempt.exam_id, attemptId: attempt.id, studentId: attempt.student_id,
    type: 'time_extended', detail: `+${minutes} min (reason: ${reason})`,
  });
  logActivity(req.admin.username, 'TEACHER_EXTEND_TIME', `attempt=${attempt.id} minutes=${minutes} reason=${reason}`, req.ip);
  const io = req.app.get('io');
  if (io) io.to(`student:${attempt.student_id}`).emit('exam:timeExtended', { minutes, expiresAt: newExpiry });
  res.json({ ok: true, expiresAt: newExpiry });
});

router.post('/attempts/:attemptId/force-submit', (req, res) => {
  const loaded = loadAttemptForControl(req, res);
  if (!loaded) return;
  const { attempt, reason } = loaded;
  if (attempt.status !== 'in_progress') return res.status(400).json({ error: 'Attempt is not in progress.' });
  const finalized = finalizeAttempt(attempt.id, true);
  recordExamEvent(req, {
    examId: attempt.exam_id, attemptId: attempt.id, studentId: attempt.student_id,
    type: 'teacher_force_submit', detail: `reason: ${reason}`,
  });
  logActivity(req.admin.username, 'TEACHER_FORCE_SUBMIT', `attempt=${attempt.id} reason=${reason}`, req.ip);
  const io = req.app.get('io');
  if (io) io.to(`student:${attempt.student_id}`).emit('exam:forceSubmitted', { reason });
  res.json({ ok: true, status: finalized ? finalized.status : 'auto_submitted' });
});

module.exports = router;
