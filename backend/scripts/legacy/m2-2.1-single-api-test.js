'use strict';
require('dotenv').config();
const Database = require('better-sqlite3');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const tmpDir = fs.mkdtempSync('E:/CBT_BACKUPS/.m2-2.1-single-');
const dbPath = path.join(tmpDir, 'cbt-m2-2.1-single.db');
const live = new Database('C:/cbt-data/cbt.db', { readonly: true, fileMustExist: true });
(async () => {
  await live.backup(dbPath);
  live.close();
  console.log('M2.2.1 single-file API test copy:', dbPath, 'sha256:', crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex'));

  const testDb = new Database(dbPath, { readonly: false, fileMustExist: true });
  testDb.pragma('journal_mode = WAL');
  testDb.pragma('foreign_keys = ON');
  testDb.pragma('busy_timeout = 5000');
  const schemaText = fs.readFileSync('src/db/schema.sql', 'utf8');
  schemaText.split(';').forEach((s) => { const x = s.trim(); if (x) try { testDb.exec(x); } catch (e) {} });
  require('../../src/db/previewSchema').ensurePreviewTables(testDb);

  const liveDb = require('../../src/db/db');
  liveDb.__dbHandle = testDb;
  liveDb.DB_PATH = dbPath;
  liveDb.DATA_DIR = path.dirname(dbPath);
  console.log('DIAG liveDb._isDbAdapter?', liveDb._isDbAdapter);
  console.log('DIAG liveDb.prepare === testDb.prepare?', liveDb.prepare === testDb.prepare);
  console.log('DIAG liveDb.prepare("SELECT 1 AS n").get():', JSON.stringify(liveDb.prepare('SELECT 1 AS n').get()));
  console.log('liveDb.__dbHandle === testDb?', liveDb.__dbHandle === testDb);
  console.log('liveDb.prepare === testDb.prepare?', liveDb.prepare === testDb.prepare);
  console.log('liveDb (src/db/db singleton) admin 1:', JSON.stringify(liveDb.prepare('SELECT id, active FROM admin WHERE id = 1').get()));
  console.log('admin 1 via testDb directly:', JSON.stringify(testDb.prepare('SELECT id, active FROM admin WHERE id = 1').get()));

  const express = require('express');
  const cors = require('cors');
  const app = express();
  const isAllowedOrigin = (origin) => {
    if (!origin) return true;
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
    if (/^https?:\/\/(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)\d+\.\d+(?::\d+)?$/i.test(origin)) return true;
    return false;
  };
  app.use(cors({ origin: (origin, cb) => cb(null, isAllowedOrigin(origin)), credentials: true }));
  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use('/api/auth', require('../../src/routes/auth'));
  app.use('/api/students', require('../../src/routes/students'));
  app.use('/api/admin', require('../../src/routes/admin'));

  const authModule = require('../../src/middleware/auth');
  console.log('DIAG authModule.getDb() === liveDb?', authModule.getDb() === liveDb);
  console.log('DIAG authModule.getDb() === testDb?', authModule.getDb() === testDb);
  console.log('DIAG authModule.getDb() is currentDbHandle?', typeof authModule.getDb === 'function');
  console.log('DIAG authModule.getDb().prepare === testDb.prepare?', authModule.getDb().prepare === testDb.prepare);
  console.log('admin 1 via auth module getDb():', JSON.stringify(authModule.getDb().prepare('SELECT id, active FROM admin WHERE id = 1').get()));
  console.log('admin 99999 via auth module getDb() (should be undefined):', authModule.getDb().prepare('SELECT id, active FROM admin WHERE id = 99999').get());

  const request = require('supertest');
  const { signToken, JWT_SECRET } = require('../../src/middleware/auth');
  const jwt = require('jsonwebtoken');
  const base = '/api/admin/students/import';

  const am = require('../../src/middleware/auth');
  console.log('DIAG am.getDb is function?', typeof am.getDb);
  console.log('DIAG am.setDb return:', am.setDb(testDb));
  console.log('DIAG after am.setDb(testDb) am.getDb() === testDb?', am.getDb() === testDb);
  console.log('DIAG now faculty 1 active check via am.getDb():', am.getDb().prepare('SELECT id, active FROM admin WHERE id = 1').get());
  console.log('DIAG now admin 99999 via am.getDb():', am.getDb().prepare('SELECT id, active FROM admin WHERE id = 99999').get());
  console.log('DIAG am.prepare === testDb.prepare?', am.getDb().prepare === testDb.prepare);

  const previewRouter = require('../../src/routes/admin/studentImportPreview');
  console.log('DIAG before setDb previewRouter.db === testDb?', previewRouter.db === testDb);
  console.log('DIAG before setDb previewRouter.db is undefined?', previewRouter.db === undefined);
  const setDbApplied = previewRouter.setDb(testDb);
  console.log('DIAG setDbApplied === testDb?', setDbApplied === testDb);
  console.log('DIAG setDbApplied is:', setDbApplied && setDbApplied.prepare('SELECT 1 AS n').get());
  console.log('DIAG after setDb previewRouter.db === testDb?', previewRouter.db === testDb);
  console.log('DIAG after setDb previewRouter.db is', previewRouter.db);
  app.use('/api/admin/students/import', previewRouter);

        const freshRouteFromResolvedPath = (() => { try { const m = (require('module').createRequire)(path.resolve(__dirname, 'src/routes/admin/studentImportPreview.js')); const r2 = m(path.resolve(__dirname, 'src/routes/admin/studentImportPreview.js')); return r2.db; } catch (e) { return null; } })();
    console.log('DIAG after app.use freshRouteFromResolvedPath === testDb?', freshRouteFromResolvedPath === testDb);
    console.log('DIAG after app.use freshRouteFromResolvedPath is undefined?', freshRouteFromResolvedPath === undefined);
    console.log('DIAG after app.use freshRouteFromResolvedPath select 1:', freshRouteFromResolvedPath && typeof freshRouteFromResolvedPath.prepare === 'function' ? freshRouteFromResolvedPath.prepare('SELECT 1 AS n').get() : freshRouteFromResolvedPath);
    console.log('DIAG after app.use admin 1 via freshRouteFromResolvedPath:', freshRouteFromResolvedPath && typeof freshRouteFromResolvedPath.prepare === 'function' ? freshRouteFromResolvedPath.prepare('SELECT id, active FROM admin WHERE id = 1').get() : freshRouteFromResolvedPath);

    const routeModule = (() => { for (const k in require.cache) { if (require.cache[k].filename.endsWith('studentImportPreview.js')) return require.cache[k]; } return null; })();
    console.log('DIAG routeModule found after app.use?', !!routeModule);
    console.log('DIAG routeModule.isPreloaded?', !!routeModule && !!routeModule.loaded);
    console.log('DIAG routeModule.children count after app.use?', routeModule && routeModule.children.length);
    console.log('DIAG after app.use previewRouter keys includes setDb?', Object.keys(previewRouter).includes('setDb'));
    console.log('DIAG after app.use Object.keys(previewRouter) count?', Object.keys(previewRouter).length);

    const routeFileIdentity = require('../../src/routes/admin/studentImportPreview');
    console.log('DIAG after app.use previewRouter is same object as fresh require?', previewRouter === routeFileIdentity);
    console.log('DIAG after app.use routeFileIdentity.db === testDb?', routeFileIdentity.db === testDb);
    console.log('DIAG after app.use routeFileIdentity.db:', routeFileIdentity.db && typeof routeFileIdentity.db.prepare === 'function' ? routeFileIdentity.db.prepare('SELECT 1 AS n').get() : routeFileIdentity.db);
    console.log('DIAG after app.use previewRouter.db === testDb?', previewRouter.db === testDb);
    console.log('DIAG after app.use previewRouter.db:', previewRouter.db && typeof previewRouter.db.prepare === 'function' ? previewRouter.db.prepare('SELECT 1 AS n').get() : previewRouter.db);
    console.log('DIAG after app.use admin 1 via previewRouter.db:', previewRouter.db && typeof previewRouter.db.prepare === 'function' ? previewRouter.db.prepare('SELECT id, active FROM admin WHERE id = 1').get() : previewRouter.db);
    console.log('DIAG after app.use previewRouter.db.getDb?:', (typeof previewRouter.db === 'object' || typeof previewRouter.db === 'function') ? 'object' : 'undefined-or-null');
    console.log('DIAG after app.use previewRouter.hasOwnProperty setDb?', previewRouter.hasOwnProperty && previewRouter.hasOwnProperty('setDb'));
    console.log('DIAG after app.use require preview route again, newInstance db after setDb testDb?:', (() => { const r2 = require('../../src/routes/admin/studentImportPreview'); try { r2.setDb(testDb); return r2.db === testDb; } catch (e) { return 'err:' + e.message; } })());
  console.log('DIAG after app.use previewRouter.getDb? (truthy test)', previewRouter.getDb && typeof previewRouter.getDb);
  console.log('DIAG after app.use previewRouter.hasOwnProperty getDb?', previewRouter.hasOwnProperty && previewRouter.hasOwnProperty('getDb'));
  console.log('DIAG after app.use Object.getOwnPropertyDescriptor(previewRouter, getDb)?', Object.getOwnPropertyDescriptor(previewRouter, 'getDb'));
  console.log('DIAG after app.use readable route file path?', path.resolve(__dirname, 'src/routes/admin/studentImportPreview'));



  const tok = (role, id = 1) => signToken({ id, role, active: 1 });
  const studTok = tok('student', 1);
  const inactiveTok = jwt.sign({ id: 99999, role: 'admin', active: 1 }, JWT_SECRET, { expiresIn: '12h' });
  const expiredFacultyTok = jwt.sign({ id: 1, role: 'admin', active: 1 }, JWT_SECRET, { expiresIn: '-1s' });
  global.__testDb = testDb;

  async function exp(label, fn, expStatus, expBody, logIfFail) {
    try {
      const res = await fn();
      if (expBody !== undefined && typeof expBody === 'object') {
        const actual = res.body || {};
        const ok = Object.keys(expBody).every(k => actual[k] === expBody[k]);
        return { label, status: ok ? 'PASS' : 'FAIL', expected: expBody, actual, body: actual };
      }
      return { label, status: res.status === expStatus ? 'PASS' : 'FAIL', expected: expStatus, actual: res.status, body: res.body };
    } catch (e) {
      return { label, status: 'FAIL', error: e && e.message ? e.message : String(e), response: e && e.response ? e.response.body : null, stack: e && e.stack ? String(e.stack).split('\n').slice(0, 2).join(' | ') : null };
    }
  }

  async function run() {
    const results = [];
    const create = (payload, role = 'admin', id = 1) =>
      request(app).post(base + '/preview').set('Authorization', 'Bearer ' + tok(role, id)).send(payload).catch(e => e.response);
    const read = (id, role = 'admin', uid = 1) =>
      request(app).get(base + '/preview/' + id).set('Authorization', 'Bearer ' + tok(role, uid)).catch(e => e.response);
    const validate = (id, role = 'admin', uid = 1) =>
      request(app).post(base + '/preview/' + id + '/validate').set('Authorization', 'Bearer ' + tok(role, uid)).catch(e => e.response);
    const put = (id, payload, role = 'admin', uid = 1) =>
      request(app).put(base + '/preview/' + id).set('Authorization', 'Bearer ' + tok(role, uid)).send(payload).catch(e => e.response);

    results.push(await exp('unauthenticated POST create', () => request(app).post(base + '/preview').send({ filename: 'f.csv', source_format: 'csv' }), 401));
    results.push(await exp('non-faculty POST create', () => create({ filename: 'f.csv', source_format: 'csv' }, 'student', 1), 403));
    results.push(await exp('deactivated faculty POST create (non-existent admin id)', () => create({ filename: 'f.csv', source_format: 'csv' }, 'admin', 99999), 403));
    results.push(await exp('expired faculty POST create', () => create({ filename: 'f.csv', source_format: 'csv' }, 'admin', 1, expiredFacultyTok), 401));
    results.push(await exp('POST create missing filename', () => create({ source_format: 'csv' }), 400));
    results.push(await exp('POST create missing filename with setdb false', () => create({ filename: 'f.csv', source_format: 'csv', setdb: false }), 400, true));
    results.push(await exp('POST create invalid source_format', () => create({ filename: 'f.csv', source_format: 'bad' }), 400));
    results.push(await exp('POST create invalid expires_in_hours 0', () => create({ filename: 'f.csv', source_format: 'csv', expires_in_hours: 0 }), 400));
    results.push(await exp('POST create valid payload (filename only)', () => create({ filename: 'onlyfile.csv' }), 201));
    results.push(await exp('POST create valid payload with source_format pdf', () => create({ filename: 'doc.pdf', source_format: 'pdf' }), 201));
    results.push(await exp('POST create valid payload with unknown source_format', () => create({ filename: 'unknown.txt', source_format: 'unknown' }), 201));
    results.push(await exp('POST create valid payload with expires_in_hours 2', () => create({ filename: 'short.csv', source_format: 'csv', expires_in_hours: 2 }), 201));
    results.push(await exp('POST create valid payload with expires_in_hours 168', () => create({ filename: 'long.csv', source_format: 'csv', expires_in_hours: 168 }), 201));
    results.push(await exp('POST create invalid source_format case-sensitive boundary', () => create({ filename: 'f.csv', source_format: 'PDF' }), 400));
    results.push(await exp('POST create invalid expires_in_hours -1', () => create({ filename: 'f.csv', source_format: 'csv', expires_in_hours: -1 }), 400));
    results.push(await exp('POST create invalid expires_in_hours 200', () => create({ filename: 'f.csv', source_format: 'csv', expires_in_hours: 200 }), 400));
    results.push(await exp('POST create invalid filename whitespace only', () => create({ filename: '   ', source_format: 'csv' }), 400));
    results.push(await exp('POST create invalid filename null', () => create({ filename: null, source_format: 'csv' }), 400));
    results.push(await exp('POST create invalid filename number', () => create({ filename: 123, source_format: 'csv' }), 400));
    results.push(await exp('POST create valid filename trimmed', () => create({ filename: '  x.csv  ', source_format: 'csv' }), 201));
    results.push(await exp('POST create duplicate active preview', () => create({ filename: 'dup.csv', source_format: 'csv' }), 409));
    results.push(await exp('POST create duplicate active preview again', () => create({ filename: 'dup2.csv', source_format: 'csv' }), 409));

    const owned = await create({ filename: 'owned.csv', source_format: 'csv' });
    const ownedId = owned.body && owned.body.preview_id ? owned.body.preview_id : null;
    results.push(await exp('GET owned preview', () => read(ownedId), 200));
    results.push(await exp('GET invalid preview id zero', () => read(0), 400));
    results.push(await exp('GET invalid preview id non-integer', () => read('abc'), 400));
    results.push(await exp('GET invalid preview id negative', () => read(-1), 400));
    results.push(await exp('GET non-existent preview', () => read(999999), 404));
    results.push(await exp('POST validate owned preview', () => validate(ownedId), 200));
    results.push(await exp('POST validate already-validated preview', () => validate(ownedId), 409));
    results.push(await exp('PUT owned preview', () => put(ownedId, { filename: 'renamed.csv' }), 409));
    results.push(await exp('POST validate after PUT should still be allowed', () => validate(ownedId), 409));

    const confirm = await create({ filename: 'to-confirm.csv', source_format: 'csv' });
    const confirmId = confirm.body && confirm.body.preview_id ? confirm.body.preview_id : null;
    await validate(confirmId);
    results.push(await exp('PUT confirmed preview (should be 409)', () => put(confirmId, { filename: 'x.csv' }), 409));
    results.push(await exp('POST validate confirmed preview (should be 409)', () => validate(confirmId), 409));
    results.push(await exp('GET confirmed preview still readable', () => read(confirmId), 200));

    const expired = await create({ filename: 'expire.csv', source_format: 'csv', expires_in_hours: 0 });
    const expiredId = expired.body && expired.body.preview_id ? expired.body.preview_id : null;
    results.push(await exp('GET expired preview (should be 410)', () => read(expiredId), 410));
    results.push(await exp('POST validate expired preview (should be 410)', () => validate(expiredId), 410));
    results.push(await exp('PUT expired preview (should be 410)', () => put(expiredId, { filename: 'x.csv' }), 410));

    const adminCount = testDb.prepare('SELECT COUNT(*) AS c FROM admin').get().c;
    if (adminCount >= 2) {
      const otherAdminId = testDb.prepare('SELECT id FROM admin WHERE id <> 1 LIMIT 1').get().id;
      const otherCreated = await create({ filename: 'other.csv', source_format: 'csv' }, 'admin', otherAdminId);
      const otherId = otherCreated.body && otherCreated.body.preview_id ? otherCreated.body.preview_id : null;
      results.push(await exp('GET cross-faculty preview with existing second admin (should be 403)', () => read(otherId), 403));
      results.push(await exp('POST validate cross-faculty preview with existing second admin (should be 403)', () => validate(otherId), 403));
      results.push(await exp('PUT cross-faculty preview with existing second admin (should be 403)', () => put(otherId, { filename: 'x.csv' }), 403));
      results.push(await exp('GET second admin own preview (should be 200)', () => read(otherId, 'admin', otherAdminId), 200));
    } else {
      console.log('\nSKIP: cross-faculty tests require at least two admin accounts; only 1 present on this copy. Adding a second admin to prove cross-faculty ownership enforcement.');
      const newAdminId = testDb.prepare(`INSERT INTO admin (username, password_hash, role, active, full_name, school_name) VALUES (?, ?, 'admin', 1, ?, ?)`).run('faculty-b', '$2a$10$0hCBkBlq7MwR5Bfj.iGFHueRjdZrWlxih/snwSC8E0NqrgSejJLku', 'Faculty B', 'My School').lastInsertRowid;
      const otherCreated = await create({ filename: 'other.csv', source_format: 'csv' }, 'admin', newAdminId);
      const otherId = otherCreated.body && otherCreated.body.preview_id ? otherCreated.body.preview_id : null;
      results.push(await exp('GET cross-faculty preview with second admin account (should be 403)', () => read(otherId), 403));
      results.push(await exp('POST validate cross-faculty preview with second admin account (should be 403)', () => validate(otherId), 403));
      results.push(await exp('PUT cross-faculty preview with second admin account (should be 403)', () => put(otherId, { filename: 'x.csv' }), 403));
      results.push(await exp('GET second admin own preview (should be 200)', () => read(otherId, 'admin', newAdminId), 200));
    }

    const persistPreview = await create({ filename: 'persist.csv', source_format: 'csv' });
    const persistId = persistPreview.body && persistPreview.body.preview_id ? persistPreview.body.preview_id : null;
    delete require.cache[require.resolve('./src/routes/admin/studentImportPreview')];
    const persistedRoute = require('../../src/routes/admin/studentImportPreview');
    persistedRoute.setDb(testDb);
    app.use('/api/admin/students/import', persistedRoute);
    const restartRead = await read(persistId);
    results.push({ label: 'persistence across module re-require', status: restartRead.status === 200 && restartRead.body && restartRead.body.preview && restartRead.body.preview.preview_id === persistId ? 'PASS' : 'FAIL', detail: restartRead.body });

    console.log('\n=== M2.2.1 API test summary ===');
    results.forEach((r, i) => {
      console.log((i + 1) + '. ' + r.label + ': ' + r.status);
      if (r.expected !== undefined && r.status === 'FAIL') console.log('   expected ' + JSON.stringify(r.expected) + ' got ' + JSON.stringify(r.actual));
      if (r.body) console.log('   body:', JSON.stringify(r.body));
      if (r.detail) console.log('   detail:', JSON.stringify(r.detail));
    });

    const adminBefore = testDb.prepare('SELECT id, username, role, active, full_name, school_name FROM admin WHERE id = 1').get();
    testDb.exec('DROP TABLE IF EXISTS student_import_preview_rows');
    testDb.exec('DROP TABLE IF EXISTS student_import_previews');
    require('../../src/db/previewSchema').ensurePreviewTables(testDb);
    const adminAfter = testDb.prepare('SELECT id, username, role, active, full_name, school_name FROM admin WHERE id = 1').get();
    console.log('\nROLLBACK admin id=1 preserved:', JSON.stringify(adminBefore) === JSON.stringify(adminAfter));
    console.log('ROLLBACK tables recreated:', testDb.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='student_import_previews'").get().c === 1);
    console.log('ROLLBACK integrity:', JSON.stringify(testDb.pragma('integrity_check')));
    console.log('ROLLBACK foreign_key:', JSON.stringify(testDb.pragma('foreign_key_check')));

    testDb.close();
    console.log('\nM2.2.1 single-file API test copy retained for evidence:', dbPath);
  }

  run().catch((e) => { console.error('M2.2.1 single-file API test failed:', e); process.exit(1); });
})();
