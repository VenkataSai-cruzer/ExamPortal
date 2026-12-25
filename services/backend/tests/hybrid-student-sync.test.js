'use strict';
// Regression: hybrid import seated an existing lab student but left their
// old class_id/active untouched, so a student who moved section (or was
// deactivated in the lab) was seated yet rejected at login/exam-start.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.CBT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-hybrid-student-'));
process.env.CBT_SYNC_PACKAGE_KEY = '11'.repeat(32);
const Database = require('better-sqlite3');
const db = new Database(':memory:');
db.exec(fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8'));
const svc = require('../src/services/hybridSync');

test('hybrid import syncs existing student class and active from package', () => {
  const sid = db.prepare("INSERT INTO subjects(name) VALUES('DSA')").run().lastInsertRowid;
  const classB = db.prepare("INSERT INTO classes(name) VALUES('III CSE-B')").run().lastInsertRowid;
  const classA = db.prepare("INSERT INTO classes(name) VALUES('III CSE-A')").run().lastInsertRowid;
  const studentId = db.prepare(
    `INSERT INTO students(admission_number,surname,first_name,class_id,password_hash,active)
     VALUES('TEST001','Test','One',?,'x',1)`).run(classB).lastInsertRowid;
  const q = db.prepare(
    `INSERT INTO questions(subject_id,class_id,question_text,option_a,option_b,option_c,option_d,correct_option)
     VALUES(?,?,'2+2?','3','4','5','6','B')`).run(sid, classB).lastInsertRowid;
  const examId = db.prepare(
    `INSERT INTO exams(title,subject_id,class_id,scheduled_date,scheduled_time,num_questions)
     VALUES('DSA Test',?,?,'2026-12-24','09:00',1)`).run(sid, classB).lastInsertRowid;
  db.prepare('INSERT INTO exam_questions(exam_id,question_id,marks) VALUES(?,?,1)').run(examId, q);
  db.prepare(
    `INSERT INTO kiosk_devices(device_id,system_number,approved,is_active,last_heartbeat)
     VALUES('dev1','PC-001',1,1,datetime('now'))`).run();
  const planId = db.prepare(
    "INSERT INTO seating_plans(exam_id,mode,status) VALUES(?,'normal','locked')").run(examId).lastInsertRowid;
  db.prepare('INSERT INTO seating_assignments(plan_id,student_id,device_id,seat_position) VALUES(?,?,?,1)')
    .run(planId, studentId, 'dev1');

  const pkg = svc.buildExamPackage(db, examId);
  // Lab copy drifts: student now in the other section and deactivated.
  db.prepare('UPDATE students SET class_id=?, active=0 WHERE id=?').run(classA, studentId);
  db.prepare('DELETE FROM seating_plans WHERE exam_id=?').run(examId);

  const result = svc.importExamPackage(db, pkg);
  assert.equal(result.seated, 1);
  const after = db.prepare('SELECT class_id, active FROM students WHERE id=?').get(studentId);
  assert.equal(after.class_id, classB);
  assert.equal(after.active, 1);
});
