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
    assert.match(env.error, /Store|app execution aliases/);
    assert.match(env.error, /setup-native-detection/);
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
