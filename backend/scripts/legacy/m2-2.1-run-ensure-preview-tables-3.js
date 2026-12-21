'use strict';
require('dotenv').config();
const Database = require('better-sqlite3');
const db = require('../../src/db/db');
const previewSchema = require('../../src/db/previewSchema');
const path = require('path');

const copyPath = 'E:/CBT_BACKUPS/.m2-2.1-single-6EAtYo/cbt-m2-2.1-single.db';
const tmpDir = 'E:/CBT_BACKUPS/.m2-2.1-single-6EAtYo';
const tdb = new Database(copyPath, { readonly: false, fileMustExist: true });
tdb.pragma('journal_mode = WAL');

db.__dbHandle = tdb;
db.DB_PATH = copyPath;
db.DATA_DIR = tmpDir;

console.log('copy db path:', copyPath);
console.log('before ensurePreviewTables, tables present:');
console.log(tdb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all());

console.log('calling ensurePreviewTables on tdb...');
previewSchema.ensurePreviewTables(tdb);
console.log('after ensurePreviewTables, tables present:');
console.log(tdb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all());

console.log('admin 1 active?:', tdb.prepare('SELECT id, active FROM admin WHERE id = 1').get());

console.log('---');
console.log('Now testing the preview router with the same rebind...');

const router = require('../../src/routes/admin/studentImportPreview');
const express = require('express');
const app = express();
app.use(express.json());
app.use('/api/admin/students/import', router);
console.log('mounted router, router.db?', router.db);
console.log('router.db === tdb?', router.db === tdb);
console.log('router.db === db?', router.db === db);

const token = require('../../src/middleware/auth').signToken({ id: 1, role: 'admin', active: 1 });
console.log('made token for admin 1, active=1');

const supertest = require('supertest');
const req = supertest(app)
  .post('/api/admin/students/import/preview')
  .set('Authorization', 'Bearer ' + token)
  .send({ filename: 'onlyfile.csv' });

req.end((err, res) => {
  console.log('create onlyfile.csv:', res ? res.status : err, JSON.stringify(res && res.body));
  const getReq = supertest(app)
    .get('/api/admin/students/import/preview/0')
    .set('Authorization', 'Bearer ' + token);
  getReq.end((err, res) => {
    console.log('GET /p/0:', res ? res.status : err, JSON.stringify(res && res.body));
    console.log('done');
  });
});
