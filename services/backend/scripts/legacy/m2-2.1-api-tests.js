'use strict';
require('dotenv').config();

const Database = require('better-sqlite3');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const { ensurePreviewTables } = require('../../src/db/previewSchema');
const { signToken } = require('../../src/middleware/auth');

const livePath = 'C:/cbt-data/cbt.db';

async function main() {
  // Fresh WAL-aware copy for API tests. Live DB and WAL/SHM untouched.
  const tmpDir = fs.mkdtempSync('E:/CBT_BACKUPS/.m2-2.1-api-');
  const dbPath = path.join(tmpDir, 'cbt-m2-2.1-api.db');
  {
    const live = new Database(livePath, { readonly: true, fileMustExist: true });
    await live.backup(dbPath);
    live.close();
    console.log('M2.2.1 API test copy:', dbPath, 'sha256:', crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex'));
  }

// Override the live db module's handle for this test process only.
const liveDb = require('../../src/db/db');
// Replace the open connection exported by db.js with our disposable copy.
// Routes re-require db from this module, so mutating the exported singleton is enough.
const testDb = new Database(dbPath, { readonly: false, fileMustExist: true });
testDb.pragma('journal_mode = WAL');
testDb.pragma('foreign_keys = ON');
testDb.pragma('busy_timeout = 5000');
const schemaText = fs.readFileSync(path.join(__dirname, 'src', 'db', 'schema.sql'), 'utf8');
const statements = schemaText.split(';').map((s) => s.trim()).filter((s) => s.length > 0);
for (const stmt of statements) {
  try { testDb.exec(stmt); } catch (e) { /* schema.sql is idempotent; ignore harmless errors */ }
}
ensurePreviewTables();

liveDb.constructor.prototype = testDb.constructor.prototype;
Object.setPrototypeOf(liveDb, Object.getPrototypeOf(testDb));
liveDb.prepare = testDb.prepare.bind(testDb);
liveDb.exec = testDb.exec.bind(testDb);
liveDb.pragma = testDb.pragma.bind(testDb);
liveDb.transaction = testDb.transaction.bind(testDb);
liveDb.DB_PATH = dbPath;
liveDb.DATA_DIR = path.dirname(dbPath);

// The dev server is already bound to port 3000 in this environment; that listener
// is started by the running process, not by this test. The Express `app` object
// used here is the one already exported by the running server module, so supertest
// never calls `server.listen`. To avoid a race with re-require of server.js in this
// process, we reuse the in-memory singleton already loaded by the running server.
const app = require('../../src/server').app;

// Helper tokens.
function facultyToken(role = 'admin', id = 1) {
  return signToken({ id, role, active: 1 });
}
function inactiveFacultyToken() {
  return signToken({ id: 1, role: 'admin', active: 0 });
}
function nonFacultyToken() {
  return signToken({ id: 1, role: 'student', active: 1 });
}

const base = '/api/admin/students/import';
const JWT_SECRET = require('../../src/middleware/auth').JWT_SECRET;

async function runCase(label, fn) {
  try {
    const result = await fn();
    console.log(`\nPASS: ${label}`);
    return { label, status: 'PASS', detail: result };
  } catch (e) {
    console.log(`\nFAIL/UNEXPECTED: ${label}`);
    console.log('  error:', e && e.message ? e.message : String(e));
    if (e && e.response) {
      console.log('  http status:', e.response.status);
      console.log('  body:', JSON.stringify(e.response.body));
    }
    return { label, status: 'FAIL', error: e && e.message ? e.message : String(e), response: e && e.response ? e.response.body : null };
  }
}

async function runExpected(label, fn, expectedStatus) {
  try {
    const res = await fn();
    if (res.status === expectedStatus) {
      console.log(`\nPASS (expected ${expectedStatus}): ${label}`);
      return { label, status: 'PASS', expected: expectedStatus, actual: res.status, body: res.body };
    }
    console.log(`\nFAIL (expected ${expectedStatus}, got ${res.status}): ${label}`);
    console.log('  body:', JSON.stringify(res.body));
    return { label, status: 'FAIL', expected: expectedStatus, actual: res.status, body: res.body };
  } catch (e) {
    console.log(`\nFAIL (exception): ${label}`);
    console.log('  error:', e && e.message ? e.message : String(e));
    return { label, status: 'FAIL', error: e && e.message ? e.message : String(e) };
  }
}

console.log('\n=== M2.2.1 API security + lifecycle tests ===');

const results = [];

// 1) Unauthenticated create.
results.push(await runExpected('unauthenticated POST create', () => request(app).post(`${base}/preview`).send({ filename: 'f.csv', source_format: 'csv' }), 401));

// 2) Non-faculty role create.
results.push(await runExpected('non-faculty POST create', () => request(app).post(`${base}/preview`).set('Authorization', `Bearer ${nonFacultyToken()}`).send({ filename: 'f.csv', source_format: 'csv' }), 403));

// 3) Deactivated account create.
results.push(await runExpected('deactivated faculty POST create', () => request(app).post(`${base}/preview`).set('Authorization', `Bearer ${inactiveFacultyToken()}`).send({ filename: 'f.csv', source_format: 'csv' }), 403));

// 4) Malformed payload: missing filename.
results.push(await runExpected('POST create missing filename', () => request(app).post(`${base}/preview`).set('Authorization', `Bearer ${facultyToken()}`).send({ source_format: 'csv' }), 400));

// 5) Malformed payload: invalid source_format.
results.push(await runExpected('POST create invalid source_format', () => request(app).post(`${base}/preview`).set('Authorization', `Bearer ${facultyToken()}`).send({ filename: 'f.csv', source_format: 'bad' }), 400));

// 6) Malformed payload: invalid expires_in_hours.
results.push(await runExpected('POST create invalid expires_in_hours', () => request(app).post(`${base}/preview`).set('Authorization', `Bearer ${facultyToken()}`).send({ filename: 'f.csv', source_format: 'csv', expires_in_hours: 0 }), 400));

// 7) Valid create (admin).
results.push(await runExpected('POST create valid (admin)', () => request(app).post(`${base}/preview`).set('Authorization', `Bearer ${facultyToken()}`).send({ filename: 'import.csv', source_format: 'csv' }).expect(201), 201));

// 8) Duplicate active preview for same faculty.
results.push(await runExpected('POST create duplicate active preview', () => request(app).post(`${base}/preview`).set('Authorization', `Bearer ${facultyToken()}`).send({ filename: 'import2.csv', source_format: 'csv' }), 409));

// 9) GET non-existent preview id.
results.push(await runExpected('GET invalid preview id', () => request(app).get(`${base}/preview/0`).set('Authorization', `Bearer ${facultyToken()}`), 400));

// 10) GET preview owned by self.
const createdResp = await request(app).post(`${base}/preview`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`).send({ filename: 'owned.csv', source_format: 'csv' }).expect(201);
const ownedId = createdResp.body.preview_id;

results.push(await runExpected('GET owned preview', () => request(app).get(`${base}/preview/${ownedId}`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`).expect(200), 200));

// 11) GET another faculty's preview (cross-faculty): create as admin id 1, read as admin id 2 if present.
// This live DB only has admin id 1, so first ensure there is another admin; if not, skip.
const adminCount = testDb.prepare('SELECT COUNT(*) AS c FROM admin').get().c;
if (adminCount >= 2) {
  const otherAdminId = testDb.prepare('SELECT id FROM admin WHERE id <> 1 LIMIT 1').get().id;
  const otherCreated = await request(app).post(`${base}/preview`).set('Authorization', `Bearer ${facultyToken('admin', otherAdminId)}`).send({ filename: 'other.csv', source_format: 'csv' }).expect(201);
  results.push(await runExpected('GET cross-faculty preview (should be 403)', () => request(app).get(`${base}/preview/${otherCreated.body.preview_id}`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`), 403));
  results.push(await runExpected('POST validate cross-faculty preview (should be 403)', () => request(app).post(`${base}/preview/${otherCreated.body.preview_id}/validate`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`), 403));
} else {
  console.log('\nSKIP: cross-faculty tests require at least two admin accounts; only 1 present on this copy.');
}

// 12) POST validate owned preview.
results.push(await runExpected('POST validate owned preview', () => request(app).post(`${base}/preview/${ownedId}/validate`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`).expect(200), 200));

// 13) POST validate already-validated preview (one-time validation).
results.push(await runExpected('POST validate already-validated preview', () => request(app).post(`${base}/preview/${ownedId}/validate`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`), 409));

// 14) PUT owned preview (modifiable state).
const putResp = await request(app).put(`${base}/preview/${ownedId}`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`).send({ filename: 'renamed.csv' }).expect(200);
results.push({ label: 'PUT owned preview', status: putResp.body.preview && putResp.body.preview.filename === 'renamed.csv' ? 'PASS' : 'FAIL', detail: putResp.body });

// 15) PUT confirmed preview (should be rejected).
const confirmedResp = await request(app).post(`${base}/preview`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`).send({ filename: 'to-confirm.csv', source_format: 'csv' }).expect(201);
const confirmId = confirmedResp.body.preview_id;
await request(app).post(`${base}/preview/${confirmId}/validate`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`).expect(200);
results.push(await runExpected('PUT confirmed preview (should be 409)', () => request(app).put(`${base}/preview/${confirmId}`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`).send({ filename: 'x.csv' }), 409));

// 16) PUT expired preview. Create with a 0-hour expiry to force expiry immediately.
const expiredResp = await request(app).post(`${base}/preview`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`).send({ filename: 'expire.csv', source_format: 'csv', expires_in_hours: 0 }).expect(201);
const expiredId = expiredResp.body.preview_id;
results.push(await runExpected('GET expired preview (should be 410)', () => request(app).get(`${base}/preview/${expiredId}`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`), 410));
results.push(await runExpected('POST validate expired preview (should be 410)', () => request(app).post(`${base}/preview/${expiredId}/validate`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`), 410));

// 17) GET expired preview body shape.
const expiredBody = await request(app).get(`${base}/preview/${expiredId}`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`);
console.log('\nEXPIRED PREVIEW BODY:', JSON.stringify(expiredBody.body));

// 18) Invalid preview id types.
results.push(await runExpected('GET preview id as non-integer', () => request(app).get(`${base}/preview/abc`).set('Authorization', `Bearer ${facultyToken()}`), 400));
results.push(await runExpected('GET preview id negative', () => request(app).get(`${base}/preview/-1`).set('Authorization', `Bearer ${facultyToken()}`), 400));

// 19) Persisted across restart: write a preview, restart app, read it back.
// Restart here means re-require the app module after re-opening the same DB path;
// the tables are persistent because they were created on the disposable file.
const restartPreview = await request(app).post(`${base}/preview`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`).send({ filename: 'persist.csv', source_format: 'csv' }).expect(201);
const persistId = restartPreview.body.preview_id;

// Simulate restart by clearing the require cache for server and re-requireing it
// with the same overridden db singleton.
delete require.cache[require.resolve('./src/server')];
const freshApp = require('../../src/server').app;
const restartRead = await request(freshApp).get(`${base}/preview/${persistId}`).set('Authorization', `Bearer ${facultyToken('admin', 1)}`);
results.push({
  label: 'persistence across simulated restart',
  status: restartRead.status === 200 && restartRead.body.preview && restartRead.body.preview.preview_id === persistId ? 'PASS' : 'FAIL',
  detail: restartRead.body,
});

// 20) Database rollback: drop tables then re-run ensurePreviewTables; existing admin data preserved.
const adminBefore = testDb.prepare('SELECT id, username, role, active FROM admin WHERE id = 1').get();
testDb.exec(`DROP TABLE IF EXISTS student_import_preview_rows`);
testDb.exec(`DROP TABLE IF EXISTS student_import_previews`);
ensurePreviewTables();
const adminAfter = testDb.prepare('SELECT id, username, role, active FROM admin WHERE id = 1').get();
console.log('\nROLLBACK CHECK admin id=1 preserved:', JSON.stringify(adminBefore) === JSON.stringify(adminAfter));
console.log('ROLLBACK CHECK tables recreated:', testDb.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='student_import_previews'").get().c === 1);
console.log('ROLLBACK CHECK integrity:', JSON.stringify(testDb.pragma('integrity_check')));
console.log('ROLLBACK CHECK foreign_key:', JSON.stringify(testDb.pragma('foreign_key_check')));

console.log('\n=== M2.2.1 API test summary ===');
results.forEach((r, i) => {
  console.log((i + 1) + '. ' + r.label + ': ' + r.status);
  if (r.detail) console.log('   detail:', JSON.stringify(r.detail));
  if (r.body) console.log('   body:', JSON.stringify(r.body));
});

testDb.close();
console.log('\nM2.2.1 API test copy retained for evidence:', dbPath);
}

main().catch((e) => {
  console.error('M2.2.1 API test failed:', e);
  process.exit(1);
});
