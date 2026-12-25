// Proctify Teacher is a real desktop app: double-click opens its own
// dashboard window; the browser is only an advanced fallback and the
// phone/LAN companion keeps using the same backend address.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..', '..');
const main = fs.readFileSync(path.join(root, 'apps/teacher-installer/main.js'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'apps/teacher-installer/package.json'), 'utf8'));

test('manual launch and second double-click open the app window', () => {
  assert.match(main, /if \(!HIDDEN_LAUNCH \|\| pendingOpenDashboard\) openDashboard\(\)/);
  assert.match(main, /app\.on\('second-instance'[\s\S]*?openDashboard\(\)/);
  assert.match(main, /tray\.on\('double-click'[\s\S]*?openDashboard\(\)/);
  assert.match(main, /label: 'Open Proctify Teacher'/);
});

test('dashboard loads in a BrowserWindow, browser is advanced-only', () => {
  assert.match(main, /dashboardWin = new BrowserWindow\(\{/);
  assert.match(main, /loadURL\(dashboardUrl\(\)\)/);
  assert.match(main, /\/admin\/dashboard/);
  assert.match(main, /label: 'Open in browser \(advanced\)'/);
  // The only shell.openExternal uses: external links + advanced fallback.
  assert.strictEqual((main.match(/shell\.openExternal/g) || []).length, 3);
  assert.ok(pkg.build.files.includes('loading.html'));
  assert.ok(pkg.build.files.some((f) => f === 'icon.png' || (f && f.to === 'icon.png')));
  assert.ok(fs.existsSync(path.join(root, 'apps/teacher-installer/loading.html')));
});

test('close hides to tray, server keeps running; quit stops it', () => {
  assert.match(main, /dashboardWin\.on\('close'[\s\S]*?if \(!isQuitting\) \{ e\.preventDefault\(\); dashboardWin\.hide\(\); \}/);
  assert.match(main, /window-all-closed/);
  assert.match(main, /label: 'Quit'/);
});

test('first-run setup goes straight into the app window', () => {
  assert.match(main, /startBackend\(\);\s*\n\s*startHealthPoll\(\);\s*\n\s*openDashboard\(\); \/\/ straight into the app window/);
});

test('self-signed cert trusted only for local Teacher origin + exact fingerprint', () => {
  assert.match(main, /app\.on\('certificate-error'/);
  assert.match(main, /isTeacherOrigin\(url\)/);
  assert.match(main, /fingerprint256/);
  assert.match(main, /return callback\(false\)/);
});

test('mobile LAN companion unchanged: copy address + backend still LAN-served', () => {
  assert.match(main, /label: 'Copy mobile address'/);
  assert.match(main, /clipboard\.writeText\(`\$\{teacherProtocol\(\)\}:\/\/\$\{primaryIP\}:\$\{serverPort\}`\)/);
  const server = fs.readFileSync(path.join(root, 'services/backend/src/server.js'), 'utf8');
  assert.match(server, /0\.0\.0\.0|listen\(PORT/);
});

test('auto-update kept, with restart-to-update in tray', () => {
  assert.match(main, /autoUpdater\.channel = 'teacher'/);
  assert.match(main, /label: 'Restart to update'/);
  assert.match(main, /quitAndInstall\(true, true\)/);
  assert.strictEqual(pkg.build.publish[0].channel, 'teacher');
});

test('dashboard waits for backend health, never blank white', () => {
  // Navigating before the backend answers replaces the loading screen
  // with Chromium's blank error page; load must be health-gated.
  assert.match(main, /function checkBackendHealth\(done\)/);
  assert.match(main, /\/api\/health/);
  assert.match(main, /checkBackendHealth\(\(ok\) => \{[\s\S]*?if \(ok\) \{[\s\S]*?loadURL\(dashboardUrl\(\)\)/);
  // Long wait becomes a visible error with the log path, still retrying.
  assert.match(main, /waitedSec >= 20/);
  assert.match(main, /taking too long to start/);
  assert.match(main, /backend\.log/);
  // A failed dashboard load returns to the loading screen, not white.
  assert.match(main, /did-fail-load[\s\S]*?showLoadingScreen\(\)/);
  const loading = fs.readFileSync(path.join(root, 'apps/teacher-installer/loading.html'), 'utf8');
  assert.match(loading, /id="status"/);
  assert.match(loading, /id="detail"/);
});
