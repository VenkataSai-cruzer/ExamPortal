const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const multer = require('multer');
const ExcelJS = require('exceljs');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { sanitizeText } = require('../utils/sanitize');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

function generateTempPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 10; i++) {
    out += chars.charAt(crypto.randomInt(chars.length));
  }
  return out;
}

router.use(requireAdmin);

function studentRow(s) {
  return {
    id: s.id,
    admission_number: s.admission_number,
    surname: s.surname,
    first_name: s.first_name,
    other_name: s.other_name,
    class_id: s.class_id,
    class_name: s.class_name,
    password_reset: !!s.password_reset,
    active: !!s.active,
    created_at: s.created_at,
  };
}

// List students (optional filter by class, search)
router.get('/', (req, res) => {
  const { classId, search } = req.query;
  let query = `SELECT s.*, c.name as class_name FROM students s LEFT JOIN classes c ON c.id = s.class_id WHERE 1=1`;
  const params = [];
  if (classId) {
    query += ' AND s.class_id = ?';
    params.push(classId);
  }
  if (search) {
    query += ' AND (s.admission_number LIKE ? OR s.surname LIKE ? OR s.first_name LIKE ?)';
    const term = `%${search}%`;
    params.push(term, term, term);
  }
  query += ' ORDER BY s.surname ASC';
  const rows = db.prepare(query).all(...params);
  res.json({ students: rows.map(studentRow) });
});

router.get('/:id', (req, res) => {
  const s = db
    .prepare(
      `SELECT s.*, c.name as class_name FROM students s LEFT JOIN classes c ON c.id = s.class_id WHERE s.id = ?`
    )
    .get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Student not found.' });
  res.json({ student: studentRow(s) });
});

// Create single student - password defaults to surname (lowercased, trimmed)
router.post('/', (req, res) => {
  const admission_number = sanitizeText(req.body.admission_number);
  const surname = sanitizeText(req.body.surname);
  const first_name = sanitizeText(req.body.first_name);
  const other_name = sanitizeText(req.body.other_name);
  const class_id = req.body.class_id;
  if (!admission_number || !surname || !first_name) {
    return res.status(400).json({ error: 'Admission number, surname, and first name are required.' });
  }

  const existing = db.prepare('SELECT id FROM students WHERE admission_number = ?').get(String(admission_number).trim());
  if (existing) {
    return res.status(409).json({ error: 'A student with this admission number already exists.' });
  }

  const tempPassword = generateTempPassword();
  const passwordHash = bcrypt.hashSync(tempPassword, 10);
  const result = db
    .prepare(
      `INSERT INTO students (admission_number, surname, first_name, other_name, class_id, password_hash, password_reset)
       VALUES (?, ?, ?, ?, ?, ?, 1)`
    )
    .run(admission_number.trim(), surname.trim(), first_name.trim(), other_name?.trim() || null, class_id || null, passwordHash);

  logActivity('admin', 'STUDENT_CREATED', `${admission_number} - ${surname} ${first_name}`, req.ip);
  res.status(201).json({ id: result.lastInsertRowid, message: 'Student added successfully.', temporaryPassword: tempPassword });
});

// Update student
router.put('/:id', (req, res) => {
  const admission_number = req.body.admission_number !== undefined ? sanitizeText(req.body.admission_number) : undefined;
  const surname = req.body.surname !== undefined ? sanitizeText(req.body.surname) : undefined;
  const first_name = req.body.first_name !== undefined ? sanitizeText(req.body.first_name) : undefined;
  const other_name = req.body.other_name !== undefined ? sanitizeText(req.body.other_name) : undefined;
  const class_id = req.body.class_id;
  const existing = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Student not found.' });

  if (admission_number && admission_number !== existing.admission_number) {
    const dupe = db.prepare('SELECT id FROM students WHERE admission_number = ? AND id != ?').get(admission_number.trim(), req.params.id);
    if (dupe) return res.status(409).json({ error: 'Another student already uses this admission number.' });
  }

  db.prepare(
    `UPDATE students SET admission_number = ?, surname = ?, first_name = ?, other_name = ?, class_id = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    admission_number?.trim() || existing.admission_number,
    surname?.trim() || existing.surname,
    first_name?.trim() || existing.first_name,
    other_name?.trim() ?? existing.other_name,
    class_id ?? existing.class_id,
    req.params.id
  );

  logActivity('admin', 'STUDENT_UPDATED', `ID ${req.params.id}`, req.ip);
  res.json({ message: 'Student updated successfully.' });
});

// Delete student
router.delete('/:id', requireFacultyScope, (req, res) => {
  const existing = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Student not found.' });
  const attemptCount = db.prepare('SELECT COUNT(*) as c FROM exam_attempts WHERE student_id = ?').get(req.params.id).c;
  if (attemptCount > 0) {
    return res.status(409).json({ error: 'This student has exam attempts and cannot be deleted. Deactivate the account instead to preserve history.' });
  }
  db.prepare('DELETE FROM students WHERE id = ?').run(req.params.id);
  logActivity('admin', 'STUDENT_DELETED', `${existing.admission_number} - ${existing.surname}`, req.ip);
  res.json({ message: 'Student deleted successfully.' });
});

// Reset a student's password back to their surname
router.post('/:id/reset-password', requireFacultyScope, (req, res) => {
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!student) return res.status(404).json({ error: 'Student not found.' });

  const { newPassword } = req.body;
  const passwordToUse = newPassword && String(newPassword).trim() ? String(newPassword).trim() : generateTempPassword();
  const hash = bcrypt.hashSync(passwordToUse, 10);

  db.prepare(
    `UPDATE students SET password_hash = ?, password_reset = 1, active_token = NULL, updated_at = datetime('now') WHERE id = ?`
  ).run(hash, req.params.id);

  logActivity('admin', 'STUDENT_PASSWORD_RESET', student.admission_number, req.ip);
  res.json({
    message: 'Password reset successfully.',
    temporaryPassword: newPassword && String(newPassword).trim() ? undefined : passwordToUse,
  });
});

// Activate a student account
router.post('/:id/activate', (req, res) => {
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  db.prepare(`UPDATE students SET active = 1, updated_at = datetime('now') WHERE id = ?`).run(req.params.id);
  logActivity('admin', 'STUDENT_ACTIVATED', student.admission_number, req.ip);
  res.json({ message: 'Student account activated.' });
});

// Deactivate a student account
router.post('/:id/deactivate', (req, res) => {
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  db.prepare(`UPDATE students SET active = 0, active_token = NULL, updated_at = datetime('now') WHERE id = ?`).run(req.params.id);
  logActivity('admin', 'STUDENT_DEACTIVATED', student.admission_number, req.ip);
  res.json({ message: 'Student account deactivated.' });
});

// Force-logout a student (clears their active session, freeing up single-login slot)
router.post('/:id/force-logout', (req, res) => {
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  db.prepare('UPDATE students SET active_token = NULL WHERE id = ?').run(req.params.id);
  logActivity('admin', 'STUDENT_FORCE_LOGOUT', student.admission_number, req.ip);
  res.json({ message: 'Student session cleared.' });
});

// Import students from Excel/CSV
// Expected columns: admission_number, surname, first_name, other_name, class
router.post('/import', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  const sFilename = (req.file.originalname || '').toLowerCase();
  if (!sFilename.endsWith('.csv') && !sFilename.endsWith('.xlsx') && !sFilename.endsWith('.xls')) {
    return res.status(400).json({ error: 'Only CSV or Excel (.xlsx/.xls) files are allowed.' });
  }

  try {
    const workbook = new ExcelJS.Workbook();
    const filename = req.file.originalname.toLowerCase();

    if (filename.endsWith('.csv')) {
      await workbook.csv.read(require('stream').Readable.from(req.file.buffer));
    } else {
      await workbook.xlsx.load(req.file.buffer);
    }

    const worksheet = workbook.worksheets[0];
    const headerRow = worksheet.getRow(1).values.map((v) => (v ? String(v).trim().toLowerCase() : ''));

    const colIndex = (name) => headerRow.findIndex((h) => h === name);
    const idxAdm = colIndex('admission_number');
    const idxSurname = colIndex('surname');
    const idxFirst = colIndex('first_name');
    const idxOther = colIndex('other_name');
    const idxClass = colIndex('class');

    if (idxAdm === -1 || idxSurname === -1 || idxFirst === -1) {
      return res.status(400).json({
        error: 'File must contain columns: admission_number, surname, first_name (other_name and class optional).',
      });
    }

    const classCache = new Map();
    const getClassId = (className) => {
      if (!className) return null;
      const key = className.trim();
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
      `INSERT INTO students (admission_number, surname, first_name, other_name, class_id, password_hash, password_reset)
       VALUES (?, ?, ?, ?, ?, ?, 1)`
    );
    const updateStmt = db.prepare(
      `UPDATE students SET surname = ?, first_name = ?, other_name = ?, class_id = ?, updated_at = datetime('now')
       WHERE admission_number = ?`
    );
    const existsStmt = db.prepare('SELECT id FROM students WHERE admission_number = ?');

    let created = 0;
    let updated = 0;
    const errors = [];
    const temporaryPasswords = [];

    const rows = [];
    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return; // header
      rows.push({ row, rowNumber });
    });

    const importTx = db.transaction(() => {
      for (const { row, rowNumber } of rows) {
        const admissionNumber = String(row.values[idxAdm] || '').trim();
        const surname = String(row.values[idxSurname] || '').trim();
        const firstName = String(row.values[idxFirst] || '').trim();
        const otherName = idxOther !== -1 ? String(row.values[idxOther] || '').trim() : '';
        const className = idxClass !== -1 ? String(row.values[idxClass] || '').trim() : '';

        if (!admissionNumber || !surname || !firstName) {
          errors.push(`Row ${rowNumber}: missing required fields, skipped.`);
          continue;
        }

        const classId = getClassId(className);
        const existing = existsStmt.get(admissionNumber);

        if (existing) {
          updateStmt.run(surname, firstName, otherName || null, classId, admissionNumber);
          updated++;
        } else {
          const tempPassword = generateTempPassword();
          const passwordHash = bcrypt.hashSync(tempPassword, 10);
          insertStmt.run(admissionNumber, surname, firstName, otherName || null, classId, passwordHash);
          temporaryPasswords.push({ admission_number: admissionNumber, password: tempPassword });
          created++;
        }
      }
    });

    importTx();

    // Log only after the import transaction commits, so the audit event
    // reflects a durable change and not a transaction that later rolled back.
    logActivity('admin', 'STUDENTS_IMPORTED', `created=${created}, updated=${updated}, errors=${errors.length}`, req.ip);
    res.json({ message: 'Import complete.', created, updated, errors, temporaryPasswords });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to process file. Ensure it is a valid Excel or CSV file.' });
  }
});

module.exports = router;
