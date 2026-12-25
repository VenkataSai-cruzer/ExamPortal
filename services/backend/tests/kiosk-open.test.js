const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');

const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const { probeLocalTeacher, probeServerUrl, discoverServers } =
  require('../../../services/kiosk-agent/discover');

test('same-PC discovery finds Teacher on 127.0.0.1 without UDP', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ service: 'proctify-teacher', status: 'ok', version: '0.1.0-beta.1' }));
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const found = await probeLocalTeacher({ ports: [port], timeoutMs: 1000 });
    assert.ok(found, 'local Teacher found');
    assert.strictEqual(found.url, `http://127.0.0.1:${port}`);
    assert.strictEqual(found.local, true);
    const all = await discoverServers({ timeoutMs: 300, discoveryPort: 41297, localPorts: [port] });
    assert.strictEqual(all[0].url, `http://127.0.0.1:${port}`, 'local Teacher is first');
  } finally { server.close(); }
});

test('local probe rejects non-Teacher services and dead addresses', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    assert.strictEqual(await probeServerUrl(`http://127.0.0.1:${port}`, { timeoutMs: 1000 }), null);
    assert.strictEqual(await probeLocalTeacher({ ports: [port], timeoutMs: 500 }), null);
  } finally { server.close(); }
  assert.strictEqual(await probeServerUrl('http://127.0.0.1:1', { timeoutMs: 500 }), null);
});

test('double-click always shows visible status; exam launch opens kiosk', () => {
  const main = read('apps/student-kiosk/main.js');
  assert.match(main, /Plain double-click: always show visible status/);
  assert.match(main, /createStatusWindow\(\)/);
  assert.match(main, /refreshKioskStatus/);
  assert.match(main, /Approve this PC in Teacher/);
  assert.match(main, /hasAssignment && serverUrl/);
  assert.match(main, /ipcMain\.handle\('open-kiosk'/);
  assert.match(main, /ipcMain\.handle\('refresh-status'/);
  const html = read('apps/student-kiosk/setup.html');
  assert.match(html, /Proctify Student Kiosk/);
  assert.match(html, /Open Exam Kiosk/);
  assert.match(html, /Retry/);
  assert.match(html, /double-click Proctify Student Kiosk anytime/);
  const preload = read('apps/student-kiosk/preload.js');
  assert.match(preload, /refreshStatus/);
  assert.match(preload, /onStatus/);
});

test('installer starts agent as logged-on user and shows app after install', () => {
  const nsh = read('apps/student-kiosk/installer.nsh');
  assert.match(nsh, /schtasks \/Run \/TN "Proctify Student Kiosk Agent"/);
  assert.doesNotMatch(nsh, /Exec '"\$INSTDIR/);
  const pkg = JSON.parse(read('apps/student-kiosk/package.json'));
  assert.strictEqual(pkg.build.nsis.runAfterFinish, true);
  const main = read('apps/student-kiosk/main.js');
  assert.match(main, /process\.platform === 'darwin'/, 'no Windows login item in wrong hive');
});

test('agent reports visible status and recovers from stale Teacher address', () => {
  const agent = read('services/kiosk-agent/agent.js');
  assert.match(agent, /status\.json/);
  assert.match(agent, /pending_approval/);
  assert.match(agent, /probeServerUrl\(serverUrl/);
  assert.match(agent, /searching again/);
  assert.match(agent, /process\.exit\(3\)/);
  const main = read('apps/student-kiosk/main.js');
  assert.match(main, /code !== 3/, 'host does not respawn-loop on agent lock');
  const server = read('services/backend/src/server.js');
  assert.match(server, /service: 'proctify-teacher'/);
});

test('both discovery copies stay identical', () => {
  assert.strictEqual(read('apps/student-kiosk/discover.js'), read('services/kiosk-agent/discover.js'));
});
