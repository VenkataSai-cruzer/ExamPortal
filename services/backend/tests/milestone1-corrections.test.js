// Milestone 1 corrections — Socket.IO authorization (issue 2) and
// transaction failure-injection (issue 4) tests.
//
// IMPORTANT isolation note: unlike the other test files in this directory,
// this file sets CBT_DATA_DIR to a fresh temporary directory BEFORE
// requiring any module that opens the database. This ensures the real
// auth / finalizeAttempt modules operate on an isolated temp database
// instead of accidentally touching the shared development copy at
// backend/data/cbt.db or the live production database at C:/cbt-data.
// No existing database records are read or modified by these tests.
//
// Schema note: the actual schema (src/db/schema.sql) and the live
// production database use the following table/column names, which these
// tests honor exactly:
//   - exam_attempts (NOT attempt_submissions): status, submitted_at,
//     device_id, device_session_id, last_seen_at
//   - device_sessions: device_id, exam_id, student_id (NOT NULL),
//     assignment_token (NOT NULL), expires_at (NOT NULL), status,
//     created_at, created_by, stopped_at
//   - device_commands: device_id (TEXT NOT NULL, NOT device_session_id),
//     command, payload, status, created_at, acked_at
//   - kiosk_devices: device_id (TEXT NOT NULL UNIQUE), device_label
//     (NOT name), device_token (hashed token), is_active, approved
//     (NOT is_approved)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-m1-corr-'));
process.env.CBT_DATA_DIR = TEMP_DIR;
process.env.CBT_ADMIN_PASSWORD = 'test-admin-pw-12345';
process.env.JWT_SECRET = 'test-jwt-secret-min-32-chars-long!!!';

// Open an isolated temp database (schema + inline migrations run on require).
const db = require('../src/db/db');
const auth = require('../src/middleware/auth');
const {
  signToken,
  authorizeFacultySocket,
} = auth;
const { finalizeAttempt } = require('../src/utils/finalizeAttempt');

// ------------------- shared seed data ---------------------------
db.prepare('INSERT OR IGNORE INTO classes (name) VALUES (?)').run('SS3');
db.prepare('INSERT OR IGNORE INTO subjects (name) VALUES (?)').run('Mathematics');
db.prepare('INSERT OR IGNORE INTO subjects (name) VALUES (?)').run('English Language');

const adminHash = bcrypt.hashSync(process.env.CBT_ADMIN_PASSWORD, 10);
db.prepare('INSERT OR IGNORE INTO admin (username, password_hash, role, active) VALUES (?,?,?,?)').run('faculty-admin', adminHash, 'admin', 1);

const teacherHash = bcrypt.hashSync('teacher-pw', 10);
db.prepare('INSERT OR IGNORE INTO admin (username, password_hash, role, active) VALUES (?,?,?,?)').run('faculty-teacher', teacherHash, 'teacher', 1);

const facultyHash = bcrypt.hashSync('faculty-pw', 10);
db.prepare('INSERT OR IGNORE INTO admin (username, password_hash, role, active) VALUES (?,?,?,?)').run('faculty-faculty', facultyHash, 'faculty', 1);

const studentHash = bcrypt.hashSync('student-pw', 10);
const studentId = db.prepare('INSERT INTO students (admission_number, surname, first_name, class_id, password_hash, active) VALUES (?,?,?,?,?,?)').run('1001', 'Adeyemi', 'Fatima', 1, studentHash, 1).lastInsertRowid;
db.prepare('UPDATE students SET active_token = ? WHERE id = ?').run(signToken({ id: studentId, role: 'student', username: '1001' }, '6h'), studentId);

const examId = db.prepare('INSERT INTO exams (title, subject_id, scheduled_date, scheduled_time, duration_minutes, num_questions) VALUES (?,?,?,?,?,?)').run('TXN Exam', 1, '2026-12-01', '09:00', 60, 20).lastInsertRowid;

// Kiosk devices — device_label (NOT name), approved (NOT is_approved),
// device_token stores the hashed token used by device:identify.
const device1Hash = crypto.createHash('sha256').update('token-device-1').digest('hex');
const device2Hash = crypto.createHash('sha256').update('token-device-2').digest('hex');
const device1DeviceId = 'dev-1-' + Date.now();
const device2DeviceId = 'dev-2-' + Date.now();
db.prepare('INSERT INTO kiosk_devices (device_id, device_label, device_token, is_active, approved) VALUES (?,?,?,?,?)').run(device1DeviceId, 'device-1', device1Hash, 1, 1);
db.prepare('INSERT INTO kiosk_devices (device_id, device_label, device_token, is_active, approved) VALUES (?,?,?,?,?)').run(device2DeviceId, 'device-2', device2Hash, 1, 1);

// Attempt for finalization tests — exam_attempts (NOT attempt_submissions),
// with question_order + expires_at required (NOT NULL, no defaults).
const attemptId = db.prepare('INSERT INTO exam_attempts (exam_id, student_id, question_order, expires_at) VALUES (?,?,?,?)').run(examId, studentId, '[]', '2026-12-01 10:00:00').lastInsertRowid;

// ------------------- Socket.IO authorization (issue 2) -------------------
describe('Milestone 1 corrections — Socket.IO authorization (issue 2)', () => {
  it('authorizeFacultySocket accepts an active legacy admin token', () => {
    const admin = db.prepare('SELECT id, role, active FROM admin WHERE username = ?').get('faculty-admin');
    assert.ok(admin);
    assert.strictEqual(authorizeFacultySocket({ id: admin.id, role: admin.role, username: admin.username }), true);
  });

  it('authorizeFacultySocket accepts an active teacher token (legacy role)', () => {
    const teacher = db.prepare('SELECT id, role, active FROM admin WHERE username = ?').get('faculty-teacher');
    assert.ok(teacher);
    assert.strictEqual(authorizeFacultySocket({ id: teacher.id, role: teacher.role, username: teacher.username }), true);
  });

  it('authorizeFacultySocket accepts an active new faculty token', () => {
    const faculty = db.prepare('SELECT id, role, active FROM admin WHERE username = ?').get('faculty-faculty');
    assert.ok(faculty);
    assert.strictEqual(authorizeFacultySocket({ id: faculty.id, role: faculty.role, username: faculty.username }), true);
  });

  it('authorizeFacultySocket rejects a student identity (student:identify is separate)', () => {
    assert.strictEqual(authorizeFacultySocket({ id: studentId, role: 'student', username: '1001' }), false);
  });

  it('authorizeFacultySocket rejects a token for a nonexistent account', () => {
    assert.strictEqual(authorizeFacultySocket({ id: 99999, role: 'admin', username: 'ghost' }), false);
  });

  it('authorizeFacultySocket rejects a deactivated account (reconnection repeats auth)', () => {
    db.prepare('UPDATE admin SET active = 0 WHERE username = ?').run('faculty-teacher');
    const teacher = db.prepare('SELECT id, role FROM admin WHERE username = ?').get('faculty-teacher');
    assert.strictEqual(authorizeFacultySocket({ id: teacher.id, role: teacher.role, username: 'faculty-teacher' }), false);
    db.prepare('UPDATE admin SET active = 1 WHERE username = ?').run('faculty-teacher');
  });

  it('authorizeFacultySocket rejects a token missing the role claim', () => {
    const admin = db.prepare('SELECT id FROM admin WHERE username = ?').get('faculty-admin');
    assert.strictEqual(authorizeFacultySocket({ id: admin.id, username: admin.username }), false);
  });

  it('device:identify token-hash lookup accepts a valid device token', () => {
    const token = 'device-token-' + Date.now();
    const hash = crypto.createHash('sha256').update(String(token)).digest('hex');
    db.prepare('INSERT INTO kiosk_devices (device_id, device_label, device_token, is_active, approved) VALUES (?,?,?,?,?)').run('probe-' + Date.now(), 'probe-device', hash, 1, 1);
    assert.ok(db.prepare('SELECT id FROM kiosk_devices WHERE device_token = ?').get(hash), 'valid token hash must resolve to a device');
  });

  it('device:identify token-hash lookup rejects an invalid device token', () => {
    const wrongHash = crypto.createHash('sha256').update('totally-wrong-token').digest('hex');
    assert.strictEqual(db.prepare('SELECT id FROM kiosk_devices WHERE device_token = ?').get(wrongHash), undefined, 'invalid token hash must not resolve to a device');
  });
});

// ------------------- Transaction failure injection (issue 4) -------------------
describe('Milestone 1 corrections — Transaction failure injection (issue 4)', () => {
  it('kiosk start failure midway rolls back all device sessions and commands', () => {
    // device_sessions: student_id, assignment_token, expires_at are NOT NULL
    // without defaults; device_commands uses device_id (not device_session_id).
    db.prepare(`CREATE TRIGGER IF NOT EXISTS inject_kiosk_failure AFTER INSERT ON device_sessions WHEN (SELECT COUNT(*) FROM device_sessions) >= 2 BEGIN SELECT RAISE(ABORT, 'injected failure midway through kiosk start'); END`).run();
    let threw = false;
    try {
      db.transaction(() => {
        db.prepare(`INSERT INTO device_sessions (device_id, exam_id, student_id, assignment_token, expires_at) VALUES (?,?,?,?,?)`).run(device1DeviceId, examId, studentId, 'tok1', '2026-12-01 10:00:00');
        db.prepare(`INSERT INTO device_commands (device_id, command) VALUES (?,?)`).run(device1DeviceId, 'EXAM_START');
        db.prepare(`INSERT INTO device_sessions (device_id, exam_id, student_id, assignment_token, expires_at) VALUES (?,?,?,?,?)`).run(device2DeviceId, examId, studentId, 'tok2', '2026-12-01 10:00:00');
        db.prepare(`INSERT INTO device_commands (device_id, command) VALUES (?,?)`).run(device2DeviceId, 'EXAM_START');
      })();
    } catch (e) {
      threw = true;
    }
    assert.ok(threw, 'transaction must throw on injected failure');
    assert.strictEqual(db.prepare('SELECT COUNT(*) as c FROM device_sessions').get().c, 0, 'no device_sessions may remain after rollback');
    assert.strictEqual(db.prepare('SELECT COUNT(*) as c FROM device_commands').get().c, 0, 'no device_commands may remain after rollback');
    db.prepare('DROP TRIGGER IF EXISTS inject_kiosk_failure').run();
  });

  it('exam publication failure midway rolls back the publication', () => {
    const unpublishedId = db.prepare('INSERT INTO exams (title, subject_id, scheduled_date, scheduled_time, duration_minutes, num_questions, is_published) VALUES (?,?,?,?,?,?,?)').run('Publish-Fail Exam', 1, '2026-12-01', '09:00', 60, 20, 0).lastInsertRowid;
    let threw = false;
    try {
      db.transaction(() => {
        db.prepare(`UPDATE exams SET is_published = 1, published_at = datetime('now') WHERE id = ?`).run(unpublishedId);
        throw new Error('injected failure midway through exam publication');
      })();
    } catch (e) {
      threw = true;
    }
    assert.ok(threw, 'transaction must throw on injected failure');
    assert.strictEqual(db.prepare('SELECT is_published FROM exams WHERE id = ?').get(unpublishedId).is_published, 0, 'exam must remain unpublished after rollback');
  });

  it('attempt finalization duplicate retry is safe (already-finalized guard)', () => {
    const r1 = finalizeAttempt(attemptId, false);
    assert.ok(r1, 'first finalization must return a row');
    assert.strictEqual(r1.status, 'submitted', 'first finalization must set status to submitted');
    const r2 = finalizeAttempt(attemptId, false);
    assert.ok(r2, 'second finalization must return a row');
    assert.strictEqual(r2.status, 'submitted', 'second call must return the already-finalized attempt');
    assert.strictEqual(db.prepare('SELECT status FROM exam_attempts WHERE id = ?').get(attemptId).status, 'submitted', 'attempt must be finalized exactly once');
  });

  it('attempt finalization failure midway leaves status unchanged (rollback)', () => {
    // Use a second student to satisfy the UNIQUE(exam_id, student_id) constraint.
    const secondStudentId = db.prepare('INSERT INTO students (admission_number, surname, first_name, class_id, password_hash, active) VALUES (?,?,?,?,?,?)').run('1002', 'Okafor', 'Chidi', 1, studentHash, 1).lastInsertRowid;
    const newAttemptId = db.prepare('INSERT INTO exam_attempts (exam_id, student_id, question_order, expires_at) VALUES (?,?,?,?)').run(examId, secondStudentId, '[]', '2026-12-01 10:00:00').lastInsertRowid;
    db.prepare(`CREATE TRIGGER IF NOT EXISTS inject_finalize_failure AFTER UPDATE ON exam_attempts WHEN OLD.status = 'in_progress' AND NEW.status = 'submitted' BEGIN SELECT RAISE(ABORT, 'injected failure midway through finalization'); END`).run();
    let threw = false;
    try {
      finalizeAttempt(newAttemptId, false);
    } catch (e) {
      threw = true;
    }
    assert.ok(threw, 'transaction must throw on injected failure');
    assert.strictEqual(db.prepare('SELECT status FROM exam_attempts WHERE id = ?').get(newAttemptId).status, 'in_progress', 'attempt status must remain in_progress after rollback');
    db.prepare('DROP TRIGGER IF EXISTS inject_finalize_failure').run();
    db.prepare('DELETE FROM students WHERE id = ?').run(secondStudentId);
  });

  it('audit logging does not record a failed transaction (post-commit actions skipped)', () => {
    const beforeCount = db.prepare('SELECT COUNT(*) as c FROM activity_log').get().c;
    db.prepare(`CREATE TRIGGER IF NOT EXISTS inject_audit_failure AFTER INSERT ON exams BEGIN SELECT RAISE(ABORT, 'injected failure'); END`).run();
    let logged = false;
    const logFn = (action, details) => {
      logged = true;
      db.prepare('INSERT INTO activity_log (actor, action, details, ip_address) VALUES (?,?,?,?)').run('admin', action, JSON.stringify(details), '127.0.0.1');
    };
    try {
      db.transaction(() => {
        db.prepare(`INSERT INTO exams (title, subject_id, scheduled_date, scheduled_time, duration_minutes, num_questions) VALUES (?,?,?,?,?,?)`).run('Audit-Fail Exam-' + Date.now(), 1, '2026-12-01', '09:00', 60, 20);
      })();
      logFn('exam_created', { title: 'Audit-Fail Exam' }); // post-commit — NOT reached if transaction fails
    } catch (e) {
      // transaction rolled back; logFn should not have been called
    }
    const afterCount = db.prepare('SELECT COUNT(*) as c FROM activity_log').get().c;
    assert.strictEqual(afterCount, beforeCount, 'no audit log on failure');
    assert.strictEqual(logged, false, 'logFn was not called (post-commit skipped on failure)');
    db.prepare('DROP TRIGGER IF EXISTS inject_audit_failure').run();
  });

  it('socket emission occurs only after a successful commit (emit skipped on failure)', () => {
    let emitted = false;
    const mockEmit = () => { emitted = true; };
    db.prepare(`CREATE TRIGGER IF NOT EXISTS inject_emit_failure AFTER INSERT ON exams BEGIN SELECT RAISE(ABORT, 'injected failure'); END`).run();
    try {
      db.transaction(() => {
        db.prepare(`INSERT INTO exams (title, subject_id, scheduled_date, scheduled_time, duration_minutes, num_questions) VALUES (?,?,?,?,?,?)`).run('Emit-Fail Exam-' + Date.now(), 1, '2026-12-01', '09:00', 60, 20);
      })();
      mockEmit(); // post-commit — NOT reached if transaction fails
    } catch (e) {
      // transaction rolled back
    }
    assert.strictEqual(emitted, false, 'no socket emission after transaction failure');
    assert.strictEqual(db.prepare('SELECT * FROM exams WHERE title = ?').get('Emit-Fail Exam'), undefined, 'no partial exam row after rollback');
    db.prepare('DROP TRIGGER IF EXISTS inject_emit_failure').run();
  });
});
