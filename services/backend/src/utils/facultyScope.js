const db = require('../db/db');

// Faculty -> subject assignment for multi-faculty labs.
// Admin sees everything. A teacher with assigned subjects sees and
// manages only those subjects' questions, exams, live sessions and
// results. A teacher with NO assignments is unrestricted (legacy
// single-faculty setup) until the admin assigns subjects to them.

function assignedSubjectIds(admin) {
  if (!admin || admin.role === 'admin') return null; // unrestricted
  const rows = db.prepare('SELECT subject_id FROM faculty_subjects WHERE admin_id = ?').all(admin.id);
  if (!rows.length) return null; // unrestricted until assigned
  return rows.map((r) => r.subject_id);
}

function canAccessSubject(admin, subjectId) {
  const ids = assignedSubjectIds(admin);
  if (ids === null) return true;
  return ids.includes(Number(subjectId));
}

function canAccessExam(admin, exam) {
  if (!exam) return false;
  return canAccessSubject(admin, exam.subject_id);
}

// Express helper: returns true if allowed, else sends 403.
function requireSubjectAccess(req, res, subjectId) {
  if (canAccessSubject(req.admin, subjectId)) return true;
  res.status(403).json({ error: 'This subject is not assigned to you. Ask the admin to assign it.' });
  return false;
}

function requireExamAccess(req, res, exam) {
  if (canAccessExam(req.admin, exam)) return true;
  res.status(403).json({ error: 'This exam belongs to another faculty subject.' });
  return false;
}

// SQL fragment filtering a subject-id column to assigned subjects.
// Returns { clause, params }; clause is '' when unrestricted.
function subjectFilter(admin, column) {
  const ids = assignedSubjectIds(admin);
  if (ids === null) return { clause: '', params: [] };
  return { clause: ` AND ${column} IN (${ids.map(() => '?').join(',')})`, params: ids };
}

module.exports = { assignedSubjectIds, canAccessSubject, canAccessExam, requireSubjectAccess, requireExamAccess, subjectFilter };
