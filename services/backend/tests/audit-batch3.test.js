const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.CBT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-audit3-'));
process.env.CBT_SYNC_PACKAGE_KEY = '44'.repeat(32);

const Database = require('better-sqlite3');
const schema = fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8');
const svc = require('../src/services/hybridSync');
const { dedupePackages } = require('../src/services/supabaseSync');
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
function seedPrep(externalRef, title) {
  const db = freshDb();
  const subjectId = db.prepare("INSERT INTO subjects(name) VALUES('DSA')").run().lastInsertRowid;
  const classId = db.prepare("INSERT INTO classes(name) VALUES('III CSE-A')").run().lastInsertRowid;
  ['001', '002', '003'].forEach((n) => addStudent(db, classId, n));
  const q = db.prepare(`INSERT INTO questions
    (subject_id,class_id,question_text,option_a,option_b,option_c,option_d,correct_option)
    VALUES(?,?,'2+2?','3','4','5','6','B')`).run(subjectId, classId).lastInsertRowid;
  const examId = db.prepare(`INSERT INTO exams
    (external_ref,title,subject_id,class_id,scheduled_date,scheduled_time,num_questions)
    VALUES(?,?,?,?,'2026-12-26','09:00',1)`).run(externalRef, title, subjectId, classId).lastInsertRowid;
  db.prepare('INSERT INTO exam_questions(exam_id,question_id,marks) VALUES(?,?,1)').run(examId, q);
  return { db, examId };
}
function seedLab() {
  const db = freshDb();
  const classId = db.prepare("INSERT INTO classes(name) VALUES('III CSE-A')").run().lastInsertRowid;
  ['001', '002', '003'].forEach((n) => addStudent(db, classId, n));
  addDevice(db, 'd1', 'PC-001', 1, 1);
  addDevice(db, 'd2', 'PC-002', 1, 2);
  addDevice(db, 'd3', 'PC-003', 1, 3);
  return db;
}
function assignmentMap(db, examId) {
  return Object.fromEntries(db.prepare(`SELECT st.admission_number, sa.device_id
    FROM seating_plans sp
    JOIN seating_assignments sa ON sa.plan_id = sp.id
    JOIN students st ON st.id = sa.student_id
    WHERE sp.exam_id = ?`).all(examId).map((r) => [r.admission_number, r.device_id]));
}

test('exam identity: rename+republish updates same exam, seating stable offline (Toast)', () => {
  const prep = seedPrep('faculty-portal-draft-1', 'DSA Unit Test');
  const lab = seedLab();
  const pkg1 = svc.buildExamPackage(prep.db, prep.examId, { seatingMode: 'toast' });
  assert.equal(pkg1.exam.external_ref, 'faculty-portal-draft-1');
  const first = svc.importExamPackage(lab, pkg1);
  const before = assignmentMap(lab, first.exam_id);
  assert.equal(Object.keys(before).length, 3);

  // Rename the draft, one PC blinks offline, republish (new package_id).
  prep.db.prepare("UPDATE exams SET title='DSA Unit Test (renamed)' WHERE id=?").run(prep.examId);
  lab.prepare("UPDATE kiosk_devices SET last_heartbeat=datetime('now','-10 minutes') WHERE device_id='d2'").run();
  const pkg2 = svc.buildExamPackage(prep.db, prep.examId, { seatingMode: 'toast' });
  assert.notEqual(pkg2.package_id, pkg1.package_id);
  const second = svc.importExamPackage(lab, pkg2);
  assert.equal(second.exam_id, first.exam_id, 'rename must not create a second exam');
  assert.equal(lab.prepare('SELECT title FROM exams WHERE id=?').get(first.exam_id).title,
    'DSA Unit Test (renamed)');
  assert.equal(lab.prepare('SELECT COUNT(*) c FROM exams').get().c, 1);
  assert.deepEqual(assignmentMap(lab, first.exam_id), before,
    'Toast seating must not reshuffle on re-receive, even with a PC offline');
  assert.equal(second.seated, 3);
  assert.equal(second.seating.preserved_offline_systems, 1);
});

test('exam identity: same title, different draft = different lab exam', () => {
  const lab = seedLab();
  const a = seedPrep('faculty-portal-draft-a', 'DSA Unit Test');
  const b = seedPrep('faculty-portal-draft-b', 'DSA Unit Test');
  const ra = svc.importExamPackage(lab, svc.buildExamPackage(a.db, a.examId));
  const rb = svc.importExamPackage(lab, svc.buildExamPackage(b.db, b.examId));
  assert.notEqual(ra.exam_id, rb.exam_id);
  assert.equal(lab.prepare('SELECT COUNT(*) c FROM exams').get().c, 2);
});

test('per-lab packages: dedupe keeps one row per lab; migration scopes RPCs', () => {
  const rows = [
    { package_id: 'a-new', exam_draft_id: 'draft1', lab_pairing_id: 'lab-a' },
    { package_id: 'b-new', exam_draft_id: 'draft1', lab_pairing_id: 'lab-b' },
    { package_id: 'a-old', exam_draft_id: 'draft1', lab_pairing_id: 'lab-a' },
  ];
  assert.deepEqual(dedupePackages(rows).map((r) => r.package_id), ['a-new', 'b-new']);

  const sql = read('supabase/migrations/20261226000000_per_lab_packages.sql');
  assert.match(sql, /add column if not exists lab_pairing_id uuid/);
  assert.match(sql, /packages_draft_lab_idx/);
  assert.match(sql, /foreign key \(lab_pairing_id, faculty_id\)/);
  assert.match(sql, /packages_republish_stamp/);
  assert.match(sql, /new\.published_at = now\(\)/);
  assert.match(sql, /lab_pairing_identity/);
  // Every lab RPC is scoped to the token's lab, not just the faculty.
  assert.equal((sql.match(/lab_pairing_id = v_lab/g) || []).length >= 4, true);
  assert.match(sql, /revoke all on function public\.lab_pairing_identity/);

  const portal = read('apps/faculty-portal/src/App.tsx');
  assert.match(portal, /one package row per draft PER LAB/);
  assert.match(portal, /p\.lab_pairing_id === selectedLab\.id/);
  const store = read('apps/faculty-portal/src/lib/store.ts');
  assert.match(store, /lab_pairing_id: row\.lab_pairing_id/);
});

test('import identity UI: conflicts visible, no silent overwrite or later-wins', () => {
  const panel = read('apps/faculty-portal/src/components/ImportPanel.tsx');
  assert.match(panel, /Duplicate in this file/);
  assert.doesNotMatch(panel, /later row wins/);
  assert.match(panel, /Already exists as/);
  assert.match(panel, /selected target is/);
  assert.match(panel, /Will update existing/);
  const app = read('apps/faculty-portal/src/App.tsx');
  assert.match(app, /import does not move students silently/);
  assert.match(app, /existing=\{data\.students\.map/);
  const teacher = read('apps/teacher/src/components/ImportPreview.tsx');
  assert.match(teacher, /never silently/);
  assert.match(teacher, /selected target is/);
  const sync = read('apps/teacher/src/pages/admin/Sync.tsx');
  assert.match(sync, /Seating incomplete:/);
});

test('seating regenerate completes incomplete locked plan preserving seats', () => {
  const seating = read('services/backend/src/routes/seating.js');
  assert.match(seating, /locked but INCOMPLETE/);
  assert.match(seating, /Existing seats kept/);
  assert.match(seating, /Seating is already complete and locked/);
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
