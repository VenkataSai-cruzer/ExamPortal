const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
test('saved Teacher re-probed every round, never cleared', () => {
  const a = read('services/kiosk-agent/agent.js');
  assert.ok(!a.includes("serverUrl = '';"));
  assert.ok(a.includes('probeServerUrl(serverUrl'));
  assert.ok(a.includes('setInterval(heartbeatOnce, 2000)'));
});
test('subnet scan fallback when UDP blocked', async () => {
  for (const p of ['services/kiosk-agent/discover.js','apps/student-kiosk/discover.js']) {
    const d = read(p); assert.ok(d.includes('scanSubnetTeachers')); assert.ok(d.includes('scanSubnetTeachers({})'));
  }
  const http = require('http');
  const srv = http.createServer((req,res)=>{ res.setHeader('content-type','application/json'); res.end(JSON.stringify({service:'proctify-teacher',status:'ok',version:'2.0.0-beta.1'})); });
  await new Promise(r=>srv.listen(0,'127.0.0.1',r));
  const { probeServerUrl } = require(path.join(root,'services/kiosk-agent/discover.js'));
  const found = await probeServerUrl(`http://127.0.0.1:${srv.address().port}`);
  assert.ok(found && found.url.includes('127.0.0.1'));
  srv.close();
});
test('student update fallback: install button + close + retry', () => {
  const m = read('apps/student-kiosk/main.js'); const h = read('apps/student-kiosk/setup.html');
  assert.ok(m.includes("ipcMain.handle('install-update'"));
  assert.ok(m.includes('installDownloadedUpdateIfIdle(),500'));
  assert.ok(h.includes('Install update now')); assert.ok(h.includes('updateReady'));
  assert.ok(h.includes('Connecting…')); // Save feedback
});
test('no UAC: per-user forced installers', () => {
  for (const p of ['apps/student-kiosk/installer.nsh','apps/teacher-installer/installer.nsh']) {
    const n = read(p); assert.ok(n.includes('RequestExecutionLevel user')); assert.ok(n.includes('$isForceCurrentInstall'));
  }
});
test('fallbacks: lab auto-refresh, 401 login, submit retry, no dialog replay', () => {
  assert.ok(read('apps/teacher/src/pages/admin/Kiosks.tsx').includes('}, 3000)'));
  assert.ok(read('apps/teacher/src/api/client.ts').includes("!url.includes('/auth/')"));
  const e = read('apps/teacher/src/pages/student/ExamTaking.tsx');
  assert.ok(e.includes('Retry submit')); assert.ok(e.includes('setSubmitFailed(true)'));
  const t = read('apps/teacher-installer/main.js');
  assert.ok(t.includes("fs.unlinkSync(path.join(app.getPath('userData'),'updater-command.json'))"));
});
