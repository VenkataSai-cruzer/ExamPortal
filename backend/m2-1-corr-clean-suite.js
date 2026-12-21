import Database from 'better-sqlite3';
import fs from 'fs';
import crypto from 'crypto';
import path from 'path';

const livePath = 'C:/cbt-data/cbt.db';
const tmpDir = fs.mkdtempSync('E:/CBT_BACKUPS/.m2-1-corr-clean-');
const cleanDbPath = path.join(tmpDir, 'cbt-m2-1-corr-clean.db');

const live = new Database(livePath, { readonly:true, fileMustExist:true });
await live.backup(cleanDbPath);
live.close();

const db = new Database(cleanDbPath, { readonly:false, fileMustExist:true });
console.log('fresh backup copy:', cleanDbPath);
console.log('size:', fs.statSync(cleanDbPath).size, 'sha256:', crypto.createHash('sha256').update(fs.readFileSync(cleanDbPath)).digest('hex'));

// ---- corrected migration ----
const migrationSql = `
CREATE TABLE IF NOT EXISTS sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  UNIQUE(class_id, name)
);

ALTER TABLE students ADD COLUMN section_id INTEGER REFERENCES sections(id) ON DELETE SET NULL;

CREATE TRIGGER IF NOT EXISTS trg_student_insert_class_section_check
BEFORE INSERT ON students
FOR EACH ROW
WHEN NEW.section_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'student must have a class when assigned to a section')
  FROM sections
  WHERE sections.id = NEW.section_id
    AND (NEW.class_id IS NULL OR sections.class_id <> NEW.class_id);
END;

CREATE TRIGGER IF NOT EXISTS trg_student_class_update_section_check
BEFORE UPDATE OF class_id ON students
FOR EACH ROW
WHEN OLD.section_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'section does not belong to new student class')
  FROM sections
  WHERE sections.id = OLD.section_id
    AND (NEW.class_id IS NULL OR sections.class_id <> NEW.class_id);
END;

CREATE TRIGGER IF NOT EXISTS trg_student_section_update_class_check
BEFORE UPDATE OF section_id ON students
FOR EACH ROW
WHEN NEW.section_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'student must have a class when assigned to a section')
  FROM sections
  WHERE sections.id = NEW.section_id
    AND (NEW.class_id IS NULL OR sections.class_id <> NEW.class_id);
END;

CREATE TRIGGER IF NOT EXISTS trg_section_class_update_student_check
BEFORE UPDATE OF class_id ON sections
FOR EACH ROW
WHEN OLD.class_id <> NEW.class_id
BEGIN
  SELECT RAISE(ABORT, 'cannot change section class while students are assigned to it')
  FROM students
  WHERE students.section_id = OLD.id;
END;
`;
console.log('\n=== migration SQL applied on clean copy ===');
console.log(migrationSql);
fs.writeFileSync(path.join(tmpDir, 'm2-1-corr-clean-migration.sql'), migrationSql, 'utf8');
db.exec(migrationSql);

console.log('\n=== pre-migration pre-existing records (live-derived) ===');
const preAll = db.prepare('SELECT id, admission_number, surname, first_name, other_name, class_id, password_hash, active FROM students ORDER BY id').all();
preAll.forEach(s => console.log('PRE ' + JSON.stringify(s)));

const preRecord = db.prepare('SELECT id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id FROM students WHERE id=2').get();
console.log('PRE-RECORD id=2:', JSON.stringify(preRecord));
console.log('PRE-RECORD section_id is null:', preRecord.section_id === null);

console.log('\n=== triggers after migration ===');
db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all().forEach(t => {
  console.log('\nTRIGGER ' + t.name);
  console.log(t.sql);
});

console.log('\n=== schema after migration ===');
console.log('classes:', db.prepare('SELECT id, name FROM classes ORDER BY id').all().map(r=>r.id+'='+r.name));
console.log('students:', db.prepare('SELECT id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id FROM students ORDER BY id').all().map(r=>JSON.stringify(r)));
console.log('sections:', db.prepare('SELECT id, class_id, name FROM sections ORDER BY id').all().map(r=>JSON.stringify(r)));
console.log('integrity_check:', db.pragma('integrity_check'));
console.log('foreign_key_check:', db.pragma('foreign_key_check'));

// ---- test harness with clean per-test preconditions ----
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
console.log('\n=== seeded seed sections: A=' + secAId + ' B=' + secBId + ' C=' + secCId + ' ===');

// 1) valid INSERT with matching class and section
run('valid INSERT: new student class 1 + section 1 (class 1)', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = maxId + 1;
  const newSectionId = db.prepare('SELECT COALESCE(MAX(id),0)+1 FROM sections').get()[0];
  db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@newSectionId, 1, 'NEWTMP')`).run({ newSectionId });
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'NEW-V1-' || @id, 'New', 'Student', NULL, 1, 'HASH-NEW-V1', 1, @newSectionId)`).run({ id, newSectionId });
  const row = db.prepare('SELECT id, admission_number, class_id, section_id FROM students WHERE id=?').get(id);
  db.prepare(`DELETE FROM sections WHERE id = @newSectionId`).run({ newSectionId });
  return { id: row.id, admission_number: row.admission_number, class_id: row.class_id, section_id_used: newSectionId };
});

// 2) valid INSERT with NULL section
run('valid INSERT: new student class 1 + NULL section', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = maxId + 1;
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'NEW-V2-' || @id, 'New2', 'Student2', NULL, 1, 'HASH-NEW-V2', 1, NULL)`).run({ id });
  return db.prepare('SELECT id, admission_number, class_id, section_id FROM students WHERE id=?').get(id);
});

// 3) invalid INSERT: NULL class + non-NULL section
run('invalid INSERT: student class_id NULL + section_id 1 -> expected ABORT', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = maxId + 1;
  const newSectionId = db.prepare('SELECT COALESCE(MAX(id),0)+1 FROM sections').get()[0];
  db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@newSectionId, 1, 'TMP')`).run({ newSectionId });
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'INV-NULL-CLASS-' || @id, 'Inv', 'Student', NULL, NULL, 'HASH-INV-NULL-CLASS', 1, @newSectionId)`).run({ id, newSectionId });
  db.prepare(`DELETE FROM sections WHERE id = @newSectionId`).run({ newSectionId });
  return null;
}, true);

// 4) invalid INSERT: mismatched class and section
run('invalid INSERT: student class 1 + section 3 (class 2) -> expected ABORT', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = maxId + 1;
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'INV-MISMATCH-CLASS-' || @id, 'InvM', 'StudentM', NULL, 1, 'HASH-INV-MISMATCH-CLASS', 1, @sectionCId)`).run({ id, sectionCId: secCId });
  return null;
}, true);

// 5) valid UPDATE: existing student assigned to matching section
run('valid UPDATE: student id=2 (class 1) assigned to section 1 (class 1)', () => {
  db.prepare(`UPDATE students SET section_id = @sectionAId WHERE id = 2`).run({ sectionAId: secAId });
  return db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
});

// 6) invalid UPDATE: assign mismatched section
run('invalid UPDATE: student id=2 (class 1) assigned to section 3 (class 2) -> expected ABORT', () => {
  db.prepare(`UPDATE students SET section_id = @sectionCId WHERE id = 2`).run({ sectionCId: secCId });
  return null;
}, true);

// 7) invalid UPDATE: assign section to a student with NULL class
run('invalid UPDATE: student with class_id NULL assigned to section 1 -> expected ABORT', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = maxId + 1;
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'STUB-NULL-CLASS-' || @id, 'Stub', 'Student', NULL, NULL, 'HASH-STUB-NULL-CLASS', 1, NULL)`).run({ id });
  db.prepare(`UPDATE students SET section_id = @sectionAId WHERE id = @id`).run({ id, sectionAId: secAId });
  return null;
}, true);

// 8) valid class transfer AFTER clearing section (clean precondition)
run('valid class transfer: clear section then class_id 1->2', () => {
  // precondition: student 2 is in class 1, section 1 (still valid here because only test 5 changed it)
  const before = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('DEBUG class transfer before', JSON.stringify(before));
  db.prepare(`UPDATE students SET section_id = NULL WHERE id = 2`).run();
  const cleared = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('DEBUG class transfer cleared', JSON.stringify(cleared));
  db.prepare(`UPDATE students SET class_id = 2 WHERE id = 2`).run();
  const after = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('DEBUG class transfer after', JSON.stringify(after));
  return after;
});

// 9) valid section assignment after transfer (clean precondition)
run('valid setup: assign section 3 (class 2) to class-2 student id=2', () => {
  // precondition enforced fresh: section NULL + class 2
  db.prepare(`UPDATE students SET section_id = NULL, class_id = 2 WHERE id = 2`).run();
  const before = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('DEBUG setup before', JSON.stringify(before));
  db.prepare(`UPDATE students SET section_id = @sectionCId WHERE id = 2`).run({ sectionCId: secCId });
  const after = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('DEBUG setup after', JSON.stringify(after));
  return after;
});

// 10) invalid class transfer while section still assigned
run('invalid class transfer: student id=2 (class 2->1) while in section 3 (class 2) -> expected ABORT', () => {
  db.prepare(`UPDATE students SET class_id = 1 WHERE id = 2`).run();
  return null;
}, true);

// 11) valid section class change when no students are assigned
run('valid section class change: section 2 class 1->2 when no students assigned', () => {
  db.prepare(`UPDATE sections SET class_id = 2 WHERE id = @sectionBId`).run({ sectionBId: secBId });
  return db.prepare('SELECT id, class_id, name FROM sections WHERE id=?').get(secBId);
});

// 12) invalid section class change when students are assigned
run('invalid section class change: section 101 (A, class 1) class 1->2 while student id=2 assigned to it -> expected ABORT', () => {
  // This guard is a trigger, not a unique constraint. Run it alone on a clean student 2 state.
  db.prepare(`UPDATE students SET section_id = NULL WHERE id = 2`).run();
  db.prepare(`UPDATE students SET class_id = 1, section_id = @sectionAId WHERE id = 2`).run({ sectionAId: secAId });
  db.prepare(`UPDATE sections SET class_id = 2 WHERE id = @sectionAId`).run({ sectionAId: secAId });
  return null;
}, true);

// 13) section deletion + ON DELETE SET NULL
run('section deletion: delete section 3 -> ON DELETE SET NULL clears student section_id', () => {
  db.prepare(`DELETE FROM sections WHERE id = @sectionCId`).run({ sectionCId: secCId });
  const student = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  const sectionGone = db.prepare('SELECT COUNT(*) AS c FROM sections WHERE id=?').get(secCId).c;
  return { student, sectionGone };
});

// 14) section deletion with assigned student (insert, assign, delete)
run('section deletion with assigned student: insert new section, assign it, delete it -> cascade to NULL', () => {
  const newSectionId = db.prepare('SELECT COALESCE(MAX(id),0)+1 FROM sections').get()[0];
  db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@newSectionId, 1, 'DEL-TEST')`).run({ newSectionId });
  db.prepare(`UPDATE students SET section_id = @newSectionId WHERE id = 2`).run({ newSectionId });
  db.prepare(`DELETE FROM sections WHERE id = @newSectionId`).run({ newSectionId });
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
console.log('sections table exists:', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='sections'").get().c);
console.log('students.section_id exists:', db.prepare("SELECT COUNT(*) AS c FROM pragma_table_info('students') WHERE name='section_id'").get().c);

const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all();
console.log('\n=== trigger definitions present ===');
triggers.forEach(t => { console.log('\nTRIGGER ' + t.name); console.log(t.sql); });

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
console.log('\ntemp copy retained for rollback + evidence:', cleanDbPath);
EOF