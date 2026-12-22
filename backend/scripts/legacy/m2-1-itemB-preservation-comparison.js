import Database from 'better-sqlite3';
import fs from 'fs';
import crypto from 'crypto';
import path from 'path';

// ---- item B: genuine migration preservation comparison ----
// 1) Capture all existing student records on a fresh WAL-aware logical backup BEFORE migration.
// 2) Apply the corrected M2.1 migration on that copy.
// 3) Compare every existing student record against the pre-migration baseline BEFORE any test mutations.
//    Report total records compared, every original column/value unchanged, and every pre-existing
//    student's new section_id is NULL.

const livePath = 'C:/cbt-data/cbt.db';
const tmpDir = fs.mkdtempSync('E:/CBT_BACKUPS/.m2-1-itemB-');
const dbPathB = path.join(tmpDir, 'cbt-m2-1-itemB.db');

const live = new Database(livePath, { readonly: true, fileMustExist: true });
await live.backup(dbPathB);
live.close();
console.log('item B fresh backup copy (separate from item A):', dbPathB);
console.log('size:', fs.statSync(dbPathB).size, 'sha256:', crypto.createHash('sha256').update(fs.readFileSync(dbPathB)).digest('hex'));

const dbB = new Database(dbPathB, { readonly: false, fileMustExist: true });
console.log('sqlite_version on copy:', dbB.prepare('SELECT sqlite_version()').get()[0]);

// 1) Capture all existing student records BEFORE migration
const preRows = dbB.prepare('SELECT id, admission_number, surname, first_name, other_name, class_id, password_hash, active FROM students ORDER BY id').all();
console.log('\n=== item B step 1: pre-migration baseline — all student records ===');
console.log('total pre-migration students:', preRows.length);
console.log(JSON.stringify(preRows, null, 2));

// 2) Apply the corrected M2.1 migration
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
console.log('\n=== item B step 2: apply corrected M2.1 migration (no test mutations yet) ===');
dbB.exec(migrationSql);

// 3) Compare every existing student record against the pre-migration baseline BEFORE any test mutations
const columns = ['id', 'admission_number', 'surname', 'first_name', 'other_name', 'class_id', 'password_hash', 'active'];
const postRows = dbB.prepare('SELECT ' + columns.join(', ') + ', section_id FROM students ORDER BY id').all();
console.log('\n=== item B step 3: post-migration records (before any test mutations) ===');
console.log('total post-migration students:', postRows.length);
console.log(JSON.stringify(postRows, null, 2));

// Verify record count is unchanged
const recordCountMatch = preRows.length === postRows.length;
console.log('\n=== item B step 4: record count unchanged ===');
console.log('pre count:', preRows.length, 'post count:', postRows.length, 'match:', recordCountMatch);

// Build keyed maps by student id for comparison
const preByKey = new Map(preRows.map(r => [r.id, r]));
const postByKey = new Map(postRows.map(r => [r.id, r]));

// Verify every pre-existing student id still exists (no records deleted/added)
const preIds = new Set(preRows.map(r => r.id));
const postIds = new Set(postRows.map(r => r.id));
const idsMatch = preIds.size === postIds.size && [...preIds].every(id => postIds.has(id));
console.log('\n=== item B step 4: student id set unchanged ===');
console.log('pre ids:', [...preIds].sort());
console.log('post ids:', [...postIds].sort());
console.log('id set match:', idsMatch);

// Compare every column value for every pre-existing student
const perStudentDiffs = [];
let totalCompared = 0;
let totalColumnsMatch = 0;
for (const id of [...preIds].sort()) {
  const pre = preByKey.get(id);
  const post = postByKey.get(id);
  if (!post) {
    perStudentDiffs.push({ id, diff: 'missing after migration' });
    continue;
  }
  const studentDiffs = [];
  for (const col of columns) {
    totalCompared++;
    if (pre[col] !== post[col]) {
      studentDiffs.push({ column: col, pre: pre[col], post: post[col] });
    } else {
      totalColumnsMatch++;
    }
  }
  if (studentDiffs.length) perStudentDiffs.push({ id, diff: studentDiffs });
}

console.log('\n=== item B step 4: compare every existing student record against pre-migration baseline ===');
console.log('total student records compared:', preIds.size);
console.log('total individual column comparisons:', totalCompared);
console.log('total column values identical:', totalColumnsMatch);
console.log('total column values different:', totalCompared - totalColumnsMatch);
console.log('per-student differences:', JSON.stringify(perStudentDiffs, null, 2));

// 5) Verify every pre-existing student's new section_id is NULL (before any test mutations)
const allPreSectionIdNull = [...preIds].every(id => {
  const post = postByKey.get(id);
  return post && post.section_id === null;
});
console.log('\n=== item B step 5: every pre-existing student section_id is NULL ===');
console.log('pre-existing students with section_id NULL:', [...preIds].filter(id => {
  const post = postByKey.get(id);
  return post ? post.section_id === null : false;
}).length, 'of', preIds.size);
console.log('all pre-existing students section_id NULL:', allPreSectionIdNull);
console.log('per-student section_id (post-migration, before tests):', JSON.stringify([...preIds].sort().map(id => {
  const post = postByKey.get(id);
  return { id, section_id: post ? post.section_id : null };
})));

// Final verification artifacts (still before any test mutations)
console.log('\n=== item B: integrity/foreign_key after migration, before tests ===');
console.log('integrity_check:', JSON.stringify(dbB.pragma('integrity_check')));
console.log('foreign_key_check:', JSON.stringify(dbB.pragma('foreign_key_check')));
console.log('sections table exists:', dbB.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='sections'").get().c);
console.log('students.section_id exists:', dbB.prepare("SELECT COUNT(*) AS c FROM pragma_table_info('students') WHERE name='section_id'").get().c);
console.log('triggers present:');
dbB.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all().forEach(t => {
  console.log('\nTRIGGER ' + t.name);
  console.log(t.sql);
});

console.log('\n=== item B: preservation comparison summary ===');
console.log('total records compared:', preIds.size);
console.log('record count unchanged:', recordCountMatch);
console.log('student id set unchanged:', idsMatch);
console.log('all original columns/values unchanged for every pre-existing student:', perStudentDiffs.length === 0);
console.log('every pre-existing student section_id is NULL:', allPreSectionIdNull);
console.log('any differences found:', perStudentDiffs.length > 0 ? JSON.stringify(perStudentDiffs, null, 2) : 'none');

dbB.close();
console.log('\nitem B temp copy retained for evidence (no test mutations applied):', dbPathB);
