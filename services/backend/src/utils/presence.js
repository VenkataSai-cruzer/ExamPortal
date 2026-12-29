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

// One launch-scoped definition of "in lobby", shared by launch
// status, Live Monitor, preflight and the Start Exam gate: presence
// counts only for the launch it was confirmed in. A confirmation
// from a previous Start Kiosk (before the latest START_KIOSK command
// for that PC) or from a different PC (student reassigned to a
// spare) is stale — the PC is loading until its lobby confirms
// again. Absent marks are faculty state, never launch-scoped.
// With no launch command / no seat (manual open, legacy rows) the
// confirmation stands, so those paths keep working.
function isPresenceForLaunch(row, cmd, deviceId) {
  if (!row || row.status !== 'confirmed') return false;
  if (deviceId && row.device_id && row.device_id !== deviceId) return false;
  if (cmd && cmd.created_at && row.confirmed_at) {
    // SQLite 'YYYY-MM-DD HH:MM:SS' vs ISO strings must not compare raw.
    const norm = (v) => String(v).replace('T', ' ').replace(/\.\d+/, '').replace(/Z$/, '');
    if (norm(row.confirmed_at) < norm(cmd.created_at)) return false;
  }
  return true;
}

// Latest START_KIOSK command per device for one exam (payload-scoped,
// so a launch for another exam never scopes this exam's presence).
function latestLaunchByDevice(db, examId) {
  const byDevice = new Map();
  try {
    const cmds = db.prepare(`SELECT * FROM device_commands
      WHERE command = 'START_KIOSK' ORDER BY id DESC LIMIT 500`).all();
    for (const cmd of cmds) {
      if (byDevice.has(cmd.device_id)) continue;
      let payloadExamId = null;
      try { payloadExamId = Number(JSON.parse(cmd.payload || '{}').examId); } catch (e) {}
      if (payloadExamId === Number(examId)) byDevice.set(cmd.device_id, cmd);
    }
  } catch (e) { /* pre-migration DB */ }
  return byDevice;
}

function presenceCounts(db, examId) {
  const counts = { confirmed: 0, absent: 0 };
  try {
    const rows = db.prepare(
      'SELECT * FROM exam_presence WHERE exam_id = ?').all(examId);
    // Seat device per student from the latest locked plan, so a
    // confirmation on the old PC does not count for the spare.
    const seatByStudent = new Map();
    try {
      const plan = db.prepare(`SELECT id FROM seating_plans
        WHERE exam_id = ? AND status = 'locked' ORDER BY id DESC LIMIT 1`).get(examId);
      if (plan) {
        for (const seat of db.prepare(
          'SELECT student_id, device_id FROM seating_assignments WHERE plan_id = ?'
        ).all(plan.id)) seatByStudent.set(seat.student_id, seat.device_id);
      }
    } catch (e) { /* no seating yet */ }
    const launchByDevice = latestLaunchByDevice(db, examId);
    for (const row of rows) {
      if (row.status === 'absent') counts.absent += 1;
      else if (row.status === 'confirmed') {
        const deviceId = seatByStudent.get(row.student_id) || row.device_id || null;
        const cmd = deviceId ? launchByDevice.get(deviceId) : null;
        if (isPresenceForLaunch(row, cmd, deviceId)) counts.confirmed += 1;
      }
    }
  } catch (e) { /* pre-migration DB */ }
  return counts;
}

// Record lobby presence from the assigned PC. Idempotent. Callers
// must not call this over a faculty absent mark.
function confirmPresence(db, { examId, studentId, deviceId }) {
  const existing = getPresence(db, examId, studentId);
  if (existing && existing.status === 'confirmed') {
    // Re-confirmation from the lobby refreshes the timestamp/device:
    // it is the proof this launch's lobby is really showing now.
    // `changed` stays false so callers do not log/event-spam per poll.
    db.prepare(`UPDATE exam_presence SET confirmed_at = datetime('now'),
      device_id = COALESCE(?, device_id), updated_at = datetime('now')
      WHERE exam_id = ? AND student_id = ?`)
      .run(deviceId || null, examId, studentId);
    return { row: getPresence(db, examId, studentId), changed: false, wasAbsent: false };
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

module.exports = { getPresence, presenceMap, presenceCounts, confirmPresence, setAbsent, isPresenceForLaunch, latestLaunchByDevice };
