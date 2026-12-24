'use strict';
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const os = require('os');
const express = require('express');
const request = require('supertest');

if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'm2-2-1-test-secret-long-enough-32-chars!!';

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-m2-2-1-inj-'));
const TEMP_DB = path.join(TEMP_DIR, 'cbt-m2-2-1-inj.db');

const testDb = new Database(TEMP_DB, { readonly: false, fileMustExist: false });
testDb.pragma('journal_mode = WAL');
testDb.pragma('foreign_keys = ON');
testDb.pragma('busy_timeout = 5000');

testDb.exec(fs.readFileSync('src/db/schema.sql', 'utf8'));
require('../../src/db/previewSchema').ensurePreviewTables(testDb);

testDb.prepare(
  `INSERT INTO admin (username, password_hash, role, active, full_name, school_name) VALUES (?, ?, 'admin', 1, ?, ?)`
).run(
  'faculty-a',
  '$2a$10$XH3mi2QhTqGvRqJc6jRzXuF0lE9uWnK1dXaYzPqJbOcMtGfR5uK',
  'Faculty A',
  'My School'
);

const adminAId = testDb.prepare('SELECT id FROM admin WHERE username = ?').get('faculty-a').id;
console.log('adminAId:', adminAId);

const router = require('../../src/routes/admin/studentImportPreview');
router.setDb(testDb);

const app = express();
app.use(express.json());
app.use('/api/admin/students/import', router);

const { signToken } = require('../../src/middleware/auth');
const tok = (role, id, active = 1) => signToken({ id, role, active });

const token = tok('admin', adminAId);
console.log('token:', token);

const req = request(app)
  .post('/api/admin/students/import/preview')
  .set('Authorization', `Bearer ${token}`)
  .send({ filename: 'auth.csv', source_format: 'csv' });

req.end((err, res) => {
  if (err) {
    console.error('request error:', err && err.message ? err.message : String(err));
    if (err && err.response) console.error('response status:', err.response.status, 'body:', JSON.stringify(err.response.body));
  } else {
    console.log('status:', res.status);
    console.log('body:', JSON.stringify(res.body));
  }
  testDb.close();
  try { fs.unlinkSync(TEMP_DB); } catch (_) {}
  try { fs.unlinkSync(TEMP_DB + '-wal'); } catch (_) {}
  try { fs.unlinkSync(TEMP_DB + '-shm'); } catch (_) {}
  try { fs.rmdirSync(TEMP_DIR); } catch (_) {}
});
