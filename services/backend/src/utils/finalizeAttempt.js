const db = require('../db/db');
const { pointsFor } = require('./adaptive');
const { snapshotForAttempt, questionSource, marksSource } = require('./examSnapshot');
const { scoreAttempt } = require('./scoreAttempt');

function finalizeAttempt(attemptId, auto) {
  const attempt = db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(attemptId);
  if (!attempt) return null;
  if (attempt.status !== 'in_progress') return attempt;

  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(attempt.exam_id);
  const answers = db.prepare('SELECT * FROM attempt_answers WHERE attempt_id = ?').all(attempt.id);

  // Snapshot-first scoring: an attempt bound to a release snapshot is
  // scored against the frozen key/marks/config; legacy attempts keep
  // reading the live tables exactly as before.
  const snap = snapshotForAttempt(attempt);
  const payload = snap ? snap.payload : null;
  const metrics = scoreAttempt({
    answers,
    questionAt: questionSource(payload),
    marksByQuestion: marksSource(payload, attempt.exam_id),
    examCfg: payload
      ? payload.exam
      : {
          adaptive: !!exam.adaptive,
          negative_marking: !!exam.negative_marking,
          pass_mark_percent: exam.pass_mark_percent,
        },
  });
  const { correct, wrong, skipped, score, percentage, passed, totalMarks, markingStatus } = metrics;
  const total = metrics.total;
  const newStatus = auto ? 'auto_submitted' : 'submitted';

  // Finalize inside an explicit transaction so the score/total/correct/wrong/
  // skipped/percentage/passed update and the status transition happen atomically.
  // The WHERE status = 'in_progress' guard prevents double-finalization if two
  // processes (timer + stop) race on the same attempt.
  const updated = db.transaction(() => {
    const row = db.prepare(
      `UPDATE exam_attempts SET status = ?, submitted_at = datetime('now'), score = ?, total_questions = ?,
       correct_count = ?, wrong_count = ?, skipped_count = ?, percentage = ?, passed = ?,
       total_marks = ?, marking_status = ?
       WHERE id = ? AND status = 'in_progress'`
    ).run(newStatus, score, total, correct, wrong, skipped, percentage, passed, totalMarks, markingStatus, attempt.id);
    return row.changes > 0 ? db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(attempt.id) : null;
  })();

  if (!updated) {
    // Already finalized by another process, or no longer in_progress.
    return db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(attempt.id);
  }
  return updated;
}

function finalizeExpiredAttempts() {
  // A teacher-paused exam freezes every timer: never auto-submit its
  // attempts, however long the pause lasts. Resume extends expires_at
  // by the paused duration, so expiry math stays correct afterwards.
  const expired = db.prepare(`SELECT a.id FROM exam_attempts a JOIN exams e ON e.id = a.exam_id
    WHERE a.status = 'in_progress' AND e.paused_at IS NULL AND datetime(a.expires_at) < datetime('now')`).all();
  for (const row of expired) {
    finalizeAttempt(row.id, true);
  }
  return expired.length;
}

module.exports = { finalizeAttempt, finalizeExpiredAttempts };
