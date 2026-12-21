const express = require('express');
const db = require('../db/db');
const { requireAdmin } = require('../middleware/auth');

// Live monitoring for teachers: who is writing, progress, flags, event feed.
// Faculty (admin + teacher) access; the page polls this snapshot and also
// receives 'live:event' socket pushes for instant alerts.
const router = express.Router();
router.use(requireAdmin);

// Exams that are published/released or have attempts, newest first.
router.get('/exams', (req, res) => {
  const rows = db.prepare(
    `SELECT e.id, e.title, e.scheduled_date, e.scheduled_time, e.duration_minutes,
            e.is_published, e.is_released,
            (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id) AS attempt_count,
            (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id AND a.status = 'in_progress') AS in_progress_count
     FROM exams e
     WHERE e.is_published = 1 OR EXISTS (SELECT 1 FROM exam_attempts a WHERE a.exam_id = e.id)
     ORDER BY e.id DESC
     LIMIT 50`
  ).all();
  res.json({ exams: rows });
});

// Full live snapshot for one exam.
router.get('/exams/:examId', (req, res) => {
  const exam = db.prepare(
    `SELECT id, title, scheduled_date, scheduled_time, duration_minutes,
            is_published, is_released, num_questions, adaptive
     FROM exams WHERE id = ?`
  ).get(req.params.examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });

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

module.exports = router;
