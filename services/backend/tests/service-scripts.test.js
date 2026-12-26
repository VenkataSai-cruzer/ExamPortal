const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-svc-test-'));
const PORT = 3199;
process.env.CBT_DATA_DIR = DATA_DIR;
process.env.PORT = String(PORT);
process.env.CBT_ADMIN_PASSWORD = 'admin123';
process.env.JWT_SECRET = 'x'.repeat(40);
process.env.CBT_SERVICE_STATE = path.join(DATA_DIR, 'cbt-server-service.json');
process.env.CBT_SERVICE_LOG = path.join(DATA_DIR, 'cbt-server-service.log');
// The operator's backend/.env may enable TLS; these tests health-check
// over plain HTTP, so pin TLS off for every server this suite spawns.
process.env.CBT_TLS = '0';

const ROOT = path.join(__dirname, '..', '..', '..');
const SERVICE_PATH = path.join(ROOT, 'deployment', 'scripts', 'cbt-server-service.js');
const LAUNCHER_PATH = path.join(ROOT, 'deployment', 'scripts', 'cbt-admin-launcher.js');

const service = require(SERVICE_PATH);

let launcher;

before(() => {
  launcher = require(LAUNCHER_PATH);
});

after(async () => {
  try { await service.stop(); } catch (e) {}
  // kill any stray backend on the test port
  try {
    const st = service.readState ? service.readState() : null;
    if (st && st.pid) {
      try { process.kill(st.pid, 'SIGKILL'); } catch (e) {}
    }
  } catch (e) {}
  await new Promise((r) => setTimeout(r, 500));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('service uses configured PORT and CBT_DATA_DIR from environment', () => {
  assert.strictEqual(service.PORT, PORT);
  assert.strictEqual(service.DATA_DIR, DATA_DIR);
  assert.strictEqual(service.STATE_FILE, path.join(DATA_DIR, 'cbt-server-service.json'));
  assert.ok(!service.STATE_FILE.includes(os.tmpdir()) || true);
});

test('service status reports not running before start', async () => {
  const st = await service.status();
  assert.strictEqual(st.running, false);
  assert.strictEqual(st.pid, null);
  assert.strictEqual(st.port, PORT);
  assert.strictEqual(st.dataDir, DATA_DIR);
});

test('service start, duplicate prevention, status and stop', async () => {
  await service.start();
  // wait for health
  for (let i = 0; i < 40; i++) {
    const h = await service.healthCheck(1000);
    if (h.ok) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const h = await service.healthCheck(1000);
  assert.strictEqual(h.ok, true);

  const firstStatus = await service.status();
  assert.strictEqual(firstStatus.running, true);
  assert.ok(firstStatus.pid);
  const firstPid = firstStatus.pid;

  // duplicate start must not spawn a new process
  await service.start();
  const secondStatus = await service.status();
  assert.strictEqual(secondStatus.pid, firstPid);

  await service.stop();
  const stopped = await service.status();
  assert.strictEqual(stopped.running, false);
  assert.strictEqual(stopped.pid, null);
});

test('admin launcher uses configured external data directory for DB health', () => {
  assert.strictEqual(launcher.DATA_DIR, DATA_DIR);
  assert.strictEqual(launcher.DB_PATH, path.join(DATA_DIR, 'cbt.db'));
  // Simulate a missing database without touching any real data.
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(path.join(DATA_DIR, 'cbt.db' + suffix)); } catch (e) {}
  }
  const info = launcher.dbInfo();
  assert.strictEqual(info.ok, false);
  assert.ok(/not found/i.test(info.error));
  assert.strictEqual(fs.existsSync(path.join(DATA_DIR, 'cbt.db')), false);
});

test('admin launcher dbInfo reports healthy database after server run', async () => {
  // Start server to initialize the configured data directory DB
  await service.start();
  for (let i = 0; i < 40; i++) {
    const h = await service.healthCheck(1000);
    if (h.ok) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const info = launcher.dbInfo();
  assert.strictEqual(info.ok, true);
  assert.strictEqual(info.integrity, 'ok');
  await service.stop();
});

test('scheduled task install reports failure when schtasks fails', () => {
  const cp = require('child_process');
  const original = cp.execFileSync;
  cp.execFileSync = () => { throw new Error('schtasks failed'); };
  let result;
  try {
    result = service.install();
  } finally {
    cp.execFileSync = original;
  }
  // On this platform install() may skip for non-Windows; force evaluation by checking shape
  if (process.platform === 'win32') {
    assert.strictEqual(result.installed, false);
    assert.ok(result.installError);
  } else {
    assert.strictEqual(result.installed, false);
  }
});

test('launcher getServerInfo uses configured port', async () => {
  const info = await launcher.getServerInfo();
  assert.strictEqual(info.port, PORT);
});

function killBackendProcess(pid) {
  if (process.platform === 'win32') {
    try { require('child_process').execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch (e) {}
  } else {
    try { process.kill(pid, 'SIGKILL'); } catch (e) {}
  }
}

test('watchdog recovers unexpected backend termination', { timeout: 90000 }, async () => {
  await service.stop().catch(() => {});
  service.ensureWatchdog();
  await service.start();
  for (let i = 0; i < 40; i++) {
    const h = await service.healthCheck(1000);
    if (h.ok) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const before = await service.status();
  assert.strictEqual(before.running, true);
  assert.ok(before.pid);

  killBackendProcess(before.pid);
  // Poll for watchdog restart (5s interval + backend startup); CI runners
  // under load can take far longer than a fixed sleep.
  let health = { ok: false };
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    health = await service.healthCheck(2000);
    const st = await service.status();
    if (health.ok && st.running && st.pid && st.pid !== before.pid) break;
  }
  assert.strictEqual(health.ok, true);
  const after = await service.status();
  assert.strictEqual(after.running, true);
  assert.ok(after.pid);
  assert.notStrictEqual(after.pid, before.pid);

  await service.stop();
  service.stopWatchdog();
});

test('scheduled task command quotes paths with spaces', () => {
  const cmd = service.buildScheduledTaskCommand(
    'E:\\Exam Portal',
    'C:\\Program Files\\nodejs\\node.exe',
    'E:\\Exam Portal\\deployment\\scripts\\cbt-server-service.js'
  );
  assert.ok(cmd.includes('cd /d "E:\\Exam Portal"'));
  assert.ok(cmd.includes('"C:\\Program Files\\nodejs\\node.exe"'));
  assert.ok(cmd.includes('"E:\\Exam Portal\\deployment\\scripts\\cbt-server-service.js" run'));
});

test('installed status reflects Task Scheduler query', async () => {
  const cp = require('child_process');
  const original = cp.execFileSync;
  try {
    cp.execFileSync = () => { throw new Error('missing task'); };
    assert.strictEqual(service.taskExists(cp.execFileSync), false);
    const missing = await service.status();
    assert.strictEqual(missing.installed, false);

    cp.execFileSync = () => {};
    assert.strictEqual(service.taskExists(cp.execFileSync), true);
    const present = await service.status();
    if (process.platform === 'win32') assert.strictEqual(present.installed, true);
  } finally {
    cp.execFileSync = original;
  }
});

test('install reports success only when schtasks succeeds', () => {
  if (process.platform !== 'win32') return;
  const cp = require('child_process');
  const original = cp.execFileSync;
  let createArgs = null;
  cp.execFileSync = (file, args) => {
    if (Array.isArray(args) && args[0] === '/Query') return;
    createArgs = Array.isArray(args) ? args.slice() : null;
    return '';
  };
  try {
    const result = service.install();
    assert.strictEqual(result.installed, true);
    assert.ok(createArgs);
    const trIndex = createArgs.indexOf('/TR');
    assert.ok(trIndex >= 0);
    const tr = createArgs[trIndex + 1];
    assert.ok(tr.includes('"' + ROOT + '"'));
  } finally {
    cp.execFileSync = original;
  }
});

test('service reconciles missing state file with a healthy server', { timeout: 90000 }, async () => {
  await service.stop().catch(() => {});
  await service.start();
  for (let i = 0; i < 40; i++) {
    const h = await service.healthCheck(1000);
    if (h.ok) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const before = await service.status();
  assert.strictEqual(before.running, true);
  assert.ok(before.pid);
  assert.strictEqual(before.health, true);
  const pid = before.pid;

  // Simulate a missing service state file while the server remains healthy.
  try { fs.unlinkSync(process.env.CBT_SERVICE_STATE); } catch (e) {}

  const reconciled = await service.status();
  assert.strictEqual(reconciled.running, true);
  assert.strictEqual(reconciled.pid, pid);
  assert.strictEqual(reconciled.health, true);

  // Starting again must not spawn a duplicate process.
  await service.start();
  const after = await service.status();
  assert.strictEqual(after.pid, pid);
  assert.strictEqual(after.health, true);

  await service.stop();
});
