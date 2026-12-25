// Lobby presence / attendance for one exam. Presence is automatic:
// the assigned lab PC showing the student's lobby confirms it, with
// no tap from the student. Faculty mark absentees in Live Monitor;
// an absent mark is never auto-overridden. One row per (exam,
// student) in exam_presence; no row means "not in lobby yet".
// Absent students are excluded from expected-
// present counts (CCTV person-count, preflight readiness, live summary)
// so a known absentee never looks like a count mismatch.

function getPresence(db, examId, studentId) {
  try {
    return db.prepare('SELECT * FROM exam_presence WHERE exam_id = ? AND student_id = ?')
      .get(examId, studentId) || null;
  } catch (e) { return null; }
}

function presenceMap(db, examId) {
  const map = new Map();
  try {
    for (const row of db.prepare('SELECT * FROM exam_presence WHERE exam_id = ?').all(examId)) {
      map.set(row.student_id, row);
    }
  } catch (e) { /* table appears via migration on existing DBs */ }
  return map;
}

function presenceCounts(db, examId) {
  const counts = { confirmed: 0, absent: 0 };
  try {
    const rows = db.prepare(
      'SELECT status, COUNT(*) AS c FROM exam_presence WHERE exam_id = ? GROUP BY status'
    ).all(examId);
    for (const r of rows) if (r.status in counts) counts[r.status] = r.c;
  } catch (e) { /* pre-migration DB */ }
  return counts;
}

// Record lobby presence from the assigned PC. Idempotent. Callers
// must not call this over a faculty absent mark.
function confirmPresence(db, { examId, studentId, deviceId }) {
  const existing = getPresence(db, examId, studentId);
  if (existing && existing.status === 'confirmed') {
    return { row: existing, changed: false, wasAbsent: false };
  }
  db.prepare(
    `INSERT INTO exam_presence (exam_id, student_id, status, confirmed_at, absent_at, marked_by, device_id, updated_at)
     VALUES (?, ?, 'confirmed', datetime('now'), NULL, NULL, ?, datetime('now'))
     ON CONFLICT(exam_id, student_id) DO UPDATE SET
       status = 'confirmed', confirmed_at = datetime('now'), absent_at = NULL,
       marked_by = NULL, device_id = excluded.device_id, updated_at = datetime('now')`
  ).run(examId, studentId, deviceId || null);
  return { row: getPresence(db, examId, studentId), changed: true, wasAbsent: !!(existing && existing.status === 'absent') };
}

// Faculty mark absent / undo. Undo restores a prior lobby presence if
// the student was in the lobby before being marked absent, otherwise
// the row is removed (back to "not in lobby yet"; the next lobby
// load re-confirms automatically).
function setAbsent(db, { examId, studentId, absent, adminId }) {
  const existing = getPresence(db, examId, studentId);
  if (absent) {
    if (existing && existing.status === 'absent') return { row: existing, changed: false };
    db.prepare(
      `INSERT INTO exam_presence (exam_id, student_id, status, absent_at, marked_by, updated_at)
       VALUES (?, ?, 'absent', datetime('now'), ?, datetime('now'))
       ON CONFLICT(exam_id, student_id) DO UPDATE SET
         status = 'absent', absent_at = datetime('now'),
         marked_by = excluded.marked_by, updated_at = datetime('now')`
    ).run(examId, studentId, adminId || null);
    return { row: getPresence(db, examId, studentId), changed: true };
  }
  if (!existing || existing.status !== 'absent') return { row: existing, changed: false };
  if (existing.confirmed_at) {
    db.prepare(
      `UPDATE exam_presence SET status = 'confirmed', absent_at = NULL,
       marked_by = NULL, updated_at = datetime('now') WHERE exam_id = ? AND student_id = ?`
    ).run(examId, studentId);
  } else {
    db.prepare('DELETE FROM exam_presence WHERE exam_id = ? AND student_id = ?').run(examId, studentId);
  }
  return { row: getPresence(db, examId, studentId), changed: true };
}

module.exports = { getPresence, presenceMap, presenceCounts, confirmPresence, setAbsent };
