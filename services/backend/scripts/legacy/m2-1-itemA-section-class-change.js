import Database from 'better-sqlite3';
import fs from 'fs';
import crypto from 'crypto';
import path from 'path';

// ---- item A: section class-change trigger test ----
// Fresh WAL-aware copy, no UNIQUE conflicts, demonstrates trg_section_class_update_student_check.

const livePath = 'C:/cbt-data/cbt.db';
const tmpDir = fs.mkdtempSync('E:/CBT_BACKUPS/.m2-1-itemA-');
const dbPathA = path.join(tmpDir, 'cbt-m2-1-itemA.db');

const live = new Database(livePath, { readonly: true, fileMustExist: true });
await live.backup(dbPathA);
live.close();
console.log('item A fresh backup copy:', dbPathA);
console.log('size:', fs.statSync(dbPathA).size, 'sha256:', crypto.createHash('sha256').update(fs.readFileSync(dbPathA)).digest('hex'));

const dbA = new Database(dbPathA, { readonly: false, fileMustExist: true });
console.log('sqlite_version on copy:', dbA.prepare('SELECT sqlite_version()').get()[0]);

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

console.log('\n=== item A: apply corrected migration ===');
dbA.exec(migrationSql);

console.log('\n=== item A: baseline classes ===');
console.log(dbA.prepare('SELECT id, name FROM classes ORDER BY id').all().map(r => r.id + '=' + r.name));

console.log('\n=== item A: sections before seeding (should be empty) ===');
console.log(dbA.prepare('SELECT id, class_id, name FROM sections ORDER BY id').all());

// Avoid UNIQUE conflicts: pick section names that do NOT already exist for the target class on this live DB baseline.
// JSS1 = class_id 1, JSS2 = class_id 2 (assuming live DB classes; verify below and adapt if needed).
const classes = dbA.prepare('SELECT id, name FROM classes ORDER BY id').all();
const jss1 = classes.find(r => r.name.toUpperCase().startsWith('JSS1'))?.id ?? 1;
const jss2 = classes.find(r => r.name.toUpperCase().startsWith('JSS2'))?.id ?? 2;
console.log('item A: using JSS1 id =', jss1, 'JSS2 id =', jss2);

// 1) Create a section with no students.
const sec1Name = 'A-EMPTY-' + Date.now();
dbA.prepare(`INSERT INTO sections (class_id, name) VALUES (?, ?)`).run(jss1, sec1Name);
const sec1 = dbA.prepare('SELECT id, class_id, name FROM sections WHERE name = ?').get(sec1Name);
console.log('\n=== item A step 1: created empty section ===');
console.log(JSON.stringify(sec1));

// 2) Change its class to another class. Confirm success.
dbA.prepare(`UPDATE sections SET class_id = ? WHERE id = ?`).run(jss2, sec1.id);
const sec1After = dbA.prepare('SELECT id, class_id, name FROM sections WHERE id = ?').get(sec1.id);
console.log('\n=== item A step 2: changed empty section class to JSS2, success ===');
console.log(JSON.stringify(sec1After));

// 3) Create another section.
const sec2Name = 'B-WITH-STUDENT-' + Date.now();
dbA.prepare(`INSERT INTO sections (class_id, name) VALUES (?, ?)`).run(jss1, sec2Name);
const sec2 = dbA.prepare('SELECT id, class_id, name FROM sections WHERE name = ?').get(sec2Name);
console.log('\n=== item A step 3: created second section ===');
console.log(JSON.stringify(sec2));

// 4) Assign a student to that exact section.
const maxId = dbA.prepare('SELECT COALESCE(MAX(id),0) AS m FROM students').get().m;
const studentId = maxId + 1;
dbA.prepare(`INSERT INTO students (id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id)
VALUES (?, ?, ?, ?, NULL, ?, ?, 1, ?)`)
  .run(studentId, 'A-STU-' + studentId, 'ItemA', 'Student', jss1, 'HASH-A', sec2.id);
const assignedStudent = dbA.prepare('SELECT id, class_id, section_id FROM students WHERE id = ?').get(studentId);
console.log('\n=== item A step 4: assigned student to section B ===');
console.log(JSON.stringify(assignedStudent));

// 5) Attempt to change that exact section's class.
console.log('\n=== item A step 5: attempt to change section B class while student assigned ===');
let aborterror = null;
try {
  dbA.prepare(`UPDATE sections SET class_id = ? WHERE id = ?`).run(jss2, sec2.id);
  console.log('unexpected: section class change succeeded');
} catch (e) {
  aborterror = e.message;
  console.log('ABORT error:', aborterror);
}

// 6) Confirm the operation is rejected by trg_section_class_update_student_check.
console.log('\n=== item A step 6: confirm rejection source and section unchanged ===');
const sec2Final = dbA.prepare('SELECT id, class_id, name FROM sections WHERE id = ?').get(sec2.id);
const studentStillAssigned = dbA.prepare('SELECT id, class_id, section_id FROM students WHERE id = ?').get(studentId);
console.log('section B after attempted change:', JSON.stringify(sec2Final));
console.log('student still assigned to section B:', JSON.stringify(studentStillAssigned));
console.log('trigger error matches expected text:', aborterror === 'cannot change section class while students are assigned to it');

// Verification artifacts for item A
console.log('\n=== item A: post-test integrity/foreign_key ===');
console.log('integrity_check:', JSON.stringify(dbA.pragma('integrity_check')));
console.log('foreign_key_check:', JSON.stringify(dbA.pragma('foreign_key_check')));
console.log('sections table exists:', dbA.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='sections'").get().c);
console.log('students.section_id exists:', dbA.prepare("SELECT COUNT(*) AS c FROM pragma_table_info('students') WHERE name='section_id'").get().c);

console.log('\n=== item A: trigger definitions present ===');
dbA.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all().forEach(t => {
  console.log('\nTRIGGER ' + t.name);
  console.log(t.sql);
});

dbA.close();
console.log('\nitem A temp copy retained for evidence:', dbPathA);
