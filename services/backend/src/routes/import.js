const express = require('express');
const multer = require('multer');
const db = require('../db/db');
const { requireAdmin } = require('../middleware/auth');
const { assignedSubjectIds } = require('../utils/facultyScope');
const { logActivity } = require('../utils/activityLog');
const { previewImport, saveImport, ImportError } = require('../services/universalImport');

// Universal import: upload ANY Excel/CSV/PDF -> editable preview rows ->
// teacher edits -> explicit save. Preview never writes to the database.
// The legacy direct-save /api/students/import and /api/questions/import
// endpoints keep working unchanged for existing flows (exam wizard).
const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.use(requireAdmin); // admin/teacher/faculty, as existing import routes

function handleError(err, res, what) {
  if (err instanceof ImportError) return res.status(err.status).json({ error: err.message });
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'File must be 10 MB or smaller.' });
  console.error(err);
  return res.status(500).json({ error: `${what} failed unexpectedly. Check the file format and try again.` });
}

// POST /api/import/preview  multipart: file, kind=students|questions
// -> { kind, fileName, format, sheetNames, chosenSheet, headersFound,
//      rows: [{...fields, _row, _errors, _duplicate}],
//      summary: {total, valid, invalid, duplicates}, warnings: [string] }
router.post('/preview', (req, res, next) => {
  upload.single('file')(req, res, (err) => (err ? handleError(err, res, 'Import preview') : next()));
}, async (req, res) => {
  const kind = String((req.body && req.body.kind) || req.query.kind || '').toLowerCase();
  if (!['students', 'questions'].includes(kind)) {
    return res.status(400).json({ error: 'kind must be "students" or "questions".' });
  }
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  try {
    const result = await previewImport(db, assignedSubjectIds(req.admin), {
      kind, fileName: req.file.originalname, buffer: req.file.buffer,
    });
    res.json(result);
  } catch (err) {
    handleError(err, res, 'Import preview');
  }
});

// POST /api/import/save  JSON { kind, rows: [edited rows] }
// -> { kind, created, skipped, errors: [{row, error}], createdIds }
router.post('/save', (req, res) => {
  const kind = String((req.body && req.body.kind) || '').toLowerCase();
  if (!['students', 'questions'].includes(kind)) {
    return res.status(400).json({ error: 'kind must be "students" or "questions".' });
  }
  try {
    const result = saveImport(db, assignedSubjectIds(req.admin), { kind, rows: req.body.rows });
    logActivity('admin', kind === 'students' ? 'STUDENTS_IMPORTED' : 'QUESTIONS_IMPORTED',
      `universal created=${result.created}, skipped=${result.skipped}`, req.ip);
    res.json(result);
  } catch (err) {
    handleError(err, res, 'Import save');
  }
});

module.exports = router;
