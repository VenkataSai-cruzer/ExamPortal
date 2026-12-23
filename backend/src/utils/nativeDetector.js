const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Native CCTV detector manager: spawns detector/proctify_detector.py
// (Python + OpenCV DNN + YOLOX-Tiny) as a child of the Proctify server.
// No Docker. Camera config (including passwords) is written to the
// child's stdin only — never to a file or process argument.
const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const DETECTOR_SCRIPT = process.env.CBT_DETECTOR_SCRIPT
  || path.join(REPO_ROOT, 'detector', 'proctify_detector.py');
const MODEL_PATH = process.env.PROCTIFY_DETECTOR_MODEL
  || path.join(REPO_ROOT, 'detector', 'models', 'yolox_tiny.onnx');

let child = null;
let startedAt = null;
let lastExit = null;
let logLines = [];
// Per-process secret shared only with the spawned detector; the webhook
// also accepts CBT_CCTV_WEBHOOK_SECRET for external detectors/Frigate.
const secret = process.env.CBT_CCTV_WEBHOOK_SECRET
  || crypto.randomBytes(24).toString('hex');

function pythonCandidates() {
  if (process.env.CBT_PYTHON) return [[process.env.CBT_PYTHON, []]];
  if (process.platform === 'win32') {
    return [['py', ['-3']], ['python', []], ['python3', []]];
  }
  return [['python3', []], ['python', []]];
}

function runCheck(candidate) {
  return new Promise((resolve) => {
    const [cmd, prefix] = candidate;
    let out = '';
    let proc;
    try {
      proc = spawn(cmd, [...prefix, DETECTOR_SCRIPT, '--check'],
        { windowsHide: true });
    } catch (e) {
      return resolve(null);
    }
    const timer = setTimeout(() => { try { proc.kill(); } catch (e) {} resolve(null); }, 8000);
    proc.stdout.on('data', (d) => { out += d; });
    proc.on('error', () => { clearTimeout(timer); resolve(null); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve(null);
      try {
        resolve({ command: cmd, prefix, ...JSON.parse(out.trim().split('\n').pop()) });
      } catch (e) { resolve(null); }
    });
  });
}

let checkCache = { at: 0, value: null };
async function checkEnvironment(force = false) {
  if (!force && checkCache.value && Date.now() - checkCache.at < 30000) {
    return checkCache.value;
  }
  let value = null;
  for (const candidate of pythonCandidates()) {
    value = await runCheck(candidate);
    if (value) break;
  }
  if (!value) {
    value = {
      command: null, python: null, opencv: null, numpy: null,
      model: MODEL_PATH, model_exists: fs.existsSync(MODEL_PATH), ready: false,
      error: 'Python 3 not found. Install Python 3.11+ (python.org, tick "Add to PATH"), then run scripts\\setup-native-detection.ps1 once.',
    };
  } else if (!value.opencv || !value.numpy) {
    value.error = 'Python found but OpenCV/numpy missing. Run scripts\\setup-native-detection.ps1 once (installs detector/requirements.txt + downloads the model).';
  } else if (!value.model_exists) {
    value.error = 'Detection model not downloaded yet. Run scripts\\setup-native-detection.ps1 once (~20 MB YOLOX-Tiny, Apache-2.0), or python detector/proctify_detector.py --download-model.';
  }
  checkCache = { at: Date.now(), value };
  return value;
}

function status() {
  return {
    running: !!child,
    pid: child ? child.pid : null,
    startedAt,
    lastExit,
    model: MODEL_PATH,
    modelExists: fs.existsSync(MODEL_PATH),
    logs: logLines.slice(-20),
  };
}

function pushLog(chunk) {
  const lines = String(chunk).split(/\r?\n/).filter(Boolean);
  logLines = [...logLines, ...lines].slice(-100);
}

async function start({ cameras, fps, expectedPeople, apiBase }) {
  if (child) return { ok: true, alreadyRunning: true, status: status() };
  if (!cameras || !cameras.length) {
    return { ok: false, error: 'Save Camera 1 (or 2) first, then start native detection.' };
  }
  const env = await checkEnvironment(true);
  if (!env.command) return { ok: false, error: env.error, environment: env };
  if (!env.ready) return { ok: false, error: env.error, environment: env };
  const config = {
    api: apiBase,
    secret,
    fps: fps || 5,
    expected_people: expectedPeople ?? null,
    model: MODEL_PATH,
    cameras,
  };
  child = spawn(env.command, [...env.prefix, DETECTOR_SCRIPT, '--config-stdin'],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  startedAt = new Date().toISOString();
  lastExit = null;
  logLines = [];
  child.stdout.on('data', pushLog);
  child.stderr.on('data', pushLog);
  child.on('error', (err) => {
    pushLog(`spawn error: ${err.message}`);
    lastExit = { code: null, error: err.message, at: new Date().toISOString() };
    child = null;
  });
  child.on('close', (code) => {
    lastExit = { code, at: new Date().toISOString() };
    pushLog(`detector exited (code ${code})`);
    child = null;
  });
  child.stdin.write(JSON.stringify(config) + '\n');
  child.stdin.end();
  return { ok: true, status: status(), environment: env };
}

function stop() {
  if (!child) return { ok: true, alreadyStopped: true, status: status() };
  const proc = child;
  child = null;
  try { proc.kill(); } catch (e) { /* already gone */ }
  // Windows: ensure the whole tree is gone if it ignores SIGTERM.
  if (process.platform === 'win32' && proc.pid) {
    try {
      spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'],
        { windowsHide: true, stdio: 'ignore' });
    } catch (e) { /* best effort */ }
  }
  lastExit = { code: null, stoppedByTeacher: true, at: new Date().toISOString() };
  return { ok: true, status: status() };
}

module.exports = {
  start, stop, status, checkEnvironment,
  secret: () => secret,
  MODEL_PATH, DETECTOR_SCRIPT,
};
