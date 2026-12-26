const express = require('express');
const crypto = require('crypto');
const db = require('../db/db');
const { requireAdmin } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { requireExamAccess, subjectFilter } = require('../utils/facultyScope');
const { seatingDevices, seatingShortageMessage } = require('../utils/labDevices');
const PDFDocument = require('pdfkit');
// PDF spec names: Normal = roll-number order by physical PC order;
// Toast = random allocation. Stored mode stays 'random' for Toast (DB check).
const normalizeMode = (m) => (m === 'toast' ? 'random' : m);
const modeLabel = (m) => (m === 'random' ? 'Toast (random)' : 'Normal (roll-number order)');
function planAllowed(req,res,plan){const e=db.prepare('SELECT * FROM exams WHERE id=?').get(plan.exam_id);if(!e){res.status(404).json({error:'Exam not found.'});return false;}return requireExamAccess(req,res,e);}

// Seating is frozen once kiosks open: creating/regenerating/deleting/
// locking a plan while the exam is in Kiosk Lobby or Live would move
// students under already-open kiosks (or strand the locked plan the
// lobby was launched from). Stop Kiosk (lobby) / End Exam (live) first.
function rejectIfExamRunning(req, res, examId) {
  const exam = db.prepare('SELECT flow_state FROM exams WHERE id = ?').get(examId);
  if (exam && ['kiosk_lobby', 'live'].includes(exam.flow_state)) {
    res.status(409).json({
      error: exam.flow_state === 'live'
        ? 'Seating cannot be changed while the exam is Live. End the exam first.'
        : 'Seating cannot be changed while kiosks are open (Kiosk Lobby). Stop Kiosk first, then change seating.',
      flow_state: exam.flow_state,
    });
    return true;
  }
  return false;
}

const router = express.Router();
router.use(requireAdmin);

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Seating is automatic only. Faculty choose the exam and Normal/Toast;
// students come from the exam class and systems from the registered,
// approved lab layout. Manual student/system mapping is intentionally
// not accepted anywhere in this API.
function rejectManualSelection(req, res) {
  const body = req.body || {};
  if (['assignments', 'student_ids', 'device_ids', 'student_id', 'device_id', 'new_device_id']
      .some((key) => Object.prototype.hasOwnProperty.call(body, key))) {
    res.status(400).json({
      error: 'Manual student/system selection is removed. Choose Normal or Toast; seating is assigned automatically.',
    });
    return true;
  }
  return false;
}

function automaticPairs(exam, mode) {
  const students = (exam.class_id
    ? db.prepare('SELECT id, admission_number FROM students WHERE class_id = ? AND active = 1').all(exam.class_id)
    : db.prepare('SELECT id, admission_number FROM students WHERE active = 1').all())
    .sort((a, b) => String(a.admission_number).localeCompare(
      String(b.admission_number), undefined, { numeric: true }));
  // Seating only on approved PCs with a system number that are online;
  // an offline assigned PC must never silently receive a student.
  const partition = seatingDevices(db);
  const devices = partition.eligible;
  if (!students.length) return { error: 'No active students in the exam class yet. Add/import students first.' };
  if (devices.length < students.length) {
    return { error: seatingShortageMessage(partition, students.length) };
  }
  const systems = devices.slice(0, students.length);
  const orderedStudents = mode === 'normal' ? students : shuffle(students);
  const pairs = orderedStudents.map((student, i) => ({
    studentId: student.id,
    deviceId: systems[i].device_id,
  }));
  // Present/store Toast in physical system order; the student at each
  // system is still the random allocation.
  pairs.sort((a, b) => systems.findIndex((d) => d.device_id === a.deviceId)
    - systems.findIndex((d) => d.device_id === b.deviceId));
  return { pairs, students, devices, spareDevices: devices.slice(students.length) };
}

// Create a draft seating plan automatically (Normal or Toast only).
router.post('/plans', (req, res) => {
  if (rejectManualSelection(req, res)) return;
  const examId = Number(req.body?.exam_id);
  const mode = normalizeMode(req.body?.mode);
  if (!examId || !['normal', 'random'].includes(mode)) {
    return res.status(400).json({ error: 'exam_id and mode (normal|toast) are required.' });
  }
  const exam = db.prepare('SELECT id, class_id, subject_id FROM exams WHERE id = ?').get(examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;
  if (rejectIfExamRunning(req, res, examId)) return;
  const built = automaticPairs(exam, mode);
  if (built.error) return res.status(400).json({ error: built.error });
  const planId = db.transaction(() => {
    const r = db.prepare(`INSERT INTO seating_plans (exam_id, mode, status, generated_by) VALUES (?,?, 'draft', ?)`).run(examId, mode, req.admin.id);
    const ins = db.prepare('INSERT INTO seating_assignments (plan_id, student_id, device_id, seat_position) VALUES (?,?,?,?)');
    built.pairs.forEach((pair, i) => ins.run(r.lastInsertRowid, pair.studentId, pair.deviceId, i + 1));
    return r.lastInsertRowid;
  })();
  logActivity('admin', 'SEATING_PLAN_CREATED', `exam=${examId} mode=${mode} plan=${planId} students=${built.students.length} spares=${built.spareDevices.length}`, req.ip);
  res.status(201).json({
    planId, mode, mode_label: modeLabel(mode),
    studentCount: built.students.length,
    systemCount: built.pairs.length,
    spareSystemCount: built.spareDevices.length,
  });
});

router.get('/plans', (req, res) => {
  const examId = req.query.examId;
  const f = subjectFilter(req.admin, 'e.subject_id');
  let rows;
  if (examId) {
    const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId);
    if (!exam) return res.status(404).json({ error: 'Exam not found.' });
    if (!requireExamAccess(req, res, exam)) return;
    rows = db.prepare('SELECT * FROM seating_plans WHERE exam_id = ? ORDER BY created_at DESC').all(examId);
  } else {
    rows = db.prepare(`SELECT p.* FROM seating_plans p JOIN exams e ON e.id=p.exam_id WHERE 1=1${f.clause} ORDER BY p.created_at DESC LIMIT 50`).all(...f.params);
  }
  res.json({ plans: rows });
});

router.get('/plans/:id', (req, res) => {
  const plan = db.prepare('SELECT * FROM seating_plans WHERE id = ?').get(req.params.id);
  if (!plan) return res.status(404).json({ error: 'Plan not found.' });
  if (!planAllowed(req, res, plan)) return;
  const assignments = db.prepare(`
    SELECT sa.*, s.admission_number, s.surname, s.first_name, s.class_id,
           kd.system_number, kd.hostname, kd.device_label, kd.lab_row, kd.lab_seat
    FROM seating_assignments sa
    JOIN students s ON s.id = sa.student_id
    LEFT JOIN kiosk_devices kd ON kd.device_id = sa.device_id
    WHERE sa.plan_id = ?
    ORDER BY COALESCE(kd.lab_row,9999), COALESCE(kd.lab_seat,9999), kd.system_number, sa.seat_position
  `).all(req.params.id);
  res.json({ plan: { ...plan, mode_label: modeLabel(plan.mode) }, assignments });
});

// Regenerate a draft plan automatically from the current exam class and
// registered lab layout. No student/system lists are accepted.
router.post('/plans/:id/regenerate', (req, res) => {
  if (rejectManualSelection(req, res)) return;
  const plan = db.prepare('SELECT * FROM seating_plans WHERE id = ?').get(req.params.id);
  if (!plan) return res.status(404).json({ error: 'Plan not found.' });
  if (!planAllowed(req, res, plan)) return;
  if (rejectIfExamRunning(req, res, plan.exam_id)) return;
  const exam = db.prepare('SELECT id, class_id, subject_id, flow_state FROM exams WHERE id = ?').get(plan.exam_id);
  // A locked but INCOMPLETE plan (received before enough PCs were
  // online) must be completable: preserve existing seats, fill the
  // rest. A locked complete plan is final seating — regenerating it
  // would shuffle students for no reason.
  const existing = db.prepare('SELECT student_id, device_id FROM seating_assignments WHERE plan_id = ?').all(plan.id);
  const classStudents = (exam.class_id
    ? db.prepare('SELECT id, admission_number FROM students WHERE class_id = ? AND active = 1').all(exam.class_id)
    : db.prepare('SELECT id, admission_number FROM students WHERE active = 1').all());
  if (plan.status === 'locked' && existing.length >= classStudents.length && classStudents.length > 0) {
    return res.status(400).json({ error: 'Seating is already complete and locked. Students keep their PCs.' });
  }
  if (plan.status !== 'draft' && plan.status !== 'locked') {
    return res.status(400).json({ error: 'Only draft or incomplete locked plans can be regenerated.' });
  }
  const attempts = db.prepare('SELECT COUNT(*) c FROM exam_attempts WHERE exam_id = ?').get(plan.exam_id).c;
  if (attempts > 0) return res.status(409).json({ error: 'Students already have attempts; seating cannot be regenerated.' });
  const seatedIds = new Set(existing.map((a) => a.student_id));
  const usedDevices = new Set(existing.map((a) => a.device_id));
  const unseated = classStudents.filter((st) => !seatedIds.has(st.id))
    .sort((a, b) => String(a.admission_number).localeCompare(String(b.admission_number), undefined, { numeric: true }));
  const partition = seatingDevices(db);
  const spares = partition.eligible.filter((d) => !usedDevices.has(d.device_id));
  const ordered = plan.mode === 'random' ? shuffle(unseated) : unseated;
  const add = ordered.slice(0, spares.length);
  db.transaction(() => {
    const maxPos = db.prepare('SELECT COALESCE(MAX(seat_position),0) m FROM seating_assignments WHERE plan_id=?').get(plan.id).m;
    const ins = db.prepare('INSERT INTO seating_assignments (plan_id, student_id, device_id, seat_position) VALUES (?,?,?,?)');
    add.forEach((st, i) => ins.run(plan.id, st.id, spares[i].device_id, maxPos + i + 1));
  })();
  const remaining = unseated.length - add.length;
  logActivity('admin', 'SEATING_PLAN_REGENERATED', `plan=${plan.id} mode=${plan.mode} preserved=${existing.length} added=${add.length} remaining=${remaining}`, req.ip);
  res.json({
    message: remaining > 0
      ? `Seating updated: ${existing.length + add.length}/${classStudents.length} seated, ${remaining} still waiting for an online PC. Existing seats kept.`
      : `Seating complete: ${classStudents.length}/${classStudents.length} seated. Existing seats kept.`,
    preserved: existing.length, added: add.length, remaining,
    spareSystemCount: spares.length - add.length,
  });
});

// Delete a draft plan (locked plans keep history for audits)
router.delete('/plans/:id', (req, res) => {
  const plan = db.prepare('SELECT * FROM seating_plans WHERE id = ?').get(req.params.id);
  if (!plan) return res.status(404).json({ error: 'Plan not found.' });
  if (!planAllowed(req, res, plan)) return;
  if (rejectIfExamRunning(req, res, plan.exam_id)) return;
  if (plan.status !== 'draft') {
    return res.status(400).json({ error: 'Only draft plans can be deleted. Locked plans are kept as exam history.' });
  }
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM seating_assignments WHERE plan_id = ?').run(plan.id);
    db.prepare('DELETE FROM seating_plans WHERE id = ?').run(plan.id);
  });
  tx();
  logActivity('admin', 'SEATING_PLAN_DELETED', `plan=${plan.id} exam=${plan.exam_id}`, req.ip);
  res.json({ message: 'Plan deleted.' });
});

// Lock a plan
router.post('/plans/:id/lock', (req, res) => {
  const plan = db.prepare('SELECT * FROM seating_plans WHERE id = ?').get(req.params.id);
  if (!plan) return res.status(404).json({ error: 'Plan not found.' });
  if (!planAllowed(req, res, plan)) return;
  if (rejectIfExamRunning(req, res, plan.exam_id)) return;
  if (plan.status === 'locked') return res.status(400).json({ error: 'Already locked.' });
  const assignments = db.prepare('SELECT * FROM seating_assignments WHERE plan_id = ?').all(plan.id);
  if (assignments.length === 0) return res.status(400).json({ error: 'Plan has no assignments.' });
  const lockExam = db.prepare('SELECT class_id FROM exams WHERE id = ?').get(plan.exam_id);
  for (const a of assignments) {
    const st = db.prepare('SELECT active, class_id FROM students WHERE id = ?').get(a.student_id);
    if (!st || !st.active) return res.status(400).json({ error: `Student ${a.student_id} not active.` });
    if (lockExam && lockExam.class_id && Number(st.class_id) !== Number(lockExam.class_id)) {
      return res.status(400).json({ error: `Student ${a.student_id} does not belong to the exam's class.` });
    }
    const dev = db.prepare('SELECT is_active, approved FROM kiosk_devices WHERE device_id = ?').get(a.device_id);
    if (!dev || !dev.is_active || !dev.approved) return res.status(400).json({ error: `Device ${a.device_id} not approved/active.` });
  }
  db.prepare(`UPDATE seating_plans SET status='locked', locked_by=?, locked_at=datetime('now'), updated_at=datetime('now') WHERE id=?`).run(req.admin.id, plan.id);
  logActivity('admin', 'SEATING_PLAN_LOCKED', `plan=${plan.id}`, req.ip);
  res.json({ message: 'Plan locked.' });
});

router.post('/resume', (req, res) => {
  const { planId, plan_ids, admin } = req.body || {};
  if (!planId || typeof planId !== 'number' || planId < 1) {
    return res.status(400).json({ error: 'planId must be a positive integer.' });
  }
  const plan = db.prepare('SELECT * FROM seating_plans WHERE id = ?').get(planId);
  if (!plan) return res.status(404).json({ error: 'Seating plan not found.' });
  if (!planAllowed(req, res, plan)) return;
  if (plan.status !== 'active') return res.status(409).json({ error: 'Plan is not in active state.' });
  res.json({ resumed: true, planId });
});


// Faculty seating allocation PDF (especially Toast): announce each
// student's assigned system number. Reflects the saved plan exactly.
router.get('/plans/:id/pdf', (req, res) => {
  const plan = db.prepare('SELECT * FROM seating_plans WHERE id = ?').get(req.params.id);
  if (!plan) return res.status(404).json({ error: 'Plan not found.' });
  if (!planAllowed(req, res, plan)) return;
  const exam = db.prepare(`SELECT e.*, s.name as subject_name, c.name as class_name FROM exams e
    LEFT JOIN subjects s ON s.id=e.subject_id LEFT JOIN classes c ON c.id=e.class_id WHERE e.id=?`).get(plan.exam_id);
  const rows = db.prepare(`
    SELECT sa.seat_position, s.admission_number, s.surname, s.first_name, s.other_name,
           kd.system_number, kd.hostname, kd.lab_row, kd.lab_seat
    FROM seating_assignments sa JOIN students s ON s.id=sa.student_id
    LEFT JOIN kiosk_devices kd ON kd.device_id=sa.device_id
    WHERE sa.plan_id=? ORDER BY s.admission_number`).all(plan.id);
  const doc = new PDFDocument({ margin: 40, size: 'A4' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="seating-${exam.title.replace(/[^a-z0-9]/gi,'_')}.pdf"`);
  doc.pipe(res);
  doc.fontSize(16).text('PROCTIFY - Examination Seating Allocation', { align: 'center' });
  doc.fontSize(10).fillColor('#555').text(
    `${exam.title} | ${exam.subject_name || ''} | ${exam.class_name || ''} | ${exam.scheduled_date} ${exam.scheduled_time} | ${modeLabel(plan.mode)} | ${rows.length} students`,
    { align: 'center' });
  doc.moveDown(1.2).fillColor('#000').fontSize(10);
  const cols = [110, 220, 110, 80]; const heads = ['Roll Number', 'Student Name', 'Assigned System', 'Row / Seat'];
  let y = doc.y;
  heads.forEach((h, i) => doc.text(h, 40 + cols.slice(0, i).reduce((a, b) => a + b, 0), y, { width: cols[i] }));
  y += 18; doc.moveTo(40, y - 4).lineTo(40 + cols.reduce((a, b) => a + b, 0), y - 4).stroke();
  for (const r of rows) {
    if (y > 760) { doc.addPage(); y = 40; }
    const vals = [r.admission_number, `${r.surname} ${r.first_name}${r.other_name ? ' ' + r.other_name : ''}`,
      r.system_number || r.hostname || '-', r.lab_row ? `Row ${r.lab_row}, Seat ${r.lab_seat || '-'}` : '-'];
    vals.forEach((v, i) => doc.text(String(v), 40 + cols.slice(0, i).reduce((a, b) => a + b, 0), y, { width: cols[i] }));
    y += 17;
  }
  doc.end();
  logActivity('admin', 'SEATING_PDF_EXPORTED', `plan=${plan.id} exam=${plan.exam_id}`, req.ip);
});

module.exports = router;