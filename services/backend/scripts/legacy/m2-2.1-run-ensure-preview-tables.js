'use strict';
require('dotenv').config();
const Database = require('better-sqlite3');
const db = require('../../src/db/db');
const path = require('path');

const copyPath = 'E:/CBT_BACKUPS/.m2-2.1-single-6EAtYo/cbt-m2-2.1-single.db';
const tmpDir = 'E:/CBT_BACKUPS/.m2-2.1-single-6EAtYo';
const tdb = new Database(copyPath, { readonly: false, fileMustExist: true });
tdb.pragma('journal_mode = WAL');

db.__dbHandle = tdb;
db.DB_PATH = copyPath;
db.DATA_DIR = tmpDir;

console.log('copy db path:', copyPath);
console.log('tdb.prepare("SELECT name FROM sqlite_master WHERE type = \'table\' AND name IN (\'student_import_previews\', \'student_import_preview_rows\')").all():');
console.log(tdb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('student_import_previews', 'student_import_preview_rows')").all());

console.log('db.ensurePreviewTables():');
console.log(db.ensurePreviewTables());

console.log('after ensurePreviewTables(), tables present:');
console.log(tdb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('student_import_previews', 'student_import_preview_rows')").all());

console.log('admin 1 active?:', tdb.prepare('SELECT id, active FROM admin WHERE id = 1').get());
console.log('success');
