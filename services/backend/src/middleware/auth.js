const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const dbAccess = require('../db/db');
let _db;
const _getDb = () => _db || dbAccess.currentDbHandle();
module.exports.getDb = _getDb;
module.exports.setDb = (handle) => { _db = handle; return _db; };
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must be set to a strong secret of at least 32 characters.');
}

function signToken(payload, expiresIn = '12h') {
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
}

function requireFaculty(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided.' });
  }
  const token = header.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'No token provided.' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    // Faculty role accepts admin, teacher or faculty identities. Existing tokens
    // still carry 'admin' or 'teacher' in the payload, so this is backward
    // compatible during migration. New login responses use 'faculty'.
    if (decoded.role !== 'admin' && decoded.role !== 'teacher' && decoded.role !== 'faculty') {
      return res.status(403).json({ error: 'Faculty access required.' });
    }
    // Check active status in database
    const staff = _getDb().prepare('SELECT active, role FROM admin WHERE id = ?').get(decoded.id);
    if (!staff || !staff.active) {
      return res.status(403).json({ error: 'Account is deactivated.' });
    }
    req.admin = { ...decoded, role: staff.role };
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired session. Please log in again.' });
  }
}

// requireAdmin remains as the historical name used by routes. It is now an
// alias of requireFaculty so existing route imports continue to work without
// changing every route file. Do not remove this alias: routes import it as
// requireAdmin today.
function requireAdmin(req, res, next) {
  return requireFaculty(req, res, next);
}

// requireFacultyScope enforces an elevated operation within the faculty portal.
// It reuses the same authentication as requireFaculty and then checks the
// account's normalized faculty role. This is the preferred guard for elevated
// operations going forward, replacing ad-hoc req.admin.role === 'admin' checks.
function requireFacultyScope(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided.' });
  }
  const token = header.split(' ')[1];
  if (!token) {
    return res.status(401).json({ error: 'No token provided.' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.role !== 'admin' && decoded.role !== 'teacher' && decoded.role !== 'faculty') {
      return res.status(403).json({ error: 'Faculty access required.' });
    }
    const staff = _getDb().prepare('SELECT active, role FROM admin WHERE id = ?').get(decoded.id);
    if (!staff || !staff.active) {
      return res.status(403).json({ error: 'Account is deactivated.' });
    }
    // Elevate only administrators for sensitive operations such as staff
    // management and release approval. Teachers remain faculty but cannot
    // perform these elevated operations.
    if (staff.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator access required.' });
    }
    req.admin = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired session. Please log in again.' });
  }
}

function requireSuperAdmin(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided.' });
  }
  const token = header.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'No token provided.' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.role !== 'admin') {
      return res.status(403).json({ error: 'Admin-only access required.' });
    }
    const staff = _getDb().prepare('SELECT active, role FROM admin WHERE id = ?').get(decoded.id);
    if (!staff || !staff.active) {
      return res.status(403).json({ error: 'Account is deactivated.' });
    }
    // DB role wins over the token claim, so demotion takes effect immediately.
    if (staff.role !== 'admin') {
      return res.status(403).json({ error: 'Admin-only access required.' });
    }
    req.admin = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired session. Please log in again.' });
  }
}

function requireStudent(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided.' });
  }
  const token = header.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.role !== 'student') {
      return res.status(403).json({ error: 'Student access required.' });
    }

    // Enforce single active login per student account
    const student = _getDb().prepare('SELECT active_token, password_reset FROM students WHERE id = ?').get(decoded.id);
    if (!student || (student.active_token !== token && student.active_token !== hashToken(token))) {
      return res.status(401).json({ error: 'Session ended. You have been logged in from another device, or your session expired.' });
    }

    // Forced first-login password change is enforced here, not just in the UI:
    // until it is done, only change-password/logout/me are reachable.
    if (Number(student.password_reset) === 1) {
      const lastSegment = String(req.path || '').split('/').filter(Boolean).pop() || '';
      if (!['change-password', 'logout', 'me', 'profile'].includes(lastSegment)) {
        return res.status(403).json({ error: 'You must change your password before continuing.' });
      }
    }
    req.student = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired session. Please log in again.' });
  }
}

/**
 * Socket.IO faculty authorization helper.
 * Returns true when a decoded token belongs to an active staff account with
 * a faculty-level role (admin, teacher, or faculty). Used by the server.js
 * admin:identify handler and by the correction tests so the authorization
 * logic has a single testable source of truth.
 */
function authorizeFacultySocket(decoded) {
  if (!decoded || typeof decoded !== 'object') return false;
  if (decoded.role !== 'admin' && decoded.role !== 'teacher' && decoded.role !== 'faculty') return false;
      const staff = _getDb().prepare('SELECT active FROM admin WHERE id = ?').get(decoded.id);
  return !!(staff && staff.active);
}

module.exports = { signToken, hashToken, requireAdmin, requireFaculty, requireFacultyScope, requireSuperAdmin, requireStudent, authorizeFacultySocket, JWT_SECRET, getDb: _getDb, setDb: _setDb };
// Algebraic note on the rebinding strategy: the auth module required the shared db
// singleton, but live routes cache their own require result. Rather than mutating
// require.cache entries, we expose getDb()/setDb() so every faculty guard routes
// through the same accessor that resolves to whichever handle was last rebound. This
// keeps disposable-copy tests idempotent and free of side effects on the cached
// module graph.
function _setDb(handle) { _db = handle; }
