const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeFakePython } = require('./helpers/fakePython');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-native-unit-'));
const FAKE_PYTHON = writeFakePython(TMP);
process.env.CBT_PYTHON = FAKE_PYTHON;
process.env.CBT_NATIVE_RESTART_DELAYS_MS = '100,100,100';
const nativeDetector = require('../src/utils/nativeDetector');

const CAMERAS = [{
  slot: 1, name: 'Camera 1', zone_preset: 'rows',
  url: 'http://user:secretpw@192.168.1.50:8080/video',
}];

async function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return predicate();
}

after(async () => {
  nativeDetector.stop();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(TMP, { recursive: true, force: true });
});

test('probe rejects Microsoft Store stub and unsupported versions', () => {
  const { probeProblem } = nativeDetector._test;
  assert.match(probeProblem({
    executable: 'C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe',
    version: [3, 12, 0],
  }), /Store stub/);
  assert.match(probeProblem({ executable: '/usr/bin/python3.14', version: [3, 14, 0] }),
    /not supported/);
  assert.strictEqual(
    probeProblem({ executable: '/usr/bin/python3.12', version: [3, 12, 1] }), null);
});

test('windows known-path candidates find winget Python312 without PATH', () => {
  const { windowsKnownPythonCandidates } = nativeDetector._test;
  const env = {
    LOCALAPPDATA: 'C:\\Users\\Admin\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    SystemRoot: 'C:\\Windows',
  };
  const installed = new Set([
    'C:\\Users\\Admin\\AppData\\Local\\Programs\\Python\\Python312\\python.exe',
    'C:\\Users\\Admin\\AppData\\Local\\Programs\\Python\\Launcher\\py.exe',
    'C:\\Windows\\py.exe',
  ]);
  const candidates = windowsKnownPythonCandidates(
    env, (p) => installed.has(p));
  // Direct Python312 first, then launcher version pins; nothing that
  // does not exist on disk is probed.
  assert.deepStrictEqual(candidates[0], [
    'C:\\Users\\Admin\\AppData\\Local\\Programs\\Python\\Python312\\python.exe', []]);
  assert.ok(candidates.some(([cmd, prefix]) =>
    cmd.endsWith('Launcher\\py.exe') && prefix[0] === '-3.12'));
  assert.ok(candidates.every(([cmd]) => installed.has(cmd)));
  assert.strictEqual(
    windowsKnownPythonCandidates(env, () => false).length, 0);
});

test('windows candidates search every C:\\Users profile for Python312', () => {
  const { windowsKnownPythonCandidates } = nativeDetector._test;
  // Backend runs as VenkatSai, but winget installed Python under Admin:
  // own %LOCALAPPDATA% has nothing, the other profile must still be found.
  const env = {
    LOCALAPPDATA: 'C:\\Users\\VenkatSai\\AppData\\Local',
    SystemDrive: 'C:',
    SystemRoot: 'C:\\Windows',
  };
  const installed = new Set([
    'C:\\Users\\Admin\\AppData\\Local\\Programs\\Python\\Python312\\python.exe',
    'C:\\Users\\Admin\\AppData\\Local\\Programs\\Python\\Launcher\\py.exe',
  ]);
  const candidates = windowsKnownPythonCandidates(
    env, (p) => installed.has(p),
    (dir) => (dir === 'C:\\Users' ? ['Admin', 'VenkatSai', 'Public', 'Default'] : []));
  assert.deepStrictEqual(candidates[0], [
    'C:\\Users\\Admin\\AppData\\Local\\Programs\\Python\\Python312\\python.exe', []]);
  assert.ok(candidates.some(([cmd, prefix]) =>
    cmd === 'C:\\Users\\Admin\\AppData\\Local\\Programs\\Python\\Launcher\\py.exe'
    && prefix[0] === '-3.12'));
  assert.ok(candidates.every(([cmd]) => installed.has(cmd)));
  // Unreadable C:\Users (no permission) must not throw.
  assert.strictEqual(windowsKnownPythonCandidates(
    env, () => false, () => { throw new Error('EPERM'); }).length, 0);
});

test('setup + final-batch scripts search all profiles and verify served build', () => {
  const repo = path.join(__dirname, '..', '..', '..');
  const setup = fs.readFileSync(
    path.join(repo, 'scripts', 'setup-native-detection.ps1'), 'utf8');
  assert.match(setup, /Get-ChildItem -LiteralPath \$usersRoot -Directory/);
  assert.match(setup, /AppData\\Local\\Programs\\Python/);
  const batch = fs.readFileSync(
    path.join(repo, 'scripts', 'final-batch.ps1'), 'utf8');
  // Kills ALL node owners on 3000 (loop + taskkill tree), twice:
  // before install and before start.
  assert.match(batch, /function Stop-BackendOnPort3000/);
  assert.match(batch, /taskkill\.exe \/PID \$ownerId \/T \/F/);
  assert.ok((batch.match(/Stop-BackendOnPort3000/g) || []).length >= 3);
  // Served build must match the new dist hash + downloadAuthenticated
  // markers + backend version, else kill/restart/re-verify.
  assert.match(batch, /function Test-ServedBuildIsCurrent/);
  assert.match(batch, /content-disposition/);
  assert.match(batch, /Export failed/);
  assert.match(batch, /stale build served/);
});

test('log redaction strips camera credentials', () => {
  const { redactLogLine } = nativeDetector._test;
  const line = redactLogLine(
    '[detector] cannot open rtsp://admin:secretpw@192.168.1.64:554/x');
  assert.ok(!line.includes('secretpw'));
  assert.ok(line.includes('192.168.1.64:554'));
});

test('checkEnvironment reports the Store stub as no usable Python', async () => {
  process.env.FAKE_PY_EXECUTABLE =
    'C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe';
  try {
    const env = await nativeDetector.checkEnvironment(true);
    assert.strictEqual(env.command, null);
    assert.strictEqual(env.ready, false);
    assert.match(env.error, /automatically/);
    assert.match(env.error, /Start detection/);
  } finally {
    delete process.env.FAKE_PY_EXECUTABLE;
  }
});

test('checkEnvironment dedupes probes; cached variant never blocks page load', async () => {
  const [a, b] = await Promise.all([
    nativeDetector.checkEnvironment(true), nativeDetector.checkEnvironment(true)]);
  assert.strictEqual(a, b); // one shared probe, not stacked Python trees
  const cached = nativeDetector.checkEnvironmentCached();
  assert.strictEqual(typeof cached.checking, 'boolean');
  assert.strictEqual(cached.ready, a.ready);
});

test('start spawns detector, heartbeat health flows, stop does not restart', async () => {
  const result = await nativeDetector.start({
    cameras: CAMERAS, fps: 5, expectedPeople: 1,
    apiBase: 'http://127.0.0.1:3000',
  });
  assert.strictEqual(result.ok, true);
  assert.ok(await waitFor(() => nativeDetector.status().health.framesFlowing),
    'heartbeat should mark frames flowing');
  const status = nativeDetector.status();
  assert.strictEqual(status.running, true);
  assert.strictEqual(status.health.personCount, 1);
  assert.strictEqual(status.health.cameras[0].fps_actual, 5);
  assert.ok(status.health.lastDetectionAt);
  // Config URL echoed by the child must be redacted in the UI log.
  assert.ok(status.logs.some((l) => l.includes('/video')));
  assert.ok(!status.logs.some((l) => l.includes('secretpw')));

  nativeDetector.stop();
  assert.ok(await waitFor(() => !nativeDetector.status().running
    && !nativeDetector.status().stopping));
  await new Promise((r) => setTimeout(r, 400));
  assert.strictEqual(nativeDetector.status().running, false,
    'teacher stop must never auto-restart');
  assert.strictEqual(nativeDetector.status().lastExit.stoppedByTeacher, true);
});

test('unexpected crash auto-restarts with backoff and recovers', async () => {
  const counter = path.join(TMP, 'spawns.txt');
  process.env.FAKE_PY_COUNTER = counter;
  try {
    const result = await nativeDetector.start({
      cameras: CAMERAS, fps: 5, expectedPeople: 1,
      apiBase: 'http://127.0.0.1:3000',
    });
    assert.strictEqual(result.ok, true);
    assert.ok(await waitFor(() => {
      const s = nativeDetector.status();
      return s.running && s.restartCount >= 1 && s.health.framesFlowing;
    }), 'detector should auto-restart after crash and flow again');
    const status = nativeDetector.status();
    assert.strictEqual(status.lastExit.code, 3);
    assert.ok(status.logs.some((l) => /auto-restart/.test(l)));
  } finally {
    nativeDetector.stop();
    delete process.env.FAKE_PY_COUNTER;
    await waitFor(() => !nativeDetector.status().stopping);
  }
});

test('setup step markers parse for UI progress', () => {
  const { setupStepFromLine } = nativeDetector._test;
  assert.deepStrictEqual(
    setupStepFromLine('STEP 3/4: Installing OpenCV + numpy (one-time)'),
    { current: 3, total: 4, label: 'Installing OpenCV + numpy (one-time)' });
  assert.strictEqual(setupStepFromLine('Collecting numpy'), null);
});

test('setup scripts self-heal: winget full path, pip retry, half-venv, step markers', () => {
  const repo = path.join(__dirname, '..', '..', '..');
  const ps1 = fs.readFileSync(
    path.join(repo, 'scripts', 'setup-native-detection.ps1'), 'utf8');
  assert.match(ps1, /Microsoft\\WindowsApps\\winget\.exe/);
  assert.match(ps1, /--retries 5 --timeout 60/);
  assert.match(ps1, /force-reinstall/);
  assert.match(ps1, /STEP 1\/4: Finding Python/);
  assert.match(ps1, /STEP 4\/4:/);
  const sh = fs.readFileSync(
    path.join(repo, 'scripts', 'setup-native-detection.sh'), 'utf8');
  assert.match(sh, /--retries 5 --timeout 60/);
  assert.match(sh, /STEP 3\/4:/);
  const ui = fs.readFileSync(path.join(
    repo, 'apps', 'teacher', 'src', 'pages', 'admin', 'CCTV.tsx'), 'utf8');
  // A previous failed setup must not cancel a new run's auto-start.
  assert.match(ui, /setupClickedAt/);
  assert.match(ui, /step \$\{native\.setup\.step/);
});

test('one-time CCTV: detection auto-resumes on backend start, Stop respected', () => {
  const repo = path.join(__dirname, '..', '..', '..');
  const route = fs.readFileSync(
    path.join(repo, 'services', 'backend', 'src', 'routes', 'cctv.js'), 'utf8');
  assert.match(route, /resumeNativeDetection/);
  assert.match(route, /native_enabled/);
  assert.match(route, /setNativeEnabled\(true\)/);
  assert.match(route, /setNativeEnabled\(false\)/);
  const server = fs.readFileSync(
    path.join(repo, 'services', 'backend', 'src', 'server.js'), 'utf8');
  assert.match(server, /resumeNativeDetection\(PORT\)/);
  const ui = fs.readFileSync(path.join(
    repo, 'apps', 'teacher', 'src', 'pages', 'admin', 'CCTV.tsx'), 'utf8');
  assert.match(ui, /Start detection automatically when Teacher opens/);
  assert.match(ui, /Camera offline — retrying automatically/);
});
