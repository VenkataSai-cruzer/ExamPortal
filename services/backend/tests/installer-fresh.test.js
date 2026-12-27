'use strict';
// Fresh download = clean product, and its first-run TLS cert must load.
// Regression: hand-rolled cert DER encoded RDNs as SEQUENCE instead of
// SET, so OpenSSL rejected it and a fresh install crash-looped; fresh DB
// also seeded dummy classes/subjects.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');

test('teacher installer self-signed cert loads in https.createServer', async () => {
  // main.js requires electron; extract and eval only the cert generator
  // by stubbing electron via a temporary module shim is overkill — instead
  // assert the DER structure in source and generate via the same code path
  // copied by requiring with electron mocked through NODE_PATH is fragile.
  // Source-level guard + live generation below via vm extraction.
  const src = fs.readFileSync(path.join(__dirname, '../../../apps/teacher-installer/main.js'), 'utf8');
  assert.match(src, /tlv\(0x31/, 'RDNs must be encoded as SET (0x31)');
  assert.match(src, /ensureValidCert/, 'invalid cert must self-repair on start');

  const start = src.indexOf('function generateSelfSignedCert');
  const end = src.indexOf('// A missing/corrupt/mismatched cert');
  assert.ok(start > 0 && end > start);
  const fnSrc = src.slice(start, end);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-cert-'));
  const getLocalIPs = () => ['192.168.1.50'];
  const generate = new Function('crypto', 'fs', 'path', 'os', 'getLocalIPs', `${fnSrc}; return generateSelfSignedCert;`)(crypto, fs, path, os, getLocalIPs);
  generate(dir);
  const cert = fs.readFileSync(path.join(dir, 'cert.pem'));
  const key = fs.readFileSync(path.join(dir, 'key.pem'));
  const parsed = new crypto.X509Certificate(cert);
  assert.match(parsed.subject, /Proctify Teacher/);
  const server = https.createServer({ cert, key }, (req, res) => res.end('ok'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const body = await new Promise((resolve, reject) => {
    https.get({ host: '127.0.0.1', port, rejectUnauthorized: false }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(d));
    }).on('error', reject);
  });
  assert.strictEqual(body, 'ok');
  server.close();
});

test('fresh DB has zero dummy classes/subjects/students/exams', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-fresh-'));
  const port = 3199;
  const proc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, CBT_DATA_DIR: dataDir, PORT: String(port), CBT_TLS: '0', CBT_ADMIN_USERNAME: 'facultyadmin', CBT_ADMIN_PASSWORD: 'fresh-test-pass-1', CBT_SCHOOL_NAME: 'Installer Test College', JWT_SECRET: 'fresh-install-test-secret-0123456789' },
    stdio: 'ignore',
  });
  try {
    let health = null;
    for (let i = 0; i < 40 && !health; i++) {
      try { health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json(); }
      catch { await new Promise((r) => setTimeout(r, 500)); }
    }
    assert.ok(health, 'backend starts on fresh data dir');
    const login = await (await fetch(`http://127.0.0.1:${port}/api/auth/admin/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'facultyadmin', password: 'fresh-test-pass-1' }),
    })).json();
    assert.ok(login.token, 'faculty-created admin can log in');
    const headers = { Authorization: `Bearer ${login.token}` };
    const classes = await (await fetch(`http://127.0.0.1:${port}/api/meta/classes`, { headers })).json();
    const subjects = await (await fetch(`http://127.0.0.1:${port}/api/meta/subjects`, { headers })).json();
    assert.strictEqual((classes.classes || classes).length, 0, 'no dummy classes');
    assert.strictEqual((subjects.subjects || subjects).length, 0, 'no dummy subjects');
  } finally {
    proc.kill();
  }
});

test('NSIS RequestExecutionLevel is top-level (customHeader), never in customInit', () => {
  // v2.0.0-beta.2 Windows build failed: makensis rejects
  // RequestExecutionLevel inside a Function, and electron-builder
  // expands customInit inside .onInit.
  const macroBody = (nsh, name) => {
    const m = nsh.match(new RegExp(`!macro ${name}\\n([\\s\\S]*?)!macroend`));
    return m ? m[1] : '';
  };
  for (const rel of ['apps/teacher-installer/installer.nsh', 'apps/student-kiosk/installer.nsh']) {
    const nsh = fs.readFileSync(path.join(__dirname, '../../..', rel), 'utf8');
    assert.match(macroBody(nsh, 'customHeader'), /RequestExecutionLevel user/, `${rel}: directive must be in customHeader`);
    assert.doesNotMatch(macroBody(nsh, 'customInit'), /RequestExecutionLevel/, `${rel}: directive must not be in customInit`);
    assert.match(macroBody(nsh, 'customInit'), /\$isForceCurrentInstall "1"/, `${rel}: force-current-install stays in customInit`);
  }
});

test('NSIS legacy-removal function is guarded for the uninstaller pass (warning 6010)', () => {
  // electron-builder compiles installer.nsh twice: with BUILD_UNINSTALLER
  // defined to produce the uninstaller, customInstall (the only caller of
  // ProctifyRemoveLegacy) is excluded, so an unguarded function is
  // unreferenced there and makensis warning 6010 fails the build.
  for (const rel of ['apps/teacher-installer/installer.nsh', 'apps/student-kiosk/installer.nsh']) {
    const nsh = fs.readFileSync(path.join(__dirname, '../../..', rel), 'utf8');
    assert.match(nsh, /!ifndef BUILD_UNINSTALLER[\s\S]*Function ProctifyRemoveLegacy[\s\S]*FunctionEnd\s*!endif/, `${rel}: function must be inside !ifndef BUILD_UNINSTALLER`);
  }
});

test('NSIS legacy removal has self-delete guard and install dir is forced per-user', () => {
  // beta.3 regression: Teacher updated, user clicked Yes on the UAC
  // prompt, and the Teacher app was gone. customInstall runs after the
  // new files are written, so when this install itself is in Program
  // Files the "legacy" uninstaller is the just-installed copy's own.
  // The guard must run before any uninstaller ExecWait, and neither
  // installer may offer a directory page that can pick Program Files.
  for (const [nshRel, pkgRel] of [
    ['apps/teacher-installer/installer.nsh', 'apps/teacher-installer/package.json'],
    ['apps/student-kiosk/installer.nsh', 'apps/student-kiosk/package.json'],
  ]) {
    const nsh = fs.readFileSync(path.join(__dirname, '../../..', nshRel), 'utf8');
    const guardAt = nsh.indexOf('StrCmp $ProctifyLegacyDir $INSTDIR proctify_legacy_done');
    const execAt = nsh.indexOf('ExecWait');
    assert.ok(guardAt > 0 && execAt > guardAt, `${nshRel}: self-guard must precede uninstaller ExecWait`);
    assert.match(nsh, /StrCmp \$ProctifyLegacyResult \$PROGRAMFILES64 proctify_legacy_done/, `${nshRel}: Program Files INSTDIR guard`);
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../..', pkgRel), 'utf8'));
    assert.strictEqual(pkg.build.nsis.perMachine, false, `${pkgRel}: perMachine false`);
    assert.strictEqual(pkg.build.nsis.allowElevation, false, `${pkgRel}: allowElevation false`);
    assert.strictEqual(pkg.build.nsis.allowToChangeInstallationDirectory, false, `${pkgRel}: directory page disabled, forced per-user`);
  }
});

test('health endpoint is O(1) and loading retries are sub-second quanta', () => {
  // Slow-loading root cause: /api/health ran PRAGMA integrity_check
  // (full DB scan, synchronous) on every call, while gating the
  // Teacher dashboard load, kiosk retry and a 5s poll -- blocking the
  // whole server each time and looping the loading screen when the
  // scan exceeded the shell health timeout.
  const server = fs.readFileSync(path.join(__dirname, '../src/server.js'), 'utf8');
  const health = server.slice(server.indexOf("app.get('/api/health'"), server.indexOf('// -------------------- Sample import templates'));
  assert.ok(health.length > 0, 'health handler found');
  assert.doesNotMatch(health, /PRAGMA integrity_check/, 'health must not full-scan the DB');
  assert.match(health, /SELECT 1 AS ok/, 'health DB probe is O(1)');
  const teacher = fs.readFileSync(path.join(__dirname, '../../../apps/teacher-installer/main.js'), 'utf8');
  assert.match(teacher, /loadDashboard\(\);\n  \}, 400\);/, 'teacher dashboard retry quantum 400ms');
  const student = fs.readFileSync(path.join(__dirname, '../../../apps/student-kiosk/main.js'), 'utf8');
  assert.match(student, /scheduleKioskRetry[\s\S]*?\}, 1000\);/, 'kiosk load retry quantum 1s, single deduped timer');
});
