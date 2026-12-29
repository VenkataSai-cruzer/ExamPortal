const express = require('express');
const multer = require('multer');
const { loadWorkbook, pickWorksheet, cellText, SpreadsheetError } = require('../services/spreadsheetImport');
const db = require('../db/db');
const { requireAdmin } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { sanitizeText } = require('../utils/sanitize');
const { assignedSubjectIds, requireSubjectAccess } = require('../utils/facultyScope');
const { analyzeQuestions, duplicatesOf } = require('../utils/questionQuality');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.use(requireAdmin);

// List / search / filter questions
router.get('/', (req, res) => {
  const { subjectId, classId, difficulty, search } = req.query;
  // Clamp: pageSize=0/negative made LIMIT return every row, and an
  // unbounded pageSize downloads the whole bank in one response.
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 50));
  let query = `
    SELECT q.*, s.name as subject_name, c.name as class_name
    FROM questions q
    LEFT JOIN subjects s ON s.id = q.subject_id
    LEFT JOIN classes c ON c.id = q.class_id
    WHERE 1=1`;
  const params = [];

  const scope = assignedSubjectIds(req.admin);
  if (scope !== null) { query += ` AND q.subject_id IN (${scope.map(() => '?').join(',')})`; params.push(...scope); }
  if (subjectId) { query += ' AND q.subject_id = ?'; params.push(subjectId); }
  if (classId) { query += ' AND q.class_id = ?'; params.push(classId); }
  if (difficulty) { query += ' AND q.difficulty = ?'; params.push(difficulty); }
  if (search) { query += ' AND q.question_text LIKE ?'; params.push(`%${search}%`); }

  const countRow = db.prepare(`SELECT COUNT(*) as total FROM (${query})`).get(...params);
  const offset = (page - 1) * pageSize;
  query += ' ORDER BY q.created_at DESC LIMIT ? OFFSET ?';
  params.push(pageSize, offset);

  const rows = db.prepare(query).all(...params);
  res.json({ questions: rows, total: countRow.total, page, pageSize });
});

// Non-blocking quality check for a selected set (exam wizard) or a
// subject's bank: near-duplicate pairs + difficulty-balance warnings.
// Body: { question_ids?: number[], subject_id?: number, adaptive?: bool }
router.post('/quality-check', (req, res) => {
  const ids = Array.isArray(req.body?.question_ids)
    ? [...new Set(req.body.question_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 1000)
    : [];
  let rows;
  if (ids.length) {
    rows = db.prepare(
      `SELECT id, question_text, difficulty, subject_id FROM questions
       WHERE id IN (${ids.map(() => '?').join(',')})`
    ).all(...ids);
    const scope = assignedSubjectIds(req.admin);
    if (scope !== null && rows.some((q) => !scope.includes(q.subject_id))) {
      return res.status(403).json({ error: 'Some questions belong to a subject not assigned to you.' });
    }
  } else if (req.body?.subject_id) {
    if (!requireSubjectAccess(req, res, req.body.subject_id)) return;
    rows = db.prepare(
      'SELECT id, question_text, difficulty, subject_id FROM questions WHERE subject_id = ? LIMIT 1000'
    ).all(req.body.subject_id);
  } else {
    return res.status(400).json({ error: 'Provide question_ids or subject_id to check.' });
  }
  res.json(analyzeQuestions(rows, { adaptive: !!req.body?.adaptive }));
});

router.get('/:id', (req, res) => {
  const q = db.prepare('SELECT * FROM questions WHERE id = ?').get(req.params.id);
  if (!q) return res.status(404).json({ error: 'Question not found.' });
  if (!requireSubjectAccess(req, res, q.subject_id)) return;
  res.json({ question: q });
});

function questionTypeOf(body) {
  return body && body.question_type === 'descriptive' ? 'descriptive' : 'mcq';
}

function validateQuestionBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'Question details are required.';
  }
  if (body.question_type !== undefined && !['mcq', 'descriptive'].includes(body.question_type)) {
    return "question_type must be 'mcq' or 'descriptive'.";
  }
  // Text fields must be text: an object/array option used to reach
  // sanitize/DB binding and throw instead of answering 400.
  for (const field of ['question_text', 'option_a', 'option_b', 'option_c',
    'option_d', 'correct_option', 'model_answer', 'difficulty']) {
    const value = body[field];
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return `${field} must be text.`;
    }
  }
  if (typeof body.question_text === 'string' && !body.question_text.trim()) {
    return 'question_text is required.';
  }
  // Descriptive questions have no options/key: students write a text
  // answer and a teacher marks it manually. model_answer is an optional
  // marking guide for the teacher, never shown to students.
  const required = questionTypeOf(body) === 'descriptive'
    ? ['subject_id', 'question_text']
    : ['subject_id', 'question_text', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_option'];
  for (const field of required) {
    if (!body[field] && body[field] !== 0) return `${field} is required.`;
  }
  if (questionTypeOf(body) === 'mcq'
      && !['A', 'B', 'C', 'D'].includes(String(body.correct_option).toUpperCase())) {
    return 'correct_option must be A, B, C, or D.';
  }
  return null;
}

// Normalised column values for insert/update. Descriptive rows store
// empty options + dummy key 'A' (schema NOT NULL/CHECK); question_type
// is what every reader checks.
function questionColumns(body) {
  const type = questionTypeOf(body);
  if (type === 'descriptive') {
    return {
      question_type: type, option_a: '', option_b: '', option_c: '', option_d: '',
      correct_option: 'A',
      model_answer: body.model_answer ? sanitizeText(body.model_answer) : null,
    };
  }
  return {
    question_type: type,
    option_a: sanitizeText(body.option_a).trim(),
    option_b: sanitizeText(body.option_b).trim(),
    option_c: sanitizeText(body.option_c).trim(),
    option_d: sanitizeText(body.option_d).trim(),
    correct_option: String(body.correct_option).toUpperCase(),
    model_answer: null,
  };
}

// Near-duplicates already in the same subject bank (warning only —
// saving is never blocked; a repeated concept may be deliberate).
function duplicateWarnings(subjectId, candidate) {
  const bank = db.prepare(
    'SELECT id, question_text FROM questions WHERE subject_id = ? LIMIT 1000'
  ).all(subjectId);
  return duplicatesOf(candidate, bank).map((d) => ({
    ...d,
    message: `Near-duplicate of question #${d.question_id} (${Math.round(d.similarity * 100)}% similar): "${d.preview}"`,
  }));
}

router.post('/', (req, res) => {
  const err = validateQuestionBody(req.body || {});
  if (err) return res.status(400).json({ error: err });

  const { subject_id, class_id, difficulty } = req.body;
  if (!requireSubjectAccess(req, res, subject_id)) return;
  const question_text = sanitizeText(req.body.question_text);
  const cols = questionColumns(req.body);

  const result = db
    .prepare(
      `INSERT INTO questions (subject_id, class_id, question_text, option_a, option_b, option_c, option_d, correct_option, difficulty, question_type, model_answer)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      subject_id,
      class_id || null,
      question_text.trim(),
      cols.option_a, cols.option_b, cols.option_c, cols.option_d,
      cols.correct_option,
      difficulty || 'medium',
      cols.question_type,
      cols.model_answer
    );

  logActivity('admin', 'QUESTION_CREATED', `ID ${result.lastInsertRowid}`, req.ip);
  const dupWarnings = duplicateWarnings(subject_id, { id: Number(result.lastInsertRowid), question_text });
  res.status(201).json({
    id: result.lastInsertRowid, message: 'Question added successfully.',
    duplicate_warnings: dupWarnings,
  });
});

router.put('/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM questions WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Question not found.' });
  if (!requireSubjectAccess(req, res, existing.subject_id)) return;

  const inUse = db.prepare(
    `SELECT COUNT(*) as c FROM exam_questions eq
     JOIN exams e ON e.id = eq.exam_id
     WHERE eq.question_id = ? AND (e.is_published = 1 OR EXISTS (
       SELECT 1 FROM exam_attempts a WHERE a.exam_id = e.id))`
  ).get(req.params.id).c;
  if (inUse > 0) {
    return res.status(409).json({ error: 'This question is part of a published exam or an exam with attempts and can no longer be edited. Duplicate it to make changes.' });
  }

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Question details are required.' });
  }
  const merged = { ...existing, ...req.body };
  // Editing a descriptive question needs no dummy options/key: if
  // the type is descriptive (stored or sent), empty/absent options
  // and correct_option are fine and stored empty (see
  // questionColumns). Only MCQ edits require real options.
  const err = validateQuestionBody(merged);
  if (err) return res.status(400).json({ error: err });

  const cols = questionColumns(merged);
  db.prepare(
    `UPDATE questions SET subject_id=?, class_id=?, question_text=?, option_a=?, option_b=?, option_c=?, option_d=?,
     correct_option=?, difficulty=?, question_type=?, model_answer=?, updated_at=datetime('now') WHERE id=?`
  ).run(
    merged.subject_id,
    merged.class_id || null,
    sanitizeText(merged.question_text),
    cols.option_a, cols.option_b, cols.option_c, cols.option_d,
    cols.correct_option,
    merged.difficulty || 'medium',
    cols.question_type,
    cols.model_answer,
    req.params.id
  );

  logActivity('admin', 'QUESTION_UPDATED', `ID ${req.params.id}`, req.ip);
  const dupWarnings = duplicateWarnings(merged.subject_id, {
    id: Number(req.params.id), question_text: sanitizeText(merged.question_text),
  });
  res.json({ message: 'Question updated successfully.', duplicate_warnings: dupWarnings });
});

router.delete('/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM questions WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Question not found.' });
  if (!requireSubjectAccess(req, res, existing.subject_id)) return;
  // Prevent deletion of questions already used in an exam to preserve result integrity.
  const usage = db.prepare('SELECT COUNT(*) as c FROM exam_questions WHERE question_id = ?').get(req.params.id).c;
  if (usage > 0) {
    return res.status(409).json({ error: 'This question is used in one or more exams and cannot be deleted. Remove it from those exams first.' });
  }
  db.prepare('DELETE FROM questions WHERE id = ?').run(req.params.id);
  logActivity('admin', 'QUESTION_DELETED', `ID ${req.params.id}`, req.ip);
  res.json({ message: 'Question deleted successfully.' });
});

// Bulk delete
router.post('/bulk-delete', (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: 'ids array is required.' });
  // Exclude questions already used in exams.
  const placeholders = ids.map(() => '?').join(',');
  const used = db.prepare(`SELECT question_id FROM exam_questions WHERE question_id IN (${placeholders})`).all(...ids).map((r) => r.question_id);
  const usedSet = new Set(used);
  const deletable = ids.filter((id) => !usedSet.has(Number(id)));
  if (deletable.length === 0) {
    return res.status(409).json({ error: 'All selected questions are used in exams and cannot be deleted.' });
  }
  const delPlaceholders = deletable.map(() => '?').join(',');
  db.prepare(`DELETE FROM questions WHERE id IN (${delPlaceholders})`).run(...deletable);
  logActivity('admin', 'QUESTIONS_BULK_DELETED', `count=${deletable.length} skipped=${used.length}`, req.ip);
  res.json({ message: `${deletable.length} question(s) deleted. ${used.length} skipped (in use by exams).` });
});

// Import from Excel/CSV
// Expected columns: subject, class, question_text, option_a, option_b, option_c, option_d, correct_answer, difficulty
router.post('/import', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  const qFilename = (req.file.originalname || '').toLowerCase();
  if (!qFilename.endsWith('.csv') && !qFilename.endsWith('.xlsx') && !qFilename.endsWith('.xls')) {
    return res.status(400).json({ error: 'Only CSV or Excel (.xlsx/.xls) files are allowed.' });
  }

  try {
    const workbook = await loadWorkbook(req.file.buffer, req.file.originalname);
    const required = ['subject', 'question_text', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_answer'];
    const { worksheet, headerRowNumber, idx: found } = pickWorksheet(workbook, required);
    const headerRow = [];
    worksheet.getRow(headerRowNumber).eachCell({ includeEmpty: true }, (cell, col) => {
      headerRow[col] = String(cellText(cell)).trim().toLowerCase().replace(/[\s-]+/g, '_');
    });
    const colIndex = (name) => headerRow.findIndex((h) => h === name);
    const idx = {
      subject: found.subject, cls: colIndex('class'), text: found.question_text,
      a: found.option_a, b: found.option_b, c: found.option_c, d: found.option_d,
      correct: found.correct_answer, difficulty: colIndex('difficulty'),
    };

    const subjectCache = new Map();
    const getSubjectId = (name) => {
      const key = name.trim();
      if (subjectCache.has(key)) return subjectCache.get(key);
      let subj = db.prepare('SELECT id FROM subjects WHERE name = ?').get(key);
      if (!subj) {
        const result = db.prepare('INSERT INTO subjects (name) VALUES (?)').run(key);
        subj = { id: result.lastInsertRowid };
      }
      subjectCache.set(key, subj.id);
      return subj.id;
    };

    const classCache = new Map();
    const getClassId = (name) => {
      if (!name) return null;
      const key = name.trim();
      if (classCache.has(key)) return classCache.get(key);
      let cls = db.prepare('SELECT id FROM classes WHERE name = ?').get(key);
      if (!cls) {
        const result = db.prepare('INSERT INTO classes (name) VALUES (?)').run(key);
        cls = { id: result.lastInsertRowid };
      }
      classCache.set(key, cls.id);
      return cls.id;
    };

    const insertStmt = db.prepare(
      `INSERT INTO questions (subject_id, class_id, question_text, option_a, option_b, option_c, option_d, correct_option, difficulty)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    let created = 0; let skippedDuplicates = 0;
    const createdIds = [];
    const importedSubjects = new Set();
    const errors = [];
    const rows = [];
    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber <= headerRowNumber) return;
      rows.push({ row, rowNumber });
    });

    const importTx = db.transaction(() => {
      for (const { row, rowNumber } of rows) {
        const subjectName = cellText(row.getCell(idx.subject)).trim();
        const questionText = sanitizeText(cellText(row.getCell(idx.text)).trim());
        const optA = sanitizeText(cellText(row.getCell(idx.a)).trim());
        const optB = sanitizeText(cellText(row.getCell(idx.b)).trim());
        const optC = sanitizeText(cellText(row.getCell(idx.c)).trim());
        const optD = sanitizeText(cellText(row.getCell(idx.d)).trim());
        const correct = cellText(row.getCell(idx.correct)).trim().toUpperCase();
        const className = idx.cls !== -1 ? cellText(row.getCell(idx.cls)).trim() : '';
        const difficulty = idx.difficulty !== -1 ? cellText(row.getCell(idx.difficulty)).trim().toLowerCase() : 'medium';

        if (!subjectName || !questionText || !optA || !optB || !optC || !optD || !['A', 'B', 'C', 'D'].includes(correct)) {
          errors.push(`Row ${rowNumber}: missing/invalid fields, skipped.`);
          continue;
        }

        const subjectId = getSubjectId(subjectName);
        const scope = assignedSubjectIds(req.admin);
        if (scope !== null && !scope.includes(Number(subjectId))) {
          errors.push(`Row ${rowNumber}: subject "${subjectName}" is not assigned to you, skipped.`);
          continue;
        }
        const existing = db.prepare('SELECT id FROM questions WHERE subject_id = ? AND lower(trim(question_text)) = lower(trim(?))').get(subjectId, questionText); if (existing) { skippedDuplicates++; continue; } const info = insertStmt.run(
          subjectId,
          getClassId(className),
          questionText,
          optA,
          optB,
          optC,
          optD,
          correct,
          ['easy', 'medium', 'hard'].includes(difficulty) ? difficulty : 'medium'
        );
        created++;
        createdIds.push(Number(info.lastInsertRowid));
        importedSubjects.add(subjectName);
      }
    });

    importTx();

    logActivity('admin', 'QUESTIONS_IMPORTED', `created=${created}, errors=${errors.length}`, req.ip);
    res.json({ message: `Imported ${created} question(s) from sheet "${worksheet.name}".`, created, createdIds, skippedDuplicates, subjects: [...importedSubjects], sheet: worksheet.name, errors });
  } catch (err) {
    if (err instanceof SpreadsheetError) return res.status(400).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Import failed unexpectedly. Check the file format and try again.' });
  }
});

module.exports = router;
