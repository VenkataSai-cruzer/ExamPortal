const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// Second Start Kiosk (after Stop + Back to Draft) showed a blank white
// window, then the unavailable page: the launch-retry re-issue reloaded
// the same URL, superseding the in-flight load (ERR_ABORTED), and the
// retry loop treated that as "Teacher unreachable", flashing white on
// every retry with no loading screen.
test('kiosk shows local loading screen before LAN page', () => {
  const m = read('apps/student-kiosk/main.js');
  assert.ok(m.includes("loadFile(path.join(__dirname, 'loading.html'))"));
  const pkg = JSON.parse(read('apps/student-kiosk/package.json'));
  assert.ok(pkg.build.files.includes('loading.html'));
  const html = read('apps/student-kiosk/loading.html');
  assert.ok(html.includes('<svg')); // inline logo, no file dependency
  assert.ok(!html.includes('icon.png'));
});
test('superseded load (ERR_ABORTED) never shows unavailable', () => {
  const m = read('apps/student-kiosk/main.js');
  assert.ok(m.includes("err.code === 'ERR_ABORTED'"));
  assert.ok(m.includes('kioskLoadGeneration'));
});
test('launch-retry does not reload same assignment URL', () => {
  const m = read('apps/student-kiosk/main.js');
  assert.ok(m.includes('if (url !== currentKioskUrl)'));
  assert.ok(m.includes('mainWindow && !mainWindow.isDestroyed()'));
});
test('retries probe Teacher first, no white flash', () => {
  const m = read('apps/student-kiosk/main.js');
  assert.ok(m.includes("requestJson('GET', `${serverUrl}/api/health`"));
  assert.ok(m.includes('Kiosk page load timed out'));
});

test('local loading/unavailable pages are never redirected to LAN page', () => {
  // did-navigate fires for file:// loading.html too; without the file:
  // guard it loadURL'd /student-app over the loading screen (white
  // flash, racing the retry loop) and bounced unavailable.html back
  // to a dead Teacher.
  const m = read('apps/student-kiosk/main.js');
  assert.ok((m.match(/url\.startsWith\('file:'\)/g) || []).length >= 3);
});
test('failed load and renderer crash recover to a visible page, never white', () => {
  const m = read('apps/student-kiosk/main.js');
  assert.ok(m.includes("on('did-fail-load'"));
  assert.ok(m.includes('code === -3')); // superseded load is not a failure
  assert.ok(m.includes('recoverKioskWindow'));
  assert.ok(!m.includes('mainWindow.reload()')); // reload repaints white
  assert.ok(m.includes('kioskRetryLoad'));
});

test('one failed load spawns exactly one retry loop', () => {
  // did-fail-load fires first and schedules a retry; the loadURL
  // rejection then ran the catch, which scheduled a second one.
  // Two loops reloading the same page ~1s apart superseded each
  // other forever: student stuck on "Connecting to examination
  // server..." while Laboratory showed the PC online.
  const m = read('apps/student-kiosk/main.js');
  assert.ok(m.includes('function scheduleKioskRetry'));
  assert.ok((m.match(/scheduleKioskRetry\(/g) || []).length >= 3);
  assert.ok(!m.includes('setTimeout(() => loadWithRetry(attempt + 1)'));
  assert.ok(m.includes('kioskLoadRunning')); // single-flight load cycle
});
test('fresh assignment reuses the load cycle, never a direct loadURL', () => {
  const m = read('apps/student-kiosk/main.js');
  assert.ok(m.includes('kioskReloadAssignment(newToken)'));
  assert.ok(m.includes('kioskReloadAssignment(newToken)'));
});
test('manual open never clears the saved Teacher address on a slow probe', () => {
  // After an update the Teacher is busy, the 2s status probe times
  // out, and clearing serverUrl sent manual open into discovery:
  // "offline / Teacher not found" while the agent was online at
  // that exact address.
  const m = read('apps/student-kiosk/main.js');
  assert.ok(!m.includes('serverUrl = null; // stale: search again'));
});
test('kiosk load probes health first and succeeds at DOM ready', () => {
  const m = read('apps/student-kiosk/main.js');
  assert.ok(m.includes("requestJson('GET', `${serverUrl}/api/health`, null, null, 1200)"));
  assert.ok(m.includes("'dom-ready'"));
});
