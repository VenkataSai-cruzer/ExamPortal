const express = require('express');
const db = require('../db/db');
const { requireAdmin } = require('../middleware/auth');
const { assignedSubjectIds, requireExamAccess } = require('../utils/facultyScope');
const { isOnline, physicalOrder, startKiosksForPlan } = require('../utils/kioskLaunch');
const { presenceMap, setAbsent, isPresenceForLaunch, latestLaunchByDevice } = require('../utils/presence');

// Live monitoring for teachers: who is writing, progress, flags, event feed.
// Faculty (admin + teacher) access; the page polls this snapshot and also
// receives 'live:event' socket pushes for instant alerts.
const router = express.Router();
router.use(requireAdmin);

// Exams that are published/released or have attempts, newest first.
router.get('/exams', (req, res) => {
  const rows = db.prepare(
    `SELECT e.id, e.title, e.subject_id, e.scheduled_date, e.scheduled_time, e.duration_minutes,
            e.is_published, e.is_released, e.flow_state, e.paused_at,
            (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id) AS attempt_count,
            (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id AND a.status = 'in_progress') AS in_progress_count
     FROM exams e
     WHERE e.flow_state IN ('seating_published','kiosk_lobby','live','ended') OR e.is_published = 1 OR EXISTS (SELECT 1 FROM exam_attempts a WHERE a.exam_id = e.id)
     ORDER BY CASE COALESCE(e.flow_state, CASE WHEN e.is_released = 1 THEN 'live' WHEN e.is_published = 1 THEN 'seating_published' ELSE 'draft' END)
       WHEN 'live' THEN 0 WHEN 'kiosk_lobby' THEN 1 WHEN 'seating_published' THEN 2 WHEN 'ended' THEN 3 ELSE 4 END, e.id DESC
     LIMIT 50`
  ).all();
  const scope = assignedSubjectIds(req.admin);
  const visible = scope === null ? rows : rows.filter((e) => scope.includes(e.subject_id));
  // Normalise legacy rows (no flow_state) so the page can default to
  // the live/lobby exam instead of a newer draft.
  res.json({ exams: visible.map((e) => ({
    ...e,
    flow_state: e.flow_state || (e.is_released ? 'live' : e.is_published ? 'seating_published' : 'draft'),
    is_paused: !!e.paused_at,
  })) });
});

// Full live snapshot for one exam. Includes every seated student (even
// before an attempt exists, so lobby/absent/stuck systems are visible),
// system health flags, and approved online spare systems for fallback.
router.get('/exams/:examId', (req, res) => {
  const exam = db.prepare(
    `SELECT id, title, subject_id, class_id, scheduled_date, scheduled_time, duration_minutes,
            is_published, is_released, flow_state, num_questions, adaptive, paused_at, pause_reason
     FROM exams WHERE id = ?`
  ).get(req.params.examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;
  exam.flow_state = exam.flow_state || (exam.is_released ? 'live' : exam.is_published ? 'seating_published' : 'draft');
  exam.is_paused = !!exam.paused_at;

  const plan = db.prepare(
    `SELECT * FROM seating_plans WHERE exam_id = ? AND status = 'locked' ORDER BY id DESC LIMIT 1`
  ).get(exam.id);
  const assignments = plan ? db.prepare(`
    SELECT sa.student_id, sa.device_id AS assigned_device_id, sa.seat_position,
           s.admission_number, s.surname, s.first_name,
           kd.system_number, kd.hostname, kd.device_label, kd.lab_row, kd.lab_seat,
           kd.approved, kd.is_active, kd.last_heartbeat
    FROM seating_assignments sa
    JOIN students s ON s.id = sa.student_id
    LEFT JOIN kiosk_devices kd ON kd.device_id = sa.device_id
    WHERE sa.plan_id = ?
    ORDER BY COALESCE(kd.lab_row,9999), COALESCE(kd.lab_seat,9999), kd.system_number, sa.seat_position
  `).all(plan.id) : [];
  const attempts = db.prepare(
    `SELECT a.id AS attempt_id, a.student_id, a.status, a.started_at, a.expires_at, a.submitted_at,
            a.tab_switch_count, a.device_id, a.last_seen_at, a.total_questions,
            a.current_difficulty, a.difficulty_reached, s.admission_number, s.surname, s.first_name,
            (SELECT COUNT(*) FROM attempt_answers aa
              WHERE aa.attempt_id = a.id AND (aa.selected_option IS NOT NULL
                OR (aa.text_answer IS NOT NULL AND TRIM(aa.text_answer) <> ''))) AS answered_count,
            (SELECT COUNT(*) FROM attempt_answers aa
              WHERE aa.attempt_id = a.id AND aa.is_flagged = 1) AS flagged_count
     FROM exam_attempts a JOIN students s ON s.id = a.student_id
     WHERE a.exam_id = ?`
  ).all(exam.id);
  const attemptByStudent = new Map(attempts.map((a) => [a.student_id, a]));
  const presenceByStudent = presenceMap(db, exam.id);
  const now = Date.now();
  const rows = assignments.length ? assignments : attempts.map((a) => ({
    student_id: a.student_id, assigned_device_id: a.device_id, seat_position: null,
    admission_number: a.admission_number, surname: a.surname, first_name: a.first_name,
    system_number: null, hostname: null, device_label: null, lab_row: null, lab_seat: null,
    approved: 1, is_active: 1, last_heartbeat: null,
  }));
  // Batch lookups: this snapshot is polled every few seconds for a whole
  // lab, so per-student queries (device + latest command) add up fast.
  const deviceById = new Map(db.prepare('SELECT * FROM kiosk_devices').all()
    .map((d) => [d.device_id, d]));
  // Latest START_KIOSK for THIS exam per PC (not the latest command
  // of any kind: a CHECK_UPDATE/STOP after launch must not mask a
  // failed launch, and another exam's launch must not scope this one).
  const latestCommandByDevice = latestLaunchByDevice(db, exam.id);
  const students = rows.map((row) => {
    const a = attemptByStudent.get(row.student_id);
    const device = row.assigned_device_id ? (deviceById.get(row.assigned_device_id) || null) : null;
    const latestCommand = row.assigned_device_id
      ? (latestCommandByDevice.get(row.assigned_device_id) || null) : null;
    const deviceOnline = isOnline(device);
    const stale = !!(a && a.status === 'in_progress' && !exam.is_paused && a.last_seen_at
      && now - new Date(a.last_seen_at.replace(' ', 'T') + 'Z').getTime() > 60000);
    const submitted = !!(a && a.status !== 'in_progress');
    const presence = presenceByStudent.get(row.student_id) || null;
    // Launch-scoped: a confirmation from a previous Start Kiosk or
    // another PC does not make this launch's lobby ready.
    const scopedPresence = presence && presence.status === 'confirmed'
      && !isPresenceForLaunch(presence, latestCommand, row.assigned_device_id)
      ? null : presence;
    // An attempt means the student is evidently present even if they
    // never tapped confirm (e.g. exam started before this feature).
    const identityStatus = scopedPresence ? scopedPresence.status : (a ? 'confirmed' : 'not_confirmed');
    const absent = identityStatus === 'absent' && !a;
    const flagReasons = [];
    // A known absentee's offline PC is expected — never flag it.
    if (!submitted && !absent && ['kiosk_lobby', 'live'].includes(exam.flow_state)) {
      if (!device || !device.approved || !device.is_active) flagReasons.push('Assigned system is not approved/active');
      else if (!deviceOnline) flagReasons.push('System offline / no heartbeat');
      if (latestCommand?.command === 'START_KIOSK' && latestCommand.status === 'failed') {
        flagReasons.push('Kiosk failed to open on this system');
      }
      // Spawn ack alone is not proof the window opened. If the lobby
      // never confirmed presence shortly after Start Kiosk, flag it
      // with the workaround instead of waiting forever.
      if (latestCommand?.command === 'START_KIOSK' && latestCommand.status !== 'failed'
          && identityStatus !== 'confirmed' && latestCommand.created_at
          && now - new Date(String(latestCommand.created_at).replace(' ', 'T') + 'Z').getTime() > 20000) {
        flagReasons.push('Kiosk did not open within 20s — Teacher is retrying automatically; if it stays, on that PC open Proctify Student Kiosk and tap Open Exam Kiosk, then check the agent');
      }
      if (stale) flagReasons.push('Student screen has no signal');
    }
    const presenceStatus = submitted ? 'submitted'
      : absent ? 'absent'
      : exam.is_paused && a?.status === 'in_progress' ? 'paused'
      : flagReasons.length ? 'system_flagged'
      : a?.status === 'in_progress' ? 'writing'
      : exam.flow_state === 'kiosk_lobby' ? 'waiting_lobby'
      : exam.flow_state === 'live' ? 'not_started'
      : 'assigned';
    return {
      attempt_id: a?.attempt_id || null,
      student_id: row.student_id,
      status: a?.status || 'not_started',
      presence_status: presenceStatus,
      identity_status: absent ? 'absent' : identityStatus,
      identity_confirmed_at: scopedPresence?.confirmed_at || null,
      absent,
      admission_number: row.admission_number,
      surname: row.surname, first_name: row.first_name,
      name: [row.surname, row.first_name].filter(Boolean).join(' '),
      answered_count: a?.answered_count || 0,
      flagged_count: a?.flagged_count || 0,
      total_questions: a?.total_questions || exam.num_questions,
      tab_switch_count: a?.tab_switch_count || 0,
      remaining_seconds: a?.status === 'in_progress'
        ? Math.max(0, Math.floor((new Date(a.expires_at).getTime()
            - (exam.is_paused ? new Date(exam.paused_at).getTime() : now)) / 1000)) : 0,
      stale,
      device_id: row.assigned_device_id,
      system_number: row.system_number,
      hostname: row.hostname || row.device_label,
      lab_row: row.lab_row, lab_seat: row.lab_seat,
      device_online: deviceOnline,
      // One definition everywhere: online = heartbeat within the
      // shared window (labDevices), ready = in this launch's lobby.
      online: deviceOnline,
      ready: identityStatus === 'confirmed' && !absent,
      last_heartbeat: row.last_heartbeat,
      system_flagged: flagReasons.length > 0,
      flag_reasons: flagReasons,
      current_difficulty: a?.current_difficulty,
      difficulty_reached: a?.difficulty_reached,
    };
  });
  const assignedDeviceIds = new Set(assignments.map((a) => a.assigned_device_id));
  const busyDeviceIds = new Set(db.prepare(
    `SELECT DISTINCT device_id FROM device_sessions WHERE status IN ('pending','active')`
  ).all().map((r) => r.device_id));
  const quarantinedDeviceIds = new Set(db.prepare(
    `SELECT DISTINCT device_id FROM device_sessions WHERE exam_id = ? AND status = 'quarantined'`
  ).all(exam.id).map((r) => r.device_id));
  const spareDevices = db.prepare(
    'SELECT * FROM kiosk_devices WHERE approved = 1 AND is_active = 1'
  ).all().filter((d) => d.system_number && isOnline(d) && !assignedDeviceIds.has(d.device_id)
    && !busyDeviceIds.has(d.device_id) && !quarantinedDeviceIds.has(d.device_id))
    .sort(physicalOrder)
    .map((d) => ({
      device_id: d.device_id, system_number: d.system_number, hostname: d.hostname || d.device_label,
      lab_row: d.lab_row, lab_seat: d.lab_seat, online: true,
    }));
  const absentCount = students.filter((s) => s.absent).length;
  const summary = {
    total: students.length,
    // Absent students are excluded from every "expected" count so a
    // known absentee never reads as a mismatch / not-ready.
    absent: absentCount,
    expected_present: students.length - absentCount,
    confirmed: students.filter((s) => !s.absent && s.identity_status === 'confirmed').length,
    ready: students.filter((s) => s.ready).length,
    not_confirmed: students.filter((s) => !s.absent && s.identity_status === 'not_confirmed').length,
    in_progress: students.filter((s) => s.status === 'in_progress').length,
    submitted: students.filter((s) => s.presence_status === 'submitted').length,
    flagged: students.filter((s) => s.tab_switch_count > 0).length,
    stale: students.filter((s) => s.stale).length,
    // Waiting includes lobby students whose PC is flagged/offline:
    // presence_status flips to system_flagged, but they are still
    // waiting to start and must not vanish from the lobby count.
    waiting: students.filter((s) => !s.absent && s.status === 'not_started'
      && ['waiting_lobby', 'not_started', 'assigned', 'system_flagged'].includes(s.presence_status)).length,
    // Distinct assigned PCs online now (shared heartbeat window in
    // labDevices, same as Laboratory/readiness) — the lobby "online" count.
    online: new Set(students.filter((s) => !s.absent && s.device_online && s.device_id)
      .map((s) => s.device_id)).size,
    system_flagged: students.filter((s) => s.system_flagged).length,
    spare_systems: spareDevices.length,
    paused: !!exam.is_paused,
  };
  const events = db.prepare(
    `SELECT ev.id, ev.type, ev.detail, ev.created_at, ev.attempt_id,
            s.admission_number, s.surname, s.first_name
     FROM exam_events ev LEFT JOIN students s ON s.id = ev.student_id
     WHERE ev.exam_id = ? ORDER BY ev.id DESC LIMIT 100`
  ).all(exam.id);
  res.json({ exam, planId: plan?.id || null, summary, students, spareDevices, events, server_time: now });
});

// Faculty attendance: mark a seated student absent (or undo with
// absent:false). Absent students drop out of expected-present counts
// (live summary, CCTV person count, preflight) and their offline PC is
// not flagged. A student who is writing/submitted cannot be marked
// absent; a late arrival can also clear it by confirming on their PC.
router.post('/exams/:examId/students/:studentId/absent', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;
  const flow = exam.flow_state || (exam.is_released ? 'live' : exam.is_published ? 'seating_published' : 'draft');
  if (!['seating_published', 'kiosk_lobby', 'live'].includes(flow)) {
    return res.status(409).json({ error: 'Attendance can be marked only after seating is published and before the exam ends.' });
  }
  const studentId = Number(req.params.studentId);
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(studentId);
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  const plan = db.prepare(
    `SELECT * FROM seating_plans WHERE exam_id = ? AND status = 'locked' ORDER BY id DESC LIMIT 1`
  ).get(exam.id);
  if (plan) {
    const seated = db.prepare('SELECT id FROM seating_assignments WHERE plan_id = ? AND student_id = ?')
      .get(plan.id, studentId);
    if (!seated) return res.status(404).json({ error: 'Student is not seated in this exam.' });
  } else if (exam.class_id && student.class_id !== exam.class_id) {
    return res.status(404).json({ error: 'Student is not in this exam class.' });
  }
  const absent = req.body?.absent !== false;
  const attempt = db.prepare('SELECT * FROM exam_attempts WHERE exam_id = ? AND student_id = ?')
    .get(exam.id, studentId);
  if (absent && attempt) {
    return res.status(409).json({
      error: attempt.status === 'in_progress'
        ? 'Student is writing the exam and cannot be marked absent.'
        : 'Student has already submitted and cannot be marked absent.',
    });
  }
  const { row, changed } = setAbsent(db, { examId: exam.id, studentId, absent, adminId: req.admin.id });
  if (changed) {
    recordExamEvent(req, {
      examId: exam.id, studentId,
      type: absent ? 'marked_absent' : 'absent_undone',
      detail: absent ? 'Marked absent by faculty' : 'Absent mark removed by faculty',
    });
    logActivity(req.admin.username, absent ? 'STUDENT_MARKED_ABSENT' : 'STUDENT_ABSENT_UNDONE',
      `exam=${exam.id} student=${studentId}`, req.ip);
    const io = req.app.get('io');
    if (io) io.to('admins').emit('live:event', { exam_id: exam.id, type: absent ? 'marked_absent' : 'absent_undone' });
  }
  res.json({
    ok: true,
    student_id: studentId,
    identity_status: row ? row.status : 'not_confirmed',
    absent: !!(row && row.status === 'absent'),
    message: absent ? 'Marked absent. They are excluded from expected-present counts.'
      : 'Absent mark removed.',
  });
});

// Fallback: a seated system is stuck/offline/failed. Student comes to
// faculty; faculty move that one student to a spare approved online
// system. Attempt, answers and expiry are preserved in Live; in Lobby
// the new system simply opens the same assigned lobby.
router.post('/exams/:examId/reassign-system', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;
  if (!['kiosk_lobby', 'live'].includes(exam.flow_state)) {
    return res.status(409).json({ error: 'System reassignment is available only while the kiosk lobby or exam is running.' });
  }
  const studentId = Number(req.body?.student_id);
  const reason = String(req.body?.reason || '').trim();
  if (!studentId) return res.status(400).json({ error: 'student_id is required.' });
  if (!reason) return res.status(400).json({ error: 'A reason is required (e.g. system stuck / no display).' });
  const plan = db.prepare(
    `SELECT * FROM seating_plans WHERE exam_id = ? AND status = 'locked' ORDER BY id DESC LIMIT 1`
  ).get(exam.id);
  if (!plan) return res.status(409).json({ error: 'No locked seating plan for this exam.' });
  const assignment = db.prepare(
    'SELECT * FROM seating_assignments WHERE plan_id = ? AND student_id = ?'
  ).get(plan.id, studentId);
  if (!assignment) return res.status(404).json({ error: 'Student is not seated in this exam.' });
  const attempt = db.prepare(
    'SELECT * FROM exam_attempts WHERE exam_id = ? AND student_id = ?'
  ).get(exam.id, studentId);
  if (attempt && attempt.status !== 'in_progress') {
    return res.status(409).json({ error: 'Student has already submitted; no system change is needed.' });
  }
  const assignedIds = new Set(db.prepare(
    'SELECT device_id FROM seating_assignments WHERE plan_id = ?'
  ).all(plan.id).map((r) => r.device_id));
  const spares = db.prepare('SELECT * FROM kiosk_devices WHERE approved = 1 AND is_active = 1').all()
    .filter((d) => d.system_number && isOnline(d) && !assignedIds.has(d.device_id)
      && !db.prepare(`SELECT id FROM device_sessions WHERE device_id = ? AND status IN ('pending','active')`).get(d.device_id)
    && !db.prepare(`SELECT id FROM device_sessions WHERE device_id = ? AND exam_id = ? AND status = 'quarantined'`).get(d.device_id, exam.id))
    .sort(physicalOrder);
  if (!spares.length) {
    return res.status(409).json({ error: 'No spare approved online system is available. Connect/approve a spare PC in Laboratory, keep its kiosk agent running, then try again.' });
  }
  const requestedId = req.body?.new_device_id ? String(req.body.new_device_id) : null;
  const newDevice = requestedId ? spares.find((d) => d.device_id === requestedId) : spares[0];
  if (!newDevice) {
    return res.status(409).json({ error: 'Selected system is not a spare approved online system. Choose one from the spare list.' });
  }
  const oldDevice = db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(assignment.device_id);
  const io = req.app.get('io');
  // Stop/expire the old binding first so the old PC can never resume or
  // submit after the move, even if it reconnects later.
  db.transaction(() => {
    const quarantined = db.prepare(`UPDATE device_sessions SET status = 'quarantined', stopped_at = datetime('now')
      WHERE exam_id = ? AND student_id = ? AND status IN ('pending','active')`).run(exam.id, studentId);
    if (!quarantined.changes) {
      // No launch session existed (PC was offline): still quarantine the
      // stuck system for this exam so it is not offered as a spare.
      const crypto = require('crypto');
      db.prepare(`INSERT INTO device_sessions (device_id, exam_id, student_id, assignment_token, status, expires_at, created_by)
        VALUES (?,?,?,?, 'quarantined', datetime('now','+4 hours'), ?)`)
        .run(assignment.device_id, exam.id, studentId,
          crypto.createHash('sha256').update(crypto.randomBytes(32)).digest('hex'), req.admin.id);
    }
    db.prepare('UPDATE seating_assignments SET device_id = ? WHERE plan_id = ? AND student_id = ?')
      .run(newDevice.device_id, plan.id, studentId);
  })();
  const stopCmd = db.prepare(
    `INSERT INTO device_commands (device_id, command, payload, status) VALUES (?,?,?, 'sent')`
  ).run(assignment.device_id, 'STOP_EXAM', JSON.stringify({ examId: exam.id, reason: 'reassigned_to_spare_system' }));
  if (io) io.to(`device:${assignment.device_id}`).emit('kiosk:stop', { commandId: stopCmd.lastInsertRowid, examId: exam.id });
  const launch = startKiosksForPlan({
    examId: exam.id, planId: plan.id, io,
    serverUrl: `${req.protocol}://${req.get('host')}`,
    actorId: req.admin.id, ip: req.ip, onlyDeviceId: newDevice.device_id,
  });
  const sent = (launch.results || []).find((r) => r.deviceId === newDevice.device_id && r.status === 'sent');
  if (!sent) {
    // Roll the seat back rather than strand the student on a system that
    // did not accept the launch command.
    db.transaction(() => {
      db.prepare(`UPDATE device_sessions SET status = 'expired', stopped_at = datetime('now')
        WHERE exam_id = ? AND student_id = ? AND device_id = ? AND status IN ('pending','active')`)
        .run(exam.id, studentId, newDevice.device_id);
      db.prepare('UPDATE seating_assignments SET device_id = ? WHERE plan_id = ? AND student_id = ?')
        .run(assignment.device_id, plan.id, studentId);
    })();
    return res.status(409).json({ error: 'Spare system did not accept the kiosk launch. Check its agent and try another spare.' });
  }
  const newSession = db.prepare(
    `SELECT * FROM device_sessions WHERE exam_id = ? AND student_id = ? AND device_id = ?
     AND status IN ('pending','active') ORDER BY id DESC LIMIT 1`
  ).get(exam.id, studentId, newDevice.device_id);
  if (attempt && newSession) {
    // Preserve attempt/answers/expiry exactly; only the device binding moves.
    db.prepare('UPDATE exam_attempts SET device_id = ?, device_session_id = ? WHERE id = ?')
      .run(newDevice.device_id, newSession.id, attempt.id);
  }
  recordExamEvent(req, {
    examId: exam.id, attemptId: attempt?.id || null, studentId,
    type: 'system_reassigned',
    detail: `${oldDevice?.system_number || assignment.device_id} -> ${newDevice.system_number || newDevice.device_id} (reason: ${reason})`,
  });
  logActivity(req.admin.username, 'SYSTEM_REASSIGNED',
    `exam=${exam.id} student=${studentId} from=${assignment.device_id} to=${newDevice.device_id} reason=${reason}`, req.ip);
  if (io) {
    io.to(`student:${studentId}`).emit('exam:reassigned', {
      examId: exam.id, systemNumber: newDevice.system_number, flowState: exam.flow_state,
    });
    io.to('admins').emit('live:event', { exam_id: exam.id, type: 'system_reassigned' });
  }
  res.json({
    ok: true,
    message: `Student moved to ${newDevice.system_number || newDevice.hostname || 'spare system'}. ${exam.flow_state === 'live' ? 'Kiosk opens there and resumes the same attempt with answers/time preserved.' : 'Kiosk lobby opens there.'}`,
    flow_state: exam.flow_state,
    oldDeviceId: assignment.device_id,
    oldSystemNumber: oldDevice?.system_number || null,
    newDeviceId: newDevice.device_id,
    newSystemNumber: newDevice.system_number || null,
    attemptId: attempt?.id || null,
    expiresAt: attempt?.expires_at || null,
  });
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
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(attempt.exam_id);
  if (!exam || !requireExamAccess(req, res, exam)) return null;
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
