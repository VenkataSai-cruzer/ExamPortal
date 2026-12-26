const express = require('express');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { snapshotForAttempt, questionSource, marksSource, applyKeyCorrection } = require('../utils/examSnapshot');
const { scoreAttempt } = require('../utils/scoreAttempt');
const { requireExamAccess, subjectFilter } = require('../utils/facultyScope');
const { formatLocalDateTime } = require('../utils/dateTime');

function examOr403(req, res, examId) {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId);
  if (!exam) { res.status(404).json({ error: 'Exam not found.' }); return null; }
  if (!requireExamAccess(req, res, exam)) return null;
  return exam;
}

const router = express.Router();
router.use(requireAdmin);

function resultsQuery({ examId, classId, subjectId, studentId }) {
  let query = `
    SELECT a.*, e.title as exam_title, e.pass_mark_percent, s.name as subject_name,
           st.admission_number, st.surname, st.first_name, st.other_name, c.name as class_name,
           kd.system_number
    FROM exam_attempts a
    JOIN exams e ON e.id = a.exam_id
    JOIN students st ON st.id = a.student_id
    LEFT JOIN subjects s ON s.id = e.subject_id
    LEFT JOIN classes c ON c.id = st.class_id
    LEFT JOIN kiosk_devices kd ON kd.device_id = COALESCE(a.device_id, (
      SELECT sa.device_id FROM seating_assignments sa
      JOIN seating_plans sp ON sp.id = sa.plan_id
      WHERE sp.exam_id = a.exam_id AND sa.student_id = a.student_id
      ORDER BY sp.id DESC LIMIT 1))
    WHERE a.status IN ('submitted','auto_submitted')`;
  const params = [];
  if (examId) { query += ' AND a.exam_id = ?'; params.push(examId); }
  if (classId) { query += ' AND st.class_id = ?'; params.push(classId); }
  if (subjectId) { query += ' AND e.subject_id = ?'; params.push(subjectId); }
  if (studentId) { query += ' AND a.student_id = ?'; params.push(studentId); }
  query += ' ORDER BY a.submitted_at DESC';
  return { query, params };
}

router.get('/', (req, res) => {
  const { query, params } = resultsQuery(req.query);
  const f = subjectFilter(req.admin, 'e.subject_id');
  const scoped = f.clause ? query.replace(' ORDER BY', f.clause + ' ORDER BY') : query;
  const allParams = [...params, ...f.params];
  // Opt-in pagination (same contract as /students): results grow every
  // exam for years, so callers can page instead of downloading all
  // history. Without page/pageSize the full list is returned as before.
  if (req.query.page !== undefined || req.query.pageSize !== undefined) {
    const total = db.prepare(`SELECT COUNT(*) AS c FROM (${scoped})`).get(...allParams).c;
    const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 50));
    const page = Math.min(Math.max(1, Math.ceil(total / pageSize)),
      Math.max(1, parseInt(req.query.page, 10) || 1));
    const rows = db.prepare(`${scoped} LIMIT ? OFFSET ?`)
      .all(...allParams, pageSize, (page - 1) * pageSize);
    return res.json({ results: rows, total, page, pageSize });
  }
  const rows2 = db.prepare(scoped).all(...allParams);
  res.json({ results: rows2, total: rows2.length, page: null, pageSize: null });
});

// Results for one exam, with attendance (who took it vs who didn't, if class-scoped)
router.get('/exam/:examId', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;

  const results = db
    .prepare(
      `SELECT a.*, st.admission_number, st.surname, st.first_name, st.other_name, c.name as class_name, kd.system_number
       FROM exam_attempts a JOIN students st ON st.id = a.student_id LEFT JOIN classes c ON c.id = st.class_id
       LEFT JOIN kiosk_devices kd ON kd.device_id = COALESCE(a.device_id, (
      SELECT sa.device_id FROM seating_assignments sa
      JOIN seating_plans sp ON sp.id = sa.plan_id
      WHERE sp.exam_id = a.exam_id AND sa.student_id = a.student_id
      ORDER BY sp.id DESC LIMIT 1))
       WHERE a.exam_id = ? AND a.status IN ('submitted','auto_submitted') ORDER BY a.percentage DESC`
    )
    .all(req.params.examId);

  // Marking-pending attempts have provisional percentages (row shows —),
  // so they stay out of average/highest/pass-fail until marked.
  const scored = results.filter((r) => r.marking_status !== 'pending');
  const stats = {
    totalAttempts: results.length,
    scoredAttempts: scored.length,
    markingPending: results.length - scored.length,
    highest: scored.length ? Math.max(...scored.map((r) => r.percentage)) : 0,
    lowest: scored.length ? Math.min(...scored.map((r) => r.percentage)) : 0,
    average: scored.length ? Math.round((scored.reduce((sum, r) => sum + r.percentage, 0) / scored.length) * 100) / 100 : 0,
    passCount: scored.filter((r) => r.passed).length,
    failCount: scored.filter((r) => !r.passed).length,
  };

  // Attendance: eligible students (matching exam's class, or all if class-agnostic) who did NOT attempt
  let eligible;
  if (exam.class_id) {
    eligible = db.prepare('SELECT id, admission_number, surname, first_name FROM students WHERE active = 1 AND class_id = ?').all(exam.class_id);
  } else {
    // Class-agnostic: eligible = students on the locked seating plan,
    // never every student in the system.
    eligible = db.prepare(
      `SELECT DISTINCT st.id, st.admission_number, st.surname, st.first_name
       FROM seating_assignments sa
       JOIN seating_plans sp ON sp.id = sa.plan_id AND sp.status = 'locked'
       JOIN students st ON st.id = sa.student_id AND st.active = 1
       WHERE sp.exam_id = ?`
    ).all(req.params.examId);
  }
  // Any attempt (incl. in-progress) counts as attempted.
  const attemptedIds = new Set(
    db.prepare('SELECT DISTINCT student_id FROM exam_attempts WHERE exam_id = ?').all(req.params.examId).map((r) => r.student_id)
  );
  const absentees = eligible.filter((s) => !attemptedIds.has(s.id));

  res.json({ exam, results, stats, absentees });
});

// Reset (delete) a result so student can be re-marked / retake
router.delete('/attempt/:attemptId', requireFacultyScope, (req, res) => {
  const attempt = db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(req.params.attemptId);
  if (!attempt) return res.status(404).json({ error: 'Result not found.' });
  if (!examOr403(req, res, attempt.exam_id)) return;
  db.prepare('DELETE FROM exam_attempts WHERE id = ?').run(req.params.attemptId);
  logActivity('admin', 'RESULT_DELETED', `attempt=${req.params.attemptId}`, req.ip);
  res.json({ message: 'Result deleted.' });
});

// Export results (for a given exam) to Excel
router.get('/exam/:examId/export/excel', async (req, res) => {
  const exam = db.prepare('SELECT e.*, s.name as subject_name FROM exams e LEFT JOIN subjects s ON s.id=e.subject_id WHERE e.id = ?').get(req.params.examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;

  const results = db
    .prepare(
      `SELECT a.*, st.admission_number, st.surname, st.first_name, st.other_name, c.name as class_name, kd.system_number
       FROM exam_attempts a JOIN students st ON st.id = a.student_id LEFT JOIN classes c ON c.id = st.class_id
       LEFT JOIN kiosk_devices kd ON kd.device_id = COALESCE(a.device_id, (
      SELECT sa.device_id FROM seating_assignments sa
      JOIN seating_plans sp ON sp.id = sa.plan_id
      WHERE sp.exam_id = a.exam_id AND sa.student_id = a.student_id
      ORDER BY sp.id DESC LIMIT 1))
       WHERE a.exam_id = ? AND a.status IN ('submitted','auto_submitted') ORDER BY st.admission_number`
    )
    .all(req.params.examId);

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Results');
  sheet.columns = [
    { header: 'Admission No.', key: 'admission_number', width: 18 },
    { header: 'Surname', key: 'surname', width: 18 },
    { header: 'First Name', key: 'first_name', width: 18 },
    { header: 'Class', key: 'class_name', width: 12 },
    { header: 'Assigned System', key: 'system_number', width: 16 },
    { header: 'Score', key: 'score', width: 10 },
    { header: 'Total Questions', key: 'total_questions', width: 16 },
    { header: 'Correct', key: 'correct_count', width: 10 },
    { header: 'Wrong', key: 'wrong_count', width: 10 },
    { header: 'Skipped', key: 'skipped_count', width: 10 },
    { header: 'Percentage', key: 'percentage', width: 12 },
    { header: 'Result', key: 'result', width: 10 },
    { header: 'Marking', key: 'marking_status', width: 14 },
    { header: 'Submitted At', key: 'submitted_at', width: 20 },
  ];
  sheet.getRow(1).font = { bold: true };

  results.forEach((r) => {
    sheet.addRow({
      admission_number: r.admission_number,
      surname: r.surname,
      first_name: r.first_name,
      class_name: r.class_name,
      system_number: r.system_number || '',
      score: r.score,
      total_questions: r.total_questions,
      correct_count: r.correct_count,
      wrong_count: r.wrong_count,
      skipped_count: r.skipped_count,
      percentage: r.percentage,
      result: r.marking_status === 'pending' ? 'MARKING PENDING' : r.passed ? 'PASS' : 'FAIL',
      marking_status: r.marking_status || 'not_required',
      submitted_at: formatLocalDateTime(r.submitted_at),
    });
  });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${exam.title.replace(/[^a-z0-9]/gi, '_')}_results.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
});

// Export results (for a given exam) to PDF
router.get('/exam/:examId/export/pdf', (req, res) => {
  const exam = db.prepare('SELECT e.*, s.name as subject_name FROM exams e LEFT JOIN subjects s ON s.id=e.subject_id WHERE e.id = ?').get(req.params.examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;

  const results = db
    .prepare(
      `SELECT a.*, st.admission_number, st.surname, st.first_name, st.other_name, c.name as class_name, kd.system_number
       FROM exam_attempts a JOIN students st ON st.id = a.student_id LEFT JOIN classes c ON c.id = st.class_id
       LEFT JOIN kiosk_devices kd ON kd.device_id = COALESCE(a.device_id, (
      SELECT sa.device_id FROM seating_assignments sa
      JOIN seating_plans sp ON sp.id = sa.plan_id
      WHERE sp.exam_id = a.exam_id AND sa.student_id = a.student_id
      ORDER BY sp.id DESC LIMIT 1))
       WHERE a.exam_id = ? AND a.status IN ('submitted','auto_submitted') ORDER BY st.admission_number`
    )
    .all(req.params.examId);

  const doc = new PDFDocument({ margin: 40, size: 'A4' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${exam.title.replace(/[^a-z0-9]/gi, '_')}_results.pdf"`);
  doc.pipe(res);

  doc.fontSize(16).text(`${exam.title} - Results`, { align: 'center' });
  doc.fontSize(10).fillColor('#555').text(`Subject: ${exam.subject_name || '-'}    Pass Mark: ${exam.pass_mark_percent}%`, { align: 'center' });
  doc.moveDown(1.5);

  const startX = 40;
  let y = doc.y;
  const colWidths = [85, 130, 70, 55, 55, 45, 55];
  const headers = ['Roll No.', 'Student Name', 'System', 'Correct', 'Wrong/Skip', '%', 'Result'];

  doc.fontSize(9).fillColor('#000');
  headers.forEach((h, i) => {
    doc.text(h, startX + colWidths.slice(0, i).reduce((a, b) => a + b, 0), y, { width: colWidths[i], continued: false });
  });
  y += 16;
  doc.moveTo(startX, y - 4).lineTo(startX + colWidths.reduce((a, b) => a + b, 0), y - 4).stroke();

  results.forEach((r) => {
    if (y > 760) {
      doc.addPage();
      y = 40;
    }
    const row = [
      r.admission_number,
      `${r.surname} ${r.first_name}${r.other_name ? ' ' + r.other_name : ''}`,
      r.system_number || '-',
      `${r.correct_count}/${r.total_questions}`,
      `${r.wrong_count}/${r.skipped_count ?? 0}`,
      `${r.percentage}%`,
      r.marking_status === 'pending' ? 'PENDING' : r.passed ? 'PASS' : 'FAIL',
    ];
    row.forEach((val, i) => {
      doc.text(String(val), startX + colWidths.slice(0, i).reduce((a, b) => a + b, 0), y, { width: colWidths[i] });
    });
    y += 16;
  });

  doc.end();
});

// Admin/teacher read-only attempt review
router.get('/attempt/:attemptId/review', (req, res) => {
  const attempt = db.prepare(
    `SELECT a.*, st.admission_number, st.surname, st.first_name, st.other_name,
            e.title as exam_title, e.negative_marking, e.results_visibility, e.results_published, e.pass_mark_percent
     FROM exam_attempts a
     JOIN students st ON st.id = a.student_id
     JOIN exams e ON e.id = a.exam_id
     WHERE a.id = ?`
  ).get(req.params.attemptId);
  if (!attempt) return res.status(404).json({ error: 'Attempt not found.' });
  if (!examOr403(req, res, attempt.exam_id)) return;

  // Viewing correct answers for manual-visibility exams is an elevated
  // operation. After faculty role consolidation, this must be enforced by
  // role, not by ad-hoc req.admin.role === 'admin'.
  const resultsVisible = attempt.results_visibility === 'immediate' || !!attempt.results_published;
  const canSeeCorrect = req.admin.role === 'admin' || resultsVisible;

  const questionIds = JSON.parse(attempt.question_order || '[]');
  const snap = snapshotForAttempt(attempt);
  const qAt = questionSource(snap ? snap.payload : null);
  const marksByQ = marksSource(snap ? snap.payload : null, attempt.exam_id);
  const answers = db.prepare('SELECT * FROM attempt_answers WHERE attempt_id = ?').all(attempt.id);
  const ansMap = {};
  for (const a of answers) ansMap[a.question_id] = a;

  const questions = questionIds.map((qid) => {
    const q = qAt(qid);
    if (!q) return null;
    const ans = ansMap[qid];
    const maxMarks = marksByQ[qid] || 1;
    const descriptive = (q.question_type || 'mcq') === 'descriptive';
    let awarded = 0;
    let status = 'unanswered';
    if (descriptive) {
      if (ans && ans.manual_marks !== null && ans.manual_marks !== undefined) {
        awarded = ans.manual_marks; status = 'marked';
      } else status = ans && ans.text_answer && ans.text_answer.trim() ? 'marking_pending' : 'unanswered';
    } else if (ans && ans.selected_option) {
      if (q.correct_option === ans.selected_option) { awarded = maxMarks; status = 'correct'; }
      else { status = 'incorrect'; if (attempt.negative_marking) awarded = -maxMarks; }
    }
    const item = {
      question_id: q.id,
      question_text: q.question_text,
      question_type: descriptive ? 'descriptive' : 'mcq',
      options: descriptive ? {} : { A: q.option_a, B: q.option_b, C: q.option_c, D: q.option_d },
      student_answer: ans ? ans.selected_option : null,
      text_answer: ans ? ans.text_answer || '' : '',
      manual_marks: ans ? ans.manual_marks : null,
      manual_feedback: ans ? ans.manual_feedback || null : null,
      marked_at: ans ? ans.marked_at || null : null,
      is_flagged: ans ? !!ans.is_flagged : false,
      awarded_marks: awarded,
      max_marks: maxMarks,
      status,
    };
    if (descriptive) item.model_answer = q.model_answer || null;
    else if (canSeeCorrect) item.correct_option = q.correct_option;
    return item;
  }).filter(Boolean);

  logActivity(req.admin.username || 'admin', 'ATTEMPT_REVIEW_VIEWED', `attempt=${attempt.id}`, req.ip);

  res.json({
    attempt: {
      id: attempt.id,
      student: { id: attempt.student_id, admission_number: attempt.admission_number, surname: attempt.surname, first_name: attempt.first_name, other_name: attempt.other_name },
      exam: { id: attempt.exam_id, title: attempt.exam_title },
      status: attempt.status,
      started_at: attempt.started_at,
      submitted_at: attempt.submitted_at,
      score: attempt.score,
      total_questions: attempt.total_questions,
      correct_count: attempt.correct_count,
      wrong_count: attempt.wrong_count,
      skipped_count: attempt.skipped_count,
      percentage: attempt.percentage,
      passed: !!attempt.passed,
      tab_switch_count: attempt.tab_switch_count,
      negative_marking: !!attempt.negative_marking,
      marking_status: attempt.marking_status || 'not_required',
      total_marks: attempt.total_marks,
    },
    questions,
    can_see_correct: canSeeCorrect,
  });
});


// ---------------- Manual marking (descriptive) ----------------
// Teacher awards marks per descriptive answer; totals, percentage and
// pass/fail are recomputed with the same scoreAttempt used at submit,
// so MCQ marks are never disturbed. Faculty scope: a teacher marks only
// their assigned subjects' exams (examOr403). Re-marking is allowed and
// audit-logged; if a certificate was already issued it keeps its signed
// values and must be reissued (same rule as answer-key regrade).
// Completing marking on an ended exam auto-generates the certificate
// (End Exam could not, while marking was pending).
router.post('/attempt/:attemptId/mark', async (req, res) => {
  const attempt = db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(req.params.attemptId);
  if (!attempt) return res.status(404).json({ error: 'Attempt not found.' });
  const exam = examOr403(req, res, attempt.exam_id);
  if (!exam) return;
  if (!['submitted', 'auto_submitted'].includes(attempt.status)) {
    return res.status(409).json({ error: 'This attempt has not been submitted yet.' });
  }
  const marks = req.body && req.body.marks;
  if (!Array.isArray(marks) || marks.length === 0) {
    return res.status(400).json({ error: 'marks array is required: [{ questionId, marks, feedback }].' });
  }
  const snap = snapshotForAttempt(attempt);
  const payload = snap ? snap.payload : null;
  const qAt = questionSource(payload);
  const marksByQ = marksSource(payload, attempt.exam_id);
  const answers = db.prepare('SELECT * FROM attempt_answers WHERE attempt_id = ?').all(attempt.id);
  const ansByQ = new Map(answers.map((a) => [a.question_id, a]));

  // Validate everything before writing anything.
  const seen = new Set();
  for (const entry of marks) {
    const qid = Number(entry && entry.questionId);
    const value = Number(entry && entry.marks);
    if (!Number.isInteger(qid) || seen.has(qid)) {
      return res.status(400).json({ error: `Invalid or duplicate questionId: ${entry && entry.questionId}` });
    }
    seen.add(qid);
    const q = qAt(qid);
    if (!q || !ansByQ.has(qid)) return res.status(400).json({ error: `Question ${qid} is not part of this attempt.` });
    if ((q.question_type || 'mcq') !== 'descriptive') {
      return res.status(400).json({ error: `Question ${qid} is MCQ and is auto-marked; only descriptive answers are marked manually.` });
    }
    const max = marksByQ[qid] || 1;
    if (!Number.isFinite(value) || value < 0 || value > max) {
      return res.status(400).json({ error: `Marks for question ${qid} must be between 0 and ${max}.` });
    }
    if (entry.feedback !== undefined && entry.feedback !== null && String(entry.feedback).length > 1000) {
      return res.status(400).json({ error: 'Feedback is too long (1,000 characters maximum).' });
    }
  }

  const updated = db.transaction(() => {
    const upd = db.prepare(
      `UPDATE attempt_answers SET manual_marks = ?, manual_feedback = ?, marked_by = ?, marked_at = datetime('now')
       WHERE attempt_id = ? AND question_id = ?`
    );
    for (const entry of marks) {
      upd.run(Number(entry.marks),
        entry.feedback ? String(entry.feedback).trim().slice(0, 1000) : null,
        req.admin.id, attempt.id, Number(entry.questionId));
    }
    const freshAnswers = db.prepare('SELECT * FROM attempt_answers WHERE attempt_id = ?').all(attempt.id);
    const m = scoreAttempt({
      answers: freshAnswers,
      questionAt: qAt,
      marksByQuestion: marksByQ,
      examCfg: payload ? payload.exam
        : { adaptive: !!exam.adaptive, negative_marking: !!exam.negative_marking, pass_mark_percent: exam.pass_mark_percent },
    });
    db.prepare(
      `UPDATE exam_attempts SET score = ?, total_questions = ?, correct_count = ?, wrong_count = ?,
       skipped_count = ?, percentage = ?, passed = ?, total_marks = ?, marking_status = ? WHERE id = ?`
    ).run(m.score, m.total, m.correct, m.wrong, m.skipped, m.percentage, m.passed,
      m.totalMarks, m.markingStatus, attempt.id);
    return m;
  })();

  const issuedCert = db.prepare(
    `SELECT id FROM certificates WHERE attempt_id = ? AND status = 'issued'`
  ).get(attempt.id);
  // Marking complete on an ended exam auto-generates the certificate:
  // End Exam already issued for everyone whose marking was not pending,
  // so this student must not wait for a second manual Certificates
  // visit. Same eligibility as everywhere (passed, non-practice,
  // idempotent — an issued certificate is never regenerated here;
  // re-marking after issue still needs an explicit reissue so the
  // signed values never change silently). Before End Exam nothing is
  // issued: End Exam generates it then.
  let certificate = null;
  let certificateError = null;
  if (updated.markingStatus === 'complete' && !issuedCert
      && exam.flow_state === 'ended' && !exam.is_practice && updated.passed) {
    try {
      const result = await require('./certificates')
        .generateCertificatesForExam(attempt.exam_id, req.admin.id,
          { attemptIds: [attempt.id] });
      certificate = result.generated[0] || null;
      if (!certificate && result.failed.length) {
        certificateError = result.failed[0].reason;
      }
      if (certificate) {
        logActivity(req.admin.username || 'admin', 'CERTIFICATES_GENERATED',
          `exam=${attempt.exam_id} generated=1 skipped=${result.skipped.length} `
          + `failed=${result.failed.length} auto=marking-complete attempt=${attempt.id}`, req.ip);
      }
    } catch (e) {
      certificateError = e.message;
    }
  }
  logActivity(req.admin.username || 'admin', 'MANUAL_MARKING',
    `attempt=${attempt.id} exam=${attempt.exam_id} marked=${marks.map((e) => `${e.questionId}:${e.marks}`).join(',')} `
    + `score=${updated.score}/${updated.totalMarks} marking=${updated.markingStatus}`
    + (issuedCert ? ' certificate_already_issued=reissue_required' : '')
    + (certificate ? ` certificate_generated=${certificate.certificate_number}` : '')
    + (certificateError ? ` certificate_failed=${certificateError}` : ''), req.ip);
  res.json({
    ok: true,
    score: updated.score, totalMarks: updated.totalMarks,
    percentage: updated.percentage, passed: !!updated.passed,
    markingStatus: updated.markingStatus, pendingMarking: updated.pendingMarking,
    certificateAlreadyIssued: !!issuedCert,
    certificateGenerated: !!certificate,
    certificateNumber: certificate ? certificate.certificate_number : null,
    certificateError,
    message: updated.markingStatus === 'pending'
      ? `Marks saved. ${updated.pendingMarking} descriptive answer(s) still to mark for this student.`
      : issuedCert
        ? 'Marking complete. A certificate was already issued with the old score — reissue it from Certificates.'
        : certificate
          ? 'Marking complete. Certificate generated automatically.'
          : certificateError
            ? `Marking complete, but certificate generation failed (${certificateError}) — generate it from Certificates.`
            : exam.is_practice
              ? 'Marking complete. Practice exam — no certificate.'
              : !updated.passed
                ? 'Marking complete. Final score updated — no certificate (student did not pass).'
                : exam.flow_state !== 'ended'
                  ? 'Marking complete. Certificate will be generated automatically when the exam ends.'
                  : 'Marking complete. Final score updated.',
  });
});

// ---------------- Item analysis + regrade ----------------
// How each question performed: facility (% correct) and option spread.
// Questions almost everyone gets wrong (or right) are flagged for review.
router.get('/exam/:examId/item-analysis', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;
  const attempts = db.prepare(
    "SELECT * FROM exam_attempts WHERE exam_id = ? AND status IN ('submitted','auto_submitted')"
  ).all(req.params.examId);
  const answerRows = db.prepare(
    `SELECT aa.attempt_id, aa.question_id, aa.selected_option, aa.text_answer, aa.manual_marks FROM attempt_answers aa
     JOIN exam_attempts a ON a.id = aa.attempt_id
     WHERE a.exam_id = ? AND a.status IN ('submitted','auto_submitted')`
  ).all(req.params.examId);
  const attemptScores = new Map(attempts.map((a) => [a.id, Number(a.score) || 0]));
  // Question facts prefer each attempt's release snapshot (immutable key,
  // difficulty, text); legacy attempts fall back to the live rows.
  const facts = new Map();
  const liveRows = db.prepare('SELECT id, question_text, difficulty, correct_option, question_type FROM questions').all();
  const liveById = new Map(liveRows.map((q) => [q.id, q]));
  for (const att of attempts) {
    const snap = snapshotForAttempt(att);
    if (!snap) continue;
    for (const q of snap.payload.questions) {
      if (!facts.has(q.id)) facts.set(q.id, { question_id: q.id, question_text: q.question_text, difficulty: q.difficulty, correct_option: q.correct_option, question_type: q.question_type || 'mcq', max_marks: q.marks || 1 });
    }
  }
  for (const [qid, q] of liveById) {
    if (!facts.has(qid)) facts.set(qid, { question_id: qid, question_text: q.question_text, difficulty: q.difficulty, correct_option: q.correct_option, question_type: q.question_type || 'mcq', max_marks: 1 });
  }
  const agg = new Map();
  const bucket = (qid) => {
    if (!agg.has(qid)) {
      const f = facts.get(qid) || { question_id: qid, question_text: '(missing)', difficulty: null, correct_option: null };
      agg.set(qid, { ...f, served: 0, correct: 0, skipped: 0, opt_a: 0, opt_b: 0, opt_c: 0, opt_d: 0, pairs: [], marked: 0, manual_total: 0 });
    }
    return agg.get(qid);
  };
  for (const r of answerRows) {
    const b = bucket(r.question_id);
    b.served++;
    if (b.question_type === 'descriptive') {
      if (!r.text_answer || !String(r.text_answer).trim()) b.skipped++;
      if (r.manual_marks !== null && r.manual_marks !== undefined) {
        b.marked++; b.manual_total += Number(r.manual_marks) || 0;
      }
      continue;
    }
    const isCorrect = r.selected_option === b.correct_option;
    if (isCorrect) b.correct++;
    if (!r.selected_option) b.skipped++;
    if (r.selected_option === 'A') b.opt_a++;
    if (r.selected_option === 'B') b.opt_b++;
    if (r.selected_option === 'C') b.opt_c++;
    if (r.selected_option === 'D') b.opt_d++;
    // Item score (1 = correct, 0 = not) against the attempt's total score,
    // used for the point-biserial discrimination index.
    const total = attemptScores.get(r.attempt_id);
    if (total !== undefined) b.pairs.push([isCorrect ? 1 : 0, total]);
  }
  // Pearson correlation between item score and total score. Returns null when
  // the sample is too small or either value has no variance (for example, a
  // question every student got right).
  const discriminationIndex = (pairs) => {
    const n = pairs.length;
    if (n < 5) return null;
    let sx = 0; let sy = 0; let sxx = 0; let syy = 0; let sxy = 0;
    for (const [x, y] of pairs) {
      sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    }
    const denom = Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy));
    if (!denom) return null;
    return Math.round(((n * sxy - sx * sy) / denom) * 100) / 100;
  };
  const discriminationLabel = (idx) => {
    if (idx === null) return null;
    if (idx >= 0.4) return 'very_good';
    if (idx >= 0.3) return 'good';
    if (idx >= 0.2) return 'fair';
    return 'poor';
  };
  const items = [...agg.values()].map(({ pairs, manual_total, ...r }) => {
    const descriptive = r.question_type === 'descriptive';
    // Descriptive facility = average awarded marks as % of max, over
    // marked answers only; discrimination/key flags are MCQ concepts.
    const facility = descriptive
      ? (r.marked ? Math.round((manual_total / (r.marked * (r.max_marks || 1))) * 1000) / 10 : 0)
      : (r.served ? Math.round((r.correct / r.served) * 1000) / 10 : 0);
    const discrimination = descriptive ? null : discriminationIndex(pairs);
    return {
      ...r,
      facility_percent: facility,
      discrimination,
      discrimination_label: discriminationLabel(discrimination),
      flag: descriptive ? null
        : r.served >= 5 && facility < 20 ? 'very_hard_or_wrong_key'
        : r.served >= 5 && facility > 95 ? 'very_easy' : null,
    };
  }).sort((a, b) => a.question_id - b.question_id);
  res.json({ exam: { id: exam.id, title: exam.title }, items });
});

// Correct an answer key after the exam and regrade every submitted
// attempt. Admin-only, reason mandatory, fully audit-logged. Certificates
// already issued keep their signed values; reissue if scores change.
router.post('/exam/:examId/regrade', requireFacultyScope, (req, res) => {
  const { questionId, correctOption, reason } = req.body || {};
  if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'A reason is required.' });
  if (!['A', 'B', 'C', 'D'].includes(String(correctOption || '').toUpperCase())) {
    return res.status(400).json({ error: 'correctOption must be A, B, C, or D.' });
  }
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;
  const question = db.prepare('SELECT * FROM questions WHERE id = ?').get(questionId);
  if (!question) return res.status(404).json({ error: 'Question not found.' });
  if ((question.question_type || 'mcq') === 'descriptive') {
    return res.status(400).json({ error: 'Descriptive questions have no answer key. Adjust marks in Results → Review → Mark instead.' });
  }

  const { pointsFor } = require('../utils/adaptive');
  const regrade = db.transaction(() => {
    db.prepare('UPDATE questions SET correct_option = ?, updated_at = datetime(\'now\') WHERE id = ?')
      .run(String(correctOption).toUpperCase(), questionId);
    // Correct every release snapshot for this exam too, so rescoring uses
    // the corrected key even for attempts bound to the frozen question set.
    applyKeyCorrection(req.params.examId, questionId, String(correctOption).toUpperCase());
    const attempts = db.prepare(
      "SELECT * FROM exam_attempts WHERE exam_id = ? AND status IN ('submitted','auto_submitted')"
    ).all(req.params.examId);
    let changed = 0;
    for (const attempt of attempts) {
      const answers = db.prepare('SELECT * FROM attempt_answers WHERE attempt_id = ?').all(attempt.id);
      const snap = snapshotForAttempt(attempt);
      const payload = snap ? snap.payload : null;
      const m = scoreAttempt({
        answers,
        questionAt: questionSource(payload),
        marksByQuestion: marksSource(payload, attempt.exam_id),
        examCfg: payload ? payload.exam : { adaptive: !!exam.adaptive, negative_marking: !!exam.negative_marking, pass_mark_percent: exam.pass_mark_percent },
      });
      if (m.score !== attempt.score || m.passed !== attempt.passed) changed++;
      db.prepare(
        `UPDATE exam_attempts SET score = ?, total_questions = ?, correct_count = ?, wrong_count = ?, skipped_count = ?,
         percentage = ?, passed = ?, total_marks = ?, marking_status = ? WHERE id = ?`
      ).run(m.score, m.total, m.correct, m.wrong, m.skipped, m.percentage, m.passed,
        m.totalMarks, m.markingStatus, attempt.id);
    }
    return { attempts: attempts.length, changed };
  });
  const result = regrade();
  logActivity(req.admin.username, 'ANSWER_KEY_REGRADE',
    `exam=${req.params.examId} question=${questionId} new_key=${String(correctOption).toUpperCase()} changed=${result.changed} reason=${String(reason).trim()}`, req.ip);
  res.json({ ok: true, ...result });
});

module.exports = router;
