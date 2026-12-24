const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const multer = require('multer');
const { loadWorkbook, pickWorksheet, cellText, SpreadsheetError } = require('../services/spreadsheetImport');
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
    has_session: !!(s.has_active_token || s.has_device_session),
    created_at: s.created_at,
  };
}

// List students (optional filter by class, search).
// classId=none selects students with no section (otherwise they are
// unreachable from the section filter). Pagination is opt-in via
// page/pageSize so existing callers still receive the full list; the
// Students page passes them and uses total/activeCount for its header
// instead of downloading every student to count/slice in the browser.
router.get('/', (req, res) => {
  const { classId, search } = req.query;
  let where = 'WHERE 1=1';
  const params = [];
  if (classId === 'none') {
    where += ' AND s.class_id IS NULL';
  } else if (classId) {
    const id = Number(classId);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid section filter.' });
    where += ' AND s.class_id = ?';
    params.push(id);
  }
  if (search) {
    // Escape LIKE wildcards so a literal %/_ in a name/roll no. cannot
    // silently widen the search to every student.
    const term = `%${String(search).replace(/[\\%_]/g, '\\$&')}%`;
    where += ` AND (s.admission_number LIKE ? ESCAPE '\\' OR s.surname LIKE ? ESCAPE '\\' OR s.first_name LIKE ? ESCAPE '\\')`;
    params.push(term, term, term);
  }
  const counts = db.prepare(
    `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN s.active = 1 THEN 1 ELSE 0 END), 0) AS active_count
     FROM students s ${where}`
  ).get(...params);
  let query = `SELECT s.*, c.name as class_name,
      (s.active_token IS NOT NULL) AS has_active_token,
      EXISTS(SELECT 1 FROM device_sessions ds WHERE ds.student_id = s.id AND ds.status IN ('pending','active')) AS has_device_session
    FROM students s LEFT JOIN classes c ON c.id = s.class_id ${where}
    ORDER BY s.surname ASC, s.first_name ASC, s.admission_number ASC`;
  let page = null;
  let pageSize = null;
  if (req.query.page !== undefined || req.query.pageSize !== undefined) {
    pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 50));
    const maxPage = Math.max(1, Math.ceil(counts.total / pageSize));
    // Clamp instead of returning an empty page when deletions/imports
    // shrink the list under the page the teacher is sitting on.
    page = Math.min(maxPage, Math.max(1, parseInt(req.query.page, 10) || 1));
    query += ' LIMIT ? OFFSET ?';
    params.push(pageSize, (page - 1) * pageSize);
  }
  const rows = db.prepare(query).all(...params);
  res.json({
    students: rows.map(studentRow),
    total: counts.total,
    activeCount: counts.active_count,
    inactiveCount: counts.total - counts.active_count,
    page,
    pageSize,
  });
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

  // No password needed for kiosk-only students. Store a stub hash so the
  // column stays non-null; it will never match a real bcrypt compare.
  const stubHash = '$2a$10$unusedstubhashfortelekioskstudentaccounts0000000000000';
  const result = db
    .prepare(
      `INSERT INTO students (admission_number, surname, first_name, other_name, class_id, password_hash, password_reset)
       VALUES (?, ?, ?, ?, ?, ?, 0)`
    )
    .run(admission_number.trim(), surname.trim(), first_name.trim(), other_name?.trim() || null, class_id || null, stubHash);

  logActivity('admin', 'STUDENT_CREATED', `${admission_number} - ${surname} ${first_name}`, req.ip);
  res.status(201).json({ id: result.lastInsertRowid, message: 'Student added successfully.' });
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
router.post('/:id/activate', requireFacultyScope, (req, res) => {
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  db.prepare(`UPDATE students SET active = 1, updated_at = datetime('now') WHERE id = ?`).run(req.params.id);
  logActivity('admin', 'STUDENT_ACTIVATED', student.admission_number, req.ip);
  res.json({ message: 'Student account activated.' });
});

// Deactivate a student account
router.post('/:id/deactivate', requireFacultyScope, (req, res) => {
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  db.prepare(`UPDATE students SET active = 0, active_token = NULL, updated_at = datetime('now') WHERE id = ?`).run(req.params.id);
  logActivity('admin', 'STUDENT_DEACTIVATED', student.admission_number, req.ip);
  res.json({ message: 'Student account deactivated.' });
});

// Force-logout a student. Clearing active_token alone is NOT enough on
// a kiosk: the student app holds the assignment token and auto-logs
// straight back in from the login screen, and an offline PC would do
// the same on reconnect. So also stop any pending/active device
// session (the assignment can no longer be reused; faculty restart the
// kiosk / reassign to let the student back in — attempt and answers
// are untouched) and drop the live socket. Works identically offline:
// the DB state is what the PC is checked against when it returns.
router.post('/:id/force-logout', requireFacultyScope, (req, res) => {
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  const hadSession = !!student.active_token;
  let stoppedDeviceSessions = 0;
  db.transaction(() => {
    db.prepare('UPDATE students SET active_token = NULL, active_login_at = NULL WHERE id = ?').run(req.params.id);
    stoppedDeviceSessions = db.prepare(
      `UPDATE device_sessions SET status = 'stopped', stopped_at = datetime('now')
       WHERE student_id = ? AND status IN ('pending', 'active')`
    ).run(req.params.id).changes;
  })();
  const io = req.app.get('io');
  if (io) {
    const room = io.in(`student:${student.id}`);
    room.emit('student:forceLogout', { reason: 'Signed out by faculty.' });
    // Give the event a beat to flush, then drop the socket so presence
    // counts stop showing the student as connected.
    const timer = setTimeout(() => room.disconnectSockets(true), 250);
    if (timer.unref) timer.unref();
  }
  logActivity('admin', 'STUDENT_FORCE_LOGOUT',
    `${student.admission_number} hadSession=${hadSession} stoppedDeviceSessions=${stoppedDeviceSessions}`, req.ip);
  res.json({
    ok: true,
    hadSession,
    stoppedDeviceSessions,
    message: !hadSession && !stoppedDeviceSessions
      ? 'Student had no active session (offline or already signed out). Nothing to clear.'
      : stoppedDeviceSessions
        ? 'Student signed out and their kiosk assignment ended. Restart the kiosk or reassign a system to let them back in; answers are preserved.'
        : 'Student signed out. They can sign in again.',
  });
});

// Import students from Excel/CSV
// Expected columns: admission_number, surname, first_name, other_name, class
router.post('/import', requireFacultyScope, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  const sFilename = (req.file.originalname || '').toLowerCase();
  if (!sFilename.endsWith('.csv') && !sFilename.endsWith('.xlsx') && !sFilename.endsWith('.xls')) {
    return res.status(400).json({ error: 'Only CSV or Excel (.xlsx/.xls) files are allowed.' });
  }

  try {
    const workbook = await loadWorkbook(req.file.buffer, req.file.originalname);
    const { worksheet, headerRowNumber, idx: found } = pickWorksheet(workbook, ['admission_number', 'surname', 'first_name']);
    const headerRow = [];
    worksheet.getRow(headerRowNumber).eachCell({ includeEmpty: true }, (cell, col) => {
      headerRow[col] = String(cellText(cell)).trim().toLowerCase().replace(/[\s-]+/g, '_');
    });
    const colIndex = (name) => headerRow.findIndex((h) => h === name);
    const idxAdm = found.admission_number;
    const idxSurname = found.surname;
    const idxFirst = found.first_name;
    const idxOther = colIndex('other_name');
    const idxClass = colIndex('class');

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

    const stubHash = '$2a$10$unusedstubhashfortelekioskstudentaccounts0000000000000';
    const insertStmt = db.prepare(
      `INSERT INTO students (admission_number, surname, first_name, other_name, class_id, password_hash, password_reset)
       VALUES (?, ?, ?, ?, ?, ?, 0)`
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
      if (rowNumber <= headerRowNumber) return; // header
      rows.push({ row, rowNumber });
    });

    const importTx = db.transaction(() => {
      for (const { row, rowNumber } of rows) {
        const admissionNumber = cellText(row.getCell(idxAdm)).trim();
        const surname = cellText(row.getCell(idxSurname)).trim();
        const firstName = cellText(row.getCell(idxFirst)).trim();
        const otherName = idxOther !== -1 ? cellText(row.getCell(idxOther)).trim() : '';
        const className = idxClass !== -1 ? cellText(row.getCell(idxClass)).trim() : '';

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
          insertStmt.run(admissionNumber, surname, firstName, otherName || null, classId, stubHash);
          created++;
        }
      }
    });

    importTx();

    // Log only after the import transaction commits, so the audit event
    // reflects a durable change and not a transaction that later rolled back.
    logActivity('admin', 'STUDENTS_IMPORTED', `created=${created}, updated=${updated}, errors=${errors.length}`, req.ip);
    res.json({ message: `Imported from sheet "${worksheet.name}": ${created} created, ${updated} updated.`, created, updated, sheet: worksheet.name, errors });
  } catch (err) {
    if (err instanceof SpreadsheetError) return res.status(400).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Import failed unexpectedly. Check the file format and try again.' });
  }
});

module.exports = router;
