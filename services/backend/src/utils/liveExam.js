'use strict';

// One definition of "an exam is live in the lab" for every gate that
// must not interrupt it (Teacher update restart, student update
// install): kiosks open in the lobby or the exam running, or any
// attempt still in progress (covers a live exam whose flow_state was
// not advanced, e.g. legacy/manual starts). Ended/draft exams and
// submitted attempts never block.
function liveExamState(db) {
  const exam = db.prepare(
    `SELECT id, flow_state FROM exams
     WHERE flow_state IN ('kiosk_lobby', 'live')
     ORDER BY updated_at DESC, id DESC LIMIT 1`
  ).get() || null;
  const inProgressAttempts = db.prepare(
    `SELECT COUNT(*) AS c FROM exam_attempts WHERE status = 'in_progress'`
  ).get().c;
  return {
    active: !!exam || inProgressAttempts > 0,
    examId: exam ? exam.id : null,
    flowState: exam ? exam.flow_state : null,
    inProgressAttempts,
  };
}

module.exports = { liveExamState };
