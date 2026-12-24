const express = require('express');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { sanitizeText } = require('../utils/sanitize');
const { assignedSubjectIds } = require('../utils/facultyScope');
const registry = require('../services/canonicalRegistry');

const router = express.Router();
router.use(requireAdmin);

// Create accepts { name, canonical_code|code, aliases } (aliases: array or
// comma-separated string). Name/code/alias collisions are 409 conflicts
// naming the existing entry; an omitted code is derived deterministically.
function createRegistryEntry(kind, req, res) {
  const name = sanitizeText(req.body && req.body.name);
  if (!name) {
    return res.status(400).json({ error: kind === 'class' ? 'Class name is required.' : 'Subject name is required.' });
  }
  try {
    const entry = registry.createCanonical(db, kind, {
      name: String(name).trim(),
      canonical_code: req.body.canonical_code ?? req.body.code,
      aliases: Array.isArray(req.body.aliases)
        ? req.body.aliases.map((a) => sanitizeText(a)).filter(Boolean)
        : sanitizeText(req.body.aliases),
    });
    return res.status(201).json(entry);
  } catch (e) {
    if (e instanceof registry.CanonicalConflictError) {
      return res.status(409).json({ error: e.message, conflict: e.conflict });
    }
    if (e instanceof registry.CanonicalValidationError) {
      return res.status(400).json({ error: e.message });
    }
    throw e;
  }
}

// ---------- Classes ----------
router.get('/classes', (req, res) => {
  registry.ensureCanonicalRegistry(db);
  const classes = db.prepare('SELECT * FROM classes ORDER BY name').all()
    .map((c) => registry.decorateRow('class', c));
  // Attach student + question counts so the UI can show "III CSE-A (30 students, 18 questions)"
  const counts = db.prepare(`
    SELECT c.id as class_id,
      COUNT(DISTINCT s.id) as student_count,
      (SELECT COUNT(*) FROM students st WHERE st.class_id = c.id) as total_student_count,
      COUNT(DISTINCT q.id) as question_count
    FROM classes c
    LEFT JOIN students s ON s.class_id = c.id AND s.active = 1
    LEFT JOIN questions q ON q.class_id = c.id
    GROUP BY c.id
  `).all();
  const countMap = Object.fromEntries(counts.map(r => [r.class_id, r]));
  res.json({ classes: classes.map(c => ({
    ...c,
    student_count: countMap[c.id]?.student_count || 0,
    total_student_count: countMap[c.id]?.total_student_count || 0,
    question_count: countMap[c.id]?.question_count || 0,
  }))});
});
router.post('/classes', (req, res) => createRegistryEntry('class', req, res));
router.delete('/classes/:id', requireFacultyScope, (req, res) => {
  const refs=db.prepare('SELECT (SELECT COUNT(*) FROM students WHERE class_id=?) s,(SELECT COUNT(*) FROM exams WHERE class_id=?) e,(SELECT COUNT(*) FROM questions WHERE class_id=?) q').get(req.params.id,req.params.id,req.params.id);
  if(refs.s||refs.e||refs.q) return res.status(409).json({error:`Class is in use (${refs.s} students, ${refs.e} exams, ${refs.q} questions). Remove/reassign them first.`});
  db.prepare('DELETE FROM classes WHERE id = ?').run(req.params.id);
  res.json({ message: 'Class deleted.' });
});

// ---------- Subjects ----------
router.get('/subjects', (req, res) => {
  registry.ensureCanonicalRegistry(db);
  const all = db.prepare('SELECT * FROM subjects ORDER BY name').all()
    .map((sub) => registry.decorateRow('subject', sub));
  const scope = assignedSubjectIds(req.admin);
  res.json({ subjects: scope === null ? all : all.filter((sub) => scope.includes(sub.id)) });
});
router.post('/subjects', (req, res) => createRegistryEntry('subject', req, res));
router.delete('/subjects/:id', requireFacultyScope, (req, res) => {
  const refs=db.prepare('SELECT (SELECT COUNT(*) FROM exams WHERE subject_id=?) e,(SELECT COUNT(*) FROM questions WHERE subject_id=?) q').get(req.params.id,req.params.id);
  if(refs.e||refs.q) return res.status(409).json({error:`Subject is in use (${refs.e} exams, ${refs.q} questions). Remove/reassign them first.`});
  db.prepare('DELETE FROM subjects WHERE id = ?').run(req.params.id);
  res.json({ message: 'Subject deleted.' });
});

// ---------- Academic Sessions ----------
router.get('/sessions', (req, res) => {
  res.json({ sessions: db.prepare('SELECT * FROM academic_sessions ORDER BY created_at DESC').all() });
});
router.post('/sessions', requireFacultyScope, (req, res) => {
  const name = sanitizeText(req.body.name);
  const term = sanitizeText(req.body.term);
  const is_active = req.body.is_active;
  if (!name) return res.status(400).json({ error: 'Session name is required.' });

  const tx = db.transaction(() => {
    if (is_active) {
      db.prepare('UPDATE academic_sessions SET is_active = 0').run();
    }
    const result = db
      .prepare('INSERT INTO academic_sessions (name, term, is_active) VALUES (?, ?, ?)')
      .run(name.trim(), term || null, is_active ? 1 : 0);
    return result.lastInsertRowid;
  });
  const id = tx();
  logActivity('admin', 'SESSION_CREATED', name, req.ip);
  res.status(201).json({ id });
});
router.post('/sessions/:id/activate', requireFacultyScope, (req, res) => {
  const tx = db.transaction(() => {
    db.prepare('UPDATE academic_sessions SET is_active = 0').run();
    db.prepare('UPDATE academic_sessions SET is_active = 1 WHERE id = ?').run(req.params.id);
  });
  tx();
  res.json({ message: 'Session activated.' });
});
router.delete('/sessions/:id', requireFacultyScope, (req, res) => {
  db.prepare('DELETE FROM academic_sessions WHERE id = ?').run(req.params.id);
  res.json({ message: 'Session deleted.' });
});

module.exports = router;
