const express = require('express');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { autoLaunchKiosks, startKiosksForPlan } = require('../utils/kioskLaunch');
const { seatingDevices, seatingShortageMessage } = require('../utils/labDevices');
const { ensureSnapshot, invalidateUnboundSnapshots } = require('../utils/examSnapshot');
const { assignedSubjectIds, canAccessSubject, requireExamAccess, requireSubjectAccess } = require('../utils/facultyScope');
const { sanitizeText } = require('../utils/sanitize');
const labReadiness = require('../services/labReadiness');

// Auto backup around Start/End Exam: fired, never awaited, so a slow or
// failing backup can never block or break the exam transition. The backup
// itself logs success/failure to the activity log (see labReadiness).
function fireAutoBackup(reason, exam, req) {
  if (!labReadiness.autoBackupEnabled()) {
    return { attempted: false, status: 'skipped_disabled', reason };
  }
  try {
    const pending = labReadiness.autoBackup({
      db, dataDir: db.DATA_DIR, reason, examId: exam.id,
      actor: (req.admin && req.admin.username) || 'admin', ip: req.ip, logActivity,
    });
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    return { attempted: true, status: 'started', reason };
  } catch (e) {
    console.error('Auto backup could not start:', e.message);
    return { attempted: true, status: 'failed_to_start', reason };
  }
}
const { analyzeQuestions } = require('../utils/questionQuality');
const { presenceCounts } = require('../utils/presence');
const { localDateString } = require('../utils/dateTime');

// Non-blocking duplicate/difficulty warnings for an exam's question pool.
function poolQuality(examId, adaptive) {
  const rows = db.prepare(
    `SELECT q.id, q.question_text, q.difficulty FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ?`
  ).all(examId);
  return analyzeQuestions(rows, { adaptive: !!adaptive });
}

const router = express.Router();
router.use(requireAdmin);

// Faculty subject scoping: a teacher assigned subjects can only touch
// exams of those subjects (list is filtered, single-exam routes 403).
router.use((req, res, next) => {
  const match = req.path.match(/^\/(\d+)(\/|$)/);
  if (match) {
    const exam = db.prepare('SELECT id, subject_id FROM exams WHERE id = ?').get(match[1]);
    if (exam && !requireExamAccess(req, res, exam)) return;
  }
  next();
});

// One shared lab runs one exam at a time. Another exam may be prepared
// (Draft/Seating Published), but kiosks cannot open for two exams.
function otherRunningExam(examId) {
  return db.prepare(
    `SELECT id, title, flow_state FROM exams
     WHERE id != ? AND flow_state IN ('kiosk_lobby','live') ORDER BY id LIMIT 1`
  ).get(examId);
}
function rejectIfLabBusy(req, res, examId) {
  const other = otherRunningExam(examId);
  if (!other) return false;
  res.status(409).json({
    error: `Lab is busy: "${other.title}" is ${other.flow_state === 'live' ? 'Live' : 'in Kiosk Lobby'}. End/stop that exam before opening kiosks for another exam.`,
    runningExamId: other.id,
  });
  return true;
}

function validateQuestionPool(questionIds, subjectId, classId) {
  if (!Array.isArray(questionIds) || questionIds.length === 0) return null;
  const seen = new Set();
  for (const raw of questionIds) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id < 1) {
      return `Invalid question ID: ${raw}`;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const q = db.prepare('SELECT id, subject_id, class_id FROM questions WHERE id = ?').get(id);
    if (!q) return `Question ${id} does not exist.`;
    if (Number(q.subject_id) !== Number(subjectId)) {
      return `Question ${id} does not belong to the selected subject.`;
    }
    if (classId) {
      if (q.class_id !== null && Number(q.class_id) !== Number(classId)) {
        return `Question ${id} does not belong to the selected class.`;
      }
    }
  }
  return null;
}

// Question delivery: 'same' = every student gets the identical set;
// 'random' = each student gets a random subset (num_questions) drawn
// from the selected pool at attempt start. Random requires equal marks
// per question so every student's total marks are identical, and is
// incompatible with adaptive (which already personalises per student).
function validateDelivery({ question_delivery, adaptive, numQuestions, questionIds, marksById }) {
  const delivery = question_delivery || 'same';
  if (!['same', 'random'].includes(delivery)) return "question_delivery must be 'same' or 'random'.";
  if (delivery === 'random' && adaptive) return 'Random questions per student cannot be combined with Adaptive difficulty. Choose one.';
  if (delivery === 'random' && Array.isArray(questionIds) && questionIds.length) {
    if (numQuestions > questionIds.length) return `Questions per student (${numQuestions}) cannot exceed the selected pool (${questionIds.length}). Select more questions or reduce per-student count.`;
    const marks = questionIds.map((id) => (marksById && marksById[String(id)] !== undefined ? marksById[String(id)] : 1));
    if (new Set(marks).size > 1) return 'Random delivery needs equal marks for every pool question, so all students have the same total marks.';
  }
  return null;
}

// Adaptive delivery steps MCQ difficulty per answer; a descriptive
// question has no key to step on and needs manual marking, so the two
// cannot combine. Random delivery is fine (equal-marks rule applies).
function validateAdaptivePool(adaptive, questionIds) {
  if (!adaptive || !Array.isArray(questionIds) || !questionIds.length) return null;
  const placeholders = questionIds.map(() => '?').join(',');
  const row = db.prepare(
    `SELECT COUNT(*) AS c FROM questions WHERE id IN (${placeholders}) AND question_type = 'descriptive'`
  ).get(...questionIds.map(Number));
  return row.c > 0
    ? 'Adaptive difficulty works with MCQ questions only. Remove descriptive questions or turn Adaptive off.'
    : null;
}

function examRow(e) {
  return {
    ...e,
    shuffle_questions: !!e.shuffle_questions,
    shuffle_options: !!e.shuffle_options,
    is_published: !!e.is_published,
    is_released: !!e.is_released,
    released_at: e.released_at || null,
    results_published: !!e.results_published,
    adaptive: !!e.adaptive,
    is_practice: !!e.is_practice,
    flow_state: e.flow_state || (e.is_released ? 'live' : e.is_published ? 'seating_published' : 'draft'),
    seating_locked: !!e.seating_locked,
    seated_count: e.seated_count ?? 0,
    is_paused: !!e.paused_at,
    paused_at: e.paused_at || null,
    pause_reason: e.pause_reason || null,
  };
}

// List all exams (admin view - includes unpublished)
router.get('/', (req, res) => {
  const rows = db
    .prepare(
      `SELECT e.*, s.name as subject_name, c.name as class_name,
        (SELECT GROUP_CONCAT(COALESCE(NULLIF(a.full_name, ''), a.username), ', ')
           FROM faculty_subjects fs JOIN admin a ON a.id = fs.admin_id
          WHERE fs.subject_id = e.subject_id AND a.active = 1 AND a.role != 'admin') as faculty_label,
        (SELECT COUNT(*) FROM exam_questions eq WHERE eq.exam_id = e.id) as pool_size,
        (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id) as attempt_count,
        (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id
          AND a.status IN ('submitted','auto_submitted')) as submitted_attempt_count,
        (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id
          AND a.status IN ('submitted','auto_submitted') AND a.passed = 1
          AND COALESCE(a.marking_status, '') <> 'pending') as certificate_eligible_count,
        (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id
          AND a.status IN ('submitted','auto_submitted') AND a.passed = 1
          AND COALESCE(a.marking_status, '') <> 'pending'
          AND NOT EXISTS (SELECT 1 FROM certificates cert
            WHERE cert.attempt_id = a.id AND cert.status = 'issued')) as certificate_missing_count,
        (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id
          AND a.status IN ('submitted','auto_submitted')
          AND a.marking_status = 'pending') as certificate_pending_marking_count,
        EXISTS(SELECT 1 FROM seating_plans sp WHERE sp.exam_id = e.id AND sp.status = 'locked') as seating_locked,
        (SELECT COUNT(*) FROM seating_assignments sa JOIN seating_plans sp2 ON sp2.id = sa.plan_id
          WHERE sp2.exam_id = e.id AND sp2.status = 'locked') as seated_count
       FROM exams e
       LEFT JOIN subjects s ON s.id = e.subject_id
       LEFT JOIN classes c ON c.id = e.class_id
       ORDER BY e.scheduled_date DESC, e.scheduled_time DESC`
    )
    .all();
  const scope = assignedSubjectIds(req.admin);
  const visible = scope === null ? rows : rows.filter((e) => scope.includes(e.subject_id));
  res.json({ exams: visible.map(examRow) });
});

router.get('/:id', (req, res) => {
  const exam = db
    .prepare(
      `SELECT e.*, s.name as subject_name, c.name as class_name,
        (SELECT GROUP_CONCAT(COALESCE(NULLIF(a.full_name, ''), a.username), ', ')
           FROM faculty_subjects fs JOIN admin a ON a.id = fs.admin_id
          WHERE fs.subject_id = e.subject_id AND a.active = 1 AND a.role != 'admin') as faculty_label
       FROM exams e
       LEFT JOIN subjects s ON s.id = e.subject_id LEFT JOIN classes c ON c.id = e.class_id WHERE e.id = ?`
    )
    .get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });

  const eqRows = db.prepare('SELECT question_id, marks FROM exam_questions WHERE exam_id = ?').all(req.params.id);
  const questionIds = eqRows.map((r) => r.question_id);
  const questionMarks = {};
  for (const r of eqRows) questionMarks[r.question_id] = r.marks;
  res.json({ exam: examRow(exam), questionIds, questionMarks });
});

router.post('/', (req, res) => {
  const {
    title, subject_id, class_id, session_id,
    scheduled_date, scheduled_time, duration_minutes,
    num_questions, pass_mark_percent, shuffle_questions, shuffle_options, instructions,
    results_visibility,
    question_ids, // optional explicit pool; otherwise auto-picked from subject/class on publish or here
    question_marks, // optional map: question_id -> marks
    description,
    negative_marking,
    adaptive,
    is_practice,
    subject_name,
    question_delivery,
  } = req.body;

  // Subject may be typed by name (autocomplete): reuse existing subject
  // case-insensitively, otherwise create it on save.
  let resolvedSubjectId = subject_id;
  if (!resolvedSubjectId && subject_name && String(subject_name).trim()) {
    const name = sanitizeText(String(subject_name).trim());
    const existing = db.prepare('SELECT id FROM subjects WHERE LOWER(name) = LOWER(?)').get(name);
    if (existing) resolvedSubjectId = existing.id;
    else {
      // A faculty member restricted to assigned subjects cannot invent a
      // new subject outside their assignment; admin/unrestricted can.
      if (assignedSubjectIds(req.admin) !== null) {
        return res.status(403).json({ error: 'This subject is not assigned to you. Ask the admin to assign it.' });
      }
      resolvedSubjectId = db.prepare('INSERT INTO subjects (name) VALUES (?)').run(name).lastInsertRowid;
      logActivity('admin', 'SUBJECT_CREATED', `${name} (ID ${resolvedSubjectId}) via exam creation`, req.ip);
    }
  }
  if (resolvedSubjectId && !requireSubjectAccess(req, res, resolvedSubjectId)) return;
  // Date/time of conduct are not teacher inputs: default to today/now here and
  // stamp the real conduct date/time when Start Exam is pressed.
  const now = new Date();
  const conductDate = scheduled_date || localDateString(now);
  const conductTime = scheduled_time || now.toTimeString().slice(0, 5);
  const duration = duration_minutes || 60;
  const numQuestions = num_questions || (Array.isArray(question_ids) && question_ids.length) || 20;
  if (!title || !resolvedSubjectId) {
    return res.status(400).json({ error: 'title and subject (subject_id or subject_name) are required.' });
  }
  if (!Number.isInteger(Number(duration)) || Number(duration_minutes) < 1) {
    return res.status(400).json({ error: 'duration_minutes must be a positive integer.' });
  }
  if (!Number.isInteger(Number(numQuestions)) || Number(num_questions) < 1) {
    return res.status(400).json({ error: 'num_questions must be a positive integer.' });
  }
  if (pass_mark_percent !== undefined && pass_mark_percent !== null) {
    const pm = Number(pass_mark_percent);
    if (!Number.isFinite(pm) || pm < 0 || pm > 100) {
      return res.status(400).json({ error: 'pass_mark_percent must be between 0 and 100.' });
    }
  }

  // Validate optional per-question marks: { questionId: marks }
  const marksById = {};
  if (question_marks && typeof question_marks === 'object') {
    for (const [qid, m] of Object.entries(question_marks)) {
      const n = Number(m);
      if (!Number.isInteger(n) || n < 0) {
        return res.status(400).json({ error: 'Question marks must be non-negative integers.' });
      }
      marksById[String(qid)] = n;
    }
  }

  const deliveryErr = validateDelivery({ question_delivery, adaptive, numQuestions: Number(numQuestions), questionIds: question_ids, marksById })
    || validateAdaptivePool(adaptive, question_ids);
  if (deliveryErr) return res.status(400).json({ error: deliveryErr });
  if (Array.isArray(question_ids) && question_ids.length > 0) {
    const qErr = validateQuestionPool(question_ids, resolvedSubjectId, class_id);
    if (qErr) return res.status(400).json({ error: qErr });
  }
  if (Array.isArray(question_ids) && !question_ids.length) {
    return res.status(400).json({ error: 'Select at least one question. An exam cannot have an empty question pool.' });
  }
  const uniquePool = Array.isArray(question_ids) ? [...new Set(question_ids.map(Number))] : null;
  let availablePool = uniquePool ? uniquePool.length : null;
  if (!uniquePool || !uniquePool.length) {
    let q = 'SELECT COUNT(*) AS c FROM questions WHERE subject_id = ?';
    const qp = [resolvedSubjectId];
    if (adaptive) q += " AND COALESCE(question_type,'mcq') = 'mcq'";
    if (class_id) { q += ' AND (class_id = ? OR class_id IS NULL)'; qp.push(class_id); }
    availablePool = db.prepare(q).get(...qp).c;
  }
  if (uniquePool?.length && availablePool < Number(numQuestions)) {
    return res.status(400).json({ error: `Not enough questions in the pool. Need ${numQuestions}, have ${availablePool || 0}. Add/import questions first or reduce questions per student.` });
  }

  const insertExam = db.transaction(() => {
    const result = db
      .prepare(
        `INSERT INTO exams (title, subject_id, class_id, session_id, scheduled_date, scheduled_time, duration_minutes,
          num_questions, pass_mark_percent, shuffle_questions, shuffle_options, instructions, results_visibility,
          description, negative_marking, adaptive, is_practice, question_delivery)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sanitizeText(title),
        resolvedSubjectId,
        class_id || null,
        session_id || null,
        conductDate,
        conductTime,
        duration,
        numQuestions,
        pass_mark_percent ?? 40,
        shuffle_questions === false ? 0 : 1,
        shuffle_options === false ? 0 : 1,
        sanitizeText(instructions) || null,
        results_visibility === 'immediate' ? 'immediate' : 'manual',
        sanitizeText(description) || null,
        negative_marking ? 1 : 0,
        adaptive ? 1 : 0,
        is_practice ? 1 : 0,
        question_delivery === 'random' ? 'random' : 'same'
      );

    const examId = result.lastInsertRowid;

    let pool = question_ids;
    if (!pool || pool.length === 0) {
      // Auto-pick questions matching subject (and class if given)
      let query = 'SELECT id FROM questions WHERE subject_id = ?';
      const params = [resolvedSubjectId];
      if (adaptive) query += " AND COALESCE(question_type,'mcq') = 'mcq'";
      if (class_id) {
        query += ' AND (class_id = ? OR class_id IS NULL)';
        params.push(class_id);
      }
      pool = db.prepare(query).all(...params).map((r) => r.id);
    }

    const insertEq = db.prepare('INSERT OR IGNORE INTO exam_questions (exam_id, question_id) VALUES (?, ?)');
    for (const qid of pool) insertEq.run(examId, qid);
    for (const [qid, m] of Object.entries(marksById)) {
      const row = db.prepare('SELECT id FROM exam_questions WHERE exam_id = ? AND question_id = ?').get(examId, Number(qid));
      if (row) db.prepare('UPDATE exam_questions SET marks = ? WHERE id = ?').run(m, row.id);
    }

    return examId;
  });

  let examId;
  try {
    examId = insertExam();
  } catch (e) {
    return res.status(500).json({ error: 'Failed to create exam.' });
  }
  logActivity('admin', 'EXAM_CREATED', `${title} (ID ${examId})`, req.ip);
  const quality = poolQuality(examId, adaptive);
  res.status(201).json({
    id: examId, subject_id: resolvedSubjectId, message: 'Exam created successfully.',
    quality_warnings: quality.warnings, quality,
  });
});

router.put('/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Exam not found.' });
  if (existing.is_published) {
    return res.status(400).json({ error: 'Unpublish the exam before editing it.' });
  }
  const attemptCount = db.prepare('SELECT COUNT(*) as c FROM exam_attempts WHERE exam_id = ?').get(req.params.id).c;
  if (attemptCount > 0) {
    return res.status(409).json({ error: 'This exam already has student attempts and can no longer be edited. Duplicate it to make changes.' });
  }

  const merged = { ...existing, ...req.body };
  if (Array.isArray(req.body.question_ids) && !req.body.question_ids.length) return res.status(400).json({ error: 'Select at least one question. An exam cannot have an empty question pool.' });
  const deliveryErr = validateDelivery({
    question_delivery: merged.question_delivery, adaptive: merged.adaptive,
    numQuestions: Number(merged.num_questions), questionIds: req.body.question_ids,
    marksById: req.body.question_marks || {},
  }) || validateAdaptivePool(merged.adaptive, req.body.question_ids);
  if (deliveryErr) return res.status(400).json({ error: deliveryErr });
  if (!Array.isArray(req.body.question_ids)) {
    const pool = db.prepare('SELECT COUNT(*) as c FROM exam_questions WHERE exam_id = ?').get(req.params.id).c;
    const n = Number(merged.num_questions);
    if (n > pool) return res.status(400).json({ error: `Questions per student (${n}) cannot exceed the selected pool (${pool}). Select more questions or reduce the count.` });
    if ((merged.question_delivery || 'same') === 'same' && pool > 0 && n !== pool) {
      return res.status(400).json({ error: `Same-for-all exams use the whole pool: set questions per student to ${pool} (the pool size), or edit the selected questions.` });
    }
  }
  const resultsVisibility = ['manual','immediate'].includes(req.body.results_visibility) ? req.body.results_visibility : (merged.results_visibility || 'manual');
  db.prepare(
    `UPDATE exams SET title=?, subject_id=?, class_id=?, session_id=?, scheduled_date=?, scheduled_time=?,
     duration_minutes=?, num_questions=?, pass_mark_percent=?, shuffle_questions=?, shuffle_options=?, instructions=?,
     results_visibility=?, description=?, negative_marking=?, adaptive=?, is_practice=?, question_delivery=?, updated_at=datetime('now') WHERE id=?`
  ).run(
    sanitizeText(merged.title),
    merged.subject_id,
    merged.class_id || null,
    merged.session_id || null,
    merged.scheduled_date,
    merged.scheduled_time,
    merged.duration_minutes,
    merged.num_questions,
    merged.pass_mark_percent,
    merged.shuffle_questions ? 1 : 0,
    merged.shuffle_options ? 1 : 0,
    sanitizeText(merged.instructions) || null,
    resultsVisibility,
    sanitizeText(merged.description) || null,
    merged.negative_marking ? 1 : 0,
    merged.adaptive ? 1 : 0,
    merged.is_practice ? 1 : 0,
    merged.question_delivery === 'random' ? 'random' : 'same',
    req.params.id
  );

  if (req.body.question_ids && Array.isArray(req.body.question_ids)) {
    // Validate marks up front (before any mutation) for transaction safety.
    const marksById = {};
    if (req.body.question_marks && typeof req.body.question_marks === 'object') {
      for (const [qid, m] of Object.entries(req.body.question_marks)) {
        const n = Number(m);
        if (!Number.isInteger(n) || n < 0) {
          return res.status(400).json({ error: 'Question marks must be non-negative integers.' });
        }
        marksById[String(qid)] = n;
      }
    }
    const qErr = validateQuestionPool(req.body.question_ids, merged.subject_id, merged.class_id || null);
    if (qErr) return res.status(400).json({ error: qErr });

    const tx = db.transaction(() => {
      db.prepare('DELETE FROM exam_questions WHERE exam_id = ?').run(req.params.id);
      const insertEq = db.prepare('INSERT OR IGNORE INTO exam_questions (exam_id, question_id) VALUES (?, ?)');
      for (const qid of req.body.question_ids) insertEq.run(req.params.id, qid);
      for (const [qid, m] of Object.entries(marksById)) {
        const row = db.prepare('SELECT id FROM exam_questions WHERE exam_id = ? AND question_id = ?').get(req.params.id, Number(qid));
        if (row) db.prepare('UPDATE exam_questions SET marks = ? WHERE id = ?').run(m, row.id);
      }
    });
    try { tx(); } catch (e) { return res.status(500).json({ error: 'Failed to update exam.' }); }
  }

  logActivity('admin', 'EXAM_UPDATED', `ID ${req.params.id}`, req.ip);
  const quality = poolQuality(req.params.id, merged.adaptive);
  res.json({ message: 'Exam updated successfully.', quality_warnings: quality.warnings, quality });
});

router.delete('/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Exam not found.' });
  const attemptCount = db.prepare('SELECT COUNT(*) as c FROM exam_attempts WHERE exam_id = ?').get(req.params.id).c;
  if (attemptCount > 0) {
    return res.status(409).json({ error: 'This exam has student attempts and cannot be deleted. Archive it or reset attempts first.' });
  }
  db.prepare('DELETE FROM exams WHERE id = ?').run(req.params.id);
  logActivity('admin', 'EXAM_DELETED', `${existing.title} (ID ${req.params.id})`, req.ip);
  res.json({ message: 'Exam deleted successfully.' });
});

// Preflight: what will happen if the teacher publishes right now.
// Real exam systems never let you go live blind.
router.get('/:id/preflight', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  const students = exam.class_id
    ? db.prepare('SELECT COUNT(*) as c FROM students WHERE class_id = ? AND active = 1').get(exam.class_id).c
    : db.prepare('SELECT COUNT(*) as c FROM students WHERE active = 1').get().c;
  const partition = seatingDevices(db);
  const devices = partition.approved;
  // Only online PCs with a system number can be seated.
  const onlineDevices = partition.eligible;
  const questions = db.prepare('SELECT COUNT(*) as c FROM exam_questions WHERE exam_id = ?').get(exam.id).c;
  const lockedPlan = db.prepare(
    `SELECT id, mode FROM seating_plans WHERE exam_id = ? AND status = 'locked' ORDER BY id DESC LIMIT 1`
  ).get(exam.id);
  const seated = lockedPlan
    ? db.prepare('SELECT COUNT(*) as c FROM seating_assignments WHERE plan_id = ?').get(lockedPlan.id).c : 0;
  const assignedIds = lockedPlan ? new Set(db.prepare(
    'SELECT device_id FROM seating_assignments WHERE plan_id = ?').all(lockedPlan.id).map((r) => r.device_id)) : new Set();
  const spareOnline = onlineDevices.filter((d) => !assignedIds.has(d.device_id)).length;
  const layoutMissing = devices.filter((d) => !d.system_number || !d.lab_row || !d.lab_seat).length;
  const running = otherRunningExam(exam.id);
  // Known absentees need no PC and must not make readiness look short.
  const presence = presenceCounts(db, exam.id);
  const expectedPresent = Math.max(0, students - presence.absent);
  const quality = poolQuality(exam.id, exam.adaptive);
  const warnings = [];
  const advisories = [];
  if (questions < exam.num_questions) warnings.push(`Question pool has ${questions}, exam needs ${exam.num_questions}.`);
  if (!students) warnings.push('No active students in the exam class yet.');
  if (onlineDevices.length < expectedPresent) {
    warnings.push(seatingShortageMessage(partition, expectedPresent)
      + (presence.absent ? ` (${presence.absent} marked absent)` : ''));
  }
  if (lockedPlan && seated < students) warnings.push(`Locked seating covers ${seated} of ${students} students. Unpublish/regenerate seating before Start Kiosk.`);
  if (layoutMissing) advisories.push(`${layoutMissing} approved PC(s) have no system number/row/seat. Set the lab layout so Normal seating follows physical order.`);
  if (!spareOnline && ['kiosk_lobby', 'live'].includes(exam.flow_state)) advisories.push('No spare approved online system for fallback if a PC gets stuck.');
  if (running) warnings.push(`Lab busy: "${running.title}" is ${running.flow_state === 'live' ? 'Live' : 'in Kiosk Lobby'}.`);
  res.json({
    students, pcsOnline: onlineDevices.length, pcsApproved: devices.length,
    spareOnline, layoutMissing, seated,
    questions, questionsNeeded: exam.num_questions,
    seating: lockedPlan ? `${lockedPlan.mode === 'random' ? 'Toast' : 'Normal'} locked plan` : 'Normal auto-assign on Publish Seating',
    flow_state: exam.flow_state || 'draft',
    runningExamId: running?.id || null,
    absent: presence.absent, confirmed: presence.confirmed,
    notConfirmed: Math.max(0, expectedPresent - presence.confirmed),
    expectedPresent,
    // Quality warnings are advisory only: they never flip `ready`.
    quality_warnings: quality.warnings, quality,
    ready: warnings.length === 0, warnings: [...warnings, ...advisories], advisories,
  });
});

// Publish - makes exam visible to students immediately
router.post('/:id/publish', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!['draft','seating_published','kiosk_lobby'].includes(exam.flow_state||'draft')) return res.status(409).json({error:'Exam already live/ended. Use the conduct flow (Start Kiosk → Start Exam → End Exam).'});
  const writingPublish = db.prepare(`SELECT COUNT(*) AS c FROM exam_attempts WHERE exam_id = ? AND status = 'in_progress'`).get(exam.id).c;
  if (writingPublish > 0) return res.status(409).json({ error: `${writingPublish} student(s) are still writing this exam. End the exam before publishing again.`, inProgressAttempts: writingPublish });
  if (rejectIfLabBusy(req, res, exam.id)) return;

  const poolSize = db.prepare('SELECT COUNT(*) as c FROM exam_questions WHERE exam_id = ?').get(req.params.id).c;
  if (poolSize < exam.num_questions) {
    return res.status(400).json({
      error: `Not enough questions in the pool. Need ${exam.num_questions}, have ${poolSize}. Add more questions or reduce the question count.`,
    });
  }

  // Publish is the single go-live action: publish + release + open
  // kiosk mode directly on all student systems. The release snapshot is
  // taken here so attempts are scored against this exact question set.
  db.transaction(() => {
    db.prepare(
      `UPDATE exams SET is_published = 1, published_at = datetime('now'),
       is_released = 1, released_at = datetime('now'), flow_state = 'live' WHERE id = ?`
    ).run(req.params.id);
    ensureSnapshot(req.params.id);
  })();
  logActivity('admin', 'EXAM_PUBLISHED', `${exam.title} (ID ${req.params.id})`, req.ip);

  let kioskLaunch = { launched: 0 };
  try {
    const io = req.app.get('io');
    if (io) io.to('students').emit('exam:released', { examId: exam.id, title: exam.title });
    kioskLaunch = autoLaunchKiosks({
      exam, io,
      serverUrl: `${req.protocol}://${req.get('host')}`,
      actorId: req.admin.id, ip: req.ip,
    });
  } catch (err) {
    console.error('Kiosk auto-launch failed:', err);
    kioskLaunch = { launched: 0, reason: 'Auto-launch failed; use Kiosks -> Start.' };
  }
  res.json({
    message: kioskLaunch.launched
      ? `Exam published. Kiosk mode opened on ${kioskLaunch.launched} student system(s).`
      : `Exam published. ${kioskLaunch.reason || 'No student systems were opened yet.'}`,
    kioskLaunch,
  });
});

// Release (start) an exam: makes it available for students to begin. Server-authoritative.
router.post('/:id/release', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (rejectIfLabBusy(req, res, exam.id)) return;
  if (exam.flow_state === 'live' || exam.is_released) return res.json({ message: 'Exam already released. Students can begin.' });
  if (exam.flow_state !== 'kiosk_lobby') return res.status(409).json({ error: 'Start Kiosk first — exam must be in Kiosk Lobby before Start Exam.' });
  if (!exam.is_published) return res.status(400).json({ error: 'Publish the exam before releasing it.' });
  if (exam.is_released) return res.json({ message: 'Exam already released. Students can begin.' });

  db.transaction(() => {
    db.prepare(`UPDATE exams SET is_released = 1, released_at = datetime('now'), flow_state = 'live' WHERE id = ?`).run(req.params.id);
    // Freeze the question set students will be scored against.
    ensureSnapshot(req.params.id);
  })();
  logActivity('admin', 'EXAM_RELEASED', `${exam.title} (ID ${req.params.id})`, req.ip);

  // Broadcast release to all connected students via Socket.IO
  try {
    const io = req.app.get('io');
    if (io) {
      io.to('students').emit('exam:released', { examId: exam.id, title: exam.title });
    }
  } catch (err) {
    console.error('Socket broadcast failed:', err);
  }

  res.json({ message: 'Exam released. Students can now begin.' });
});

// Un-release an exam (cancel release before any student starts)
router.post('/:id/unrelease', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (exam.flow_state !== 'live') return res.status(409).json({error:'Exam is not live.'});
  // Only allow un-release if no attempts have been started
  const attemptCount = db.prepare('SELECT COUNT(*) as c FROM exam_attempts WHERE exam_id = ?').get(req.params.id).c;
  if (attemptCount > 0) {
    return res.status(400).json({ error: 'Cannot un-release an exam that students have already started.' });
  }
  db.transaction(() => {
    db.prepare(`UPDATE exams SET is_released = 0, released_at = NULL, flow_state = 'kiosk_lobby' WHERE id = ?`).run(req.params.id);
  })();
  logActivity('admin', 'EXAM_UNRELEASED', `${exam.title} (ID ${req.params.id})`, req.ip);
  res.json({ message: 'Exam release cancelled.' });
});

router.post('/:id/unpublish', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  const writing = db.prepare(
    `SELECT COUNT(*) as c FROM exam_attempts WHERE exam_id = ? AND status = 'in_progress'`
  ).get(req.params.id).c;
  if (writing > 0) {
    return res.status(409).json({
      error: `${writing} student(s) are writing this exam. End the exam from Live Monitoring before unpublishing.`,
    });
  }
  db.transaction(() => {
    db.prepare("UPDATE exams SET is_published = 0, is_released = 0, released_at = NULL, flow_state = 'draft', paused_at = NULL, pause_reason = NULL WHERE id = ?").run(req.params.id);
    // Back to Draft: edits after this must be what the next publish
    // snapshots. Bound snapshots (submitted attempts) are kept.
    invalidateUnboundSnapshots(req.params.id);
    db.prepare(
      `UPDATE device_sessions SET status = 'stopped', stopped_at = datetime('now')
       WHERE exam_id = ? AND status IN ('pending','active')`
    ).run(req.params.id);
  })();
  // Close kiosk mode everywhere it was opened for this exam.
  try {
    const io = req.app.get('io');
    const sessions = db.prepare('SELECT DISTINCT device_id FROM device_sessions WHERE exam_id = ?').all(req.params.id);
    for (const sess of sessions) {
      const cmd = db.prepare(
        `INSERT INTO device_commands (device_id, command, payload, status) VALUES (?,?,?, 'sent')`
      ).run(sess.device_id, 'STOP_EXAM', JSON.stringify({ examId: exam.id }));
      if (io) io.to(`device:${sess.device_id}`).emit('kiosk:stop', { commandId: cmd.lastInsertRowid, examId: exam.id });
    }
  } catch (err) { console.error('Kiosk close on unpublish failed:', err); }
  logActivity('admin', 'EXAM_UNPUBLISHED', `${exam.title} (ID ${req.params.id})`, req.ip);
  res.json({ message: 'Exam unpublished. Kiosk mode closed on student systems.' });
});


// ---- PDF-spec lifecycle: Draft -> SeatingPublished -> KioskLobby -> Live -> Ended ----
// One clear teacher button per state in the UI. Legacy /publish above stays
// for backward compatibility (tests/integrations), UI uses these.

function lockedPlanFor(examId) {
  return db.prepare(`SELECT * FROM seating_plans WHERE exam_id = ? AND status = 'locked' ORDER BY id DESC LIMIT 1`).get(examId);
}

// Publish seating: lock Normal seating automatically if teacher has not
// made a plan (roll order -> physical PC order), then mark seating published.
// Kiosks do NOT open yet.
function publishSeating(exam, adminId, ip) {
  if ((exam.flow_state || 'draft') !== 'draft') return { status: 409, error: `Seating is already ready (state: ${exam.flow_state}).` };
  const poolSize = db.prepare('SELECT COUNT(*) as c FROM exam_questions WHERE exam_id = ?').get(exam.id).c;
  if (poolSize < exam.num_questions) return { status: 400, error: `Not enough questions. Need ${exam.num_questions}, have ${poolSize}.` };
  let plan = lockedPlanFor(exam.id);
  if (plan) {
    const studentCount = exam.class_id
      ? db.prepare('SELECT COUNT(*) as c FROM students WHERE class_id = ? AND active = 1').get(exam.class_id).c
      : db.prepare('SELECT COUNT(*) as c FROM students WHERE active = 1').get().c;
    const seatedCount = db.prepare('SELECT COUNT(*) as c FROM seating_assignments WHERE plan_id = ?').get(plan.id).c;
    if (seatedCount < studentCount) {
      return { status: 409, error: `Seating covers ${seatedCount} of ${studentCount} students. Open Seating and regenerate so every student has a system.` };
    }
  }
  if (!plan) {
    // Numeric roll order (…9 before …10), matching Seating/Faculty —
    // plain SQL text order would seat variable-length rolls wrongly.
    const students = (exam.class_id
      ? db.prepare('SELECT id, admission_number FROM students WHERE class_id = ? AND active = 1').all(exam.class_id)
      : db.prepare('SELECT id, admission_number FROM students WHERE active = 1').all())
      .sort((a, b) => String(a.admission_number).localeCompare(
        String(b.admission_number), undefined, { numeric: true }));
    const partition = seatingDevices(db);
    const devices = partition.eligible;
    if (!students.length) return { status: 400, error: 'No students for this exam yet. Add/import students first.' };
    if (devices.length < students.length) return { status: 400, error: seatingShortageMessage(partition, students.length) };
    plan = db.transaction(() => {
      const r = db.prepare(`INSERT INTO seating_plans (exam_id, mode, status, generated_by, locked_by, locked_at) VALUES (?, 'normal', 'locked', ?, ?, datetime('now'))`).run(exam.id, adminId, adminId);
      const ins = db.prepare('INSERT INTO seating_assignments (plan_id, student_id, device_id, seat_position) VALUES (?,?,?,?)');
      students.forEach((st, i) => ins.run(r.lastInsertRowid, st.id, devices[i].device_id, i + 1));
      return db.prepare('SELECT * FROM seating_plans WHERE id = ?').get(r.lastInsertRowid);
    })();
  }
  db.transaction(() => {
    db.prepare(`UPDATE exams SET is_published = 1, published_at = COALESCE(published_at, datetime('now')), is_released = 0, flow_state = 'seating_published' WHERE id = ?`).run(exam.id);
    ensureSnapshot(exam.id);
  })();
  logActivity('admin', 'SEATING_PUBLISHED', `${exam.title} (ID ${exam.id}) plan=${plan.id}`, ip);
  return { plan };
}

// Kept for compatibility/advanced use; daily UI goes Draft -> Start Kiosk.
router.post('/:id/publish-seating', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  const result = publishSeating(exam, req.admin.id, req.ip);
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json({ message: 'Seating ready. Next: Start Kiosk.', flow_state: 'seating_published', planId: result.plan.id });
});



// Start Kiosk: open fullscreen lobby on every assigned system showing the
// assigned student/exam. Exam itself is NOT started yet.
router.post('/:id/start-kiosk', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  // Simple flow: Draft -> Start Kiosk. Seating (Normal auto, or the
  // locked Toast plan) is prepared automatically in the same click.
  if ((exam.flow_state || 'draft') === 'draft') {
    const prepared = publishSeating(exam, req.admin.id, req.ip);
    if (prepared.error) return res.status(prepared.status).json({ error: prepared.error });
  } else if (!['seating_published', 'kiosk_lobby'].includes(exam.flow_state)) {
    return res.status(409).json({ error: 'This exam cannot open kiosks in its current state.' });
  }
  const plan = lockedPlanFor(exam.id);
  if (!plan) return res.status(400).json({ error: 'Seating could not be prepared. Open Seating and check students/systems.' });
  if (rejectIfLabBusy(req, res, exam.id)) return;
  db.prepare(`UPDATE exams SET flow_state = 'kiosk_lobby', is_released = 0 WHERE id = ?`).run(exam.id);
  const result = startKiosksForPlan({ examId: exam.id, planId: plan.id, io: req.app.get('io'), serverUrl: `${req.protocol}://${req.get('host')}`, actorId: req.admin.id, ip: req.ip });
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  const results = (result.results || []).map(({ assignmentToken, ...rest }) => rest);
  logActivity('admin', 'KIOSK_LOBBY_STARTED', `${exam.title} (ID ${exam.id}) sent=${result.sent}`, req.ip);
  res.json({ message: `Start Kiosk sent to ${result.sent} system(s). Lobby opening is confirmed per PC below; students verify identity and wait. Next: Start Exam.`, flow_state: 'kiosk_lobby', kioskLaunch: { launched: result.sent, failed: results.filter((r) => r.status !== 'sent').length, planId: plan.id, results } });
});

// Shared End flow, used by End Exam AND by Stop Kiosk from Live/
// Ended: Stop on a live exam IS ending it, so it must finalize
// answers, auto-generate certificates, close kiosks and back up
// exactly like End Exam — never a silent finalize with no
// certificates. Finalize failures are collected and RETURNED (they
// used to be swallowed), and finalizedCount counts only attempts
// that actually left in_progress; a failed attempt stays
// in_progress, which then blocks Publish Results until resolved.
async function endExamFlow(req, exam) {
  const alreadyEnded = exam.flow_state === 'ended';
  const { finalizeAttempt } = require('../utils/finalizeAttempt');
  const attempts = db.prepare(`SELECT id, student_id FROM exam_attempts WHERE exam_id = ? AND status = 'in_progress'`).all(exam.id);
  // Phase 1 of End: connected PCs flush pending answers and ack
  // BEFORE finalize. Bounded wait; offline PCs are reported unacked,
  // never silently assumed flushed. Already-ended re-runs skip it.
  const flush = alreadyEnded
    ? { requested: 0, acked: 0, unackedAttemptIds: [], timedOut: false, skipped: true }
    : await require('../utils/endFlush').requestFlush(req.app.get('io'), exam, attempts);
  let finalized = 0;
  const finalizeFailures = [];
  for (const a of attempts) {
    try {
      const updated = finalizeAttempt(a.id, false);
      if (updated && updated.status !== 'in_progress') finalized++;
      else finalizeFailures.push({ attemptId: a.id, error: 'Attempt remained in progress after finalization.' });
    } catch (e) {
      console.error(`Finalize attempt ${a.id} on end-exam failed:`, e);
      finalizeFailures.push({ attemptId: a.id, error: e.message });
    }
  }
  const sessions = db.prepare('SELECT DISTINCT device_id FROM device_sessions WHERE exam_id = ?').all(exam.id);
  db.transaction(() => {
    db.prepare(`UPDATE exams SET is_released = 0, flow_state = 'ended', paused_at = NULL, pause_reason = NULL WHERE id = ?`).run(exam.id);
    db.prepare(`UPDATE device_sessions SET status = 'stopped', stopped_at = datetime('now') WHERE exam_id = ? AND status IN ('pending','active')`).run(exam.id);
  })();
  // Auto-certificates: never block ending the exam if issuance fails;
  // faculty can use Certificates -> Generate Missing as the fallback.
  let certificates = { generated: [], skipped: [], failed: [] };
  try {
    certificates = await require('./certificates').generateCertificatesForExam(exam.id, req.admin.id);
  } catch (e) {
    console.error('Auto certificate generation failed:', e);
    certificates.failed.push({ student: null, reason: e.message });
  }
  try {
    const io = req.app.get('io');
    io?.to('students').emit('exam:ended', { examId: exam.id, title: exam.title });
    for (const sess of sessions) {
      const cmd = db.prepare(`INSERT INTO device_commands (device_id, command, payload, status) VALUES (?,?,?, 'sent')`).run(sess.device_id, 'STOP_EXAM', JSON.stringify({ examId: exam.id }));
      if (io) io.to(`device:${sess.device_id}`).emit('kiosk:stop', { commandId: cmd.lastInsertRowid, examId: exam.id });
    }
  } catch (e) { console.error('Kiosk close on end-exam failed:', e); }
  const autoBackup = alreadyEnded
    ? { attempted: false, status: 'skipped_already_ended', reason: 'after-end-exam' }
    : fireAutoBackup('after-end-exam', exam, req);
  logActivity('admin', 'EXAM_ENDED', `${exam.title} (ID ${exam.id}) finalized=${finalized} finalizeFailures=${finalizeFailures.length} certificates=${certificates.generated.length} flushAcked=${flush.acked}/${flush.requested}`, req.ip);
  const pendingMarking = certificates.pendingMarking || 0;
  const certNote = exam.is_practice
    ? 'Practice exam — no certificates.'
    : pendingMarking > 0
      ? `${pendingMarking} attempt(s) are waiting for manual marking (Results → Review → Mark). Certificates for those students are generated automatically when marking is complete.`
      : `Certificates: ${certificates.generated.length} generated, ${certificates.skipped.length} already issued.`;
  const failNote = finalizeFailures.length
    ? ` ${finalizeFailures.length} attempt(s) could not be finalized and are still in progress — results cannot be published until they are resolved.`
    : '';
  const flushNote = flush.requested
    ? ` Answer flush: ${flush.acked}/${flush.requested} connected PC(s) confirmed${flush.timedOut ? `, ${flush.unackedAttemptIds.length} did not confirm in time (their autosaved answers were finalized)` : ''}.`
    : '';
  return {
    alreadyEnded, sessions, finalized, finalizeFailures, certificates,
    pendingMarking, certNote, failNote, flushNote, flush, autoBackup,
    payload: {
      flow_state: 'ended', finalizedCount: finalized, finalizeFailures,
      flush: { requested: flush.requested, acked: flush.acked, unackedAttemptIds: flush.unackedAttemptIds, timedOut: flush.timedOut },
      auto_backup: autoBackup,
      certificates: {
        generated: certificates.generated.length,
        skipped: certificates.skipped.length,
        failed: certificates.failed,
        pendingMarking,
      },
    },
  };
}

// Stop Kiosk: from Lobby, close kiosks and return to Seating
// Published so the teacher can fix seating/PCs and Start Kiosk again.
// From Live (or Ended) Stop is End: finalize + certificates via the
// shared end flow above.
router.post('/:id/stop-kiosk', async (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (exam.flow_state === 'seating_published') return res.json({ message: 'Kiosks already stopped. PCs are Ready.', flow_state: 'seating_published', stopped: 0 });
  if (!['kiosk_lobby','live','ended'].includes(exam.flow_state)) return res.status(409).json({ error: 'Kiosks are not open for this exam.' });
  if (exam.flow_state === 'kiosk_lobby') {
    const sessions = db.prepare(`SELECT DISTINCT device_id FROM device_sessions WHERE exam_id = ?`).all(exam.id);
    db.transaction(() => {
      db.prepare(`UPDATE exams SET is_released = 0, flow_state = 'seating_published', paused_at = NULL, pause_reason = NULL WHERE id = ?`).run(exam.id);
      db.prepare(`UPDATE device_sessions SET status = 'stopped', stopped_at = datetime('now') WHERE exam_id = ? AND status IN ('pending','active')`).run(exam.id);
    })();
    try {
      const io = req.app.get('io');
      io?.to('students').emit('exam:ended', { examId: exam.id, title: exam.title });
      for (const sess of sessions) {
        const cmd = db.prepare(`INSERT INTO device_commands (device_id, command, payload, status) VALUES (?,?,?, 'sent')`).run(sess.device_id, 'STOP_EXAM', JSON.stringify({ examId: exam.id }));
        if (io) io.to(`device:${sess.device_id}`).emit('kiosk:stop', { commandId: cmd.lastInsertRowid, examId: exam.id });
      }
    } catch (e) { console.error('Kiosk close on stop-kiosk failed:', e); }
    logActivity('admin', 'KIOSK_LOBBY_STOPPED', `${exam.title} (ID ${exam.id}) systems=${sessions.length}`, req.ip);
    return res.json({ message: `Kiosks stopped on ${sessions.length} system(s). PCs return to Ready.`, flow_state: 'seating_published', stopped: sessions.length });
  }
  const end = await endExamFlow(req, exam);
  logActivity('admin', 'KIOSK_STOPPED_LIVE_AS_END', `${exam.title} (ID ${exam.id}) systems=${end.sessions.length}`, req.ip);
  res.json({
    message: `Kiosks stopped on ${end.sessions.length} system(s). Exam ended. Results are ready. ${end.certNote}${end.failNote}${end.flushNote}`,
    stopped: end.sessions.length,
    ...end.payload,
  });
});

// Unpublish Seating: back to Draft to change exam/seating. Safe only
// before kiosks open and before any attempt exists.
router.post('/:id/unpublish-seating', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (exam.flow_state === 'draft') return res.json({ message: 'Already Draft.', flow_state: 'draft' });
  if (exam.flow_state !== 'seating_published') return res.status(409).json({ error: 'Stop Kiosk first, then go back to Draft.' });
  const attempts = db.prepare('SELECT COUNT(*) as c FROM exam_attempts WHERE exam_id = ?').get(exam.id).c;
  if (attempts > 0) return res.status(409).json({ error: 'Students have attempts for this exam; seating cannot be unpublished.' });
  db.transaction(() => {
    db.prepare(`UPDATE exams SET is_published = 0, is_released = 0, released_at = NULL, flow_state = 'draft' WHERE id = ?`).run(exam.id);
    // Back to Draft: the publish-seating snapshot is stale the moment
    // the teacher edits anything; drop unbound snapshots so the next
    // publish snapshots the edited exam (attempts are 0 here anyway).
    invalidateUnboundSnapshots(exam.id);
  })();
  logActivity('admin', 'SEATING_UNPUBLISHED', `${exam.title} (ID ${exam.id})`, req.ip);
  res.json({ message: 'Back to Draft. Edit exam/seating, then Start Kiosk when ready.', flow_state: 'draft' });
});

// Real-time per-PC launch status: queued/sent/received/window_open/
// loading/lobby_ready/failed with honest counts (lobby = ready only).
router.get('/:id/launch-status', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;
  const { launchStatusForExam } = require('../utils/launchState');
  res.json({ flow_state: exam.flow_state || 'draft', ...launchStatusForExam(db, exam.id) });
});

// Start Exam: release questions to the waiting lobby.
router.post('/:id/start-exam', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (exam.flow_state === 'live') return res.json({ message: 'Exam already started.', flow_state: 'live' });
  if (exam.flow_state !== 'kiosk_lobby') return res.status(409).json({ error: 'Start Kiosk first so students are in the lobby, then Start Exam.' });
  // Readiness gate: never start blind. Teacher may override explicitly
  // (absent/unseated handled in Live Monitor), counts are returned either way.
  const presence = presenceCounts(db, exam.id);
  const studentsTotal = exam.class_id
    ? db.prepare('SELECT COUNT(*) as c FROM students WHERE class_id = ? AND active = 1').get(exam.class_id).c
    : db.prepare('SELECT COUNT(*) as c FROM students WHERE active = 1').get().c;
  const expectedPresent = Math.max(0, studentsTotal - presence.absent);
  const notConfirmed = Math.max(0, expectedPresent - presence.confirmed);
  if (notConfirmed > 0 && req.body?.confirmOverride !== true) {
    // Gate detail from real launch states: loading PCs are not ready,
    // failed PCs need attention — never lumped into one vague count.
    const launch = require('../utils/launchState').launchStatusForExam(db, exam.id);
    return res.status(409).json({
      error: `${notConfirmed} of ${expectedPresent} expected student(s) are not in the lobby yet (${presence.confirmed} in lobby, ${launch.counts.loading + launch.counts.queued} still loading, ${launch.counts.failed} failed, ${presence.absent} absent). Wait for them, mark absent, or start anyway.`,
      code: 'LOBBY_NOT_READY', expectedPresent, confirmed: presence.confirmed,
      notConfirmed, absent: presence.absent, launchCounts: launch.counts,
    });
  }
  const autoBackup = fireAutoBackup('before-start-exam', exam, req);
  const commonEndsAt = new Date(Date.now() + exam.duration_minutes * 60000).toISOString();
  db.transaction(() => {
    db.prepare(`UPDATE exams SET is_released = 1, released_at = datetime('now'), common_ends_at = ?, scheduled_date = date('now','localtime'), scheduled_time = strftime('%H:%M','now','localtime'), flow_state = 'live', paused_at = NULL, pause_reason = NULL WHERE id = ?`).run(commonEndsAt, exam.id);
    ensureSnapshot(exam.id);
  })();
  try { const io = req.app.get('io'); if (io) io.to('students').emit('exam:released', { examId: exam.id, title: exam.title }); } catch (e) {}
  logActivity('admin', 'EXAM_STARTED', `${exam.title} (ID ${exam.id})`, req.ip);
  res.json({ message: 'Exam started. Students can begin now.', flow_state: 'live', auto_backup: autoBackup });
});

// End Exam: finalize answers, auto-generate certificates for eligible
// (submitted + passed, non-practice) attempts, success state on kiosks,
// then close kiosks back to waiting. Idempotent: ending an already-ended
// exam re-runs certificate generation, which skips already-issued certs
// and fills any missing ones (e.g. exams ended before auto-generation).
router.post('/:id/end-exam', async (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!['live', 'kiosk_lobby', 'ended'].includes(exam.flow_state)) return res.status(409).json({ error: 'Exam is not running.' });
  const end = await endExamFlow(req, exam);
  res.json({
    message: `${end.alreadyEnded ? 'Exam already ended.' : 'Exam ended. Kiosks closed;'} Results are ready. ${end.certNote}${end.failNote}${end.flushNote}`,
    ...end.payload,
  });
});

// ---- Pause / Resume a live exam ----
// Teacher pause (power cut, disturbance, PC issue): every student's
// timer freezes and answers lock. Resume extends each in-progress
// attempt's expiry by exactly the paused duration, so nobody gains or
// loses writing time. Both actions are audit-logged and broadcast so
// student screens switch immediately (heartbeat is the fallback).
router.post('/:id/pause', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  const live = exam.flow_state === 'live' || !!exam.is_released;
  if (!live || exam.flow_state === 'ended') {
    return res.status(409).json({ error: 'Only a live exam can be paused. Start the exam first.' });
  }
  if (exam.paused_at) {
    return res.json({ message: 'Exam is already paused. Timers are frozen.', is_paused: true, paused_at: exam.paused_at });
  }
  const reason = String((req.body && req.body.reason) || '').trim().slice(0, 300) || null;
  // Attempts whose time already ran out before the pause are finished,
  // not frozen — finalize them first so resume cannot resurrect them.
  try { require('../utils/finalizeAttempt').finalizeExpiredAttempts(); } catch (e) {}
  const pausedAt = new Date().toISOString();
  db.prepare('UPDATE exams SET paused_at = ?, pause_reason = ? WHERE id = ?').run(pausedAt, reason, exam.id);
  const writing = db.prepare(
    `SELECT COUNT(*) AS c FROM exam_attempts WHERE exam_id = ? AND status = 'in_progress'`
  ).get(exam.id).c;
  const { recordExamEvent } = require('../utils/examEvents');
  recordExamEvent(req, { examId: exam.id, type: 'exam_paused', detail: reason ? `reason: ${reason}` : 'Paused by teacher' });
  logActivity(req.admin.username || 'admin', 'EXAM_PAUSED',
    `${exam.title} (ID ${exam.id}) writing=${writing}${reason ? ` reason=${reason}` : ''}`, req.ip);
  try {
    const io = req.app.get('io');
    if (io) {
      io.to('students').emit('exam:paused', { examId: exam.id, title: exam.title, reason });
      io.to('admins').emit('live:event', { exam_id: exam.id, type: 'exam_paused' });
    }
  } catch (e) {}
  res.json({
    message: `Exam paused. ${writing} student timer(s) frozen — answers are locked until you resume.`,
    is_paused: true, paused_at: pausedAt, writing,
  });
});

router.post('/:id/resume', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!exam.paused_at) {
    return res.json({ message: 'Exam is not paused.', is_paused: false });
  }
  const pausedMs = Math.max(0, Date.now() - new Date(exam.paused_at).getTime());
  let extended = 0;
  db.transaction(() => {
    const attempts = db.prepare(
      `SELECT id, expires_at FROM exam_attempts WHERE exam_id = ? AND status = 'in_progress'`
    ).all(exam.id);
    const upd = db.prepare('UPDATE exam_attempts SET expires_at = ? WHERE id = ?');
    for (const a of attempts) {
      upd.run(new Date(new Date(a.expires_at).getTime() + pausedMs).toISOString(), a.id);
      extended++;
    }
    // Device bindings must survive a long pause too, or students could
    // not save answers after resume.
    const sessions = db.prepare(
      `SELECT id, expires_at FROM device_sessions WHERE exam_id = ? AND status IN ('pending','active')`
    ).all(exam.id);
    const updSession = db.prepare('UPDATE device_sessions SET expires_at = ? WHERE id = ?');
    for (const s of sessions) {
      updSession.run(new Date(new Date(s.expires_at).getTime() + pausedMs).toISOString(), s.id);
    }
    if (exam.common_ends_at) {
      db.prepare('UPDATE exams SET common_ends_at = ? WHERE id = ?')
        .run(new Date(new Date(exam.common_ends_at).getTime() + pausedMs).toISOString(), exam.id);
    }
    db.prepare('UPDATE exams SET paused_at = NULL, pause_reason = NULL WHERE id = ?').run(exam.id);
  })();
  const { recordExamEvent } = require('../utils/examEvents');
  recordExamEvent(req, {
    examId: exam.id, type: 'exam_resumed',
    detail: `Paused for ${Math.round(pausedMs / 1000)}s; expiry extended for ${extended} student(s)`,
  });
  logActivity(req.admin.username || 'admin', 'EXAM_RESUMED',
    `${exam.title} (ID ${exam.id}) paused_seconds=${Math.round(pausedMs / 1000)} extended=${extended}`, req.ip);
  try {
    const io = req.app.get('io');
    if (io) {
      io.to('students').emit('exam:resumed', { examId: exam.id, title: exam.title, pausedSeconds: Math.round(pausedMs / 1000) });
      io.to('admins').emit('live:event', { exam_id: exam.id, type: 'exam_resumed' });
    }
  } catch (e) {}
  res.json({
    message: `Exam resumed. Every writing student got the paused time back (${Math.round(pausedMs / 1000)}s added).`,
    is_paused: false, pausedSeconds: Math.round(pausedMs / 1000), extended,
  });
});

// Publish results for an exam (makes scores visible to students when manual mode)
router.post('/:id/publish-results', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (exam.flow_state !== 'ended') { const pending0 = db.prepare(`SELECT COUNT(*) AS c FROM exam_attempts WHERE exam_id = ? AND marking_status = 'pending'`).get(exam.id).c; return res.status(409).json({error: pending0 ? `${pending0} attempt(s) still need manual marking. Mark descriptive answers in Results first, then publish results.` : 'End the exam before publishing results.', pendingMarking: pending0}); }
  // An attempt still in_progress (finalize failed on End, or a late
  // start) has no score yet: publishing now would present incomplete
  // results as final and hide that student. Block until resolved.
  const inProgress = db.prepare(`SELECT COUNT(*) AS c FROM exam_attempts WHERE exam_id = ? AND status = 'in_progress'`).get(exam.id).c;
  if (inProgress > 0) {
    return res.status(409).json({
      error: `${inProgress} attempt(s) are still in progress and have not been finalized. End the exam again or resolve those attempts before publishing results.`,
      inProgressAttempts: inProgress,
    });
  }
  // Descriptive answers must be marked first: publishing now would show
  // provisional scores as if they were final.
  const submitted = db.prepare(
    `SELECT COUNT(*) AS c FROM exam_attempts
     WHERE exam_id = ? AND status IN ('submitted','auto_submitted')`
  ).get(exam.id).c;
  if (submitted === 0) {
    return res.status(409).json({
      error: 'No submitted attempts yet — there are no results to publish for this exam.',
      submittedAttempts: 0,
    });
  }
  const pending = db.prepare(
    `SELECT COUNT(*) AS c FROM exam_attempts WHERE exam_id = ? AND marking_status = 'pending'`
  ).get(exam.id).c;
  if (pending > 0) {
    return res.status(409).json({
      error: `${pending} attempt(s) still need manual marking. Mark descriptive answers in Results first, then publish results.`,
      pendingMarking: pending,
    });
  }
  db.transaction(() => {
    db.prepare(`UPDATE exams SET results_published = 1, results_published_at = datetime('now') WHERE id = ?`).run(req.params.id);
  })();
  logActivity('admin', 'RESULTS_PUBLISHED', `${exam.title} (ID ${req.params.id})`, req.ip);
  res.json({ message: 'Results published. Students can now view their results.' });
});

router.post('/:id/unpublish-results', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  db.transaction(() => {
    db.prepare(`UPDATE exams SET results_published = 0, results_published_at = NULL WHERE id = ?`).run(req.params.id);
  })();
  logActivity('admin', 'RESULTS_UNPUBLISHED', `${exam.title} (ID ${req.params.id})`, req.ip);
  res.json({ message: 'Results hidden from students.' });
});

// Publish both exam visibility and results in one atomic step. This is useful
// when the faculty portal exposes a single "Publish and release results" action.
// It is optional: the existing separate publish / publish-results endpoints still
// work and remain backward compatible.

// Reset a specific student's attempt for an exam (admin override)
router.post('/:id/reset-attempt/:studentId', requireFacultyScope, (req, res) => {
  const attempt = db.prepare('SELECT * FROM exam_attempts WHERE exam_id = ? AND student_id = ?').get(req.params.id, req.params.studentId);
  if (!attempt) return res.status(404).json({ error: 'No attempt found for this student on this exam.' });
  db.prepare('DELETE FROM exam_attempts WHERE id = ?').run(attempt.id);
  logActivity('admin', 'ATTEMPT_RESET', `exam=${req.params.id} student=${req.params.studentId}`, req.ip);
  res.json({ message: 'Attempt reset. The student can now retake this exam.' });
});

module.exports = router;
