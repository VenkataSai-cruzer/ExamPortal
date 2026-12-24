const express = require('express');
const ExcelJS = require('exceljs');
const db = require('../db/db');
const { requireAdmin } = require('../middleware/auth');
const { requireExamAccess, subjectFilter } = require('../utils/facultyScope');
const clientTracker = require('../utils/clientTracker');
const { getLocalIPs, getPrimaryLocalIP } = require('../utils/network');

const router = express.Router();
router.use(requireAdmin);

function summaryData(req) {
  // Match seating / class counts, which only ever include active
  // students. Inactive records are reported separately so the
  // Dashboard, Students page and seating totals reconcile.
  const totalStudents = db.prepare('SELECT COUNT(*) as c FROM students WHERE active = 1').get().c;
  const inactiveStudents = db.prepare('SELECT COUNT(*) as c FROM students WHERE active != 1').get().c;
  const f = subjectFilter(req.admin, 'subject_id');
  const fe = subjectFilter(req.admin, 'e.subject_id');
  const totalQuestions = db.prepare(`SELECT COUNT(*) as c FROM questions WHERE 1=1${f.clause}`).get(...f.params).c;
  const totalExams = db.prepare(`SELECT COUNT(*) as c FROM exams WHERE 1=1${f.clause}`).get(...f.params).c;
  // "Beyond draft" in flow terms: seating published, kiosk lobby, live
  // or ended. is_published alone also stays 1 after End Exam, so the
  // old "Published exams" label never matched the Exams page stages.
  const publishedExams = db.prepare(
    `SELECT COUNT(*) as c FROM exams WHERE (is_published = 1 OR flow_state != 'draft')${f.clause}`
  ).get(...f.params).c;
  const draftExams = totalExams - publishedExams;
  const totalAttempts = db.prepare(`SELECT COUNT(*) as c FROM exam_attempts a JOIN exams e ON e.id=a.exam_id WHERE a.status IN ('submitted','auto_submitted')${fe.clause}`).get(...fe.params).c;
  const inProgress = db.prepare(`SELECT COUNT(*) as c FROM exam_attempts a JOIN exams e ON e.id=a.exam_id WHERE a.status = 'in_progress'${fe.clause}`).get(...fe.params).c;
  const avgScore = db.prepare(`SELECT AVG(a.percentage) as avg FROM exam_attempts a JOIN exams e ON e.id=a.exam_id WHERE a.status IN ('submitted','auto_submitted')${fe.clause}`).get(...fe.params).avg;

  return {
    totalStudents,
    inactiveStudents,
    registeredStudents: totalStudents + inactiveStudents,
    totalQuestions,
    totalExams,
    publishedExams,
    draftExams,
    totalAttempts,
    inProgress,
    averageScore: avgScore ? Math.round(avgScore * 100) / 100 : 0,
  };
}
router.get('/summary', (req, res) => res.json(summaryData(req)));
// One fast dashboard request: summary + next exam + server status.
// Replaces three parallel calls (incl. the full exams list) on login.
router.get('/dashboard', (req, res) => {
  const f = subjectFilter(req.admin, 'e.subject_id');
  const nextExam = db.prepare(
    `SELECT e.id, e.title, e.flow_state, e.num_questions, e.duration_minutes,
       (SELECT COUNT(*) FROM exam_questions eq WHERE eq.exam_id = e.id) AS pool_size
     FROM exams e WHERE 1=1${f.clause}
     ORDER BY CASE e.flow_state WHEN 'live' THEN 0 WHEN 'kiosk_lobby' THEN 1
       WHEN 'seating_published' THEN 2 WHEN 'draft' THEN 3 ELSE 4 END,
       e.scheduled_date DESC, e.scheduled_time DESC, e.id DESC LIMIT 1`
  ).get(...f.params) || null;
  const clients = clientTracker.getUniqueClients();
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    summary: summaryData(req),
    nextExam,
    status: { primaryIP: getPrimaryLocalIP(), localIPs: getLocalIPs(), port: process.env.PORT || 3000, connectedClients: clients.length, clients },
  });
});

// Subject-wise performance report
router.get('/by-subject', (req, res) => {
  const f = subjectFilter(req.admin, 'e.subject_id');
  const rows = db
    .prepare(
      `SELECT s.name as subject_name, COUNT(a.id) as attempts,
        AVG(a.percentage) as average, MAX(a.percentage) as highest, MIN(a.percentage) as lowest,
        SUM(CASE WHEN a.passed = 1 THEN 1 ELSE 0 END) as pass_count,
        SUM(CASE WHEN a.passed = 0 THEN 1 ELSE 0 END) as fail_count
       FROM exam_attempts a
       JOIN exams e ON e.id = a.exam_id
       JOIN subjects s ON s.id = e.subject_id
       WHERE a.status IN ('submitted','auto_submitted')${f.clause}
       GROUP BY s.id ORDER BY s.name`
    )
    .all(...f.params);
  res.json({ report: rows.map((r) => ({ ...r, average: Math.round((r.average || 0) * 100) / 100 })) });
});

// Class-wise performance report
router.get('/by-class', (req, res) => {
  const f = subjectFilter(req.admin, 'e.subject_id');
  const rows = db
    .prepare(
      `SELECT c.name as class_name, COUNT(a.id) as attempts,
        AVG(a.percentage) as average, MAX(a.percentage) as highest, MIN(a.percentage) as lowest,
        SUM(CASE WHEN a.passed = 1 THEN 1 ELSE 0 END) as pass_count,
        SUM(CASE WHEN a.passed = 0 THEN 1 ELSE 0 END) as fail_count
       FROM exam_attempts a
       JOIN students st ON st.id = a.student_id
       JOIN classes c ON c.id = st.class_id
       JOIN exams e ON e.id = a.exam_id
       WHERE a.status IN ('submitted','auto_submitted')${f.clause}
       GROUP BY c.id ORDER BY c.name`
    )
    .all(...f.params);
  res.json({ report: rows.map((r) => ({ ...r, average: Math.round((r.average || 0) * 100) / 100 })) });
});

// Top / bottom performers across an exam or overall
router.get('/leaderboard', (req, res) => {
  const { examId, limit = 10 } = req.query;
  let query = `
    SELECT a.percentage, a.score, a.total_questions, st.admission_number, st.surname, st.first_name, e.title as exam_title
    FROM exam_attempts a JOIN students st ON st.id = a.student_id JOIN exams e ON e.id = a.exam_id
    WHERE a.status IN ('submitted','auto_submitted')`;
  const params = [];
  if (examId) {
    const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId);
    if (!exam) return res.status(404).json({ error: 'Exam not found.' });
    if (!requireExamAccess(req, res, exam)) return;
    query += ' AND a.exam_id = ?'; params.push(examId);
  }
  const lf = subjectFilter(req.admin, 'e.subject_id');
  query += lf.clause; params.push(...lf.params);
  query += ' ORDER BY a.percentage DESC LIMIT ?';
  params.push(Number(limit));
  const top = db.prepare(query).all(...params);

  let bottomQuery = query.replace('DESC', 'ASC');
  const bottom = db.prepare(bottomQuery).all(...params);

  res.json({ top, bottom });
});

// Attendance report for an exam
router.get('/attendance/:examId', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;

  let eligibleQuery = 'SELECT id, admission_number, surname, first_name FROM students WHERE 1=1';
  const params = [];
  if (exam.class_id) { eligibleQuery += ' AND class_id = ?'; params.push(exam.class_id); }
  const eligible = db.prepare(eligibleQuery).all(...params);

  const attempts = db.prepare('SELECT student_id, status, submitted_at FROM exam_attempts WHERE exam_id = ?').all(req.params.examId);
  const attemptMap = new Map(attempts.map((a) => [a.student_id, a]));

  const attendance = eligible.map((s) => {
    const a = attemptMap.get(s.id);
    return {
      admission_number: s.admission_number,
      name: `${s.surname} ${s.first_name}`,
      status: a ? (a.status === 'in_progress' ? 'In Progress' : 'Attempted') : 'Absent',
      submitted_at: a ? a.submitted_at : null,
    };
  });

  res.json({ exam, attendance });
});

// Export any tabular report to Excel (generic helper for subject/class reports)
router.get('/export/excel', async (req, res) => {
  const f = subjectFilter(req.admin, 'e.subject_id');
  const { type } = req.query; // 'by-subject' | 'by-class'
  let rows, headers, title;

  if (type === 'by-class') {
    rows = db
      .prepare(
        `SELECT c.name as class_name, COUNT(a.id) as attempts, AVG(a.percentage) as average,
          MAX(a.percentage) as highest, MIN(a.percentage) as lowest
         FROM exam_attempts a JOIN students st ON st.id = a.student_id JOIN classes c ON c.id = st.class_id JOIN exams e ON e.id=a.exam_id
         WHERE a.status IN ('submitted','auto_submitted')${f.clause} GROUP BY c.id ORDER BY c.name`
      )
      .all(...f.params);
    headers = ['class_name', 'attempts', 'average', 'highest', 'lowest'];
    title = 'Class Report';
  } else {
    rows = db
      .prepare(
        `SELECT s.name as subject_name, COUNT(a.id) as attempts, AVG(a.percentage) as average,
          MAX(a.percentage) as highest, MIN(a.percentage) as lowest
         FROM exam_attempts a JOIN exams e ON e.id = a.exam_id JOIN subjects s ON s.id = e.subject_id
         WHERE a.status IN ('submitted','auto_submitted')${f.clause} GROUP BY s.id ORDER BY s.name`
      )
      .all(...f.params);
    headers = ['subject_name', 'attempts', 'average', 'highest', 'lowest'];
    title = 'Subject Report';
  }

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(title);
  sheet.columns = headers.map((h) => ({ header: h.replace('_', ' ').toUpperCase(), key: h, width: 18 }));
  sheet.getRow(1).font = { bold: true };
  rows.forEach((r) => sheet.addRow({ ...r, average: r.average ? Math.round(r.average * 100) / 100 : 0 }));

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${title.replace(' ', '_')}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
});

module.exports = router;
