const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.CBT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-lab-agnostic-'));
process.env.CBT_SYNC_PACKAGE_KEY = '22'.repeat(32);

const Database = require('better-sqlite3');
const schema = fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8');
const svc = require('../src/services/hybridSync');

function freshDb() {
  const db = new Database(':memory:');
  db.exec(schema);
  return db;
}
function addStudent(db, classId, admission) {
  return db.prepare(`INSERT INTO students
    (admission_number,surname,first_name,class_id,password_hash)
    VALUES(?,?,?,?, 'x')`).run(admission, 'Student', admission, classId).lastInsertRowid;
}
function addDevice(db, deviceId, systemNumber, row, seat) {
  db.prepare(`INSERT INTO kiosk_devices
    (device_id,hostname,system_number,lab_row,lab_seat,approved,is_active,last_heartbeat)
    VALUES(?,?,?,?,?,1,1,datetime('now'))`)
    .run(deviceId, `${systemNumber}-host`, systemNumber, row, seat);
}
function seedPreparation(mode = 'normal') {
  const db = freshDb();
  const subjectId = db.prepare("INSERT INTO subjects(name) VALUES('DSA')").run().lastInsertRowid;
  const classId = db.prepare("INSERT INTO classes(name) VALUES('III CSE-A')").run().lastInsertRowid;
  const students = ['001', '002', '003'].map((n) => addStudent(db, classId, n));
  const q = db.prepare(`INSERT INTO questions
    (subject_id,class_id,question_text,option_a,option_b,option_c,option_d,correct_option)
    VALUES(?,?,'2+2?','3','4','5','6','B')`).run(subjectId, classId).lastInsertRowid;
  const examId = db.prepare(`INSERT INTO exams
    (title,subject_id,class_id,scheduled_date,scheduled_time,num_questions)
    VALUES('DSA Test',?,?,'2026-12-24','09:00',1)`).run(subjectId, classId).lastInsertRowid;
  db.prepare('INSERT INTO exam_questions(exam_id,question_id,marks) VALUES(?,?,1)').run(examId, q);
  // Preparation room PCs exist and a plan exists there; neither may leak
  // into a default lab-agnostic package.
  addDevice(db, 'prep-dev-1', 'PC-001', 1, 1);
  addDevice(db, 'prep-dev-2', 'PC-002', 1, 2);
  addDevice(db, 'prep-dev-3', 'PC-003', 1, 3);
  const planId = db.prepare("INSERT INTO seating_plans(exam_id,mode,status) VALUES(?,?,'locked')")
    .run(examId, mode).lastInsertRowid;
  students.forEach((studentId, i) => {
    db.prepare('INSERT INTO seating_assignments(plan_id,student_id,device_id,seat_position) VALUES(?,?,?,?)')
      .run(planId, studentId, `prep-dev-${i + 1}`, i + 1);
  });
  return { db, examId };
}
function seedLab({ students = ['001', '002', '003'], devices }) {
  const db = freshDb();
  const classId = db.prepare("INSERT INTO classes(name) VALUES('III CSE-A')").run().lastInsertRowid;
  students.forEach((admission) => addStudent(db, classId, admission));
  devices.forEach((d) => addDevice(db, ...d));
  return db;
}
function assignments(db, examId) {
  return db.prepare(`SELECT st.admission_number,kd.device_id,kd.system_number,kd.lab_row,kd.lab_seat
    FROM seating_plans sp
    JOIN seating_assignments sa ON sa.plan_id=sp.id
    JOIN students st ON st.id=sa.student_id
    JOIN kiosk_devices kd ON kd.device_id=sa.device_id
    WHERE sp.exam_id=? ORDER BY sa.seat_position`).all(examId);
}

test('default package carries Normal choice, not fixed PCs; another lab auto-seats physically', () => {
  const prep = seedPreparation('normal');
  const pkg = svc.buildExamPackage(prep.db, prep.examId);
  assert.equal(pkg.seating.mode, 'normal');
  assert.equal(pkg.seating.lab_agnostic, true);
  assert.deepEqual(pkg.seating.assignments, []);
  assert.equal(JSON.stringify(pkg).includes('prep-dev'), false);

  // Lab B systems are deliberately inserted out of physical order and
  // use different device IDs/system numbers from the preparation room.
  const labB = seedLab({
    devices: [
      ['lab-b-dev-c', 'LABB-03', 2, 1],
      ['lab-b-dev-a', 'LABB-01', 1, 2],
      ['lab-b-dev-b', 'LABB-02', 1, 1],
      ['lab-b-spare', 'LABB-04', 2, 2],
    ],
  });
  const result = svc.importExamPackage(labB, pkg);
  assert.equal(result.seated, 3);
  assert.equal(result.spare_systems, 1);
  assert.equal(result.tally.matched, 3);
  assert.deepEqual(result.tally.extra_in_lab, []);
  assert.deepEqual(assignments(labB, result.exam_id).map((a) => [a.admission_number, a.system_number]), [
    ['001', 'LABB-02'], // row 1 seat 1
    ['002', 'LABB-01'], // row 1 seat 2
    ['003', 'LABB-03'], // row 2 seat 1
  ]);
  assert.equal(result.readiness.ready, true);
  assert.equal(labB.prepare('SELECT flow_state FROM exams WHERE id=?').get(result.exam_id).flow_state,
    'seating_published');
});

test('same Toast package remaps in a different lab and tallies missing/extra students', () => {
  const prep = seedPreparation('random');
  const pkg = svc.buildExamPackage(prep.db, prep.examId, { seatingMode: 'toast' });
  assert.equal(pkg.seating.mode, 'random');
  assert.deepEqual(pkg.seating.assignments, []);

  const labA = seedLab({
    devices: [
      ['lab-a-1', 'A-01', 1, 1], ['lab-a-2', 'A-02', 1, 2], ['lab-a-3', 'A-03', 1, 3],
    ],
  });
  const a = svc.importExamPackage(labA, pkg);
  assert.equal(a.seating_mode, 'random');
  assert.equal(a.seated, 3);
  assert.equal(new Set(assignments(labA, a.exam_id).map((x) => x.device_id)).size, 3);

  // Occupied-lab fallback: same signed package, Lab C has one package
  // student missing from its class setup and one extra lab student.
  const labC = seedLab({
    students: ['001', '002', '999'],
    devices: [
      ['lab-c-9', 'C-09', 3, 1], ['lab-c-7', 'C-07', 1, 1],
      ['lab-c-8', 'C-08', 2, 1], ['lab-c-10', 'C-10', 3, 2],
    ],
  });
  const c = svc.importExamPackage(labC, pkg);
  assert.equal(c.seated, 3);
  assert.equal(c.tally.matched, 2);
  assert.deepEqual(c.tally.missing_in_lab_before_import.map((s) => s.admission_number), ['003']);
  assert.equal(c.tally.added_from_package, 1);
  assert.deepEqual(c.tally.extra_in_lab.map((s) => s.admission_number), ['999']);
  assert.deepEqual(assignments(labC, c.exam_id).map((x) => x.system_number).sort(),
    ['C-07', 'C-08', 'C-09']);
  assert.equal(assignments(labC, c.exam_id).some((x) => x.admission_number === '999'), false);
  // Extra lab student is a warning only: every package student is matched
  // and seated, so readiness is READY and Start Kiosk is not blocked.
  assert.equal(c.readiness.ready, true);
  assert.equal(c.readiness.counts.extra_students, 1);
  assert.equal(c.readiness.counts.missing_students, 0);
  const tallyCheck = c.readiness.checks.find((x) => x.key === 'class_tally');
  assert.equal(tallyCheck.ok, true);
  assert.equal(tallyCheck.status, 'warn');
  assert.equal(tallyCheck.warning, true);
  assert.match(tallyCheck.detail, /warning only/);
  assert.deepEqual(c.readiness.blockers, []);
  assert.deepEqual(c.readiness.warnings.map((w) => w.key), ['class_tally']);
  assert.deepEqual(c.readiness.pre_exam_preview.warnings.map((w) => w.key), ['class_tally']);
  assert.match(c.readiness.pre_exam_preview.summary, /READY with warning/);

  // A package student missing from the lab class remains a blocker.
  labC.prepare("UPDATE students SET active=0 WHERE admission_number='003'").run();
  const missing = svc.readiness(labC, c.exam_id);
  assert.equal(missing.ready, false);
  assert.equal(missing.counts.missing_students, 1);
  const missingCheck = missing.checks.find((x) => x.key === 'class_tally');
  assert.equal(missingCheck.ok, false);
  assert.equal(missingCheck.status, 'fail');
  assert.match(missingCheck.detail, /missing: 003/);
  assert.ok(missing.blockers.some((b) => b.key === 'class_tally'));
});

test('too few systems in the importing lab is reported, not faked ready', () => {
  const prep = seedPreparation('normal');
  const pkg = svc.buildExamPackage(prep.db, prep.examId);
  const smallLab = seedLab({
    devices: [['small-1', 'S-01', 1, 1], ['small-2', 'S-02', 1, 2]],
  });
  const result = svc.importExamPackage(smallLab, pkg);
  assert.equal(result.seated, 2);
  assert.deepEqual(result.unseated_students.map((s) => s.admission_number), ['003']);
  assert.equal(result.readiness.ready, false);
  assert.equal(smallLab.prepare('SELECT flow_state FROM exams WHERE id=?').get(result.exam_id).flow_state,
    'draft');
});

test('exact assignments remain an explicit single-lab option', () => {
  const prep = seedPreparation('normal');
  const pkg = svc.buildExamPackage(prep.db, prep.examId, { includePreferredAssignments: true });
  assert.equal(pkg.seating.lab_agnostic, false);
  assert.equal(pkg.seating.prefer_assignments, true);
  assert.equal(pkg.seating.assignments.length, 3);
  assert.equal(pkg.seating.assignments[0].system_number, 'PC-001');
});

test('imported exam stuck in draft self-heals to seating_published; offline PC is clear blocker', () => {
  const prep = seedPreparation('normal');
  const pkg = svc.buildExamPackage(prep.db, prep.examId);
  const lab = seedLab({ devices: [['d1','PC-001',1,1],['d2','PC-002',1,2],['d3','PC-003',1,3]] });
  const r = svc.importExamPackage(lab, pkg);
  lab.prepare("UPDATE exams SET flow_state='draft',is_published=0 WHERE id=?").run(r.exam_id);
  const healed = svc.readiness(lab, r.exam_id);
  assert.equal(healed.exam.flow_state, 'seating_published');
  assert.equal(healed.ready, true);
  lab.prepare("UPDATE kiosk_devices SET last_heartbeat=datetime('now','-10 minutes') WHERE device_id='d2'").run();
  const offline = svc.readiness(lab, r.exam_id);
  assert.equal(offline.ready, false);
  assert.match(offline.blockers.find((b) => b.key === 'pcs').detail, /PC-002.*kiosk agent/);
});

test('import seats only online assigned PCs; offline PC-001 named blocker', () => {
  const prep = seedPreparation('normal');
  const pkg = svc.buildExamPackage(prep.db, prep.examId);
  const lab = seedLab({ devices: [['d1','PC-001',1,1],['d2','PC-002',1,2],['d3','PC-003',1,3]] });
  lab.prepare("UPDATE kiosk_devices SET last_heartbeat=datetime('now','-10 minutes') WHERE device_id='d1'").run();
  const r = svc.importExamPackage(lab, pkg);
  assert.equal(r.seated, 2, 'offline PC-001 receives no student');
  assert.equal(r.unseated, 1);
  assert.deepEqual(r.seating.offline_systems, ['PC-001']);
  assert.ok(assignments(lab, r.exam_id).every((a) => a.system_number !== 'PC-001'));
  const readiness = svc.readiness(lab, r.exam_id);
  assert.equal(readiness.ready, false);
  assert.match(readiness.blockers.find((b) => b.key === 'pcs').detail, /PC-001/);
});

test('export-only package is not "exam received"; spare/online math is honest', () => {
  const prep = seedPreparation('normal');
  const pkg = svc.buildExamPackage(prep.db, prep.examId);
  // Exporting from this PC must not make an unpaired lab look received/ready.
  const exported = svc.readiness(prep.db, prep.examId);
  assert.equal(exported.exam_received, false);
  assert.equal(exported.checks.find((c) => c.key === 'package').ok, false);
  assert.equal(exported.ready, false);
  assert.equal(svc.syncStatus(prep.db).latest_imported_exam_id, null);

  const lab = seedLab({ devices: [
    ['m1', 'PC-001', 1, 1], ['m2', 'PC-002', 1, 2], ['m3', 'PC-003', 1, 3],
    ['m4', 'PC-004', 1, 4], // approved spare, taken offline below
  ] });
  lab.prepare("UPDATE kiosk_devices SET last_heartbeat=datetime('now','-10 minutes') WHERE device_id='m4'").run();
  // Online but unapproved + unassigned: counts as online, never ready/spare.
  lab.prepare(`INSERT INTO kiosk_devices(device_id,hostname,approved,is_active,last_heartbeat)
    VALUES('m5','extra-host',0,1,datetime('now'))`).run();
  const r = svc.importExamPackage(lab, pkg);
  assert.equal(svc.syncStatus(lab).latest_imported_exam_id, r.exam_id);
  const preview = r.readiness.pre_exam_preview;
  assert.equal(preview.online_systems, 4); // 3 seated + 1 unassigned; offline excluded
  assert.equal(preview.ready_systems, 3);
  assert.equal(preview.online_unassigned_systems, 1);
  assert.equal(preview.spare_systems, 0); // offline approved PC is not a spare
  assert.equal(r.readiness.counts.spare, 0);
  assert.equal(preview.ready_to_start_kiosk, true);

  // Seating an extra student must not inflate seated past expected.
  const extraId = addStudent(lab, lab.prepare("SELECT id FROM classes WHERE name='III CSE-A'").get().id, '999');
  const planId = lab.prepare('SELECT id FROM seating_plans WHERE exam_id=?').get(r.exam_id).id;
  lab.prepare('INSERT INTO seating_assignments(plan_id,student_id,device_id,seat_position) VALUES(?,?,?,99)')
    .run(planId, extraId, 'm4');
  const after = svc.readiness(lab, r.exam_id);
  assert.equal(after.pre_exam_preview.seated, 3);
  assert.equal(after.pre_exam_preview.seated_total, 4);
  assert.equal(after.pre_exam_preview.unseated, 0);
});
