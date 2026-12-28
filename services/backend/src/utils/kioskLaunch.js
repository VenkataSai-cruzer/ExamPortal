const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const db = require('../db/db');
const { JWT_SECRET } = require('../middleware/auth');
const { logActivity } = require('./activityLog');

// Opening kiosk mode on student PCs. One code path used by:
//  - teacher pressing Publish (auto-launch on all systems), and
//  - the manual Kiosks -> Start action with a chosen seating plan.

// Physical lab order: row, then seat, then permanent system number.
// Discovery/hostname order must never decide Normal seating.
const { physicalOrder, isDeviceOnline, seatingDevices } = require('./labDevices');
function nextSystemNumber() {
  const rows = db.prepare("SELECT system_number FROM kiosk_devices WHERE system_number LIKE 'PC-%'").all();
  let max = 0;
  for (const r of rows) { const n = parseInt(String(r.system_number).slice(3), 10); if (n > max) max = n; }
  return `PC-${String(max + 1).padStart(3, '0')}`;
}

function isOnline(dev) { return isDeviceOnline(dev); }

// Mint a fresh assignment token + pending session for one seated PC.
// Used by Start Kiosk, heartbeat command delivery and manual Open, so
// every entry path hands the kiosk a token that actually logs in.
function mintAssignment({ deviceId, studentId, examId, actorId }) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const token = jwt.sign(
    { deviceId, studentId, examId: Number(examId), nonce },
    JWT_SECRET, { expiresIn: '4h' }
  );
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
  db.prepare(
    `INSERT INTO device_sessions (device_id, exam_id, student_id, assignment_token, status, expires_at, created_by)
     VALUES (?,?,?,?, 'pending', ?, ?)`
  ).run(deviceId, examId, studentId, tokenHash, expiresAt, actorId || null);
  return token;
}

// Current valid assignment for a PC, if its exam is in lobby/live and
// the student has not submitted. Returns null otherwise.
function currentAssignment(deviceId) {
  const row = db.prepare(`
    SELECT sa.student_id, sp.exam_id FROM seating_assignments sa
    JOIN seating_plans sp ON sp.id = sa.plan_id AND sp.status = 'locked'
    JOIN exams e ON e.id = sp.exam_id
    WHERE sa.device_id = ? AND e.flow_state IN ('kiosk_lobby','live')
    ORDER BY sp.id DESC LIMIT 1`).get(deviceId);
  if (!row) return null;
  const submitted = db.prepare(`SELECT id FROM exam_attempts WHERE exam_id = ? AND student_id = ?
    AND status IN ('submitted','auto_submitted')`).get(row.exam_id, row.student_id);
  if (submitted) return null;
  const exam = db.prepare('SELECT id, title FROM exams WHERE id = ?').get(row.exam_id);
  return { examId: row.exam_id, examTitle: exam && exam.title, studentId: row.student_id };
}

function startKiosksForPlan({ examId, planId, io, serverUrl, actorId, ip, onlyDeviceId }) {
  const plan = db.prepare('SELECT * FROM seating_plans WHERE id = ? AND exam_id = ?').get(planId, examId);
  if (!plan) return { error: 'Seating plan not found.', status: 404 };
  if (plan.status !== 'locked') return { error: 'Seating plan must be locked.', status: 400 };
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId);
  if (!exam) return { error: 'Exam not found.', status: 404 };

  const assignments = db.prepare(`
    SELECT sa.*, s.admission_number, s.surname, s.first_name
    FROM seating_assignments sa JOIN students s ON s.id = sa.student_id
    WHERE sa.plan_id = ?
  `).all(planId);

  const eligible = [];
  const results = [];
  for (const a of assignments) {
    if (onlyDeviceId && a.device_id !== onlyDeviceId) continue;
    const dev = db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(a.device_id);
    if (!dev || !dev.is_active || !dev.approved) {
      results.push({ deviceId: a.device_id, studentId: a.student_id, admissionNumber: a.admission_number, hostname: dev?.hostname || dev?.device_label || null, status: 'unavailable', reason: 'PC not approved in Kiosks page (or deactivated). Approve it, then Publish/Start again.' });
    } else if (!isOnline(dev)) {
      results.push({ deviceId: a.device_id, studentId: a.student_id, admissionNumber: a.admission_number, hostname: dev.hostname || dev.device_label || null, status: 'offline', reason: 'PC offline — agent not running/connected. It will open automatically when the PC connects.' });
    } else {
      eligible.push({ assignment: a, dev });
    }
  }

  const expiresAt = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
  const { BATCH_SIZE, BATCH_MS } = require('./launchState');
  const started = db.transaction(() => {
    const out = [];
    eligible.forEach(({ assignment: a }, idx) => {
      // Batched dispatch: batch 0 now, batch 1 after BATCH_MS, ...
      // deliver_at also gates the heartbeat pull path so it cannot
      // defeat the batching by delivering queued commands early.
      const batchDelayMs = Math.floor(idx / BATCH_SIZE) * BATCH_MS;
      const deliverAt = new Date(Date.now() + batchDelayMs).toISOString();
      const nonce = crypto.randomBytes(16).toString('hex');
      const token = jwt.sign(
        { deviceId: a.device_id, studentId: a.student_id, examId: Number(examId), nonce },
        JWT_SECRET, { expiresIn: '4h' }
      );
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      db.prepare(
        `INSERT INTO device_sessions (device_id, exam_id, student_id, assignment_token, status, expires_at, created_by)
         VALUES (?,?,?,?, 'pending', ?, ?)`
      ).run(a.device_id, examId, a.student_id, tokenHash, expiresAt, actorId);
      const cmdRes = db.prepare(
        `INSERT INTO device_commands (device_id, command, payload, status, launch_state, launch_state_at, deliver_at)
         VALUES (?,?,?, 'sent', 'queued', datetime('now'), ?)`
      ).run(a.device_id, 'START_KIOSK', JSON.stringify({
        examId, examTitle: exam.title, studentId: a.student_id, admission: a.admission_number,
      }), deliverAt);
      out.push({ deviceId: a.device_id, studentId: a.student_id, status: 'sent', launchState: 'queued', batchDelayMs, assignmentToken: token, commandId: cmdRes.lastInsertRowid });
    });
    return out;
  })();

  const { setLaunchState } = require('./launchState');
  for (const r of started) {
    const emitStart = () => {
      // Only emit if still queued (not stopped/superseded meanwhile).
      const cmd = db.prepare('SELECT launch_state, status FROM device_commands WHERE id = ?').get(r.commandId);
      if (!cmd || cmd.status !== 'sent' || cmd.launch_state !== 'queued') return;
      setLaunchState(db, r.commandId, 'sent');
      if (!io) return;
      const a = assignments.find((x) => x.device_id === r.deviceId);
      io.to(`device:${r.deviceId}`).emit('kiosk:start', {
        commandId: r.commandId,
        examId: exam.id,
        examTitle: exam.title,
        studentId: r.studentId,
        admissionNumber: a.admission_number,
        studentName: `${a.surname} ${a.first_name}`,
        assignmentToken: r.assignmentToken,
        serverUrl,
        // Preload hint: assignment + lobby identity travel with the
        // command so the agent can warm its Teacher connection/cache
        // before the window loads the lobby page.
        preload: { examId: exam.id, examTitle: exam.title, admissionNumber: a.admission_number },
      });
    };
    if (r.batchDelayMs > 0) { const t = setTimeout(emitStart, r.batchDelayMs); if (t.unref) t.unref(); }
    else emitStart();
  }
  results.push(...started.map((r) => ({
    deviceId: r.deviceId, studentId: r.studentId, admissionNumber: assignments.find((x)=>x.device_id===r.deviceId)?.admission_number, hostname: db.prepare('SELECT hostname,device_label FROM kiosk_devices WHERE device_id=?').get(r.deviceId)?.hostname || null, status: r.status, launchState: r.batchDelayMs > 0 ? 'queued' : 'sent', commandId: r.commandId, reason: r.batchDelayMs > 0 ? 'Queued — starting in its batch.' : 'Launch command sent to PC; waiting for kiosk to open.', assignmentToken: r.assignmentToken,
  })));
  logActivity('admin', 'KIOSK_START', `exam=${examId} plan=${planId} sent=${started.length}`, ip || '');
  return { results, sent: started.length };
}

// Publish = go live on every system. Uses the locked seating plan if
// the teacher made one; otherwise auto-assigns the exam's class to the
// approved, online PCs (shuffled) and locks that plan.
function autoLaunchKiosks({ exam, io, serverUrl, actorId, ip }) {
  let plan = db.prepare(
    `SELECT * FROM seating_plans WHERE exam_id = ? AND status = 'locked' ORDER BY id DESC LIMIT 1`
  ).get(exam.id);

  if (!plan) {
    const students = (exam.class_id
      ? db.prepare('SELECT id, admission_number FROM students WHERE class_id = ? AND active = 1').all(exam.class_id)
      : db.prepare('SELECT id, admission_number FROM students WHERE active = 1').all())
      .sort((a, b) => String(a.admission_number).localeCompare(
        String(b.admission_number), undefined, { numeric: true }));
    // Seating only on approved PCs with a system number that are online.
    const { eligible: devices, offlineAssigned } = seatingDevices(db);
    if (!students.length || !devices.length) {
      return {
        launched: 0,
        reason: !students.length
          ? 'No students in the exam class yet.'
          : offlineAssigned.length
            ? `Blocker: assigned system(s) offline: ${offlineAssigned.map((d) => d.system_number).join(', ')} — start the kiosk agent on those PCs, then try again.`
            : 'No approved, online student PCs with a system number yet. Approve PCs and set system numbers in Laboratory.',
      };
    }
    devices.sort(physicalOrder);
    const pairs = students.slice(0, devices.length);
    var unseatedStudents = students.slice(devices.length);
    plan = db.transaction(() => {
      const planRes = db.prepare(
        `INSERT INTO seating_plans (exam_id, mode, status, generated_by, locked_by, locked_at)
         VALUES (?, 'normal', 'locked', ?, ?, datetime('now'))`
      ).run(exam.id, actorId, actorId);
      const insert = db.prepare(
        'INSERT INTO seating_assignments (plan_id, student_id, device_id, seat_position) VALUES (?,?,?,?)'
      );
      pairs.forEach((student, i) => insert.run(planRes.lastInsertRowid, student.id, devices[i].device_id, i + 1));
      return db.prepare('SELECT * FROM seating_plans WHERE id = ?').get(planRes.lastInsertRowid);
    })();
    logActivity('admin', 'SEATING_AUTO_CREATED',
      `exam=${exam.id} plan=${plan.id} seats=${pairs.length}`, ip || '');
  }

  // Receive-seating auto-complete: package received before all PCs
  // were online left a locked but incomplete plan. At Start Kiosk,
  // seat remaining students on now-online spare approved PCs instead
  // of forcing re-import/regenerate.
  if (plan) {
    const studentsAll = (exam.class_id
      ? db.prepare('SELECT id, admission_number FROM students WHERE class_id = ? AND active = 1').all(exam.class_id)
      : db.prepare('SELECT id, admission_number FROM students WHERE active = 1').all())
      .sort((a,b)=>String(a.admission_number).localeCompare(String(b.admission_number),undefined,{numeric:true}));
    const seatedRows = db.prepare('SELECT student_id, device_id FROM seating_assignments WHERE plan_id=?').all(plan.id);
    const seatedIds = new Set(seatedRows.map(r=>r.student_id));
    const usedDevices = new Set(seatedRows.map(r=>r.device_id));
    const unseated = studentsAll.filter(st=>!seatedIds.has(st.id));
    if (unseated.length) {
      const { eligible } = seatingDevices(db);
      const spares = eligible.filter(d=>!usedDevices.has(d.device_id)).sort(physicalOrder);
      const add = unseated.slice(0, spares.length);
      if (add.length) {
        const maxPos = db.prepare('SELECT COALESCE(MAX(seat_position),0) m FROM seating_assignments WHERE plan_id=?').get(plan.id).m;
        db.transaction(()=>{
          const ins=db.prepare('INSERT INTO seating_assignments (plan_id, student_id, device_id, seat_position) VALUES (?,?,?,?)');
          add.forEach((st,i)=>ins.run(plan.id, st.id, spares[i].device_id, maxPos+i+1));
        })();
        logActivity('admin','SEATING_AUTO_COMPLETED',`exam=${exam.id} added=${add.length} remaining=${unseated.length-add.length}`, ip||'');
      }
      var unseatedStudents = unseated.slice(add.length);
    }
  }
  const result = startKiosksForPlan({ examId: exam.id, planId: plan.id, io, serverUrl, actorId, ip });
  const results = (result.results || []).map(({ assignmentToken, ...rest }) => rest);
  if (typeof unseatedStudents !== 'undefined') {
    for (const st of unseatedStudents) results.push({ studentId: st.id, admissionNumber: st.admission_number, status: 'unseated', reason: 'No free approved online PC. Connect/approve more PCs, then use Seating -> Start Kiosk.' });
  }
  return {
    launched: result.sent || 0,
    failed: results.filter((r) => r.status !== 'sent').length,
    planId: plan.id,
    results,
    reason: result.sent ? undefined : 'No kiosk opened yet — see per-PC reasons below.',
  };
}

module.exports = { startKiosksForPlan, autoLaunchKiosks, isOnline, physicalOrder, nextSystemNumber, mintAssignment, currentAssignment };
