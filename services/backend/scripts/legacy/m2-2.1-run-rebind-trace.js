'use strict';
require('dotenv').config();
const Database = require('better-sqlite3');

const copyPath = 'E:/CBT_BACKUPS/.m2-2.1-single-6EAtYo/cbt-m2-2.1-single.db';
const tmpDir = 'E:/CBT_BACKUPS/.m2-2.1-single-6EAtYo';
const tdb = new Database(copyPath, { readonly: false, fileMustExist: true });
tdb.pragma('journal_mode = WAL');
tdb.pragma('foreign_keys = ON');

const db = require('../../src/db/db');
db.__dbHandle = tdb;
db.DB_PATH = copyPath;
db.DATA_DIR = tmpDir;

console.log('1) tdb prepared, tables present on tdb?',
  tdb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'student_import_previews'").get());

require('../../src/db/previewSchema').ensurePreviewTables(tdb);
console.log('2) after ensurePreviewTables, tables present on tdb?',
  tdb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'student_import_previews'").get());

console.log('3) db.__dbHandle === tdb?', db.__dbHandle === tdb);
console.log('4) db.prepare === tdb.prepare?', db.prepare === tdb.prepare);
console.log('5) admin 1 via db.prepare?',
  db.prepare('SELECT id, active FROM admin WHERE id = 1').get());

const auth = require('../../src/middleware/auth');
console.log('6) auth module keys:', Object.keys(auth));
console.log('7) auth module exports .db?', auth.db);
console.log('8) auth db === db?', auth.db === db);
console.log('9) auth db === tdb?', auth.db === tdb);
if (auth.db) {
  console.log('10) auth db.prepare === tdb.prepare?', auth.db.prepare === tdb.prepare);
  console.log('11) admin 1 via auth db?', auth.db.prepare('SELECT id, active FROM admin WHERE id = 1').get());
} else {
  console.log('10) auth.db is undefined; cannot check auth db.prepare');
}

const router = require('../../src/routes/admin/studentImportPreview');
console.log('11) router module keys:', Object.keys(router));
console.log('12) router.db?', router.db);
console.log('13) router.db === tdb?', router.db === tdb);
console.log('14) router.db === db?', router.db === db);

const express = require('express');
const app = express();
app.use(express.json());
app.use('/api/admin/students/import', router);
console.log('15) mounted');

const token = require('../../src/middleware/auth').signToken({ id: 1, role: 'admin', active: 1 });
console.log('16) made token for admin 1, active=1');

const supertest = require('supertest');
const req = supertest(app)
  .post('/api/admin/students/import/preview')
  .set('Authorization', 'Bearer ' + token)
  .send({ filename: 'onlyfile.csv' });

req.end((err, res) => {
  console.log('17) create onlyfile.csv:', res ? res.status : err, JSON.stringify(res && res.body));
});

console.log('18) req created');
