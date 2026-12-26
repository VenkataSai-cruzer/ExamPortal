// Two-phase End Exam flush.
//
// Phase 1: server emits exam:flush-request to connected students and
// waits (bounded) for exam:flush-ack from each in-progress attempt.
// The client first POSTs its pending answers to the flush endpoint,
// then acks — so an ack means "my pending answers are on the server".
// Phase 2 (finalize) runs only after every connected attempt acked or
// the deadline passes. Offline PCs cannot ack; their already-autosaved
// answers finalize as before, and the result reports who did not ack
// instead of pretending everyone flushed.
const crypto = require('crypto');

const pending = new Map(); // flushId -> {examId, expected:Set, acked:Map, resolve, timer}

function ackFlush({ flushId, examId, attemptId, studentId }) {
  const entry = pending.get(String(flushId || ''));
  if (!entry || entry.examId !== Number(examId)) return false;
  if (!entry.expected.has(Number(attemptId))) return false;
  // An ack counts only from the student who owns that attempt.
  if (Number(entry.expected.get(Number(attemptId))) !== Number(studentId)) return false;
  entry.acked.set(Number(attemptId), { studentId, at: Date.now() });
  if (entry.acked.size >= entry.expected.size) finish(flushId);
  return true;
}

function finish(flushId) {
  const entry = pending.get(String(flushId));
  if (!entry) return;
  pending.delete(String(flushId));
  clearTimeout(entry.timer);
  entry.resolve({
    flushId: String(flushId),
    requested: entry.expected.size,
    acked: entry.acked.size,
    ackedAttemptIds: [...entry.acked.keys()],
    unackedAttemptIds: [...entry.expected.keys()].filter((id) => !entry.acked.has(id)),
    timedOut: entry.acked.size < entry.expected.size,
  });
}

/**
 * Ask connected in-progress attempts to flush pending answers.
 * attempts: [{id, student_id}]. Only attempts with a connected student
 * socket are expected to ack; if none are connected this resolves
 * immediately (no pointless wait for offline PCs).
 */
async function requestFlush(io, exam, attempts, timeoutMs) {
  const timeout = Number.isFinite(timeoutMs) && timeoutMs >= 0
    ? timeoutMs
    : Math.max(0, Number(process.env.CBT_END_FLUSH_TIMEOUT_MS) || 8000);
  if (!io || !attempts.length || timeout === 0) {
    return { flushId: null, requested: 0, acked: 0, ackedAttemptIds: [], unackedAttemptIds: attempts.map((a) => a.id), timedOut: false, skipped: true };
  }
  let connectedStudentIds = null;
  try {
    const sockets = await io.in('students').fetchSockets();
    connectedStudentIds = new Set(sockets.map((s) => s.data?.studentId ?? s.studentId).filter(Boolean).map(Number));
  } catch { connectedStudentIds = null; }
  const expected = connectedStudentIds
    ? attempts.filter((a) => connectedStudentIds.has(Number(a.student_id)))
    : attempts;
  if (!expected.length) {
    return { flushId: null, requested: 0, acked: 0, ackedAttemptIds: [], unackedAttemptIds: attempts.map((a) => a.id), timedOut: false, skipped: true };
  }
  const flushId = crypto.randomUUID();
  const result = new Promise((resolve) => {
    // Not unref'd: the deadline must fire even if nothing else keeps the
    // event loop alive, otherwise the flush promise never resolves.
    const timer = setTimeout(() => finish(flushId), timeout);
    pending.set(flushId, {
      examId: Number(exam.id),
      expected: new Map(expected.map((a) => [Number(a.id), Number(a.student_id)])),
      acked: new Map(), resolve, timer,
    });
  });
  io.to('students').emit('exam:flush-request', {
    examId: exam.id, title: exam.title, flushId, deadlineMs: timeout,
  });
  return result;
}

module.exports = { requestFlush, ackFlush, _pending: pending };
