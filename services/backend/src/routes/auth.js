const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db/db');
const { signToken, hashToken, requireAdmin, requireStudent } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { createFailureRateLimiter } = require('../middleware/rateLimit');
const { generateTotpSecret, verifyTotp, otpauthUrl } = require('../utils/totp');
const { encrypt, decrypt } = require('../utils/cctvCrypto');
const { getPresence, confirmPresence } = require('../utils/presence');
// A bound-device login in this launch is lobby proof for this launch
// (second Start Kiosk must not inherit stale presence, and the Start
// Exam gate must not depend on a lobby poll having happened first).
// Faculty absent marks are never overridden.
function confirmLoginPresence(examId, studentId, deviceId) {
  try {
    const existing = getPresence(db, examId, studentId);
    if (existing && existing.status === 'absent') return;
    confirmPresence(db, { examId, studentId, deviceId });
  } catch (e) { /* presence is advisory; login must not fail on it */ }
}

const adminLoginLimiter = createFailureRateLimiter({ windowMs: 15 * 60 * 1000, max: 10, keyFn: (req) => `admin:${req.ip}` });
const crypto = require('crypto');
const studentLoginLimiter = createFailureRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  // Kiosk logins send only an assignment token, so key those by a token digest
  // instead of one shared per-IP bucket (which would block a whole lab behind NAT).
  // Non-string values key as empty: the handler rejects them with 400,
  // and the limiter must never throw on a malformed body.
  keyFn: (req) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const admission = typeof body.admissionNumber === 'string' ? body.admissionNumber : '';
    const assignment = typeof body.assignmentToken === 'string' ? body.assignmentToken : '';
    const scope = admission || (assignment ? crypto.createHash('sha256').update(assignment).digest('hex').slice(0, 16) : '');
    return `student:${req.ip}:${scope}`;
  },
});
// Authenticated credential checks (TOTP, password change) get the same
// failure budget as login: a stolen session must not brute-force the
// current password / 2FA code at full speed.
const credentialLimiter = createFailureRateLimiter({
  windowMs: 15 * 60 * 1000, max: 10,
  keyFn: (req) => `credential:${req.ip}:${(req.admin && req.admin.id) || (req.student && req.student.id) || 'anon'}`,
});

// Type validation for every credential field, before any .trim(),
// bcrypt.compare or jwt.verify sees it. Express 4 does not forward
// async throws to the error handler, so {"username": 123} used to
// hang/crash the login request instead of answering 400.
function bodyObject(req) {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body : null;
}
// Returns an error string, or null when every named field that is
// present is a string within its length cap. Absent fields stay
// absent so existing required-field messages keep working.
function stringFieldsError(body, caps) {
  for (const [field, max] of Object.entries(caps)) {
    const value = body[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') return `${field} must be text.`;
    if (value.length > max) return `${field} is too long.`;
  }
  return null;
}
const LOGIN_CAPS = { username: 128, admissionNumber: 128, password: 1024,
  currentPassword: 1024, newPassword: 1024, totpCode: 16, code: 16,
  assignmentToken: 4096 };

const router = express.Router();

// -------------------- ADMIN LOGIN --------------------
router.post('/admin/login', adminLoginLimiter, async (req, res) => {
  const body = bodyObject(req);
  if (!body) return res.status(400).json({ error: 'Username and password are required.' });
  const typeError = stringFieldsError(body, LOGIN_CAPS);
  if (typeError) return res.status(400).json({ error: typeError });
  const { username, password, totpCode } = body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required.' });
  }

  const admin = db.prepare('SELECT id, username, password_hash, role, full_name, school_name, active, totp_enabled, totp_secret_enc FROM admin WHERE username = ?').get(username.trim());
  if (!admin || !(await bcrypt.compare(password, admin.password_hash))) {
    logActivity(username || 'unknown', 'ADMIN_LOGIN_FAILED', '', req.ip);
    return res.status(401).json({ error: 'Invalid username or password.' });
  }
  if (!admin.active) {
    logActivity(username || 'unknown', 'ADMIN_LOGIN_FAILED_INACTIVE', '', req.ip);
    return res.status(403).json({ error: 'Account is deactivated.' });
  }

  // Two-factor: password alone is not enough when TOTP is enabled.
  if (admin.totp_enabled && admin.totp_secret_enc) {
    if (!totpCode) {
      return res.json({ requiresTotp: true, message: 'Enter the 6-digit code from your authenticator app.' });
    }
    let secret = null;
    try { secret = decrypt(admin.totp_secret_enc); } catch (e) {}
    if (!secret || !verifyTotp(secret, totpCode)) {
      logActivity(admin.username, 'ADMIN_LOGIN_TOTP_FAILED', '', req.ip);
      return res.status(401).json({ error: 'Invalid two-factor code.' });
    }
  }

  const token = signToken({ id: admin.id, role: admin.role, username: admin.username });
  logActivity(admin.username, 'ADMIN_LOGIN_SUCCESS', '', req.ip);

  res.json({
    token,
    admin: {
      id: admin.id,
      username: admin.username,
      role: admin.role,
      full_name: admin.full_name,
      school_name: admin.school_name,
      school_logo: null, // logo loads only in Settings; keeps login fast
    },
  });
});

// -------------------- ADMIN 2FA (TOTP) --------------------
router.get('/admin/totp/status', requireAdmin, (req, res) => {
  const admin = db.prepare('SELECT totp_enabled FROM admin WHERE id = ?').get(req.admin.id);
  res.json({ enabled: !!(admin && admin.totp_enabled) });
});

router.post('/admin/totp/setup', requireAdmin, (req, res) => {
  const secret = generateTotpSecret();
  db.prepare('UPDATE admin SET totp_secret_enc = ? WHERE id = ?')
    .run(encrypt(secret), req.admin.id);
  res.json({
    secret,
    otpauthUrl: otpauthUrl({ secret, username: req.admin.username }),
    message: 'Add this secret to your authenticator app, then confirm with a code to enable 2FA.',
  });
});

router.post('/admin/totp/enable', requireAdmin, credentialLimiter, (req, res) => {
  const body = bodyObject(req) || {};
  const typeError = stringFieldsError(body, LOGIN_CAPS);
  if (typeError) return res.status(400).json({ error: typeError });
  const admin = db.prepare('SELECT * FROM admin WHERE id = ?').get(req.admin.id);
  if (!admin.totp_secret_enc) return res.status(400).json({ error: 'Run setup first.' });
  let secret = null;
  try { secret = decrypt(admin.totp_secret_enc); } catch (e) {}
  if (!secret || !verifyTotp(secret, body.code)) {
    return res.status(401).json({ error: 'Invalid code. Check your authenticator app and try again.' });
  }
  db.prepare('UPDATE admin SET totp_enabled = 1 WHERE id = ?').run(req.admin.id);
  logActivity(req.admin.username, 'ADMIN_2FA_ENABLED', '', req.ip);
  res.json({ ok: true, enabled: true });
});

router.post('/admin/totp/disable', requireAdmin, credentialLimiter, async (req, res) => {
  const body = bodyObject(req) || {};
  const typeError = stringFieldsError(body, LOGIN_CAPS);
  if (typeError) return res.status(400).json({ error: typeError });
  const admin = db.prepare('SELECT * FROM admin WHERE id = ?').get(req.admin.id);
  if (!body.password || !(await bcrypt.compare(body.password, admin.password_hash))) {
    return res.status(401).json({ error: 'Password confirmation required to disable 2FA.' });
  }
  db.prepare('UPDATE admin SET totp_enabled = 0, totp_secret_enc = NULL WHERE id = ?').run(req.admin.id);
  logActivity(req.admin.username, 'ADMIN_2FA_DISABLED', '', req.ip);
  res.json({ ok: true, enabled: false });
});

// Change admin password
router.post('/admin/change-password', requireAdmin, credentialLimiter, async (req, res) => {
  const body = bodyObject(req);
  if (!body) return res.status(400).json({ error: 'Current and new password are required.' });
  const typeError = stringFieldsError(body, LOGIN_CAPS);
  if (typeError) return res.status(400).json({ error: typeError });
  const { currentPassword, newPassword } = body;
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Current and new password are required.' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  }

  const admin = db.prepare('SELECT * FROM admin WHERE id = ?').get(req.admin.id);
  if (!(await bcrypt.compare(currentPassword, admin.password_hash))) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }

  const newHash = await bcrypt.hash(newPassword, 10);
  db.prepare(`UPDATE admin SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(
    newHash,
    req.admin.id
  );
  logActivity(admin.username, 'ADMIN_PASSWORD_CHANGED', '', req.ip);
  res.json({ message: 'Password updated successfully.' });
});

// -------------------- STUDENT LOGIN --------------------
router.post('/student/login', studentLoginLimiter, async (req, res) => {
  const body = bodyObject(req);
  if (!body) return res.status(400).json({ error: 'Admission number is required.' });
  const typeError = stringFieldsError(body, LOGIN_CAPS);
  if (typeError) return res.status(400).json({ error: typeError });
  const { admissionNumber, password, assignmentToken } = body;

  // --- Kiosk mode: assignment token identifies the student, no password needed ---
  if (assignmentToken && !admissionNumber && !password) {
    const { JWT_SECRET } = require('../middleware/auth');
    const jwt = require('jsonwebtoken');
    const crypto = require('crypto');
    let decoded;
    try { decoded = jwt.verify(assignmentToken, JWT_SECRET); } catch {
      return res.status(403).json({ error: 'Invalid or expired assignment token.' });
    }
    const student = db.prepare('SELECT * FROM students WHERE id = ?').get(decoded.studentId);
    if (!student || !student.active) return res.status(403).json({ error: 'Student account not found or inactive.' });
    if (!decoded.deviceId || !decoded.examId) return res.status(403).json({ error: 'Invalid assignment token.' });
    const hash = crypto.createHash('sha256').update(assignmentToken).digest('hex');
    const session = db.prepare('SELECT * FROM device_sessions WHERE assignment_token = ?').get(hash);
    if (!session || session.student_id !== student.id || session.exam_id !== Number(decoded.examId)) {
      return res.status(403).json({ error: 'Invalid or expired device assignment.' });
    }
    if (!['pending', 'active'].includes(session.status)) return res.status(403).json({ error: 'Device assignment is no longer valid.' });
    const seat = db.prepare(`SELECT sa.id FROM seating_assignments sa
      JOIN seating_plans sp ON sp.id = sa.plan_id AND sp.status = 'locked'
      WHERE sp.exam_id = ? AND sa.student_id = ? AND sa.device_id = ? ORDER BY sp.id DESC LIMIT 1`)
      .get(session.exam_id, student.id, session.device_id);
    if (!seat) return res.status(403).json({ error: 'This system is no longer assigned to you. Please go to faculty for your new system.' });
    if (new Date(session.expires_at) < new Date()) {
      db.prepare(`UPDATE device_sessions SET status='expired' WHERE id = ?`).run(session.id);
      return res.status(403).json({ error: 'Device assignment has expired.' });
    }
    db.prepare(`UPDATE device_sessions SET status='active' WHERE id = ?`).run(session.id);
    const tokenPayload = {
      id: student.id, role: 'student', admissionNumber: student.admission_number,
      deviceId: decoded.deviceId, examId: decoded.examId, deviceSessionId: session.id,
    };
    const token = signToken(tokenPayload, '6h');
    db.prepare(`UPDATE students SET active_token = ?, active_login_at = datetime('now') WHERE id = ?`).run(hashToken(token), student.id);
    confirmLoginPresence(Number(decoded.examId), student.id, session.device_id);
    logActivity(student.admission_number, 'STUDENT_KIOSK_LOGIN', `exam=${decoded.examId}`, req.ip);
    return res.json({
      token,
      password_reset: false,
      student: { id: student.id, admission_number: student.admission_number, surname: student.surname, first_name: student.first_name, other_name: student.other_name, class_id: student.class_id },
    });
  }

  // --- Browser / fallback: admission number + password ---
  if (!admissionNumber) {
    return res.status(400).json({ error: 'Admission number is required.' });
  }

  const student = db
    .prepare('SELECT * FROM students WHERE admission_number = ?')
    .get(admissionNumber.trim());

  // If student has no password set (kiosk-only import), require an assignment token.
  if (!student || !student.password_hash) {
    if (!assignmentToken) {
      logActivity(admissionNumber, 'STUDENT_LOGIN_FAILED', 'no password set', req.ip);
      return res.status(401).json({ error: 'This account requires a kiosk assignment to log in.' });
    }
  }

  if (!student || !(await bcrypt.compare(password || '', student.password_hash || ''))) {
    logActivity(admissionNumber, 'STUDENT_LOGIN_FAILED', '', req.ip);
    return res.status(401).json({ error: 'Invalid admission number or password.' });
  }
  if (!student.active) {
    logActivity(admissionNumber, 'STUDENT_LOGIN_FAILED_INACTIVE', '', req.ip);
    return res.status(403).json({ error: 'Account is deactivated.' });
  }

  // Device binding for browser login with assignment token
  let deviceBinding = null;
  if (assignmentToken) {
    try {
      const { JWT_SECRET } = require('../middleware/auth');
      const jwt = require('jsonwebtoken');
      const crypto = require('crypto');
      const decoded = jwt.verify(assignmentToken, JWT_SECRET);
      if (decoded.studentId !== student.id) {
        logActivity(student.admission_number, 'DEVICE_ASSIGNMENT_REJECTED', 'student mismatch', req.ip);
        return res.status(403).json({ error: 'This computer is not assigned to you.' });
      }
      const hash = crypto.createHash('sha256').update(assignmentToken).digest('hex');
      const session = db.prepare('SELECT * FROM device_sessions WHERE assignment_token = ?').get(hash);
      if (!session || session.student_id !== student.id) {
        return res.status(403).json({ error: 'Invalid or expired device assignment.' });
      }
      if (!['pending', 'active'].includes(session.status)) {
        return res.status(403).json({ error: 'Device assignment is no longer valid.' });
      }
      if (new Date(session.expires_at) < new Date()) {
        db.prepare(`UPDATE device_sessions SET status='expired' WHERE id = ?`).run(session.id);
        return res.status(403).json({ error: 'Device assignment has expired.' });
      }
      db.prepare(`UPDATE device_sessions SET status='active' WHERE id = ?`).run(session.id);
      deviceBinding = { deviceId: decoded.deviceId, examId: session.exam_id, sessionId: session.id };
    } catch (err) {
      logActivity(student.admission_number, 'DEVICE_ASSIGNMENT_REJECTED', 'token error', req.ip);
      return res.status(403).json({ error: 'Invalid or expired assignment token.' });
    }
  }

  const tokenPayload = { id: student.id, role: 'student', admissionNumber: student.admission_number };
  if (deviceBinding) {
    tokenPayload.deviceId = deviceBinding.deviceId;
    tokenPayload.examId = deviceBinding.examId;
    tokenPayload.deviceSessionId = deviceBinding.sessionId;
  }
  const token = signToken(tokenPayload, '6h');

  // Enforce single active session: overwrite the previous token
  db.prepare(`UPDATE students SET active_token = ?, active_login_at = datetime('now') WHERE id = ?`).run(
    hashToken(token),
    student.id
  );

  if (deviceBinding) confirmLoginPresence(deviceBinding.examId, student.id, deviceBinding.deviceId);
  logActivity(admissionNumber, 'STUDENT_LOGIN_SUCCESS', '', req.ip);

  res.json({
    token,
    password_reset: !!student.password_reset,
    student: {
      id: student.id,
      admission_number: student.admission_number,
      surname: student.surname,
      first_name: student.first_name,
      other_name: student.other_name,
      class_id: student.class_id,
    },
  });
});

// Student change password (used for forced first-login password change and voluntary change)
router.post('/student/change-password', requireStudent, credentialLimiter, async (req, res) => {
  const body = bodyObject(req);
  if (!body) return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  const typeError = stringFieldsError(body, LOGIN_CAPS);
  if (typeError) return res.status(400).json({ error: typeError });
  const { currentPassword, newPassword } = body;
  if (!newPassword || newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  }

  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(req.student.id);
  if (!student) return res.status(404).json({ error: 'Student not found.' });

  // Current password is always required (including the forced first-login
  // change, where it is the temporary password the student just used).
  if (!currentPassword || !student.password_hash || !(await bcrypt.compare(currentPassword, student.password_hash))) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }

  const newHash = await bcrypt.hash(newPassword, 10);
  db.prepare(
    `UPDATE students SET password_hash = ?, password_reset = 0, active_token = NULL, updated_at = datetime('now') WHERE id = ?`
  ).run(newHash, req.student.id);

  logActivity(student.admission_number, 'STUDENT_PASSWORD_CHANGED', '', req.ip);

  // Re-issue token so the student stays logged in
  const newPayload = { id: student.id, role: 'student', admissionNumber: student.admission_number };
  // Preserve device/exam binding so a mid-exam password change keeps the session valid.
  for (const claim of ['deviceId', 'examId', 'deviceSessionId']) {
    if (req.student[claim] !== undefined) newPayload[claim] = req.student[claim];
  }
  const newToken = signToken(newPayload, '6h');
  db.prepare(`UPDATE students SET active_token = ?, active_login_at = datetime('now') WHERE id = ?`).run(
    hashToken(newToken),
    student.id
  );

  res.json({ message: 'Password changed successfully.', token: newToken });
});

// Student logout - clears active token so they can log in elsewhere
router.post('/student/logout', requireStudent, (req, res) => {
  db.prepare('UPDATE students SET active_token = NULL WHERE id = ?').run(req.student.id);
  logActivity(req.student.admissionNumber, 'STUDENT_LOGOUT', '', req.ip);
  res.json({ message: 'Logged out.' });
});

router.get('/student/me', requireStudent, (req, res) => {
  const student = db
    .prepare(
      `SELECT s.id, s.admission_number, s.surname, s.first_name, s.other_name, c.name as class_name
       FROM students s LEFT JOIN classes c ON c.id = s.class_id WHERE s.id = ?`
    )
    .get(req.student.id);
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  res.json({ student });
});

router.get('/admin/me', requireAdmin, (req, res) => {
  const admin = db
    .prepare('SELECT id, username, full_name, school_name, school_logo FROM admin WHERE id = ?')
    .get(req.admin.id);
  res.json({ admin });
});

module.exports = router;
