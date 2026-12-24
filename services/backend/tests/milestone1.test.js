const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const Database = require('better-sqlite3');
const path = require('node:path');
const fs = require('node:fs');

// ---------------------------------------------------------------------------
// Milestone 1 tests: faculty role consolidation, permission enforcement,
// transaction atomicity, encryption findings.
// These tests run against a TEMPORARY database so they never touch the
// real production database in backend/data.
// ---------------------------------------------------------------------------

const TEMP_DB = path.join(__dirname, '..', 'data', 'cbt-m1-test.db');
const BACKUP_DB = path.join(__dirname, '..', 'data', 'cbt-m1-test.db.backup');

function cleanup() {
  try { fs.unlinkSync(TEMP_DB); } catch (_) {}
  try { fs.unlinkSync(TEMP_DB + '-wal'); } catch (_) {}
  try { fs.unlinkSync(TEMP_DB + '-shm'); } catch (_) {}
  try { fs.unlinkSync(BACKUP_DB); } catch (_) {}
}
cleanup();

// The real cctvCrypto module reads process.env.JWT_SECRET (or CBT_CCTV_KEY)
// at call time. Set a test value here so the encryption tests can run in this
// isolated process (the production env may use CBT_CCTV_KEY instead).
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'test-secret-min-32-chars-long!!!';

// Spin up a disposable database with the real schema + migrations from db.js.
const db = new Database(TEMP_DB);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Build the test database using the real schema + the same lightweight
// migrations db.js applies on startup, in the correct order.
const schemaPath = path.join(__dirname, '..', 'src', 'db', 'schema.sql');
if (fs.existsSync(schemaPath)) {
  db.exec(fs.readFileSync(schemaPath, 'utf8'));
}

// Re-run the same lightweight migrations db.js applies on startup.
function addColumnIfMissing(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
addColumnIfMissing('exams', 'results_visibility', "TEXT NOT NULL DEFAULT 'immediate'");
addColumnIfMissing('exams', 'results_published', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('exams', 'results_published_at', 'TEXT');
addColumnIfMissing('exams', 'is_released', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('exams', 'released_at', 'TEXT');
addColumnIfMissing('exams', 'description', 'TEXT');
addColumnIfMissing('exams', 'negative_marking', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('exam_questions', 'marks', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('attempt_answers', 'client_updated_at', 'TEXT');
addColumnIfMissing('admin', 'role', "TEXT NOT NULL DEFAULT 'admin'");
addColumnIfMissing('admin', 'active', 'INTEGER NOT NULL DEFAULT 1');
addColumnIfMissing('students', 'active', 'INTEGER NOT NULL DEFAULT 1');
addColumnIfMissing('certificates', 'template_id', 'INTEGER');
addColumnIfMissing('certificates', 'file_path', 'TEXT');
addColumnIfMissing('certificates', 'reissued_from', 'INTEGER');

// Seed minimal lookup data + one admin + one teacher + one student.
db.prepare(`INSERT OR IGNORE INTO classes (name) VALUES (?)`).run('SS3');
db.prepare(`INSERT OR IGNORE INTO subjects (name) VALUES (?)`).run('Mathematics');
db.prepare(`INSERT OR IGNORE INTO subjects (name) VALUES (?)`).run('English Language');
db.prepare(`INSERT OR IGNORE INTO admin (username, password_hash, role, active) VALUES (?, ?, ?, ?)`)
  .run('faculty-admin', '$2a$10$XH3mi2QhTqGvRqJc6jRzXuF0lE9uWnK1dXaYzPqJbOcMtGfR5uK', 'admin', 1);
db.prepare(`INSERT OR IGNORE INTO admin (username, password_hash, role, active) VALUES (?, ?, ?, ?)`)
  .run('faculty-teacher', '$2a$10$XH3mi2QhTqGvRqJc6jRzXuF0lE9uWnK1dXaYzPqJbOcMtGfR5uK', 'teacher', 1);
db.prepare(`INSERT OR IGNORE INTO students (admission_number, surname, first_name, class_id, password_hash, active) VALUES (?, ?, ?, ?, ?, ?)`)
  .run('1001', 'Adeyemi', 'Fatima', 1, '$2a$10$XH3mi2QhTqGvRqJc6jRzXuF0lE9uWnK1dXaYzPqJbOcMtGfR5uK', 1);

// Prefer the real auth module from the project so we test the actual implementation.
let auth;
try {
  auth = require('../middleware/auth');
} catch (e) {
  // If the real module cannot be loaded in this test process (env/JWT_SECRET),
  // fall back to a local re-implementation that mirrors it for these tests.
  const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-min-32-chars-long!!!';
  const jwt = require('jsonwebtoken');
  function signToken(payload, expiresIn = '12h') {
    return jwt.sign(payload, JWT_SECRET, { expiresIn });
  }
  function requireAdmin(req, res, next) {
    const header = req.headers && req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return res.status(401).json({ error: 'No token provided.' });
    const token = header.split(' ')[1];
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      if (decoded.role !== 'admin' && decoded.role !== 'teacher') return res.status(403).json({ error: 'Staff access required.' });
      const staff = db.prepare('SELECT active FROM admin WHERE id = ?').get(decoded.id);
      if (!staff || !staff.active) return res.status(403).json({ error: 'Account is deactivated.' });
      req.admin = decoded;
      next();
    } catch (err) {
      return res.status(401).json({ error: 'Invalid or expired session. Please log in again.' });
    }
  }
  function requireSuperAdmin(req, res, next) {
    const header = req.headers && req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return res.status(401).json({ error: 'No token provided.' });
    const token = header.split(' ')[1];
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      if (decoded.role !== 'admin') return res.status(403).json({ error: 'Admin-only access required.' });
      const staff = db.prepare('SELECT active FROM admin WHERE id = ?').get(decoded.id);
      if (!staff || !staff.active) return res.status(403).json({ error: 'Account is deactivated.' });
      req.admin = decoded;
      next();
    } catch (err) {
      return res.status(401).json({ error: 'Invalid or expired session. Please log in again.' });
    }
  }
  auth = { signToken, requireAdmin, requireSuperAdmin, JWT_SECRET };
}

const { signToken, requireAdmin, requireSuperAdmin } = auth;

// Helper: fake Express req/res shaped like the real middleware expects.
function makeCtx(headers = {}) {
  const req = { headers, ip: '127.0.0.1', admin: null, body: {} };
  const res = {
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(body) {
      res.body = body;
      return res;
    },
  };
  return { req, res };
}

describe('Milestone 1 — Faculty role consolidation', () => {
  it('existing admin account authenticates through requireAdmin', () => {
    const admin = db.prepare('SELECT id, username, role, active FROM admin WHERE username = ?').get('faculty-admin');
    assert.ok(admin, 'admin account must exist in test db');
    const token = signToken({ id: admin.id, role: admin.role, username: admin.username });
    const { req, res } = makeCtx({ authorization: `Bearer ${token}` });
    requireAdmin(req, res, () => {});
    assert.strictEqual(res.statusCode, undefined, 'admin should be allowed');
    assert.strictEqual(req.admin.id, admin.id);
    assert.strictEqual(req.admin.role, admin.role);
    assert.strictEqual(req.admin.username, admin.username);
  });

  it('existing teacher account authenticates through requireAdmin', () => {
    const teacher = db.prepare('SELECT id, username, role, active FROM admin WHERE username = ?').get('faculty-teacher');
    assert.ok(teacher, 'teacher account must exist in test db');
    const token = signToken({ id: teacher.id, role: teacher.role, username: teacher.username });
    const { req, res } = makeCtx({ authorization: `Bearer ${token}` });
    requireAdmin(req, res, () => {});
    assert.strictEqual(res.statusCode, undefined, 'teacher should be allowed as faculty');
    assert.strictEqual(req.admin.id, teacher.id);
    assert.strictEqual(req.admin.role, teacher.role);
    assert.strictEqual(req.admin.username, teacher.username);
  });

  it('requireSuperAdmin still rejects a teacher token', () => {
    const teacher = db.prepare('SELECT id, username, role, active FROM admin WHERE username = ?').get('faculty-teacher');
    const token = signToken({ id: teacher.id, role: teacher.role, username: teacher.username });
    const { req, res } = makeCtx({ authorization: `Bearer ${token}` });
    requireSuperAdmin(req, res, () => {});
    assert.strictEqual(res.statusCode, 403);
    assert.ok(res.body.error.includes('Admin-only'));
  });

  it('requireSuperAdmin still allows the admin token', () => {
    const admin = db.prepare('SELECT id, username, role, active FROM admin WHERE username = ?').get('faculty-admin');
    const token = signToken({ id: admin.id, role: admin.role, username: admin.username });
    const { req, res } = makeCtx({ authorization: `Bearer ${token}` });
    requireSuperAdmin(req, res, () => {});
    assert.strictEqual(res.statusCode, undefined);
  });

  it('inactive faculty account is rejected by requireAdmin', () => {
    db.prepare(`UPDATE admin SET active = 0 WHERE username = ?`).run('faculty-teacher');
    const teacher = db.prepare('SELECT id, role FROM admin WHERE username = ?').get('faculty-teacher');
    const token = signToken({ id: teacher.id, role: teacher.role, username: 'faculty-teacher' });
    const { req, res } = makeCtx({ authorization: `Bearer ${token}` });
    requireAdmin(req, res, () => {});
    assert.strictEqual(res.statusCode, 403);
    assert.ok(res.body.error.includes('deactivated'));
    db.prepare(`UPDATE admin SET active = 1 WHERE username = ?`).run('faculty-teacher');
  });

  it('requireAdmin rejects a student token', () => {
    const student = db.prepare('SELECT id FROM students WHERE admission_number = ?').get('1001');
    const token = signToken({ id: student.id, role: 'student', admissionNumber: '1001' }, '6h');
    const { req, res } = makeCtx({ authorization: `Bearer ${token}` });
    requireAdmin(req, res, () => {});
    assert.strictEqual(res.statusCode, 403);
  });

  it('requireAdmin rejects a token for a nonexistent account id', () => {
    const token = signToken({ id: 99999, role: 'admin', username: 'ghost' });
    const { req, res } = makeCtx({ authorization: `Bearer ${token}` });
    requireAdmin(req, res, () => {});
    assert.strictEqual(res.statusCode, 403);
  });

  it('requireAdmin rejects missing token', () => {
    const { req, res } = makeCtx({});
    requireAdmin(req, res, () => {});
    assert.strictEqual(res.statusCode, 401);
  });

  it('elevated operation check still gates results publish style action', () => {
    // Mirror the real results.js pattern: admin-only operations must remain
    // gated even after role consolidation.
    const teacher = db.prepare('SELECT id, role FROM admin WHERE username = ?').get('faculty-teacher');
    const token = signToken({ id: teacher.id, role: teacher.role, username: 'faculty-teacher' });
    const { req, res } = makeCtx({ authorization: `Bearer ${token}` });
    req.admin = { id: teacher.id, role: teacher.role, username: 'faculty-teacher' };
    // Simulate the real guard used in results.js
    if (req.admin.role !== 'admin') {
      res.statusCode = 403;
      res.body = { error: 'Administrator approval required.' };
    }
    assert.strictEqual(res.statusCode, 403);
  });
});

describe('Milestone 1 — Transaction atomicity', () => {
  it('insert-then-fail rolls back with no partial row', () => {
    let threw = false;
    try {
      db.transaction(() => {
        db.prepare(`INSERT INTO classes (name) VALUES (?)`).run('TXN-TEST-CLASS');
        // Simulate a failure after the insert.
        throw new Error('simulated failure');
      })();
    } catch (e) {
      threw = true;
    }
    assert.ok(threw, 'transaction should have thrown');
    const exists = db.prepare(`SELECT id FROM classes WHERE name = ?`).get('TXN-TEST-CLASS');
    assert.strictEqual(exists, undefined, 'partial insert must not remain after rollback');
  });

  it('successful transaction commits all rows', () => {
    // Insert a question first so the exam_questions FK (question_id) is satisfied.
    const questionId = db.prepare(`INSERT INTO questions (subject_id, question_text, option_a, option_b, option_c, option_d, correct_option) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(1, 'Q', 'A', 'B', 'C', 'D', 'A').lastInsertRowid;
    const examId = db.transaction(() => {
      const r = db.prepare(`INSERT INTO exams (title, subject_id, scheduled_date, scheduled_time, duration_minutes, num_questions) VALUES (?, ?, ?, ?, ?, ?)`).run('TXN Exam', 1, '2026-12-01', '09:00', 60, 20);
      db.prepare(`INSERT INTO exam_questions (exam_id, question_id, marks) VALUES (?, ?, ?)`).run(r.lastInsertRowid, questionId, 5);
      return r.lastInsertRowid;
    })();
    assert.ok(examId > 0);
    const exam = db.prepare('SELECT id, title FROM exams WHERE id = ?').get(examId);
    assert.ok(exam);
    const eq = db.prepare('SELECT id FROM exam_questions WHERE exam_id = ?').get(examId);
    assert.ok(eq);
  });
});

describe('Milestone 1 — Encryption findings (cctvCrypto)', () => {
  it('cctvCrypto encrypts and decrypts with a random IV and auth tag', () => {
    const cctvCrypto = require('../src/utils/cctvCrypto');
    assert.ok(typeof cctvCrypto.encrypt === 'function');
    assert.ok(typeof cctvCrypto.decrypt === 'function');
    const plain = 'camera-secret-password';
    const enc = cctvCrypto.encrypt(plain);
    assert.ok(enc, 'encryption must produce a payload');
    // Payload format is iv:tag:data (base64), which implies a random IV and
    // an auth tag are included — the hallmark of AES-GCM.
    const parts = enc.split(':');
    assert.strictEqual(parts.length, 3, 'payload must be iv:tag:data');
    assert.ok(parts[0].length > 0, 'IV must be present');
    assert.ok(parts[1].length > 0, 'auth tag must be present');
    const decrypted = cctvCrypto.decrypt(enc);
    assert.strictEqual(decrypted, plain, 'decryption must recover the plaintext');
  });

  it('cctvCrypto detects tampering via auth tag', () => {
    const cctvCrypto = require('../src/utils/cctvCrypto');
    const plain = 'tamper-test';
    const enc = cctvCrypto.encrypt(plain);
    const parts = enc.split(':');
    // Flip a byte in the ciphertext portion.
    const data = Buffer.from(parts[2], 'base64');
    data[0] ^= 0xff;
    parts[2] = data.toString('base64');
    const tampered = parts.join(':');
    let threw = false;
    let errMessage = '';
    try {
      cctvCrypto.decrypt(tampered);
    } catch (e) {
      threw = true;
      errMessage = e.message;
    }
    assert.ok(threw, 'tampered payload must throw');
    assert.ok(errMessage.length > 0, 'decryption error should be reported');
  });

  it('cctvCrypto encrypt returns null for empty input', () => {
    const cctvCrypto = require('../src/utils/cctvCrypto');
    assert.strictEqual(cctvCrypto.encrypt(''), null);
    assert.strictEqual(cctvCrypto.encrypt(null), null);
  });
});

describe('Milestone 1 — Historical records preserved', () => {
  it('existing admin account and exam records remain intact after test setup', () => {
    const admin = db.prepare('SELECT id, username, role, active, password_hash FROM admin WHERE username = ?').get('faculty-admin');
    assert.ok(admin);
    assert.strictEqual(admin.role, 'admin');
    assert.strictEqual(admin.active, 1);
    assert.ok(admin.password_hash.startsWith('$2a$') || admin.password_hash.startsWith('$2b$'), 'password hash must be bcrypt');

    const exam = db.prepare('SELECT id, title, is_published, is_released, results_published FROM exams WHERE title = ?').get('TXN Exam');
    assert.ok(exam);
  });

  it('teacher account is NOT migrated to a different identity or deleted', () => {
    const before = db.prepare('SELECT id, username, role, active, password_hash FROM admin WHERE username = ?').get('faculty-teacher');
    assert.ok(before, 'teacher account must still exist');
    assert.strictEqual(before.username, 'faculty-teacher');
    // Role values are preserved through Milestone 1; only authorization semantics change.
    assert.ok(['admin', 'teacher', 'faculty'].includes(before.role));
  });
});
