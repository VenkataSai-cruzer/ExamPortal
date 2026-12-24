const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('teacher pages are code-split; login does not ship every page', () => {
  const app = read('apps/teacher/src/App.tsx');
  assert.match(app, /const Exams = lazy\(/);
  assert.match(app, /const CCTV = lazy\(/);
  assert.match(app, /<Suspense fallback=/);
  assert.doesNotMatch(app, /import Exams from/);
  const vite = read('apps/teacher/vite.config.ts');
  assert.match(vite, /manualChunks/);
});

test('dashboard loads in one request, polls slowly, pauses when hidden', () => {
  const dash = read('apps/teacher/src/pages/admin/Dashboard.tsx');
  assert.match(dash, /api\.get\('\/reports\/dashboard'\)/);
  assert.doesNotMatch(dash, /api\.get\('\/exams'\)/);
  assert.doesNotMatch(dash, /server-status/);
  assert.match(dash, /document\.hidden/);
  assert.match(dash, /15000/);
  const reports = read('services/backend/src/routes/reports.js');
  assert.match(reports, /router\.get\('\/dashboard'/);
  assert.match(reports, /LIMIT 1/);
});

test('login payload is lean: no logo, no SELECT *', () => {
  const auth = read('services/backend/src/routes/auth.js');
  assert.doesNotMatch(auth, /SELECT \* FROM admin WHERE username/);
  assert.match(auth, /school_logo: null/);
  const ctx = read('apps/teacher/src/context/AdminAuthContext.tsx');
  assert.match(ctx, /school_logo: null/);
});

test('gzip static serves compressed JS with immutable cache', async () => {
  const { gzipStatic } = require('../src/utils/staticGzip');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gzip-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  const body = 'x'.repeat(5000);
  fs.writeFileSync(path.join(dir, 'assets', 'index-AbCd1234.js'), body);
  const mw = gzipStatic(dir);
  const headers = {};
  let sent = null;
  const req = { method: 'GET', path: '/assets/index-AbCd1234.js', headers: { 'accept-encoding': 'gzip' } };
  const res = { setHeader: (k, v) => { headers[k] = v; }, end: (b) => { sent = b; } };
  await mw(req, res, () => assert.fail('should not fall through'));
  assert.equal(headers['Content-Encoding'], 'gzip');
  assert.match(headers['Cache-Control'], /immutable/);
  assert.equal(zlib.gunzipSync(sent).toString(), body);
  assert.ok(sent.length < body.length / 5);
  // Traversal falls through.
  let fell = false;
  await mw({ method: 'GET', path: '/../secret.js', headers: { 'accept-encoding': 'gzip' } }, res, () => { fell = true; });
  assert.ok(fell);
});
