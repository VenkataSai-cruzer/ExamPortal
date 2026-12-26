const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('installer stops running app/agent before uninstalling old files', () => {
  const s = read('apps/student-kiosk/installer.nsh');
  // Watchdog disabled first so it cannot relaunch the agent mid-install,
  // then the locked exe's processes are stopped; customInstall re-creates
  // both tasks and restarts the agent.
  assert.ok(s.indexOf('/DISABLE') < s.indexOf('taskkill /F /IM "Proctify Student Kiosk.exe"'));
  assert.ok(s.includes('schtasks /Create /F /TN "Proctify Student Kiosk Watchdog"'));
  assert.ok(s.includes('schtasks /Run /TN "Proctify Student Kiosk Agent"'));
  const t = read('apps/teacher-installer/installer.nsh');
  assert.ok(t.includes('taskkill /F /IM "Proctify Teacher.exe"'));
  assert.ok(t.includes('Programs\\Proctify Teacher')); // bundled backend node.exe
});

test('teacher loading logo has no file dependency', () => {
  const h = read('apps/teacher-installer/loading.html');
  assert.ok(h.includes('<svg'));
  assert.ok(!h.includes('src="icon.png"'));
});

test('stale agent status is never shown as current', () => {
  const m = read('apps/student-kiosk/main.js');
  assert.ok(m.includes('Date.now() - Date.parse(s.updatedAt) > 30000'));
});

test('bug batch doc lists root causes and unproven proof', () => {
  const d = read('docs/BUG-BATCH-BETA12-13.md');
  assert.ok(d.includes('Failed to uninstall old application files'));
  assert.ok(d.includes('Proof still needed'));
});
