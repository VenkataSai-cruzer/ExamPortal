'use strict';
require('dotenv').config();
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const tmpDir = 'E:/CBT_BACKUPS/.m2-2.1-single-6EAtYo';
const dbPath = path.join(tmpDir, 'cbt-m2-2.1-single.db');
const tdb = new Database(dbPath, { readonly: false, fileMustExist: true });
tdb.pragma('journal_mode = WAL');

const db = require('../../src/db/db');
db.__dbHandle = tdb;
db.DB_PATH = dbPath;
db.DATA_DIR = tmpDir;

console.log('copy db path:', dbPath);
console.log('tdb.pragma("user_version"):', tdb.pragma('user_version'));

const previewRow = tdb.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name = 'student_import_previews'").get();
console.log('student_import_previews table present on tdb?', !!previewRow);
if (previewRow) console.log('create sql:', previewRow.sql);

if (!previewRow) {
  console.log('running ensurePreviewTables on tdb now...');
  require('../../src/db/previewSchema').ensurePreviewTables(tdb);
}

const previewRowAfter = tdb.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name = 'student_import_previews'").get();
console.log('student_import_previews table present after ensure?', !!previewRowAfter);
if (previewRowAfter) console.log('create sql:', previewRowAfter.sql);

console.log('router source excerpt (first 700 chars):');
const routerSrc = fs.readFileSync(path.resolve(__dirname, 'src/routes/admin/studentImportPreview.js'), 'utf8');
console.log(routerSrc.slice(0, 700));

console.log('JWT_SECRET len:', (process.env.JWT_SECRET || '').length);

console.log('router module keys BEFORE mounting:');
const expRequire = require('../../src/routes/admin/studentImportPreview');
console.log('keys:', Object.keys(expRequire));
console.log('router.db BEFORE mounting?', expRequire.db);

console.log('verify tdb prepare === db.prepare after rebind?',
  db.prepare === tdb.prepare);

const token = require('../../src/middleware/auth').signToken({ id: 1, role: 'admin', active: 1 });
console.log('made token for admin 1, active=1');

const express = require('express');
const app = express();
app.use(express.json());
app.use('/api/admin/students/import', expRequire);
console.log('mounted');

const supertest = require('supertest');
const req = supertest(app)
  .post('/api/admin/students/import/preview')
  .set('Authorization', 'Bearer ' + token)
  .send({ filename: 'onlyfile.csv' });

req.on('response', res => {
  console.log('response event status:', res.status);
  let body = '';
  res.on('data', chunk => { body += chunk.toString(); });
  res.on('end', () => {
    console.log('response body string:', body);
  });
});

req.end((err, res) => {
  console.log('end event:', res ? res.status : err, JSON.stringify(res && res.body));
});
