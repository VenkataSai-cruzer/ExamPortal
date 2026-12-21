'use strict';
const { describe, it, after, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const os = require('os');
const express = require('express');
const http = require('http');
const request = require('supertest');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'm2-2-1-test-secret-long-enough-32-chars!!';

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-m2-2-1-inj-'));
const TEMP_DB = path.join(TEMP_DIR, 'cbt-m2-2-1-inj.db');

const testDb = new Database(TEMP_DB, { readonly: false, fileMustExist: false });
testDb.pragma('journal_mode = WAL');
testDb.pragma('foreign_keys = ON');
testDb.pragma('busy_timeout = 5000');

testDb.exec(fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'schema.sql'), 'utf8'));
require('../src/db/previewSchema').ensurePreviewTables(testDb);

const insertFaculty = testDb.prepare(
  `INSERT INTO admin (username, password_hash, role, active, full_name, school_name) VALUES (?, ?, 'admin', 1, ?, ?)`
);
insertFaculty.run('faculty-a', '$2a$10$abcdefghijklmnopqrstuv', 'Faculty A', 'My School');
insertFaculty.run('faculty-b', '$2a$10$abcdefghijklmnopqrstuv', 'Faculty B', 'My School');

const adminAId = testDb.prepare('SELECT id FROM admin WHERE username = ?').get('faculty-a').id;
const adminBId = testDb.prepare('SELECT id FROM admin WHERE username = ?').get('faculty-b').id;

// Both the preview router and the auth middleware receive the same explicit handle.
const auth = require('../src/middleware/auth');
auth.setDb(testDb);

const router = require('../src/routes/admin/studentImportPreview');
router.setDb(testDb);

const app = express();
app.use(express.json());
app.use('/api/admin/students/import', router);

const { signToken } = auth;
const tok = (role, id, active = 1) => signToken({ id, role, active });

const clearPreviews = () => testDb.prepare('DELETE FROM student_import_previews').run();

let server;
before(() => {
  server = http.createServer(app);
  return new Promise((resolve) => server.listen(0, resolve));
});

beforeEach(() => clearPreviews());

after(() => {
  testDb.close();
  try { fs.unlinkSync(TEMP_DB); } catch (_) {}
  try { fs.unlinkSync(TEMP_DB + '-wal'); } catch (_) {}
  try { fs.unlinkSync(TEMP_DB + '-shm'); } catch (_) {}
  try { fs.rmdirSync(TEMP_DIR); } catch (_) {}
  if (server) server.close();
});

const base = () => `http://127.0.0.1:${server.address().port}`;

describe('M2.2.1 — Preview route with explicit database injection', () => {
  it('1. faculty authentication succeeds', async () => {
    const res = await request(base())
      .post('/api/admin/students/import/preview')
      .set('Authorization', `Bearer ${tok('admin', adminAId)}`)
      .send({ filename: 'auth.csv', source_format: 'csv' });
    assert.strictEqual(res.status, 201);
    assert.ok(res.body.preview_id, 'response must include preview_id');
    assert.strictEqual(res.body.filename, 'auth.csv');
    assert.strictEqual(res.body.status, 'pending');
  });

  it('2. unauthenticated access is rejected', async () => {
    const res = await request(base())
      .post('/api/admin/students/import/preview')
      .send({ filename: 'f.csv', source_format: 'csv' });
    assert.strictEqual(res.status, 401);
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS c FROM student_import_previews').get().c, 0);
  });

  it('3. unauthorized roles are rejected', async () => {
    const res = await request(base())
      .post('/api/admin/students/import/preview')
      .set('Authorization', `Bearer ${tok('student', 1)}`)
      .send({ filename: 'f.csv', source_format: 'csv' });
    assert.strictEqual(res.status, 403);
    assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS c FROM student_import_previews').get().c, 0);
  });

  it('4. faculty can create a preview and it is persisted', async () => {
    const res = await request(base())
      .post('/api/admin/students/import/preview')
      .set('Authorization', `Bearer ${tok('admin', adminAId)}`)
      .send({ filename: 'create.csv', source_format: 'csv' });
    assert.strictEqual(res.status, 201);
    assert.ok(res.body.preview_id, 'response must include preview_id');
    assert.strictEqual(res.body.filename, 'create.csv');
    assert.strictEqual(res.body.status, 'pending');
    assert.strictEqual(res.body.source_format, 'csv');

    const row = testDb.prepare('SELECT * FROM student_import_previews WHERE id = ?').get(res.body.preview_id);
    assert.ok(row, 'preview row must exist in the database');
    assert.strictEqual(row.creator_id, adminAId);
    assert.strictEqual(row.status, 'pending');
    assert.strictEqual(row.filename, 'create.csv');
  });

  it('5. faculty can retrieve their own preview', async () => {
    const created = await request(base())
      .post('/api/admin/students/import/preview')
      .set('Authorization', `Bearer ${tok('admin', adminAId)}`)
      .send({ filename: 'owned.csv', source_format: 'csv' });
    assert.strictEqual(created.status, 201);
    const id = created.body.preview_id;

    const read = await request(base())
      .get(`/api/admin/students/import/preview/${id}`)
      .set('Authorization', `Bearer ${tok('admin', adminAId)}`);
    assert.strictEqual(read.status, 200);
    assert.strictEqual(read.body.preview.preview_id, id);
    assert.strictEqual(read.body.preview.creator_id, adminAId);
    assert.strictEqual(read.body.preview.filename, 'owned.csv');
  });

  it('6. another faculty member cannot retrieve it', async () => {
    const created = await request(base())
      .post('/api/admin/students/import/preview')
      .set('Authorization', `Bearer ${tok('admin', adminAId)}`)
      .send({ filename: 'other.csv', source_format: 'csv' });
    assert.strictEqual(created.status, 201);
    const id = created.body.preview_id;

    const read = await request(base())
      .get(`/api/admin/students/import/preview/${id}`)
      .set('Authorization', `Bearer ${tok('admin', adminBId)}`);
    assert.strictEqual(read.status, 403);
  });

  it('7. faculty can update their own preview', async () => {
    const created = await request(base())
      .post('/api/admin/students/import/preview')
      .set('Authorization', `Bearer ${tok('admin', adminAId)}`)
      .send({ filename: 'before.csv', source_format: 'csv' });
    assert.strictEqual(created.status, 201);
    const id = created.body.preview_id;

    const updated = await request(base())
      .put(`/api/admin/students/import/preview/${id}`)
      .set('Authorization', `Bearer ${tok('admin', adminAId)}`)
      .send({ filename: 'after.csv', source_format: 'csv' });
    assert.strictEqual(updated.status, 200);
    assert.strictEqual(updated.body.preview.filename, 'after.csv');
    assert.strictEqual(updated.body.preview.preview_id, id);
    assert.strictEqual(
      testDb.prepare('SELECT filename FROM student_import_previews WHERE id = ?').get(id).filename,
      'after.csv'
    );
  });

  it('8. faculty can validate their own preview', async () => {
    const created = await request(base())
      .post('/api/admin/students/import/preview')
      .set('Authorization', `Bearer ${tok('admin', adminAId)}`)
      .send({ filename: 'validate.csv', source_format: 'csv' });
    assert.strictEqual(created.status, 201);
    const id = created.body.preview_id;

    const validated = await request(base())
      .post(`/api/admin/students/import/preview/${id}/validate`)
      .set('Authorization', `Bearer ${tok('admin', adminAId)}`);
    assert.strictEqual(validated.status, 200);
    assert.strictEqual(validated.body.preview.status, 'validated');
    assert.strictEqual(
      testDb.prepare('SELECT status FROM student_import_previews WHERE id = ?').get(id).status,
      'validated'
    );
  });

  it('9. pending previews survive application restart', async () => {
    const created = await request(base())
      .post('/api/admin/students/import/preview')
      .set('Authorization', `Bearer ${tok('admin', adminAId)}`)
      .send({ filename: 'persist.csv', source_format: 'csv' });
    assert.strictEqual(created.status, 201);
    const id = created.body.preview_id;

    // Simulate a restart: drop the cached module and rebuild the app from scratch
    // against the same database file.
    delete require.cache[require.resolve('../src/routes/admin/studentImportPreview')];
    const freshRouter = require('../src/routes/admin/studentImportPreview');
    freshRouter.setDb(testDb);

    const freshApp = express();
    freshApp.use(express.json());
    freshApp.use('/api/admin/students/import', freshRouter);
    const freshServer = http.createServer(freshApp);
    await new Promise((resolve) => freshServer.listen(0, resolve));
    try {
      const read = await request(`http://127.0.0.1:${freshServer.address().port}`)
        .get(`/api/admin/students/import/preview/${id}`)
        .set('Authorization', `Bearer ${tok('admin', adminAId)}`);
      assert.strictEqual(read.status, 200);
      assert.strictEqual(read.body.preview.preview_id, id);
      assert.strictEqual(read.body.preview.status, 'pending');
    } finally {
      freshServer.close();
      delete require.cache[require.resolve('../src/routes/admin/studentImportPreview')];
    }
  });

  it('10. database initialization failures are handled safely', async () => {
    delete require.cache[require.resolve('../src/routes/admin/studentImportPreview')];
    const unattachedRouter = require('../src/routes/admin/studentImportPreview');

    const unsafeApp = express();
    unsafeApp.use(express.json());
    unsafeApp.use('/api/admin/students/import', unattachedRouter);
    const unsafeServer = http.createServer(unsafeApp);
    await new Promise((resolve) => unsafeServer.listen(0, resolve));
    try {
      const res = await request(`http://127.0.0.1:${unsafeServer.address().port}`)
        .post('/api/admin/students/import/preview')
        .set('Authorization', `Bearer ${tok('admin', adminAId)}`)
        .send({ filename: 'f.csv', source_format: 'csv' });
      assert.strictEqual(res.status, 501);
      assert.ok(res.body.error, 'response must include an error message');
      assert.strictEqual(testDb.prepare('SELECT COUNT(*) AS c FROM student_import_previews').get().c, 0);
    } finally {
      unsafeServer.close();
      delete require.cache[require.resolve('../src/routes/admin/studentImportPreview')];
    }
  });

  it('11. existing authentication behaviour still holds', () => {
    const ctx = {
      req: { headers: { authorization: `Bearer ${tok('admin', adminAId)}` }, ip: '127.0.0.1', admin: null },
      res: {
        statusCode: undefined,
        body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
      },
    };
    auth.requireAdmin(ctx.req, ctx.res, () => {});
    assert.strictEqual(ctx.res.statusCode, undefined);
    assert.strictEqual(ctx.req.admin.id, adminAId);
  });
});
