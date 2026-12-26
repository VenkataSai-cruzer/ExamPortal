// Student Kiosk installer/agent audit regressions: discovery must not
// hang or trust unverified UDP replies, commands must ack honestly,
// fullscreen must not close mid-exam, updates must work over the
// Teacher's self-signed HTTPS, and autostart must reach the student
// account (not only the installing admin).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const dgram = require('dgram');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const { probeServerUrl, discoverServers } = require('../../../services/kiosk-agent/discover');
const install = require('../../../deployment/scripts/kiosk-agent-install.js');

test('probeServerUrl settles on an oversized health reply instead of hanging', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ service: 'proctify-teacher', pad: 'x'.repeat(200000) }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const started = Date.now();
    const found = await probeServerUrl(`http://127.0.0.1:${server.address().port}`, { timeoutMs: 5000 });
    assert.strictEqual(found, null);
    assert.ok(Date.now() - started < 4000, 'probe must settle promptly, not wait for timeout');
  } finally { server.close(); }
});

async function udpResponder(announcedPort) {
  const socket = dgram.createSocket('udp4');
  socket.on('message', (msg, rinfo) => {
    if (msg.toString() !== 'EXAMPORTAL_DISCOVER_V1') return;
    const reply = Buffer.from(JSON.stringify(
      { service: 'examportal', protocol: 'http', port: announcedPort, name: 'Fake' }));
    socket.send(reply, rinfo.port, rinfo.address);
  });
  await new Promise((r) => socket.bind(0, '127.0.0.1', r));
  return socket;
}

test('verified discovery rejects UDP announcers that are not a Teacher', async (t) => {
  const notTeacher = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
  });
  await new Promise((r) => notTeacher.listen(0, '127.0.0.1', r));
  const responder = await udpResponder(notTeacher.address().port);
  try {
    const discoveryPort = responder.address().port;
    const unverified = await discoverServers(
      { timeoutMs: 600, discoveryPort, skipLocal: true });
    if (!unverified.length) return t.skip('UDP loopback unavailable in this environment');
    const verified = await discoverServers(
      { timeoutMs: 600, discoveryPort, skipLocal: true, verify: true });
    assert.deepStrictEqual(verified, [], 'non-Teacher announcer must be filtered');
  } finally { responder.close(); notTeacher.close(); }
});

test('standalone agent installer writes where the agent reads, and re-runs apply', () => {
  assert.strictEqual(
    install.resolveCfgDir({}, 'linux', '/home/lab'),
    path.join('/home/lab', '.config', 'cbt-agent'));
  assert.strictEqual(
    install.resolveCfgDir({ XDG_CONFIG_HOME: '/xdg' }, 'linux', '/home/lab'),
    path.join('/xdg', 'cbt-agent'));
  assert.strictEqual(
    install.resolveCfgDir({ APPDATA: 'C:\\Users\\lab\\AppData\\Roaming' }, 'win32', 'C:\\Users\\lab'),
    path.join('C:\\Users\\lab\\AppData\\Roaming', 'cbt-agent'));
  assert.strictEqual(
    install.resolveCfgDir({ CBT_AGENT_HOME: '/custom' }, 'linux', '/home/lab'), '/custom');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-install-test-'));
  try {
    const cfgFile = path.join(dir, 'config.json');
    install.writeConfig('http://192.168.1.10:3000/', null, cfgFile);
    const updated = install.writeConfig('https://192.168.1.99:3000', '/opt/kiosk', cfgFile);
    assert.strictEqual(updated.serverUrl, 'https://192.168.1.99:3000', 're-run must move the Teacher');
    assert.strictEqual(updated.kioskExe, '/opt/kiosk');
    assert.strictEqual(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).serverUrl,
      'https://192.168.1.99:3000');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  const args = install.buildScheduledTaskArgs({ taskName: 'CBT Kiosk Agent', command: '"node" "agent.js"' });
  assert.strictEqual(args[args.indexOf('/RL') + 1], 'LIMITED', 'agent must not run elevated');
});

test('kiosk window: assigned exam cannot be closed, manual open stays escapable', () => {
  const main = read('apps/student-kiosk/main.js');
  assert.match(main, /kioskHasAssignment/);
  assert.match(main, /mainWindow\.on\('close'/);
  assert.match(main, /!WINDOWED && kioskHasAssignment && !isQuitting/);
  assert.match(main, /getServerOrigin\(\) \|\| origin/, 'navigation lock follows Teacher IP change');
  const html = read('apps/student-kiosk/setup.html');
  assert.match(html, /openBtn\.disabled = !status\.serverUrl \|\| !status\.approved/);
});

test('updates talk to the self-signed Teacher, not fetch()', () => {
  const main = read('apps/student-kiosk/main.js');
  assert.doesNotMatch(main, /await fetch\(/);
  assert.match(main, /requestJson\('GET', `\$\{serverUrl\}\/api\/kiosk\/exam-active`/);
  assert.match(main, /requestBuffer\(downloadUrl, deviceToken\)/);
  assert.match(main, /update download is not from the configured Teacher/);
});

test('agent commands: duplicate re-ack, spawn ack, no taskkill of the new kiosk', () => {
  const agent = read('services/kiosk-agent/agent.js');
  assert.match(agent, /function claimCommand/);
  assert.match(agent, /deviceAck\(payload\.commandId, prev\.ack \|\| defaultAck\)/);
  assert.match(agent, /10 \* 60 \* 1000/, 'dedupe expires so a reset Teacher DB can reuse ids');
  assert.match(agent, /kioskProcess\.on\('spawn'/, 'started ack only after real spawn');
  const handleStart = agent.slice(agent.indexOf('function handleStart'),
    agent.indexOf('function handleStop'));
  assert.doesNotMatch(handleStart, /stopKioskProcess\(\)/,
    'restart path must not image-name taskkill (it can kill the relaunched kiosk)');
  assert.match(agent, /AbortSignal\.timeout\(8000\)/);
  assert.match(agent, /maybeRediscover/, 'Teacher IP change while PCs stay on');
  assert.match(agent, /discoverServers\(\{ verify: true \}\)/);
});

test('agent lock survives PID reuse and identity writes are atomic', () => {
  const agent = read('services/kiosk-agent/agent.js');
  assert.match(agent, /openSync\(AGENT_LOCK_FILE, 'wx'\)/);
  assert.match(agent, /mtimeMs < 120000/, 'only a fresh lock with a live PID blocks startup');
  assert.match(agent, /writeFileAtomic\(DEVICE_TOKEN_FILE, token, 0o600\)/);
  const main = read('apps/student-kiosk/main.js');
  assert.match(main, /writeFileAtomic\(getDeviceTokenPath\(\), token, 0o600\)/);
  assert.match(main, /code !== 3 \? 5000 : 60000/, 'host retries slowly if the other agent dies');
});

test('windows per-user install: HKCU autostart, no admin, uninstall removes it', () => {
  // perMachine=false: lab accounts are standard users; a per-machine
  // install/update demands elevation nobody can approve, so silent
  // auto-update never lands. Autostart is per installing account
  // (HKCU + login item re-registered on launch), never HKLM.
  const nsh = read('apps/student-kiosk/installer.nsh');
  assert.match(nsh, /WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Proctify Student Kiosk Agent"/);
  assert.doesNotMatch(nsh, /WriteRegStr HKLM/);
  assert.match(nsh, /DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Proctify Student Kiosk Agent"/);
  assert.match(nsh, /schtasks \/Run \/TN "Proctify Student Kiosk Agent"/);
  const pkg = JSON.parse(read('apps/student-kiosk/package.json'));
  assert.strictEqual(pkg.build.nsis.perMachine, false);
  assert.strictEqual(pkg.build.nsis.allowElevation, false);
  assert.strictEqual(pkg.build.nsis.deleteAppDataOnUninstall, false,
    'device identity preserved on uninstall/reinstall');
  const main = read('apps/student-kiosk/main.js');
  assert.match(main, /process\.platform === 'win32'[\s\S]{0,400}setLoginItemSettings/,
    'login item re-registered per account on launch');
});
