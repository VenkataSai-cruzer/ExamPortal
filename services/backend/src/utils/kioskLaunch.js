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
function physicalOrder(a, b) {
  const row = (a.lab_row ?? 9999) - (b.lab_row ?? 9999);
  if (row) return row;
  const seat = (a.lab_seat ?? 9999) - (b.lab_seat ?? 9999);
  if (seat) return seat;
  return String(a.system_number || a.hostname || a.device_id)
    .localeCompare(String(b.system_number || b.hostname || b.device_id), undefined, { numeric: true });
}
function nextSystemNumber() {
  const rows = db.prepare("SELECT system_number FROM kiosk_devices WHERE system_number LIKE 'PC-%'").all();
  let max = 0;
  for (const r of rows) { const n = parseInt(String(r.system_number).slice(3), 10); if (n > max) max = n; }
  return `PC-${String(max + 1).padStart(3, '0')}`;
}

function isOnline(dev) {
  return dev && dev.last_heartbeat &&
    (Date.now() - new Date(dev.last_heartbeat + 'Z').getTime()) < 45000;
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
  const started = db.transaction(() => {
    const out = [];
    for (const { assignment: a } of eligible) {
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
        `INSERT INTO device_commands (device_id, command, payload, status) VALUES (?,?,?, 'sent')`
      ).run(a.device_id, 'START_KIOSK', JSON.stringify({
        examId, examTitle: exam.title, studentId: a.student_id, admission: a.admission_number,
      }));
      out.push({ deviceId: a.device_id, studentId: a.student_id, status: 'sent', assignmentToken: token, commandId: cmdRes.lastInsertRowid });
    }
    return out;
  })();

  for (const r of started) {
    if (io) {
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
      });
    }
  }
  results.push(...started.map((r) => ({
    deviceId: r.deviceId, studentId: r.studentId, admissionNumber: assignments.find((x)=>x.device_id===r.deviceId)?.admission_number, hostname: db.prepare('SELECT hostname,device_label FROM kiosk_devices WHERE device_id=?').get(r.deviceId)?.hostname || null, status: r.status, reason: 'Launch command sent to PC; waiting for kiosk to open.', assignmentToken: r.assignmentToken,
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
    const students = exam.class_id
      ? db.prepare('SELECT id, admission_number FROM students WHERE class_id = ? AND active = 1 ORDER BY admission_number').all(exam.class_id)
      : db.prepare('SELECT id, admission_number FROM students WHERE active = 1 ORDER BY admission_number').all();
    const devices = db.prepare(
      'SELECT * FROM kiosk_devices WHERE approved = 1 AND is_active = 1'
    ).all().filter(isOnline);
    if (!students.length || !devices.length) {
      return {
        launched: 0,
        reason: !students.length ? 'No students in the exam class yet.' : 'No approved, online student PCs yet.',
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

module.exports = { startKiosksForPlan, autoLaunchKiosks, isOnline, physicalOrder, nextSystemNumber };
