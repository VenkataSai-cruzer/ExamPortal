const express = require('express');
const db = require('../db/db');
const { requireAdmin } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { sanitizeText } = require('../utils/sanitize');
const { assignedSubjectIds } = require('../utils/facultyScope');

const router = express.Router();
router.use(requireAdmin);

// ---------- Classes ----------
router.get('/classes', (req, res) => {
  const classes = db.prepare('SELECT * FROM classes ORDER BY name').all();
  // Attach student + question counts so the UI can show "III CSE-A (30 students, 18 questions)"
  const counts = db.prepare(`
    SELECT c.id as class_id,
      COUNT(DISTINCT s.id) as student_count,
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
    question_count: countMap[c.id]?.question_count || 0,
  }))});
});
router.post('/classes', (req, res) => {
  const name = sanitizeText(req.body.name);
  if (!name) return res.status(400).json({ error: 'Class name is required.' });
  try {
    const result = db.prepare('INSERT INTO classes (name) VALUES (?)').run(String(name).trim());
    res.status(201).json({ id: result.lastInsertRowid });
  } catch (e) {
    res.status(409).json({ error: 'A class with this name already exists.' });
  }
});
router.delete('/classes/:id', (req, res) => {
  db.prepare('DELETE FROM classes WHERE id = ?').run(req.params.id);
  res.json({ message: 'Class deleted.' });
});

// ---------- Subjects ----------
router.get('/subjects', (req, res) => {
  const all = db.prepare('SELECT * FROM subjects ORDER BY name').all();
  const scope = assignedSubjectIds(req.admin);
  res.json({ subjects: scope === null ? all : all.filter((sub) => scope.includes(sub.id)) });
});
router.post('/subjects', (req, res) => {
  const name = sanitizeText(req.body.name);
  if (!name) return res.status(400).json({ error: 'Subject name is required.' });
  try {
    const result = db.prepare('INSERT INTO subjects (name) VALUES (?)').run(String(name).trim());
    res.status(201).json({ id: result.lastInsertRowid });
  } catch (e) {
    res.status(409).json({ error: 'A subject with this name already exists.' });
  }
});
router.delete('/subjects/:id', (req, res) => {
  db.prepare('DELETE FROM subjects WHERE id = ?').run(req.params.id);
  res.json({ message: 'Subject deleted.' });
});

// ---------- Academic Sessions ----------
router.get('/sessions', (req, res) => {
  res.json({ sessions: db.prepare('SELECT * FROM academic_sessions ORDER BY created_at DESC').all() });
});
router.post('/sessions', (req, res) => {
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
router.post('/sessions/:id/activate', (req, res) => {
  const tx = db.transaction(() => {
    db.prepare('UPDATE academic_sessions SET is_active = 0').run();
    db.prepare('UPDATE academic_sessions SET is_active = 1 WHERE id = ?').run(req.params.id);
  });
  tx();
  res.json({ message: 'Session activated.' });
});
router.delete('/sessions/:id', (req, res) => {
  db.prepare('DELETE FROM academic_sessions WHERE id = ?').run(req.params.id);
  res.json({ message: 'Session deleted.' });
});

module.exports = router;
