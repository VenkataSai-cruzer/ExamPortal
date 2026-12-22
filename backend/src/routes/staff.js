const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../db/db');
const { requireSuperAdmin } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { sanitizeText } = require('../utils/sanitize');

const router = express.Router();

router.use(requireSuperAdmin);

function generateTempPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 12; i++) {
    out += chars.charAt(crypto.randomInt(chars.length));
  }
  return out;
}

// List all staff accounts
router.get('/', (req, res) => {
  const rows = db
    .prepare('SELECT id, username, role, active, full_name, school_name, created_at, updated_at FROM admin ORDER BY id ASC')
    .all();
  for (const row of rows) {
    row.subject_ids = db.prepare('SELECT subject_id FROM faculty_subjects WHERE admin_id = ?').all(row.id).map((r) => r.subject_id);
  }
  res.json({ staff: rows });
});

// Get single staff account
router.get('/:id', (req, res) => {
  const row = db
    .prepare('SELECT id, username, role, active, full_name, school_name, created_at, updated_at FROM admin WHERE id = ?')
    .get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Staff account not found.' });
  res.json({ staff: row });
});

// Create staff account
router.post('/', (req, res) => {
  const { username, role, full_name, password } = req.body;
  if (!username || !username.trim()) {
    return res.status(400).json({ error: 'Username is required.' });
  }
  const cleanUsername = username.trim().toLowerCase();
  if (cleanUsername.length < 3) {
    return res.status(400).json({ error: 'Username must be at least 3 characters.' });
  }

  const validRole = role === 'teacher' ? 'teacher' : 'faculty';
  if (role && role !== 'admin' && role !== 'teacher' && role !== 'faculty') {
    return res.status(400).json({ error: 'Role must be admin, teacher or faculty.' });
  }

  const existing = db.prepare('SELECT id FROM admin WHERE username = ?').get(cleanUsername);
  if (existing) {
    return res.status(409).json({ error: 'Username already exists.' });
  }

  const tempPassword = password && String(password).trim() ? String(password).trim() : generateTempPassword();
  if (tempPassword.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }

  const hash = bcrypt.hashSync(tempPassword, 10);
  const result = db
    .prepare(
      `INSERT INTO admin (username, password_hash, role, full_name, school_name, active) VALUES (?, ?, ?, ?, ?, 1)`
    )
    .run(
      cleanUsername,
      hash,
      validRole,
      sanitizeText(full_name || cleanUsername),
      'My College'
    );

  logActivity(req.admin.username, 'STAFF_CREATED', `${cleanUsername} (${validRole})`, req.ip);
  res.status(201).json({
    id: result.lastInsertRowid,
    username: cleanUsername,
    role: validRole,
    temporaryPassword: password && String(password).trim() ? undefined : tempPassword,
    message: 'Staff account created successfully.',
  });
});

// Edit staff account
router.put('/:id', (req, res) => {
  const staff = db.prepare('SELECT * FROM admin WHERE id = ?').get(req.params.id);
  if (!staff) return res.status(404).json({ error: 'Staff account not found.' });

  // Prevent editing the primary admin account's role to teacher
  if (staff.username === 'admin' && req.body.role === 'teacher') {
    return res.status(400).json({ error: 'Cannot change the primary admin role.' });
  }

  const { full_name, role, school_name } = req.body;
  const newRole = role === 'teacher' ? 'teacher' : role === 'faculty' ? 'faculty' : role === 'admin' ? 'admin' : staff.role;
  const newFullName = full_name ? sanitizeText(full_name) : staff.full_name;
  const newSchoolName = school_name ? sanitizeText(school_name) : staff.school_name;

  db.prepare(
    `UPDATE admin SET full_name = ?, role = ?, school_name = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(newFullName, newRole, newSchoolName, req.params.id);

  logActivity(req.admin.username, 'STAFF_UPDATED', `${staff.username}`, req.ip);
  res.json({ message: 'Staff account updated successfully.' });
});

// Deactivate staff account
router.post('/:id/deactivate', (req, res) => {
  const staff = db.prepare('SELECT * FROM admin WHERE id = ?').get(req.params.id);
  if (!staff) return res.status(404).json({ error: 'Staff account not found.' });
  if (staff.username === 'admin') {
    return res.status(400).json({ error: 'Cannot deactivate the primary admin account.' });
  }
  if (staff.id === req.admin.id) {
    return res.status(400).json({ error: 'Cannot deactivate your own account.' });
  }

  db.prepare(`UPDATE admin SET active = 0, updated_at = datetime('now') WHERE id = ?`).run(req.params.id);
  logActivity(req.admin.username, 'STAFF_DEACTIVATED', staff.username, req.ip);
  res.json({ message: 'Staff account deactivated.' });
});

// Activate staff account
router.post('/:id/activate', (req, res) => {
  const staff = db.prepare('SELECT * FROM admin WHERE id = ?').get(req.params.id);
  if (!staff) return res.status(404).json({ error: 'Staff account not found.' });

  db.prepare(`UPDATE admin SET active = 1, updated_at = datetime('now') WHERE id = ?`).run(req.params.id);
  logActivity(req.admin.username, 'STAFF_ACTIVATED', staff.username, req.ip);
  res.json({ message: 'Staff account activated.' });
});

// Reset staff password
router.post('/:id/reset-password', (req, res) => {
  const staff = db.prepare('SELECT * FROM admin WHERE id = ?').get(req.params.id);
  if (!staff) return res.status(404).json({ error: 'Staff account not found.' });

  const { newPassword } = req.body;
  const passwordToUse = newPassword && String(newPassword).trim() ? String(newPassword).trim() : generateTempPassword();
  if (passwordToUse.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }

  const hash = bcrypt.hashSync(passwordToUse, 10);
  db.prepare(`UPDATE admin SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(hash, req.params.id);

  logActivity(req.admin.username, 'STAFF_PASSWORD_RESET', staff.username, req.ip);
  res.json({
    message: 'Password reset successfully.',
    temporaryPassword: newPassword && String(newPassword).trim() ? undefined : passwordToUse,
  });
});

// Delete staff account (admin only, cannot delete primary admin)
router.delete('/:id', (req, res) => {
  const staff = db.prepare('SELECT * FROM admin WHERE id = ?').get(req.params.id);
  if (!staff) return res.status(404).json({ error: 'Staff account not found.' });
  if (staff.username === 'admin') {
    return res.status(400).json({ error: 'Cannot delete the primary admin account.' });
  }
  if (staff.id === req.admin.id) {
    return res.status(400).json({ error: 'Cannot delete your own account.' });
  }

  db.prepare('DELETE FROM admin WHERE id = ?').run(req.params.id);
  logActivity(req.admin.username, 'STAFF_DELETED', staff.username, req.ip);
  res.json({ message: 'Staff account deleted successfully.' });
});

module.exports = router;


// Assign subjects to a faculty member. Once assigned, that teacher
// sees/manages only those subjects. Empty list = unrestricted.
router.put('/:id/subjects', (req, res) => {
  const staff = db.prepare('SELECT * FROM admin WHERE id = ?').get(req.params.id);
  if (!staff) return res.status(404).json({ error: 'Staff account not found.' });
  const ids = Array.isArray(req.body && req.body.subjectIds) ? req.body.subjectIds.map(Number) : null;
  if (!ids || ids.some((id) => !Number.isInteger(id))) {
    return res.status(400).json({ error: 'subjectIds must be an array of subject ids.' });
  }
  for (const id of ids) {
    if (!db.prepare('SELECT id FROM subjects WHERE id = ?').get(id)) {
      return res.status(400).json({ error: `Subject ${id} does not exist.` });
    }
  }
  db.transaction(() => {
    db.prepare('DELETE FROM faculty_subjects WHERE admin_id = ?').run(req.params.id);
    const insert = db.prepare('INSERT INTO faculty_subjects (admin_id, subject_id) VALUES (?,?)');
    for (const id of [...new Set(ids)]) insert.run(req.params.id, id);
  })();
  logActivity('admin', 'FACULTY_SUBJECTS_ASSIGNED', `staff=${staff.username} subjects=${ids.join(',') || 'all'}`, req.ip);
  res.json({ message: ids.length ? 'Subjects assigned.' : 'Assignments cleared — unrestricted.', subjectIds: ids });
});
