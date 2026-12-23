const express = require('express');
const multer = require('multer');
const { loadWorkbook, pickWorksheet, cellText, SpreadsheetError } = require('../services/spreadsheetImport');
const db = require('../db/db');
const { requireAdmin } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { sanitizeText } = require('../utils/sanitize');
const { assignedSubjectIds, requireSubjectAccess } = require('../utils/facultyScope');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.use(requireAdmin);

// List / search / filter questions
router.get('/', (req, res) => {
  const { subjectId, classId, difficulty, search, page = 1, pageSize = 50 } = req.query;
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
  const offset = (Number(page) - 1) * Number(pageSize);
  query += ' ORDER BY q.created_at DESC LIMIT ? OFFSET ?';
  params.push(Number(pageSize), offset);

  const rows = db.prepare(query).all(...params);
  res.json({ questions: rows, total: countRow.total, page: Number(page), pageSize: Number(pageSize) });
});

router.get('/:id', (req, res) => {
  const q = db.prepare('SELECT * FROM questions WHERE id = ?').get(req.params.id);
  if (!q) return res.status(404).json({ error: 'Question not found.' });
  if (!requireSubjectAccess(req, res, q.subject_id)) return;
  res.json({ question: q });
});

function validateQuestionBody(body) {
  const required = ['subject_id', 'question_text', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_option'];
  for (const field of required) {
    if (!body[field] && body[field] !== 0) return `${field} is required.`;
  }
  if (!['A', 'B', 'C', 'D'].includes(String(body.correct_option).toUpperCase())) {
    return 'correct_option must be A, B, C, or D.';
  }
  return null;
}

router.post('/', (req, res) => {
  const err = validateQuestionBody(req.body);
  if (err) return res.status(400).json({ error: err });

  const { subject_id, class_id, correct_option, difficulty } = req.body;
  if (!requireSubjectAccess(req, res, subject_id)) return;
  const question_text = sanitizeText(req.body.question_text);
  const option_a = sanitizeText(req.body.option_a);
  const option_b = sanitizeText(req.body.option_b);
  const option_c = sanitizeText(req.body.option_c);
  const option_d = sanitizeText(req.body.option_d);

  const result = db
    .prepare(
      `INSERT INTO questions (subject_id, class_id, question_text, option_a, option_b, option_c, option_d, correct_option, difficulty)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      subject_id,
      class_id || null,
      question_text.trim(),
      option_a.trim(),
      option_b.trim(),
      option_c.trim(),
      option_d.trim(),
      correct_option.toUpperCase(),
      difficulty || 'medium'
    );

  logActivity('admin', 'QUESTION_CREATED', `ID ${result.lastInsertRowid}`, req.ip);
  res.status(201).json({ id: result.lastInsertRowid, message: 'Question added successfully.' });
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

  const merged = { ...existing, ...req.body };
  const err = validateQuestionBody(merged);
  if (err) return res.status(400).json({ error: err });

  db.prepare(
    `UPDATE questions SET subject_id=?, class_id=?, question_text=?, option_a=?, option_b=?, option_c=?, option_d=?,
     correct_option=?, difficulty=?, updated_at=datetime('now') WHERE id=?`
  ).run(
    merged.subject_id,
    merged.class_id || null,
    sanitizeText(merged.question_text),
    sanitizeText(merged.option_a),
    sanitizeText(merged.option_b),
    sanitizeText(merged.option_c),
    sanitizeText(merged.option_d),
    merged.correct_option.toUpperCase(),
    merged.difficulty || 'medium',
    req.params.id
  );

  logActivity('admin', 'QUESTION_UPDATED', `ID ${req.params.id}`, req.ip);
  res.json({ message: 'Question updated successfully.' });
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

    let created = 0;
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
        const info = insertStmt.run(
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
    res.json({ message: `Imported ${created} question(s) from sheet "${worksheet.name}".`, created, createdIds, subjects: [...importedSubjects], sheet: worksheet.name, errors });
  } catch (err) {
    if (err instanceof SpreadsheetError) return res.status(400).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Import failed unexpectedly. Check the file format and try again.' });
  }
});

module.exports = router;
