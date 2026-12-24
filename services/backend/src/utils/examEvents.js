const db = require('../db/db');

// Append-only live event feed for teacher monitoring / projector mode.
// Events are evidence for human review, never automatic punishment.
function recordExamEvent(req, { examId, attemptId = null, studentId = null, type, detail = '' }) {
  try {
    const result = db.prepare(
      `INSERT INTO exam_events (exam_id, attempt_id, student_id, type, detail)
       VALUES (?, ?, ?, ?, ?)`
    ).run(examId, attemptId, studentId, type, String(detail || '').slice(0, 500));
    const event = db.prepare('SELECT * FROM exam_events WHERE id = ?').get(result.lastInsertRowid);
    const io = req && req.app && req.app.get('io');
    if (io) io.to('admins').emit('live:event', event);
    return event;
  } catch (e) {
    // Monitoring must never break the exam itself.
    return null;
  }
}

module.exports = { recordExamEvent };
