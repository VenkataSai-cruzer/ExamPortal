const express = require('express');
const crypto = require('crypto');
const db = require('../db/db');
const { requireAdmin } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { requireExamAccess, subjectFilter } = require('../utils/facultyScope');
const { physicalOrder } = require('../utils/kioskLaunch');
const PDFDocument = require('pdfkit');
// PDF spec names: Normal = roll-number order by physical PC order;
// Toast = random allocation. Stored mode stays 'random' for Toast (DB check).
const normalizeMode = (m) => (m === 'toast' ? 'random' : m);
const modeLabel = (m) => (m === 'random' ? 'Toast (random)' : 'Normal (roll-number order)');
function planAllowed(req,res,plan){const e=db.prepare('SELECT * FROM exams WHERE id=?').get(plan.exam_id);if(!e){res.status(404).json({error:'Exam not found.'});return false;}return requireExamAccess(req,res,e);}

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

// Create a draft seating plan
router.post('/plans', (req, res) => {
  const { exam_id, student_ids, device_ids, assignments } = req.body || {};
  const mode = normalizeMode(req.body?.mode);
  if (!exam_id || !mode || !['normal','random'].includes(mode)) {
    return res.status(400).json({ error: 'exam_id and mode (normal|toast) are required.' });
  }
  const students = Array.isArray(student_ids) ? student_ids.map(Number) : [];
  const devices = Array.isArray(device_ids) ? device_ids.map(String) : [];
  if (students.length === 0 || devices.length === 0) {
    return res.status(400).json({ error: 'student_ids and device_ids are required.' });
  }

  // Ensure the exam exists
  const exam = db.prepare('SELECT id, class_id, subject_id FROM exams WHERE id = ?').get(Number(exam_id));
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;

  // Prevent class mismatch: when an exam is scoped to a class, every seated
  // student must belong to that same class.
  if (exam.class_id) {
    for (const sid of students) {
      const st = db.prepare('SELECT class_id FROM students WHERE id = ?').get(sid);
      if (!st || Number(st.class_id) !== Number(exam.class_id)) {
        return res.status(400).json({ error: `Student ${sid} does not belong to the exam's class.` });
      }
    }
  }
  if (students.length > devices.length) {
    return res.status(400).json({ error: 'More students than available computers.' });
  }
  // Validate students exist and active
  const seenS = new Set();
  for (const sid of students) {
    if (seenS.has(sid)) return res.status(400).json({ error: 'Duplicate student in list.' });
    seenS.add(sid);
    const st = db.prepare('SELECT active FROM students WHERE id = ?').get(sid);
    if (!st || !st.active) return res.status(400).json({ error: `Student ${sid} not found or inactive.` });
  }
  // Validate devices exist and are approved/active
  const seenD = new Set();
  for (const did of devices) {
    if (seenD.has(did)) return res.status(400).json({ error: 'Duplicate device in list.' });
    seenD.add(did);
    const dev = db.prepare('SELECT is_active, approved FROM kiosk_devices WHERE device_id = ?').get(did);
    if (!dev || !dev.is_active || !dev.approved) return res.status(400).json({ error: `Device ${did} not approved or inactive.` });
  }

  // Build assignment map
  let pairs = []; // {studentId, deviceId}
  if (mode === 'normal' && (!Array.isArray(assignments) || assignments.length === 0)) {
    // Normal: students in roll-number order -> PCs in saved physical
    // lab order (row/seat/system number). No manual per-student picking.
    const orderedStudents = students
      .map((sid) => db.prepare('SELECT id, admission_number FROM students WHERE id = ?').get(sid))
      .sort((a, b) => String(a.admission_number).localeCompare(String(b.admission_number), undefined, { numeric: true }));
    const orderedDevices = devices
      .map((did) => db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(did))
      .sort(physicalOrder);
    orderedStudents.forEach((st, i) => pairs.push({ studentId: st.id, deviceId: orderedDevices[i].device_id }));
  } else if (mode === 'normal') {
    if (assignments.length !== students.length) {
      return res.status(400).json({ error: 'Normal mode assignments must cover every student.' });
    }
    const seenS = new Set(), seenD = new Set();
    for (const a of assignments) {
      const sid = Number(a.studentId), did = String(a.deviceId);
      if (seenS.has(sid) || seenD.has(did)) {
        return res.status(400).json({ error: 'Duplicate assignment.' });
      }
      seenS.add(sid); seenD.add(did);
      const st = db.prepare('SELECT active FROM students WHERE id = ?').get(sid);
      if (!st || !st.active) return res.status(400).json({ error: `Student ${sid} not found or inactive.` });
      const dev = db.prepare('SELECT is_active, approved FROM kiosk_devices WHERE device_id = ?').get(did);
      if (!dev || !dev.is_active || !dev.approved) return res.status(400).json({ error: `Device ${did} not approved or inactive.` });
      pairs.push({ studentId: sid, deviceId: did });
    }
    // ensure all students assigned
    for (const sid of students) {
      if (!seenS.has(sid)) return res.status(400).json({ error: 'All students must be assigned in normal mode.' });
    }
  } else {
    // Toast: randomly allocate students across the selected PCs.
    const orderedDevices = devices
      .map((did) => db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(did))
      .sort(physicalOrder).slice(0, students.length);
    shuffle([...students]).forEach((sid, idx) => {
      pairs.push({ studentId: sid, deviceId: orderedDevices[idx].device_id });
    });
    pairs.sort((a, b) => orderedDevices.findIndex((d) => d.device_id === a.deviceId) - orderedDevices.findIndex((d) => d.device_id === b.deviceId));
  }

  const tx = db.transaction(() => {
    const r = db.prepare(`INSERT INTO seating_plans (exam_id, mode, status, generated_by) VALUES (?,?, 'draft', ?)`).run(exam_id, mode, req.admin.id);
    const planId = r.lastInsertRowid;
    const ins = db.prepare(`INSERT INTO seating_assignments (plan_id, student_id, device_id, seat_position) VALUES (?,?,?,?)`);
    pairs.forEach((p, i) => ins.run(planId, p.studentId, p.deviceId, i + 1));
    return planId;
  });
  const planId = tx();
  logActivity('admin', 'SEATING_PLAN_CREATED', `exam=${exam_id} mode=${mode} plan=${planId}`, req.ip);
  res.status(201).json({ planId, mode, mode_label: modeLabel(mode) });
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

// Regenerate a draft plan
router.post('/plans/:id/regenerate', (req, res) => {
  const plan = db.prepare('SELECT * FROM seating_plans WHERE id = ?').get(req.params.id);
  if (!plan) return res.status(404).json({ error: 'Plan not found.' });
  if (!planAllowed(req, res, plan)) return;
  if (plan.status !== 'draft') return res.status(400).json({ error: 'Only draft plans can be regenerated.' });
  const { student_ids, device_ids } = req.body || {};
  const students = Array.isArray(student_ids) ? student_ids.map(Number) : [];
  const devices = Array.isArray(device_ids) ? device_ids.map(String) : [];
  if (students.length === 0 || students.length > devices.length) {
    return res.status(400).json({ error: 'Invalid student/device lists.' });
  }
  // Prevent class mismatch on regeneration too
  const regenExam = db.prepare('SELECT id, class_id FROM exams WHERE id = ?').get(plan.exam_id);
  if (regenExam && regenExam.class_id) {
    for (const sid of students) {
      const st = db.prepare('SELECT class_id FROM students WHERE id = ?').get(sid);
      if (!st || Number(st.class_id) !== Number(regenExam.class_id)) {
        return res.status(400).json({ error: `Student ${sid} does not belong to the exam's class.` });
      }
    }
  }
  // validate
  for (const sid of students) {
    const st = db.prepare('SELECT active FROM students WHERE id = ?').get(sid);
    if (!st || !st.active) return res.status(400).json({ error: `Student ${sid} not found or inactive.` });
  }
  for (const did of devices) {
    const dev = db.prepare('SELECT is_active, approved FROM kiosk_devices WHERE device_id = ?').get(did);
    if (!dev || !dev.is_active || !dev.approved) return res.status(400).json({ error: `Device ${did} not approved or inactive.` });
  }
  const orderedDevices = devices.map((did) => db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(did)).sort(physicalOrder).slice(0, students.length);
  const orderedStudents = plan.mode === 'normal'
    ? students.map((sid) => db.prepare('SELECT id, admission_number FROM students WHERE id = ?').get(sid))
        .sort((a, b) => String(a.admission_number).localeCompare(String(b.admission_number), undefined, { numeric: true })).map((x) => x.id)
    : shuffle([...students]);
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM seating_assignments WHERE plan_id = ?').run(plan.id);
    const ins = db.prepare(`INSERT INTO seating_assignments (plan_id, student_id, device_id, seat_position) VALUES (?,?,?,?)`);
    orderedStudents.forEach((sid, i) => ins.run(plan.id, sid, orderedDevices[i].device_id, i + 1));
  });
  tx();
  logActivity('admin', 'SEATING_PLAN_REGENERATED', `plan=${plan.id}`, req.ip);
  res.json({ message: 'Plan regenerated.' });
});

// Delete a draft plan (locked plans keep history for audits)
router.delete('/plans/:id', (req, res) => {
  const plan = db.prepare('SELECT * FROM seating_plans WHERE id = ?').get(req.params.id);
  if (!plan) return res.status(404).json({ error: 'Plan not found.' });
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

// Reassign a student to a different device (authorized, audited)
router.post('/plans/:id/reassign', (req, res) => {
  const plan = db.prepare('SELECT * FROM seating_plans WHERE id = ?').get(req.params.id);
  if (!plan) return res.status(404).json({ error: 'Plan not found.' });
  if (!planAllowed(req, res, plan)) return;
  if (plan.status !== 'locked') return res.status(400).json({ error: 'Plan must be locked first.' });
  const { student_id, new_device_id } = req.body || {};
  if (!student_id || !new_device_id) return res.status(400).json({ error: 'student_id and new_device_id required.' });
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(Number(student_id));
  if (!student || !student.active) return res.status(400).json({ error: 'Student not found or inactive.' });
  const newDev = db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(String(new_device_id));
  if (!newDev || !newDev.is_active || !newDev.approved) return res.status(400).json({ error: 'Target device is not approved/active.' });
  // ensure device not already assigned in this plan
  const existing = db.prepare('SELECT * FROM seating_assignments WHERE plan_id = ? AND device_id = ?').get(plan.id, String(new_device_id));
  if (existing && existing.student_id !== Number(student_id)) {
    return res.status(409).json({ error: 'Target device already assigned to another student.' });
  }
  // Invalidate any existing device sessions/bindings for this student/exam
  db.prepare(`UPDATE device_sessions SET status='expired', stopped_at=datetime('now') WHERE exam_id = ? AND student_id = ? AND status IN ('pending','active')`).run(plan.exam_id, Number(student_id));
  db.prepare(`UPDATE seating_assignments SET device_id = ? WHERE plan_id = ? AND student_id = ?`).run(String(new_device_id), plan.id, Number(student_id));
  logActivity('admin', 'SEATING_REASSIGNED', `plan=${plan.id} student=${student_id} newDevice=${new_device_id}`, req.ip);
  res.json({ message: 'Reassigned.' });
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