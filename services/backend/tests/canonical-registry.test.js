const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const axios = require('axios');
const testSpawnEnv = require('./helpers/spawnEnv');

process.env.CBT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-canonical-'));
process.env.CBT_SYNC_PACKAGE_KEY = '33'.repeat(32);

const Database = require('better-sqlite3');
const schema = fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8');
const registry = require('../src/services/canonicalRegistry');
const hybrid = require('../src/services/hybridSync');
const universal = require('../src/services/universalImport');

function freshDb() {
  const db = new Database(':memory:');
  db.exec(schema);
  return db;
}
function seedRegistry(db) {
  db.prepare("INSERT INTO classes(name) VALUES('III CSE-A'),('II CSE-A')").run();
  db.prepare("INSERT INTO subjects(name) VALUES('Data Structures'),('DBMS')").run();
  return registry.ensureCanonicalRegistry(db);
}

test('normalize, deterministic codes and generated aliases', () => {
  assert.strictEqual(registry.normalizeCode(' iii cse-a '), 'III-CSE-A');
  assert.strictEqual(registry.normalizeCode('Data Structures'), 'DATA-STRUCTURES');
  assert.strictEqual(registry.deriveCanonicalCode('class', 'III CSE-A'), 'III-CSE-A');
  assert.strictEqual(registry.deriveCanonicalCode('subject', 'Operating Systems'), 'OPERATING-SYSTEMS');
  assert.deepStrictEqual(registry.parseAliases('DSA, Data Structure; DSA'), ['DSA', 'Data Structure']);
  assert.deepStrictEqual(registry.parseAliases('["DSA"]'), ['DSA']);
  const classAliases = registry.generateAliases('class', 'III CSE-A', 'III-CSE-A');
  assert.ok(classAliases.includes('3 CSE-A'));
  const subjectAliases = registry.generateAliases('subject', 'Data Structures', 'DATA-STRUCTURES');
  assert.ok(subjectAliases.includes('DSA'));
});

test('migration adds columns and backfills deterministic codes on an old database', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE classes (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
    CREATE TABLE subjects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
    INSERT INTO classes(name) VALUES('III CSE-A'),('III CSE-B');
    INSERT INTO subjects(name) VALUES('Data Structures'),('DBMS');
  `);
  const snapshot = registry.ensureCanonicalRegistry(db);
  assert.deepStrictEqual(snapshot.classes.map((c) => c.canonical_code), ['III-CSE-A', 'III-CSE-B']);
  assert.deepStrictEqual(snapshot.subjects.map((s) => s.canonical_code), ['DATA-STRUCTURES', 'DBMS']);
  assert.ok(snapshot.subjects[0].aliases.includes('DSA'));
  for (const table of ['classes', 'subjects']) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    assert.ok(cols.includes('canonical_code') && cols.includes('aliases'));
    const idx = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name=?").get(`idx_${table}_canonical_code`);
    assert.ok(idx, `${table} unique code index exists`);
  }
  // Idempotent: a second backfill changes nothing.
  assert.strictEqual(registry.ensureCanonicalRegistry(db).stats.classes.backfilled, 0);
  db.close();
});

test('resolve by code, name and alias; suggest near matches', () => {
  const db = freshDb();
  seedRegistry(db);
  assert.strictEqual(registry.resolveCanonical(db, 'class', { code: 'iii-cse-a' }).matched_by, 'code');
  assert.strictEqual(registry.resolveCanonical(db, 'class', { name: 'III CSE-A' }).matched_by, 'name');
  const byAlias = registry.resolveCanonical(db, 'class', '3 CSE A');
  assert.strictEqual(byAlias.name, 'III CSE-A');
  assert.strictEqual(registry.resolveCanonical(db, 'subject', 'DSA').name, 'Data Structures');
  assert.strictEqual(registry.resolveCanonical(db, 'subject', { code: 'NOPE', name: 'DBMS' }).name, 'DBMS');
  assert.strictEqual(registry.resolveCanonical(db, 'subject', 'Astrophysics'), null);

  const suggestions = registry.suggestCanonical(db, 'subject', 'Data Struktures');
  assert.strictEqual(suggestions[0].name, 'Data Structures');
  assert.ok(suggestions[0].score > 0.8);
  const mapping = registry.mappingFor(db, 'class', { name: '3 CSE A' });
  assert.strictEqual(mapping.status, 'matched');
  assert.strictEqual(mapping.canonical_code, 'III-CSE-A');
  const unmatched = registry.mappingFor(db, 'subject', { name: 'Quantum Computing' });
  assert.strictEqual(unmatched.status, 'unmatched');
  assert.strictEqual(unmatched.proposed_code, 'QUANTUM-COMPUTING');
  db.close();
});

test('upsert adopts package code on alias/name fallback and keeps old code as alias', () => {
  const db = freshDb();
  seedRegistry(db);
  const adopted = registry.upsertCanonical(db, 'class', {
    name: '3 CSE A', canonical_code: 'CSE-3A', aliases: ['Third Year CSE A'],
  });
  assert.strictEqual(adopted.created, false);
  assert.strictEqual(adopted.adopted_code, true);
  assert.strictEqual(adopted.previous_code, 'III-CSE-A');
  assert.strictEqual(adopted.name, 'III CSE-A');
  assert.strictEqual(registry.resolveCanonical(db, 'class', { code: 'III-CSE-A' }).id, adopted.id);
  assert.strictEqual(registry.resolveCanonical(db, 'class', 'Third Year CSE A').id, adopted.id);

  const created = registry.upsertCanonical(db, 'subject', { name: 'Machine Learning' });
  assert.strictEqual(created.created, true);
  assert.strictEqual(created.canonical_code, 'MACHINE-LEARNING');
  assert.ok(created.aliases.includes('ML'));
  // A conflicting supplied alias is dropped, not allowed to hijack DBMS.
  const dropped = registry.upsertCanonical(db, 'subject', {
    name: 'Data Mining', aliases: ['DBMS'],
  });
  assert.deepStrictEqual(dropped.dropped_aliases, ['DBMS']);
  assert.strictEqual(registry.resolveCanonical(db, 'subject', 'DBMS').name, 'DBMS');
  db.close();
});

test('strict create reports name, code and alias conflicts', () => {
  const db = freshDb();
  seedRegistry(db);
  const entry = registry.createCanonical(db, 'subject', {
    name: 'Compiler Design', canonical_code: 'CD-101', aliases: 'Compilers',
  });
  assert.strictEqual(entry.canonical_code, 'CD-101');
  assert.ok(entry.aliases.includes('Compilers'));

  for (const [input, field] of [
    [{ name: 'DBMS' }, 'name'],
    [{ name: 'New Subject', canonical_code: 'DBMS' }, 'canonical_code'],
    [{ name: 'Another Subject', aliases: ['DSA'] }, 'aliases'],
    [{ name: 'DSA' }, 'name'],
  ]) {
    assert.throws(() => registry.createCanonical(db, 'subject', input), (err) => {
      assert.strictEqual(err.status, 409);
      assert.strictEqual(err.conflict.field, field);
      assert.ok(err.conflict.existing.name);
      return true;
    });
  }
  db.close();
});

test('hybrid package carries registry and codes; lab import upserts by code with alias fallback', () => {
  const prep = freshDb();
  const subjectId = prep.prepare("INSERT INTO subjects(name) VALUES('Data Structures')").run().lastInsertRowid;
  const classId = prep.prepare("INSERT INTO classes(name) VALUES('III CSE-A')").run().lastInsertRowid;
  const studentId = prep.prepare(`INSERT INTO students
    (admission_number,surname,first_name,class_id,password_hash)
    VALUES('001','Student','One',?,'x')`).run(classId).lastInsertRowid;
  const qId = prep.prepare(`INSERT INTO questions
    (subject_id,class_id,question_text,option_a,option_b,option_c,option_d,correct_option)
    VALUES(?,?,'Stack is?','FIFO','LIFO','Both','None','B')`).run(subjectId, classId).lastInsertRowid;
  const examId = prep.prepare(`INSERT INTO exams
    (title,subject_id,class_id,scheduled_date,scheduled_time,num_questions)
    VALUES('DSA Test',?,?,'2026-12-24','09:00',1)`).run(subjectId, classId).lastInsertRowid;
  prep.prepare('INSERT INTO exam_questions(exam_id,question_id,marks) VALUES(?,?,1)').run(examId, qId);
  assert.ok(studentId);

  const pkg = hybrid.buildExamPackage(prep, examId);
  assert.strictEqual(pkg.exam.subject_code, 'DATA-STRUCTURES');
  assert.strictEqual(pkg.exam.class_code, 'III-CSE-A');
  assert.strictEqual(pkg.students[0].class_code, 'III-CSE-A');
  assert.strictEqual(pkg.questions[0].subject_code, 'DATA-STRUCTURES');
  assert.strictEqual(pkg.questions[0].class_code, 'III-CSE-A');
  assert.ok(pkg.registry.classes.some((c) => c.canonical_code === 'III-CSE-A'));
  assert.ok(pkg.registry.subjects.some((s) => s.canonical_code === 'DATA-STRUCTURES'
    && s.aliases.includes('DSA')));

  // Lab knows the same class/subject under alias names with local codes.
  const lab = freshDb();
  const labClassId = lab.prepare("INSERT INTO classes(name) VALUES('3 CSE A')").run().lastInsertRowid;
  lab.prepare("INSERT INTO subjects(name) VALUES('DSA')").run();
  lab.prepare(`INSERT INTO students(admission_number,surname,first_name,class_id,password_hash)
    VALUES('001','Student','One',?,'x')`).run(labClassId);
  lab.prepare(`INSERT INTO kiosk_devices
    (device_id,system_number,lab_row,lab_seat,approved,is_active,last_heartbeat)
    VALUES('lab-1','PC-001',1,1,1,1,datetime('now'))`).run();

  const result = hybrid.importExamPackage(lab, pkg);
  assert.strictEqual(result.class_code, 'III-CSE-A');
  assert.strictEqual(result.subject_code, 'DATA-STRUCTURES');
  assert.strictEqual(result.tally.class_code, 'III-CSE-A');
  assert.strictEqual(result.tally.matched, 1);
  assert.ok(result.registry.classes.adopted_code >= 1);
  assert.ok(result.registry.subjects.adopted_code >= 1);
  // No duplicate class/subject was created under the package names.
  assert.strictEqual(lab.prepare('SELECT COUNT(*) c FROM classes').get().c, 1);
  assert.strictEqual(lab.prepare('SELECT COUNT(*) c FROM subjects').get().c, 1);
  assert.strictEqual(lab.prepare('SELECT canonical_code FROM classes').get().canonical_code, 'III-CSE-A');
  assert.strictEqual(lab.prepare('SELECT canonical_code FROM subjects').get().canonical_code, 'DATA-STRUCTURES');

  const readiness = hybrid.readiness(lab, result.exam_id);
  for (const key of ['canonical_subject', 'canonical_class', 'canonical_registry']) {
    assert.strictEqual(readiness.checks.find((c) => c.key === key).ok, true, key);
  }
  assert.strictEqual(readiness.canonical.subject.canonical_code, 'DATA-STRUCTURES');
  assert.strictEqual(readiness.pre_exam_preview.class_code, 'III-CSE-A');
  assert.strictEqual(readiness.pre_exam_preview.seated, 1);
  assert.match(readiness.pre_exam_preview.summary, /DATA-STRUCTURES/);
  assert.match(readiness.pre_exam_preview.summary, /READY/);
  assert.strictEqual(readiness.ready, true);
  prep.close(); lab.close();
});

test('universal import preview maps _canonical and save honors class_code/subject_code', async () => {
  const db = freshDb();
  seedRegistry(db);

  const studentsCsv = Buffer.from(
    'Student Name,Roll No,Class\nAnanya Rao,001,3 CSE A\nBala Kumar,002,IV ECE-B\n');
  const preview = await universal.previewImport(db, null, {
    kind: 'students', fileName: 'students.csv', buffer: studentsCsv,
  });
  assert.strictEqual(preview.rows[0]._canonical.class.status, 'matched');
  assert.strictEqual(preview.rows[0]._canonical.class_code, 'III-CSE-A');
  assert.strictEqual(preview.rows[0].class_name, 'III CSE-A');
  assert.strictEqual(preview.rows[1]._canonical.class.status, 'unmatched');
  assert.strictEqual(preview.rows[1]._canonical.class.proposed_code, 'IV-ECE-B');
  assert.ok(preview.registry_options.classes.some((c) => c.canonical_code === 'III-CSE-A'));
  assert.ok(preview.registry_options.subjects.some((s) => s.canonical_code === 'DATA-STRUCTURES'));
  // Preview writes nothing.
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM students').get().c, 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM classes').get().c, 2);

  const saved = universal.saveImport(db, null, { kind: 'students', rows: preview.rows });
  assert.strictEqual(saved.created, 2);
  const createdClass = db.prepare("SELECT * FROM classes WHERE name='IV ECE-B'").get();
  assert.strictEqual(createdClass.canonical_code, 'IV-ECE-B');
  assert.ok(saved.canonical.classes.some((c) => c.canonical_code === 'III-CSE-A'));

  // Questions by subject alias + explicit codes; teacher mapping via
  // _canonical subject_code is honored on save.
  const questionsCsv = Buffer.from([
    'Subject,Class Code,Question,Option A,Option B,Option C,Option D,Answer',
    'DSA,III-CSE-A,Stack is?,FIFO,LIFO,Both,None,B',
    'Database Management Systems,,Normal form?,1NF,2NF,3NF,BCNF,C',
  ].join('\n'));
  const qPreview = await universal.previewImport(db, null, {
    kind: 'questions', fileName: 'questions.csv', buffer: questionsCsv,
  });
  assert.strictEqual(qPreview.rows[0]._canonical.subject.status, 'matched');
  assert.strictEqual(qPreview.rows[0].subject, 'Data Structures');
  assert.strictEqual(qPreview.rows[0]._canonical.class_code, 'III-CSE-A');
  assert.strictEqual(qPreview.rows[1]._canonical.subject_code, 'DBMS');
  const qSaved = universal.saveImport(db, null, {
    kind: 'questions',
    rows: qPreview.rows.map((row) => ({
      ...row,
      _canonical: { ...row._canonical, subject_code: row._canonical.subject_code },
    })),
  });
  assert.strictEqual(qSaved.created, 2);
  const subjectsUsed = db.prepare(`SELECT DISTINCT s.canonical_code FROM questions q
    JOIN subjects s ON s.id=q.subject_id ORDER BY s.canonical_code`).all()
    .map((r) => r.canonical_code);
  assert.deepStrictEqual(subjectsUsed, ['DATA-STRUCTURES', 'DBMS']);
  db.close();
});

// ---- Meta API (spawned server) ----
const META_DATA_DIR = path.join(os.tmpdir(), 'cbt-canonical-meta-test-' + Date.now());
const META_PORT = 3143;
const META_BASE = `http://127.0.0.1:${META_PORT}`;
let serverProc; let admin;

before(async () => {
  fs.rmSync(META_DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: META_DATA_DIR, PORT: String(META_PORT), CBT_ADMIN_PASSWORD: 'admin123', JWT_SECRET: process.env.JWT_SECRET || 'canonical-registry-test-secret-0123456789' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${META_BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const login = await axios.post(`${META_BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  admin = { Authorization: `Bearer ${login.data.token}` };
});
after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 500));
  try { fs.rmSync(META_DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('meta API returns code/aliases and create accepts code/aliases with conflicts', async () => {
  const classes = (await axios.get(`${META_BASE}/api/meta/classes`, { headers: admin })).data.classes;
  const seeded = classes.find((c) => c.name === 'III CSE-A');
  assert.strictEqual(seeded.canonical_code, 'III-CSE-A');
  assert.strictEqual(seeded.code, 'III-CSE-A');
  assert.ok(Array.isArray(seeded.aliases) && seeded.aliases.includes('3 CSE-A'));

  const subjects = (await axios.get(`${META_BASE}/api/meta/subjects`, { headers: admin })).data.subjects;
  const dsa = subjects.find((s) => s.name === 'Data Structures');
  assert.strictEqual(dsa.canonical_code, 'DATA-STRUCTURES');
  assert.ok(dsa.aliases.includes('DSA'));

  const created = await axios.post(`${META_BASE}/api/meta/subjects`,
    { name: 'Compiler Design', canonical_code: 'CD-101', aliases: ['Compilers'] },
    { headers: admin, validateStatus: () => true });
  assert.strictEqual(created.status, 201, JSON.stringify(created.data));
  assert.strictEqual(created.data.canonical_code, 'CD-101');
  assert.ok(created.data.aliases.includes('Compilers'));

  const derived = await axios.post(`${META_BASE}/api/meta/classes`,
    { name: 'IV ECE-B' }, { headers: admin, validateStatus: () => true });
  assert.strictEqual(derived.status, 201);
  assert.strictEqual(derived.data.canonical_code, 'IV-ECE-B');

  for (const [url, body] of [
    ['/api/meta/subjects', { name: 'DBMS' }],
    ['/api/meta/subjects', { name: 'New Subject', code: 'CD-101' }],
    ['/api/meta/subjects', { name: 'Another Subject', aliases: 'DSA' }],
    ['/api/meta/classes', { name: '3 CSE A' }],
  ]) {
    const res = await axios.post(`${META_BASE}${url}`, body,
      { headers: admin, validateStatus: () => true });
    assert.strictEqual(res.status, 409, `${url} ${JSON.stringify(body)} -> ${JSON.stringify(res.data)}`);
    assert.ok(res.data.conflict && res.data.conflict.existing);
  }
});
