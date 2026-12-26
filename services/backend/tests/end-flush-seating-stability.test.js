// Regression tests for the two audit-batch-3 features re-added after
// the v2 revert (see docs/BUG-BATCH-BETA12-13.md): End Exam flush
// acknowledgement and seating stability on package re-receive.
// Exam identity, per-lab packages and import-conflict UI are NOT
// re-added here; re-receive matching stays title+subject+class.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.CBT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-endflush-'));
process.env.CBT_SYNC_PACKAGE_KEY = '44'.repeat(32);

const Database = require('better-sqlite3');
const schema = fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8');
const svc = require('../src/services/hybridSync');
const endFlush = require('../src/utils/endFlush');
const read = (rel) => fs.readFileSync(path.join(__dirname, '../../..', rel), 'utf8');

function freshDb() { const db = new Database(':memory:'); db.exec(schema); return db; }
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
function seedPrep(title, admissions = ['001', '002', '003']) {
  const db = freshDb();
  const subjectId = db.prepare("INSERT INTO subjects(name) VALUES('DSA')").run().lastInsertRowid;
  const classId = db.prepare("INSERT INTO classes(name) VALUES('III CSE-A')").run().lastInsertRowid;
  admissions.forEach((n) => addStudent(db, classId, n));
  const q = db.prepare(`INSERT INTO questions
    (subject_id,class_id,question_text,option_a,option_b,option_c,option_d,correct_option)
    VALUES(?,?,'2+2?','3','4','5','6','B')`).run(subjectId, classId).lastInsertRowid;
  const examId = db.prepare(`INSERT INTO exams
    (title,subject_id,class_id,scheduled_date,scheduled_time,num_questions)
    VALUES(?,?,?,'2026-12-26','09:00',1)`).run(title, subjectId, classId).lastInsertRowid;
  db.prepare('INSERT INTO exam_questions(exam_id,question_id,marks) VALUES(?,?,1)').run(examId, q);
  return { db, examId, classId };
}
function seedLab() {
  const db = freshDb();
  const classId = db.prepare("INSERT INTO classes(name) VALUES('III CSE-A')").run().lastInsertRowid;
  ['001', '002', '003'].forEach((n) => addStudent(db, classId, n));
  addDevice(db, 'd1', 'PC-001', 1, 1);
  addDevice(db, 'd2', 'PC-002', 1, 2);
  addDevice(db, 'd3', 'PC-003', 1, 3);
  addDevice(db, 'd4', 'PC-004', 1, 4);
  return db;
}
function assignmentMap(db, examId) {
  return Object.fromEntries(db.prepare(`SELECT st.admission_number, sa.device_id
    FROM seating_plans sp
    JOIN seating_assignments sa ON sa.plan_id = sp.id
    JOIN students st ON st.id = sa.student_id
    WHERE sp.exam_id = ?`).all(examId).map((r) => [r.admission_number, r.device_id]));
}

test('seating stability: Toast re-receive keeps PCs even when one blinks offline', () => {
  const prep = seedPrep('DSA Unit Test');
  const lab = seedLab();
  const pkg1 = svc.buildExamPackage(prep.db, prep.examId, { seatingMode: 'toast' });
  const first = svc.importExamPackage(lab, pkg1);
  const before = assignmentMap(lab, first.exam_id);
  assert.equal(Object.keys(before).length, 3);

  // Republish (new package_id) while one seated PC is offline: the old
  // seed included package_id + online devices, so everyone shuffled.
  const offlineDevice = before['002'];
  lab.prepare("UPDATE kiosk_devices SET last_heartbeat=datetime('now','-10 minutes') WHERE device_id=?")
    .run(offlineDevice);
  const pkg2 = svc.buildExamPackage(prep.db, prep.examId, { seatingMode: 'toast' });
  assert.notEqual(pkg2.package_id, pkg1.package_id);
  const second = svc.importExamPackage(lab, pkg2);
  assert.equal(second.exam_id, first.exam_id);
  assert.deepEqual(assignmentMap(lab, first.exam_id), before,
    'Toast seating must not reshuffle on re-receive, even with a PC offline');
  assert.equal(second.seated, 3);
  assert.equal(second.seating.preserved_offline_systems, 1);
});

test('seating stability: Normal re-receive preserves seats, new student takes spare PC', () => {
  const prep = seedPrep('DSA Unit Test');
  const lab = seedLab();
  const first = svc.importExamPackage(lab,
    svc.buildExamPackage(prep.db, prep.examId, { seatingMode: 'normal' }));
  const before = assignmentMap(lab, first.exam_id);
  assert.equal(Object.keys(before).length, 3);

  addStudent(prep.db, prep.classId, '004');
  const second = svc.importExamPackage(lab,
    svc.buildExamPackage(prep.db, prep.examId, { seatingMode: 'normal' }));
  const after = assignmentMap(lab, first.exam_id);
  for (const admission of ['001', '002', '003']) {
    assert.equal(after[admission], before[admission], `${admission} keeps PC`);
  }
  assert.equal(second.seated, 4);
  assert.ok(after['004'] && !Object.values(before).includes(after['004']),
    'new student gets a remaining online PC');
});

test('seating stability: unapproved PC is not preserved; its student reseats, others keep PCs', () => {
  const prep = seedPrep('DSA Unit Test');
  const lab = seedLab();
  const first = svc.importExamPackage(lab,
    svc.buildExamPackage(prep.db, prep.examId, { seatingMode: 'normal' }));
  const before = assignmentMap(lab, first.exam_id);
  lab.prepare('UPDATE kiosk_devices SET approved=0 WHERE device_id=?').run(before['002']);
  const second = svc.importExamPackage(lab,
    svc.buildExamPackage(prep.db, prep.examId, { seatingMode: 'normal' }));
  const after = assignmentMap(lab, first.exam_id);
  assert.equal(after['001'], before['001']);
  assert.equal(after['003'], before['003']);
  assert.notEqual(after['002'], before['002']);
  assert.equal(second.seated, 3);
});

test('seating stability: mode change is an explicit reseat, still complete', () => {
  const prep = seedPrep('DSA Unit Test');
  const lab = seedLab();
  const first = svc.importExamPackage(lab,
    svc.buildExamPackage(prep.db, prep.examId, { seatingMode: 'normal' }));
  const second = svc.importExamPackage(lab,
    svc.buildExamPackage(prep.db, prep.examId, { seatingMode: 'toast' }));
  assert.equal(second.exam_id, first.exam_id);
  assert.equal(second.seated, 3);
  assert.equal(lab.prepare('SELECT mode FROM seating_plans WHERE exam_id=?').get(first.exam_id).mode,
    'random');
});

test('end flush: ack from connected attempt resolves before finalize', async () => {
  let emitted = null;
  const io = {
    in: () => ({ fetchSockets: async () => [{ data: { studentId: 7 } }] }),
    to: () => ({ emit: (event, payload) => { emitted = { event, payload }; } }),
  };
  const promise = endFlush.requestFlush(io, { id: 5, title: 'DSA' },
    [{ id: 11, student_id: 7 }, { id: 12, student_id: 8 }], 5000);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(emitted.event, 'exam:flush-request');
  assert.equal(endFlush.ackFlush({
    flushId: emitted.payload.flushId, examId: 5, attemptId: 12, studentId: 8,
  }), false, 'offline attempt was not requested');
  assert.equal(endFlush.ackFlush({
    flushId: emitted.payload.flushId, examId: 5, attemptId: 11, studentId: 8,
  }), false, 'ack from a different student does not count');
  assert.equal(endFlush.ackFlush({
    flushId: emitted.payload.flushId, examId: 5, attemptId: 11, studentId: 7,
  }), true);
  const result = await promise;
  assert.equal(result.requested, 1);
  assert.equal(result.acked, 1);
  assert.equal(result.timedOut, false);
  assert.deepEqual(result.unackedAttemptIds, []);
});

test('end flush: no ack within deadline reports unacked, never assumes', async () => {
  const io = {
    in: () => ({ fetchSockets: async () => [{ data: { studentId: 7 } }] }),
    to: () => ({ emit: () => {} }),
  };
  const result = await endFlush.requestFlush(io, { id: 6, title: 'DSA' },
    [{ id: 21, student_id: 7 }], 30);
  assert.equal(result.acked, 0);
  assert.equal(result.timedOut, true);
  assert.deepEqual(result.unackedAttemptIds, [21]);
});

test('end flush: nobody connected resolves immediately, no pointless wait', async () => {
  const io = {
    in: () => ({ fetchSockets: async () => [] }),
    to: () => ({ emit: () => { throw new Error('must not emit'); } }),
  };
  const result = await endFlush.requestFlush(io, { id: 7, title: 'DSA' },
    [{ id: 31, student_id: 9 }], 5000);
  assert.equal(result.requested, 0);
  assert.equal(result.skipped, true);
  assert.deepEqual(result.unackedAttemptIds, [31]);
});

test('end flush wiring: endpoint, client ack after POST, server verify', () => {
  const session = read('services/backend/src/routes/examSession.js');
  assert.match(session, /flush-answers/);
  assert.match(session, /applyPendingAnswers\(attempt, req\.body\?\.pendingAnswers\)/);
  const exams = read('services/backend/src/routes/exams.js');
  assert.match(exams, /requestFlush\(req\.app\.get\('io'\), exam, attempts\)/);
  assert.match(exams, /did not confirm in time/);
  const client = read('apps/teacher/src/pages/student/ExamTaking.tsx');
  assert.match(client, /exam:flush-request/);
  assert.match(client, /flush-answers/);
  assert.match(client, /exam:flush-ack/);
  assert.match(client, /no ack: server reports this PC unconfirmed/);
  const server = read('services/backend/src/server.js');
  assert.match(server, /exam:flush-ack/);
  assert.match(server, /socket\.data\.studentId = student\.id/);
});
