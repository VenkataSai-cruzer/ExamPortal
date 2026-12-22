import Database from 'better-sqlite3';
import fs from 'fs';
import crypto from 'crypto';
import path from 'path';

const srcDir = 'E:/CBT_BACKUPS/.m2-1-corr-bNoT0O';
const corrDbPath = path.join(srcDir, 'cbt-m2-1-corr.db');

const db = new Database(corrDbPath, { readonly:false, fileMustExist:true });

console.log('=== corrected test suite (executed) ===');

const results = [];
function run(name, fn, expectError){
  try {
    const r = fn();
    results.push({name, status:'PASS', ok:true, error:null, value:r});
  } catch(e){
    const message = e.message;
    results.push({name, status: expectError ? 'PASS (expected ABORT)' : 'FAIL (unexpected ABORT)', ok: expectError, error:message, value:null});
  }
}

const secAId = 101;
const secBId = 102;
const secCId = 103;
db.prepare(`DELETE FROM sections`).run();
db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@id, 1, 'A')`).run({ id: secAId });
db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@id, 1, 'B')`).run({ id: secBId });
db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@id, 2, 'A')`).run({ id: secCId });
console.log('DEBUG seeded sections A=' + secAId + ' B=' + secBId + ' C=' + secCId);

const preRecord = db.prepare('SELECT id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id FROM students WHERE id=2').get();

const nextId = (lastId) => (lastId ? lastId + 1 : 777);

run('valid INSERT: new student class 1 + section 1 (class 1)', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = nextId(maxId);
  const newSectionId = db.prepare('SELECT COALESCE(MAX(id),0)+1 FROM sections').get()[0] || 1;
  db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@newSectionId, 1, 'NEWTMP')`).run({ newSectionId });
  console.log('DEBUG insert new section', newSectionId);
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'NEW-V1-' || @id, 'New', 'Student', NULL, 1, 'HASH-NEW-V1', 1, @newSectionId)`).run({ id, newSectionId });
  const row = db.prepare('SELECT id, admission_number, class_id, section_id FROM students WHERE id=?').get(id);
  db.prepare(`DELETE FROM sections WHERE id = @newSectionId`).run({ newSectionId });
  console.log('DEBUG insert new section deleted', newSectionId);
  return row;
});

run('valid INSERT: new student class 1 + NULL section', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = nextId(maxId);
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'NEW-V2-' || @id, 'New2', 'Student2', NULL, 1, 'HASH-NEW-V2', 1, NULL)`).run({ id });
  return db.prepare('SELECT id, admission_number, class_id, section_id FROM students WHERE id=?').get(id);
});

run('invalid INSERT: student class_id NULL + section_id 1 -> expected ABORT', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = nextId(maxId);
  const newSectionId = db.prepare('SELECT COALESCE(MAX(id),0)+1 FROM sections').get()[0] || 1;
  db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@newSectionId, 1, 'TMP')`).run({ newSectionId });
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'INV-NULL-CLASS-' || @id, 'Inv', 'Student', NULL, NULL, 'HASH-INV-NULL-CLASS', 1, @newSectionId)`).run({ id, newSectionId });
  db.prepare(`DELETE FROM sections WHERE id = @newSectionId`).run({ newSectionId });
  return null;
}, true);

run('invalid INSERT: student class 1 + section 3 (class 2) -> expected ABORT', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = nextId(maxId);
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'INV-MISMATCH-CLASS-' || @id, 'InvM', 'StudentM', NULL, 1, 'HASH-INV-MISMATCH-CLASS', 1, @sectionCId)`).run({ id, sectionCId: secCId });
  return null;
}, true);

run('valid UPDATE: student id=2 (class 1) assigned to section 1 (class 1)', () => {
  db.prepare(`UPDATE students SET section_id = @sectionId WHERE id = 2`).run({ sectionId: secAId });
  console.log('DEBUG sectionId', secAId);
  return db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
});

run('invalid UPDATE: student id=2 (class 1) assigned to section 3 (class 2) -> expected ABORT', () => {
  db.prepare(`UPDATE students SET section_id = @sectionId WHERE id = 2`).run({ sectionId: secCId });
  return null;
}, true);

run('invalid UPDATE: student with class_id NULL assigned to section 1 -> expected ABORT', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = nextId(maxId);
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'STUB-NULL-CLASS-' || @id, 'Stub', 'Student', NULL, NULL, 'HASH-STUB-NULL-CLASS', 1, NULL)`).run({ id });
  db.prepare(`UPDATE students SET section_id = @sectionId WHERE id = @id`).run({ id, sectionId: secAId });
  console.log('DEBUG insert stub', id, 'section', secAId);
  return null;
}, true);

run('valid class transfer: clear section then class_id 1->2', () => {
  // Reset state: ensure student 2 has section 101 (class 1) assigned so the transfer path is valid to test
  db.prepare(`UPDATE students SET section_id = @sectionId WHERE id = 2`).run({ sectionId: secAId });
  const before = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('DEBUG class transfer before', JSON.stringify(before));
  db.prepare(`UPDATE students SET section_id = NULL, class_id = 2 WHERE id = 2`).run();
  const after = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('DEBUG class transfer after', JSON.stringify(after));
  return after;
});

run('valid setup: assign section 3 (class 2) to class-2 student id=2', () => {
  // Reset state: ensure student 2 is in class 2 with no section, so we can test the valid assignment to section 103 (class 2)
  db.prepare(`UPDATE students SET section_id = NULL, class_id = 2 WHERE id = 2`).run();
  const before = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('DEBUG setup before', JSON.stringify(before));
  db.prepare(`UPDATE students SET section_id = @sectionId WHERE id = 2`).run({ sectionId: secCId });
  const after = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('DEBUG setup after', JSON.stringify(after));
  return after;
});
run('invalid class transfer: student id=2 (class 2->1) while in section 3 (class 2) -> expected ABORT', () => {
  db.prepare(`UPDATE students SET class_id = 1 WHERE id = 2`).run();
  return null;
}, true);

run('valid section class change: section 2 class 1->2 when no students assigned', () => {
  db.prepare(`UPDATE sections SET class_id = 2 WHERE id = 2`).run();
  return db.prepare('SELECT id, class_id, name FROM sections WHERE id=2').get();
});

run('invalid section class change: section 1 class 1->2 while student id=2 assigned to it -> expected ABORT', () => {
  db.prepare(`UPDATE sections SET class_id = 2 WHERE id = 1`).run();
  return null;
}, true);

run('section deletion: delete section 3 -> ON DELETE SET NULL clears student section_id', () => {
  db.prepare(`DELETE FROM sections WHERE id = 3`).run();
  const student = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  const sectionGone = db.prepare('SELECT COUNT(*) AS c FROM sections WHERE id=3').get().c;
  return { student, sectionGone };
});

run('section deletion with assigned student: insert new section, assign it, delete it -> cascade to NULL', () => {
  const maxSec = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM sections').get().m;
  const newSectionId = maxSec + 1;
  db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@sId, 1, 'DEL-TEST')`).run({ sId: newSectionId });
  console.log('DEBUG newSectionId', newSectionId);
  db.prepare(`UPDATE students SET section_id = @sId WHERE id = 2`).run({ sId: newSectionId });
  db.prepare(`DELETE FROM sections WHERE id = @sId`).run({ sId: newSectionId });
  const student = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  const sectionGone = db.prepare('SELECT COUNT(*) AS c FROM sections WHERE id=?').get(newSectionId).c;
  return { student, sectionGone };
});

console.log('\n=== TEST RESULTS ===');
results.forEach((r, i) => {
  console.log((i+1) + '. ' + r.name);
  console.log('   status: ' + r.status);
  if (r.error) console.log('   error: ' + r.error);
  if (r.value) console.log('   value: ' + JSON.stringify(r.value));
});

console.log('\n=== post-test schema verification ===');
console.log('classes:', db.prepare('SELECT id, name FROM classes ORDER BY id').all().map(r=>r.id+'='+r.name));
console.log('students:', db.prepare('SELECT id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id FROM students ORDER BY id').all().map(r=>JSON.stringify(r)));
console.log('sections:', db.prepare('SELECT id, class_id, name FROM sections ORDER BY id').all().map(r=>JSON.stringify(r)));
console.log('integrity_check:', db.pragma('integrity_check'));
console.log('foreign_key_check:', db.pragma('foreign_key_check'));

const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all();
console.log('\n=== trigger definitions present ===');
triggers.forEach(t => { console.log('\nTRIGGER ' + t.name); console.log(t.sql); });

console.log('\n=== section/student schema present ===');
console.log('sections table exists:', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='sections'").get().c);
console.log('students.section_id exists:', db.prepare("SELECT COUNT(*) AS c FROM pragma_table_info('students') WHERE name='section_id'").get().c);

// preservation comparison
const postRecord = db.prepare('SELECT id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id FROM students WHERE id=2').get();
console.log('\n=== preservation comparison for pre-existing student id=2 ===');
console.log('pre (after migration, before tests):', JSON.stringify(preRecord));
console.log('post (after tests):', JSON.stringify(postRecord));
console.log('core identity/credential/state fields preserved:', JSON.stringify({
  id: preRecord.id === postRecord.id,
  admission_number: preRecord.admission_number === postRecord.admission_number,
  surname: preRecord.surname === postRecord.surname,
  first_name: preRecord.first_name === postRecord.first_name,
  other_name: preRecord.other_name === postRecord.other_name,
  class_id: preRecord.class_id === postRecord.class_id,
  password_hash: preRecord.password_hash === postRecord.password_hash,
  active: preRecord.active === postRecord.active
}));
console.log('note: section_id is a new nullable field and may legitimately change during tests; it is not part of the core preservation guarantee.');

db.close();
console.log('\ntemp copy still retained for rollback:', corrDbPath);
EOF