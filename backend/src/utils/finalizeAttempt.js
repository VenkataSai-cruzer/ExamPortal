const db = require('../db/db');
const { pointsFor } = require('./adaptive');

function finalizeAttempt(attemptId, auto) {
  const attempt = db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(attemptId);
  if (!attempt) return null;
  if (attempt.status !== 'in_progress') return attempt;

  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(attempt.exam_id);
  const answers = db.prepare('SELECT * FROM attempt_answers WHERE attempt_id = ?').all(attempt.id);

  // Per-question marks from exam_questions (default 1 when unset/0 for backward compat).
  const marksByQuestion = {};
  const eqRows = db.prepare('SELECT question_id, marks FROM exam_questions WHERE exam_id = ?').all(attempt.exam_id);
  for (const r of eqRows) marksByQuestion[r.question_id] = r.marks && r.marks > 0 ? r.marks : 1;

  let correct = 0, wrong = 0, skipped = 0;
  let score = 0;
  let totalMarks = 0;
  for (const ans of answers) {
    // Adaptive exams weight by difficulty reached (easy 1, medium 2, hard 3)
    // instead of fixed per-question marks.
    let qMarks = marksByQuestion[ans.question_id] || 1;
    if (exam.adaptive) {
      const dq = db.prepare('SELECT difficulty FROM questions WHERE id = ?').get(ans.question_id);
      qMarks = pointsFor(dq ? dq.difficulty : 'medium');
    }
    totalMarks += qMarks;
    if (!ans.selected_option) {
      skipped++;
      continue;
    }
    const question = db.prepare('SELECT correct_option FROM questions WHERE id = ?').get(ans.question_id);
    if (question && question.correct_option === ans.selected_option) {
      correct++;
      score += qMarks;
    } else {
      wrong++;
      if (exam.negative_marking) {
        score -= qMarks;
      }
    }
  }

  const total = answers.length;
  const percentage = totalMarks > 0 ? Math.round((score / totalMarks) * 10000) / 100 : 0;
  const passed = percentage >= exam.pass_mark_percent ? 1 : 0;
  const newStatus = auto ? 'auto_submitted' : 'submitted';

  // Finalize inside an explicit transaction so the score/total/correct/wrong/
  // skipped/percentage/passed update and the status transition happen atomically.
  // The WHERE status = 'in_progress' guard prevents double-finalization if two
  // processes (timer + stop) race on the same attempt.
  const updated = db.transaction(() => {
    const row = db.prepare(
      `UPDATE exam_attempts SET status = ?, submitted_at = datetime('now'), score = ?, total_questions = ?,
       correct_count = ?, wrong_count = ?, skipped_count = ?, percentage = ?, passed = ?
       WHERE id = ? AND status = 'in_progress'`
    ).run(newStatus, score, total, correct, wrong, skipped, percentage, passed, attempt.id);
    return row.changes > 0 ? db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(attempt.id) : null;
  })();

  if (!updated) {
    // Already finalized by another process, or no longer in_progress.
    return db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(attempt.id);
  }
  return updated;
}

function finalizeExpiredAttempts() {
  const expired = db.prepare(`SELECT id FROM exam_attempts WHERE status = 'in_progress' AND datetime(expires_at) < datetime('now')`).all();
  for (const row of expired) {
    finalizeAttempt(row.id, true);
  }
  return expired.length;
}

module.exports = { finalizeAttempt, finalizeExpiredAttempts };
