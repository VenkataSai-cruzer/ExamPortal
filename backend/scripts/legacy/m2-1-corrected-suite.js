import Database from 'better-sqlite3';
import fs from 'fs';
import crypto from 'crypto';
import path from 'path';

const livePath = 'C:/cbt-data/cbt.db';
const tmpDir = fs.mkdtempSync('E:/CBT_BACKUPS/.m2-1-corrected-');
const cleanDbPath = path.join(tmpDir, 'cbt-m2-1-corrected.db');

const live = new Database(livePath, { readonly:true, fileMustExist:true });
await live.backup(cleanDbPath);
live.close();
console.log('fresh backup copy:', cleanDbPath);
console.log('size:', fs.statSync(cleanDbPath).size, 'sha256:', crypto.createHash('sha256').update(fs.readFileSync(cleanDbPath)).digest('hex'));

// ---- corrected migration (explicitly NULL-safe) ----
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
console.log('\n=== corrected migration SQL applied on fresh copy ===');
const db = new Database(cleanDbPath, { readonly:false, fileMustExist:true });

fs.writeFileSync(path.join(tmpDir, 'm2-1-corrected-migration.sql'), migrationSql, 'utf8');
db.exec(migrationSql);

console.log('\n=== pre-existing record on fresh copy (id=2) ===');
const preRecord = db.prepare('SELECT id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id FROM students WHERE id=2').get();
console.log('pre-migration-preservation capture (id=2):', JSON.stringify(preRecord));
console.log('pre-existing record has section_id null:', preRecord.section_id === null);

console.log('\n=== schema after migration (fresh copy) ===');
console.log('classes:', db.prepare('SELECT id, name FROM classes ORDER BY id').all().map(r=>r.id+'='+r.name));
console.log('students:', db.prepare('SELECT id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id FROM students ORDER BY id').all().map(r=>JSON.stringify(r)));
console.log('sections:', db.prepare('SELECT id, class_id, name FROM sections ORDER BY id').all().map(r=>JSON.stringify(r)));
console.log('integrity_check:', JSON.stringify(db.pragma('integrity_check')));
console.log('foreign_key_check:', JSON.stringify(db.pragma('foreign_key_check')));
console.log('sections table exists:', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='sections'").get().c);
console.log('students.section_id exists:', db.prepare("SELECT COUNT(*) AS c FROM pragma_table_info('students') WHERE name='section_id'").get().c);

console.log('\n=== trigger definitions after migration (fresh copy) ===');
db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all().forEach(t => {
  console.log('\nTRIGGER ' + t.name);
  console.log(t.sql);
});

// ---- seed known section IDs for all class/section cases ----
const secA_JSS1 = 101;   // class_id 1
const secB_JSS1 = 102;   // class_id 1
const secA_JSS2 = 103;   // class_id 2
db.prepare(`DELETE FROM sections`).run();
db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@id, 1, 'A')`).run({ id: secA_JSS1 });
db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@id, 1, 'B')`).run({ id: secB_JSS1 });
db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@id, 2, 'A')`).run({ id: secA_JSS2 });
console.log('\n=== seeded sections ===');
console.log('A_JSS1 =', secA_JSS1, ' B_JSS1 =', secB_JSS1, ' A_JSS2 =', secA_JSS2);
console.log('sections now:', db.prepare('SELECT id, class_id, name FROM sections ORDER BY id').all().map(r=>JSON.stringify(r)));

// ---- test harness with explicit per-case preconditions ----
const results = [];
function run(name, fn, expectError){
  try {
    const r = fn();
    results.push({name, status:'PASS', ok:true, error:null, value:r});
  } catch(e){
    results.push({name, status: expectError ? 'PASS (expected ABORT)' : 'FAIL (unexpected ABORT)', ok: expectError, error:e.message, value:null});
  }
}

// 1) valid INSERT with matching class and section
run('valid INSERT: new student JSS1 + section A (JSS1)', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = maxId + 1;
  const newSectionId = db.prepare('SELECT COALESCE(MAX(id),0)+1 FROM sections').get()[0];
  db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@newSectionId, 1, 'NEWTMP')`).run({ newSectionId });
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'T1-' || @id, 'T1', 'Student', NULL, 1, 'HASH-T1', 1, @newSectionId)`).run({ id, newSectionId });
  const row = db.prepare('SELECT id, admission_number, class_id, section_id FROM students WHERE id=?').get(id);
  db.prepare(`DELETE FROM sections WHERE id = @newSectionId`).run({ newSectionId });
  return { id: row.id, admission_number: row.admission_number, class_id: row.class_id, section_id_used: newSectionId };
});

// 2) valid INSERT with NULL section
run('valid INSERT: new student JSS1 + NULL section', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = maxId + 1;
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'T2-' || @id, 'T2', 'Student', NULL, 1, 'HASH-T2', 1, NULL)`).run({ id });
  return db.prepare('SELECT id, admission_number, class_id, section_id FROM students WHERE id=?').get(id);
});

// 3) invalid INSERT: NULL class + non-NULL section
run('invalid INSERT: NULL class + section A (JSS1) -> expected ABORT', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = maxId + 1;
  const newSectionId = db.prepare('SELECT COALESCE(MAX(id),0)+1 FROM sections').get()[0];
  db.prepare(`INSERT INTO sections (id, class_id, name) VALUES (@newSectionId, 1, 'TMP')`).run({ newSectionId });
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'T3-' || @id, 'T3', 'Student', NULL, NULL, 'HASH-T3', 1, @newSectionId)`).run({ id, newSectionId });
  db.prepare(`DELETE FROM sections WHERE id = @newSectionId`).run({ newSectionId });
  return null;
}, true);

// 4) invalid INSERT: mismatched class and section
run('invalid INSERT: JSS1 + section A (JSS2) -> expected ABORT', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = maxId + 1;
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'T4-' || @id, 'T4', 'Student', NULL, 1, 'HASH-T4', 1, @secA_JSS2)`).run({ id, secA_JSS2 });
  return null;
}, true);

// 5) valid UPDATE: existing student assigned to matching section
run('valid UPDATE: student id=2 (JSS1) -> section A (JSS1)', () => {
  db.prepare(`UPDATE students SET section_id = @secA_JSS1 WHERE id = 2`).run({ secA_JSS1 });
  return db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
});

// 6) invalid UPDATE: assign mismatched section
run('invalid UPDATE: student id=2 (JSS1) -> section A (JSS2) -> expected ABORT', () => {
  db.prepare(`UPDATE students SET section_id = @secA_JSS2 WHERE id = 2`).run({ secA_JSS2 });
  return null;
}, true);

// 7) invalid UPDATE: assign section to student with NULL class
run('invalid UPDATE: new NULL-class student -> section A (JSS1) -> expected ABORT', () => {
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
  const id = maxId + 1;
  db.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (@id, 'T7-' || @id, 'T7', 'Student', NULL, NULL, 'HASH-T7', 1, NULL)`).run({ id });
  db.prepare(`UPDATE students SET section_id = @secA_JSS1 WHERE id = @id`).run({ id, secA_JSS1 });
  return null;
}, true);

// 8) valid class transfer AFTER clearing section (explicit precondition)
run('valid class transfer: clear section then JSS1->JSS2', () => {
  const before = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('PRECONDITION class transfer before:', JSON.stringify(before));
  console.log('PRECONDITION class transfer expected: class_id=1, section_id=' + secA_JSS1);
  db.prepare(`UPDATE students SET section_id = NULL WHERE id = 2`).run();
  const cleared = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('PRECONDITION class transfer after clear:', JSON.stringify(cleared));
  db.prepare(`UPDATE students SET class_id = 2 WHERE id = 2`).run();
  const after = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('RESULT class transfer after:', JSON.stringify(after));
  return after;
});

// 9) valid section assignment AFTER transfer (explicit precondition)
run('valid UPDATE: student id=2 (JSS2) -> section A (JSS2)', () => {
  const before = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('PRECONDITION setup before:', JSON.stringify(before));
  console.log('PRECONDITION setup expected: class_id=2, section_id=null');
  db.prepare(`UPDATE students SET section_id = @secA_JSS2 WHERE id = 2`).run({ secA_JSS2 });
  const after = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  console.log('RESULT setup after:', JSON.stringify(after));
  return after;
});

// 10) invalid class transfer while section still assigned
run('invalid class transfer: student id=2 (JSS2->JSS1) while in section A (JSS2) -> expected ABORT', () => {
  db.prepare(`UPDATE students SET class_id = 1 WHERE id = 2`).run();
  return null;
}, true);

// 11) valid section class change when no students assigned
run('valid section class change: section B (JSS1) -> JSS2, no students', () => {
  db.prepare(`UPDATE sections SET class_id = 2 WHERE id = @secB_JSS1`).run({ secB_JSS1 });
  return db.prepare('SELECT id, class_id, name FROM sections WHERE id=?').get(secB_JSS1);
});

// 12) invalid section class change when students are assigned
run('invalid section class change: section A (JSS1) -> JSS2 while student id=2 assigned -> expected ABORT', () => {
  db.prepare(`UPDATE sections SET class_id = 2 WHERE id = @secA_JSS1`).run({ secA_JSS1 });
  return null;
}, true);

// 13) section deletion + ON DELETE SET NULL
run('section deletion: delete section A (JSS2) -> ON DELETE SET NULL clears student section_id', () => {
  db.prepare(`DELETE FROM sections WHERE id = @secA_JSS2`).run({ secA_JSS2 });
  const student = db.prepare('SELECT id, class_id, section_id FROM students WHERE id=2').get();
  const sectionGone = db.prepare('SELECT COUNT(*) AS c FROM sections WHERE id=?').get(secA_JSS2).c;
  return { student, sectionGone };
});

// 14) section deletion with assigned student (insert, assign, delete)
run('section deletion with assigned student: insert new section, assign, delete -> cascade to NULL', () => {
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
console.log('integrity_check:', JSON.stringify(db.pragma('integrity_check')));
console.log('foreign_key_check:', JSON.stringify(db.pragma('foreign_key_check')));
console.log('sections table exists:', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='sections'").get().c);
console.log('students.section_id exists:', db.prepare("SELECT COUNT(*) AS c FROM pragma_table_info('students') WHERE name='section_id'").get().c);

console.log('\n=== trigger definitions present (post-test) ===');
db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all().forEach(t => {
  console.log('\nTRIGGER ' + t.name);
  console.log(t.sql);
});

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
console.log('note: section_id is a new nullable field intentionally manipulated by tests; it is not part of the core preservation guarantee.');

db.close();
console.log('\ntemp copy retained for rollback + evidence:', cleanDbPath);