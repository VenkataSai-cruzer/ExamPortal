import Database from 'better-sqlite3';
import fs from 'fs';
import crypto from 'crypto';
import path from 'path';

const livePath = 'C:/cbt-data/cbt.db';
const tmpDir = fs.mkdtempSync('E:/CBT_BACKUPS/.m2-1-rollback-');
const rollbackDbPath = path.join(tmpDir, 'cbt-m2-1-rollback.db');

const live = new Database(livePath, { readonly:true, fileMustExist:true });
await live.backup(rollbackDbPath);
live.close();
console.log('rollback copy:', rollbackDbPath);
console.log('size:', fs.statSync(rollbackDbPath).size, 'sha256:', crypto.createHash('sha256').update(fs.readFileSync(rollbackDbPath)).digest('hex'));

const db = new Database(rollbackDbPath, { readonly:false, fileMustExist:true });
console.log('sqlite_version on live DB:', db.prepare('SELECT sqlite_version()').get()[0]);

// apply corrected migration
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
console.log('\n=== apply corrected migration ===');
db.exec(migrationSql);

const migratedPre = db.prepare('SELECT id, admission_number, surname, first_name, other_name, class_id, password_hash, active, section_id FROM students WHERE id=2').get();
console.log('MIGRATED-PRE id=2:', JSON.stringify(migratedPre));
console.log('MIGRATED-PRE section_id is null:', migratedPre.section_id === null);
console.log('integrity after migration:', JSON.stringify(db.pragma('integrity_check')));
console.log('foreign_key after migration:', JSON.stringify(db.pragma('foreign_key_check')));
console.log('triggers after migration:');
db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").all().forEach(t => console.log(' -', t.name));
console.log('sections table after migration:', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='sections'").get().c);
console.log('students.section_id after migration (pragma_table_info):', JSON.stringify(db.prepare("SELECT name FROM pragma_table_info('students')").all().map(r=>r.name)));

// rollback in correct order
console.log('\n=== rollback in correct order ===');
db.exec(`
DROP TRIGGER IF EXISTS trg_section_class_update_student_check;
DROP TRIGGER IF EXISTS trg_student_class_update_section_check;
DROP TRIGGER IF EXISTS trg_student_section_update_class_check;
DROP TRIGGER IF EXISTS trg_student_insert_class_section_check;
DROP TABLE IF EXISTS sections;
ALTER TABLE students DROP COLUMN section_id;
`);
console.log('rollback SQL executed.');

const afterRollback = db.prepare('SELECT id, admission_number, surname, first_name, other_name, class_id, password_hash, active FROM students WHERE id=2').get();
console.log('AFTER-ROLLBACK id=2 (using full row except section_id):', JSON.stringify(afterRollback));
console.log('AFTER-ROLLBACK section_id present in row output:', afterRollback.section_id !== undefined);
console.log('integrity after rollback:', JSON.stringify(db.pragma('integrity_check')));
console.log('foreign_key after rollback:', JSON.stringify(db.pragma('foreign_key_check')));
console.log('triggers after rollback: count =', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='trigger'").get().c);
db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").all().forEach(t => console.log(' -', t.name));
console.log('sections table after rollback:', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='sections'").get().c);
console.log('students pragma_table_info after rollback:', JSON.stringify(db.prepare("SELECT name FROM pragma_table_info('students')").all().map(r=>r.name)));

console.log('\n=== rollback result summary ===');
console.log('pre-existing id=2 preserved (core fields):', JSON.stringify({
  id: migratedPre.id === afterRollback.id,
  admission_number: migratedPre.admission_number === afterRollback.admission_number,
  surname: migratedPre.surname === afterRollback.surname,
  first_name: migratedPre.first_name === afterRollback.first_name,
  other_name: migratedPre.other_name === afterRollback.other_name,
  class_id: migratedPre.class_id === afterRollback.class_id,
  password_hash: migratedPre.password_hash === afterRollback.password_hash,
  active: migratedPre.active === afterRollback.active
}));
console.log('triggers removed:', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='trigger'").get().c === 0);
console.log('sections table removed:', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='sections'").get().c === 0);
console.log('students.section_id no longer in pragma_table_info:', db.prepare("SELECT COUNT(*) AS c FROM pragma_table_info('students') WHERE name='section_id'").get().c === 0);

db.close();
console.log('\nrollback copy retained for evidence:', rollbackDbPath);