const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Native CCTV detector manager: spawns detector/proctify_detector.py
// (Python + OpenCV DNN + YOLOX-Tiny) as a child of the Proctify server.
// No Docker. Camera config (including passwords) is written to the
// child's stdin only — never to a file or process argument.
//
// "Running" is not "detecting": the detector prints a heartbeat line
// every 2s (frames processed, actual fps, person count, last frame /
// last detection). status() surfaces that health plus the last exit
// code and log lines, and an unexpected crash is auto-restarted with
// backoff (never after a teacher presses Stop).
const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const DETECTOR_SCRIPT = process.env.CBT_DETECTOR_SCRIPT
  || path.join(REPO_ROOT, 'detector', 'proctify_detector.py');
const MODEL_PATH = process.env.PROCTIFY_DETECTOR_MODEL
  || path.join(REPO_ROOT, 'detector', 'models', 'yolox_tiny.onnx');
const DETECTOR_HOME = process.env.CBT_DETECTOR_HOME
  || (process.env.CBT_DATA_DIR ? path.join(process.env.CBT_DATA_DIR, 'detector-runtime')
    : path.join(REPO_ROOT, 'detector'));
const VENV_PYTHON = process.platform === 'win32'
  ? path.join(DETECTOR_HOME, '.venv', 'Scripts', 'python.exe')
  : path.join(DETECTOR_HOME, '.venv', 'bin', 'python');
const SETUP_HINT = 'press Start detection on the CCTV page — setup is automatic';

let child = null;
let dyingChild = null;
let startedAt = null;
let lastExit = null;
let logLines = [];
let healthBySlot = {};
let lastHeartbeatAt = null;
let lastStartArgs = null;
let restartCount = 0;
let restartTimer = null;
let nextRestartAt = null;
let startingPromise = null;
let startingGeneration = 0;
let startGeneration = 0; // bumped by stop() to cancel an in-flight start
// Per-process secret shared only with the spawned detector; the webhook
// also accepts CBT_CCTV_WEBHOOK_SECRET for external detectors/Frigate.
const secret = process.env.CBT_CCTV_WEBHOOK_SECRET
  || crypto.randomBytes(24).toString('hex');

// Windows: a backend started from a shell opened before Python was
// installed inherits a stale PATH, so `py`/`python` resolve to nothing
// (or the Store stub) even though winget installed Python 3.12 into
// %LOCALAPPDATA%\Programs\Python\Python312. Worse, winget/elevation can
// install under a DIFFERENT profile than the shell's %LOCALAPPDATA%
// (e.g. C:\Users\Admin\... while the backend runs as another user), so
// probe EVERY profile under C:\Users\*\AppData\Local\Programs\Python,
// own profile first, plus all-users folders and the py launcher by
// full path, before falling back to PATH names.
function windowsKnownPythonCandidates(
  env = process.env, exists = fs.existsSync,
  listDir = (dir) => fs.readdirSync(dir)) {
  const candidates = [];
  const seen = new Set();
  const add = (cmd, prefix = []) => {
    const key = `${cmd} ${prefix.join(' ')}`.toLowerCase();
    if (!cmd || seen.has(key) || !exists(cmd)) return;
    seen.add(key);
    candidates.push([cmd, prefix]);
  };
  const versions = ['312', '311', '313', '310'];
  const pythonRoots = []; // ...\Programs\Python folders, own profile first
  if (env.LOCALAPPDATA) {
    pythonRoots.push(path.win32.join(env.LOCALAPPDATA, 'Programs', 'Python'));
  }
  const usersRoots = new Set();
  if (env.SystemDrive) usersRoots.add(`${env.SystemDrive}\\Users`);
  const ownProfile = /^([A-Za-z]:\\Users)\\/i.exec(env.LOCALAPPDATA || '');
  if (ownProfile) usersRoots.add(ownProfile[1]);
  if (!usersRoots.size) usersRoots.add('C:\\Users');
  for (const usersRoot of usersRoots) {
    let profiles = [];
    try { profiles = listDir(usersRoot) || []; } catch (e) { /* no access */ }
    for (const profile of profiles) {
      const name = typeof profile === 'string' ? profile : profile.name;
      if (!name || /^(public|default|default user|all users)$/i.test(name)) continue;
      pythonRoots.push(path.win32.join(
        usersRoot, name, 'AppData', 'Local', 'Programs', 'Python'));
    }
  }
  const roots = [...pythonRoots];
  if (env.ProgramFiles) roots.push(env.ProgramFiles);
  if (env['ProgramFiles(x86)']) roots.push(env['ProgramFiles(x86)']);
  for (const version of versions) {
    for (const root of roots) {
      add(path.win32.join(root, `Python${version}`, 'python.exe'));
    }
    add(`C:\\Python${version}\\python.exe`);
  }
  const launchers = pythonRoots.map((root) => path.win32.join(root, 'Launcher', 'py.exe'));
  if (env.SystemRoot) launchers.push(path.win32.join(env.SystemRoot, 'py.exe'));
  for (const launcher of launchers) {
    for (const v of ['-3.12', '-3.11', '-3.13', '-3.10', '-3']) {
      add(launcher, [v]);
    }
  }
  return candidates;
}

function pythonCandidates() {
  if (process.env.CBT_PYTHON) return [[process.env.CBT_PYTHON, []]];
  // The setup script installs into detector/.venv, so that interpreter
  // is tried first: it is the one guaranteed to have OpenCV, whatever
  // py/python/python3 happen to resolve to (PATH, Store stub, ...).
  const candidates = [];
  if (fs.existsSync(VENV_PYTHON)) candidates.push([VENV_PYTHON, []]);
  if (process.platform === 'win32') {
    candidates.push(...windowsKnownPythonCandidates());
    // Prefer versions with published OpenCV wheels; `py -3` alone can
    // pick a brand-new Python with no wheel yet.
    for (const v of ['-3.12', '-3.11', '-3.13', '-3.10', '-3']) {
      candidates.push(['py', [v]]);
    }
    candidates.push(['python', []], ['python3', []]);
  } else {
    for (const cmd of ['python3.12', 'python3.11', 'python3.13',
      'python3.10', 'python3', 'python']) {
      candidates.push([cmd, []]);
    }
  }
  return candidates;
}

const PROBE_CODE = 'import json,sys;print(json.dumps('
  + '{"executable":sys.executable,"version":list(sys.version_info[:3])}))';

function runCapture(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let proc;
    try {
      proc = spawn(cmd, args, { windowsHide: true });
    } catch (e) {
      return resolve({ code: null, out, err: String(e && e.message || e) });
    }
    let settled = false;
    const done = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, out, err });
    };
    const timer = setTimeout(() => {
      try { proc.kill(); } catch (e) { /* gone */ }
      done(null);
    }, timeoutMs);
    if (proc.stdout) proc.stdout.on('data', (d) => { out += d; });
    if (proc.stderr) proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', (e) => { err += String(e && e.message || e); done(null); });
    proc.on('close', (code) => done(code));
  });
}

// Reject the Microsoft Store app-execution-alias stub
// (%LOCALAPPDATA%\Microsoft\WindowsApps\python.exe): it is not a real
// Python, prints "Python was not found" and can open the Store. Also
// reject versions without OpenCV wheels.
function probeProblem(probe) {
  if (!probe || !probe.executable) return 'not a working Python 3';
  if (/windowsapps/i.test(probe.executable)) {
    return 'Microsoft Store stub (not a real Python)';
  }
  const [major, minor] = probe.version || [];
  if (major !== 3 || minor < 10 || minor > 13) {
    return `Python ${major}.${minor} is not supported (need 3.10-3.13, prefer 3.12)`;
  }
  return null;
}

async function runCheck(candidate) {
  const [cmd, prefix] = candidate;
  const probeRun = await runCapture(cmd, [...prefix, '-c', PROBE_CODE], 5000);
  let probe = null;
  try {
    probe = JSON.parse(probeRun.out.trim().split('\n').pop());
  } catch (e) { /* not python / stub / missing */ }
  const problem = probeProblem(probe);
  if (problem) return { command: cmd, prefix, usable: false, problem };
  const checkRun = await runCapture(
    cmd, [...prefix, DETECTOR_SCRIPT, '--check'], 15000);
  let env = null;
  try {
    env = JSON.parse(checkRun.out.trim().split('\n').pop());
  } catch (e) { /* detector script failed before printing JSON */ }
  if (!env) {
    return {
      command: cmd, prefix, usable: true, ready: false,
      python: (probe.version || []).join('.'),
      executable: probe.executable,
      error: `Detector check failed: ${(checkRun.err || checkRun.out || 'no output').trim().slice(-300)}`,
    };
  }
  return { command: cmd, prefix, usable: true, ...env };
}

let checkCache = { at: 0, value: null };
let checkInFlight = null;
async function checkEnvironment(force = false) {
  const ttl = checkCache.value && checkCache.value.ready ? 60000 : 15000;
  if (!force && checkCache.value && Date.now() - checkCache.at < ttl) {
    return checkCache.value;
  }
  // One probe at a time: the CCTV page polls every 5s and a probe can
  // spawn several Pythons (5s probe + 15s --check each). Overlapping
  // polls used to stack duplicate probe process trees.
  if (checkInFlight) return checkInFlight;
  checkInFlight = probeEnvironment().finally(() => { checkInFlight = null; });
  return checkInFlight;
}
// Non-blocking variant for page loads: return the last known result
// (or "checking") immediately and refresh in the background, so the
// CCTV page never sits on a skeleton while Python candidates probe.
// Start detection still awaits a forced checkEnvironment().
function checkEnvironmentCached() {
  const ttl = checkCache.value && checkCache.value.ready ? 60000 : 15000;
  if (!checkCache.value || Date.now() - checkCache.at >= ttl) {
    checkEnvironment().catch(() => {});
  }
  if (checkCache.value) return { ...checkCache.value, checking: !!checkInFlight };
  return {
    command: null, python: null, opencv: null, numpy: null,
    model: MODEL_PATH, model_exists: fs.existsSync(MODEL_PATH),
    ready: false, checking: true,
    error: 'Checking Python/detector on this PC…',
  };
}
async function probeEnvironment() {
  // Try every candidate and prefer a READY one: the first Python found
  // (e.g. `py -3`) may lack OpenCV while another (the venv, or
  // `python`) has it. Previously the first answer won and Start
  // failed even though a working Python existed.
  let best = null;
  const problems = [];
  for (const candidate of pythonCandidates()) {
    const value = await runCheck(candidate);
    if (!value.usable) {
      problems.push(`${candidate[0]} ${candidate[1].join(' ')}: ${value.problem}`.trim());
      continue;
    }
    if (value.ready) { best = value; break; }
    const score = (value.opencv ? 2 : 0) + (value.numpy ? 1 : 0)
      + (value.model_ok ? 1 : 0);
    if (!best || score > (best._score || 0)) best = { ...value, _score: score };
  }
  let value = best;
  if (!value) {
    value = {
      command: null, python: null, opencv: null, numpy: null,
      model: MODEL_PATH, model_exists: fs.existsSync(MODEL_PATH),
      ready: false,
      error: 'Python 3.10-3.13 not found yet. '
        + `Press Start detection — setup installs it automatically (${SETUP_HINT}).`
        + (problems.length ? ` (tried: ${problems.slice(0, 4).join('; ')})` : ''),
    };
  } else if (!value.ready && !value.error) {
    if (!value.opencv || !value.numpy) {
      value.error = 'Python found but OpenCV/numpy missing. Run once: '
        + `${SETUP_HINT} (creates services\\detector\\.venv, installs OpenCV, `
        + 'downloads the ~20 MB model).';
    } else if (!value.model_ok) {
      value.error = value.model_exists
        ? 'Detection model file is incomplete/corrupt. Re-run once: '
          + `${SETUP_HINT} (re-downloads and verifies the model).`
        : 'Detection model not downloaded yet. Run once: '
          + `${SETUP_HINT} (~20 MB YOLOX-Tiny, Apache-2.0).`;
    } else if (value.python_supported === false) {
      value.error = `Python ${value.python} is not supported (need `
        + '3.10-3.13, prefer 3.12). Install Python 3.12, then run: '
        + SETUP_HINT;
    }
  }
  if (value) delete value._score;
  checkCache = { at: Date.now(), value };
  return value;
}

function redactLogLine(line) {
  // OpenCV/ffmpeg error output can echo the full camera URL, password
  // included. Never let that reach the CCTV page log.
  return String(line).replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1');
}

function pushLog(chunk) {
  for (const rawLine of String(chunk).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const heartbeat = line.match(/^\[detector\] heartbeat (\{.*\})$/);
    if (heartbeat) {
      try {
        const health = JSON.parse(heartbeat[1]);
        if (health.slot !== undefined && health.slot !== null) {
          healthBySlot[health.slot] = health;
        }
        lastHeartbeatAt = new Date().toISOString();
        continue; // health is shown structured, not as log spam
      } catch (e) { /* fall through to log */ }
    }
    logLines.push(redactLogLine(line));
  }
  logLines = logLines.slice(-100);
}

function health() {
  const now = Date.now() / 1000;
  const cameras = Object.values(healthBySlot)
    .sort((a, b) => (a.slot || 0) - (b.slot || 0))
    .map((cam) => ({
      ...cam,
      lastFrameAgeSeconds: cam.last_frame_at
        ? Math.max(0, Math.round(now - cam.last_frame_at)) : null,
      lastDetectionAgeSeconds: cam.last_detection_at
        ? Math.max(0, Math.round(now - cam.last_detection_at)) : null,
      framesFlowing: !!child && !!cam.last_frame_at
        && now - cam.last_frame_at < 10,
    }));
  const lastFrameAt = cameras.reduce(
    (max, c) => Math.max(max, c.last_frame_at || 0), 0) || null;
  const lastDetectionAt = cameras.reduce(
    (max, c) => Math.max(max, c.last_detection_at || 0), 0) || null;
  return {
    cameras,
    framesFlowing: cameras.some((c) => c.framesFlowing),
    // Both lab cameras watch the same room: summing per-camera
    // counts double-counts every person seen by both. The best
    // single view is the honest room count; per-camera counts
    // stay in `cameras` above.
    personCount: cameras.reduce((max, c) => Math.max(max, c.person_count || 0), 0),
    lastHeartbeatAt,
    lastFrameAt: lastFrameAt ? new Date(lastFrameAt * 1000).toISOString() : null,
    lastDetectionAt: lastDetectionAt
      ? new Date(lastDetectionAt * 1000).toISOString() : null,
  };
}


// One-click setup: CCTV button spawns bundled setup script; faculty
// never opens PowerShell. Runtime venv/model live in writable data dir.
let setupChild = null;
let setupState = { running: false, ok: null, startedAt: null, finishedAt: null, error: null, step: null, logs: [] };
// Setup scripts print "STEP n/4: ..." markers; surface the current
// step in the UI so first-time setup (minutes) never looks frozen.
function setupStepFromLine(line) {
  const m = /^STEP\s+(\d+)\/(\d+):\s*(.+)$/.exec(String(line).trim());
  return m ? { current: Number(m[1]), total: Number(m[2]), label: m[3].trim() } : null;
}
function setupScript() {
  if (process.env.CBT_DETECTOR_SETUP_SCRIPT) return process.env.CBT_DETECTOR_SETUP_SCRIPT;
  const name = process.platform === 'win32' ? 'setup-native-detection.ps1' : 'setup-native-detection.sh';
  const candidates = [
    path.join(REPO_ROOT, 'scripts', name),
    path.join(REPO_ROOT, '..', 'scripts', name),
    path.join(__dirname, '..', '..', '..', '..', 'scripts', name),
  ];
  return candidates.find((x) => fs.existsSync(x)) || candidates[0];
}
// Root cause of "Python found but setup says no Python": the backend
// probe and the setup script searched differently (backend also tries
// the detector venv and its inherited PATH), so they disagreed. Fix:
// probe here first and hand setup the EXACT interpreter found.
async function startSetup() {
  if (setupChild) return { ok: true, alreadyRunning: true, setup: setupState };
  if (child) return { ok: false, error: 'Stop detection before running setup.' };
  const script = setupScript();
  if (!fs.existsSync(script)) return { ok: false, error: `Setup script missing: ${script}` };
  fs.mkdirSync(DETECTOR_HOME, { recursive: true });
  const probed = await checkEnvironment(true).catch(() => null);
  const discovered = (probed && probed.executable) || '';
  const env = { ...process.env, CBT_DETECTOR_HOME: DETECTOR_HOME,
    CBT_DETECTOR_SOURCE: path.dirname(DETECTOR_SCRIPT),
    PROCTIFY_DETECTOR_MODEL: MODEL_PATH,
    ...(discovered ? { CBT_PYTHON: discovered } : {}) };
  const [cmd, args] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile','-ExecutionPolicy','Bypass','-File',script]]
    : ['bash', [script]];
  setupState = { running: true, ok: null, startedAt: new Date().toISOString(), finishedAt: null, error: null, step: { current: 1, total: 4, label: 'Finding Python' }, logs: [] };
  try { setupChild = spawn(cmd, args, { env, windowsHide: true }); }
  catch (e) { setupState = { ...setupState, running:false, ok:false, error:e.message }; return { ok:false, error:e.message }; }
  const collect = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      const clean = redactLogLine(line.trim());
      const step = setupStepFromLine(clean);
      if (step) setupState.step = step;
      setupState.logs.push(clean);
    }
    setupState.logs = setupState.logs.slice(-100);
  };
  setupChild.stdout.on('data', collect); setupChild.stderr.on('data', collect);
  // A hung pip/winget must not spin forever: 15 minutes is generous
  // for Python + OpenCV + model on a slow lab connection.
  const timeoutMs = Number(process.env.CBT_DETECTOR_SETUP_TIMEOUT_MS) || 15 * 60 * 1000;
  let finished = false;
  const timer = setTimeout(() => {
    if (finished || !setupChild) return;
    setupState.error = 'Setup timed out after 15 minutes (slow or blocked download). '
      + 'Check the internet connection, then press Start detection again — it resumes safely.';
    try { setupChild.kill(); } catch (e) { /* gone */ }
    if (process.platform === 'win32' && setupChild.pid) {
      try { spawn('taskkill', ['/pid', String(setupChild.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }); } catch (e) { /* best effort */ }
    }
  }, timeoutMs);
  if (timer.unref) timer.unref();
  const finish = async (code) => {
    if (finished) return; // 'error' and 'close' can both fire
    finished = true;
    clearTimeout(timer);
    setupChild = null;
    setupState = { ...setupState, running:false, ok:code===0, finishedAt:new Date().toISOString(),
      error: code===0 ? null : (setupState.error || setupState.logs.slice(-3).join(' ') || `Setup failed (exit ${code}).`) };
    checkCache = { at:0, value:null };
    await checkEnvironment(true).catch(()=>{});
  };
  setupChild.on('error', (e) => { setupState.error = e.message; finish(null); });
  setupChild.on('close', finish);
  return { ok:true, setup:setupState };
}

function status() {
  return {
    running: !!child,
    stopping: !!dyingChild,
    pid: child ? child.pid : null,
    startedAt,
    lastExit,
    restartCount,
    nextRestartAt,
    model: MODEL_PATH,
    modelExists: fs.existsSync(MODEL_PATH),
    health: health(),
    logs: logLines.slice(-30),
    setup: { ...setupState, logs: setupState.logs.slice(-30) },
  };
}

function restartDelaysMs() {
  const fromEnv = (process.env.CBT_NATIVE_RESTART_DELAYS_MS || '')
    .split(',').map((v) => Number(v)).filter((v) => v >= 0);
  return fromEnv.length ? fromEnv : [2000, 5000, 10000, 20000, 30000];
}

function scheduleRestart() {
  const delays = restartDelaysMs();
  if (restartCount >= delays.length) {
    pushLog(`detector crashed ${restartCount} times; not restarting `
      + 'again. Fix the error above, then press Start detection.');
    nextRestartAt = null;
    return;
  }
  const delay = delays[restartCount];
  restartCount += 1;
  nextRestartAt = new Date(Date.now() + delay).toISOString();
  pushLog(`detector will auto-restart in ${Math.round(delay / 1000)}s `
    + `(attempt ${restartCount}/${delays.length})`);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    nextRestartAt = null;
    if (!child && lastStartArgs) {
      spawnDetector(lastStartArgs).then((result) => {
        if (!result.ok) {
          pushLog(`detector auto-restart failed: ${result.error}`);
          scheduleRestart();
        }
      }).catch((err) => {
        pushLog(`detector auto-restart failed: ${err.message}`);
        scheduleRestart();
      });
    }
  }, delay);
  if (restartTimer.unref) restartTimer.unref();
}

async function spawnDetector(args, generation = startGeneration) {
  const env = await checkEnvironment(true);
  if (generation !== startGeneration) {
    return { ok: false, error: 'Start cancelled by Stop.', environment: env };
  }
  if (!env.command || !env.ready) {
    return { ok: false, error: env.error, environment: env };
  }
  if (dyingChild) {
    // A previous detector is still exiting and may hold the camera.
    await Promise.race([
      new Promise((resolve) => dyingChild.once('close', resolve)),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
  }
  const config = {
    api: args.apiBase,
    secret,
    fps: args.fps || 5,
    expected_people: args.expectedPeople ?? null,
    model: MODEL_PATH,
    cameras: args.cameras,
  };
  const proc = spawn(env.command,
    [...env.prefix, DETECTOR_SCRIPT, '--config-stdin'], {
      windowsHide: true,
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        PYTHONIOENCODING: 'utf-8',
        OPENCV_FFMPEG_CAPTURE_OPTIONS:
          'rtsp_transport;tcp|timeout;5000000',
      },
    });
  child = proc;
  startedAt = new Date().toISOString();
  const startedMs = Date.now();
  healthBySlot = {};
  lastHeartbeatAt = null;
  let settled = false;
  proc.stdout.on('data', pushLog);
  proc.stderr.on('data', pushLog);
  proc.stdin.on('error', (err) => {
    // Child died before reading config (e.g. model load failure);
    // without this handler the EPIPE would crash the backend.
    pushLog(`detector stdin error: ${err.message}`);
  });
  const onExit = (code, signalName, errorMessage) => {
    if (settled) return; // 'error' and 'close' can both fire
    settled = true;
    const intentional = !!proc._proctifyIntentionalStop;
    if (child === proc) child = null;
    if (dyingChild === proc) dyingChild = null;
    if (intentional) {
      lastExit = { code, signal: signalName || null,
        stoppedByTeacher: true, at: new Date().toISOString() };
      pushLog('detector stopped');
      return;
    }
    lastExit = { code, signal: signalName || null,
      error: errorMessage || null, at: new Date().toISOString() };
    pushLog(`detector exited unexpectedly (code ${code}`
      + `${signalName ? `, signal ${signalName}` : ''}`
      + `${errorMessage ? `: ${errorMessage}` : ''})`);
    // A long healthy run earns a fresh restart budget.
    if (Date.now() - startedMs > 60000) restartCount = 0;
    if (lastStartArgs) scheduleRestart();
  };
  proc.on('error', (err) => onExit(null, null, err.message));
  proc.on('close', (code, signalName) => onExit(code, signalName, null));
  try {
    proc.stdin.write(JSON.stringify(config) + '\n');
    proc.stdin.end();
  } catch (err) {
    pushLog(`could not send detector config: ${err.message}`);
  }
  return { ok: true, status: status(), environment: env };
}

async function start(args) {
  if (child) return { ok: true, alreadyRunning: true, status: status() };
  if (startingPromise) {
    // A start cancelled by stop() (camera saved/deleted mid-probe, then
    // restarted with the fresh camera list) must not swallow this
    // start: wait for the cancelled probe to settle, then fall through
    // and spawn with the new args.
    if (startingGeneration === startGeneration) return startingPromise;
    await startingPromise.catch(() => {});
    if (child) return { ok: true, alreadyRunning: true, status: status() };
    if (startingPromise && startingGeneration === startGeneration) {
      return startingPromise; // a concurrent restart already spawned
    }
  }
  if (!args.cameras || !args.cameras.length) {
    return { ok: false, error: 'Save Camera 1 (or 2) first, then start native detection.' };
  }
  // Manual start: cancel any pending auto-restart, fresh budget, and
  // remember args so a crash can restart with the same cameras.
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  nextRestartAt = null;
  restartCount = 0;
  lastExit = null;
  logLines = [];
  lastStartArgs = args;
  startingGeneration = startGeneration;
  startingPromise = spawnDetector(args)
    .finally(() => { startingPromise = null; });
  return startingPromise;
}

function stop() {
  startGeneration += 1; // cancel a start still probing Python
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  nextRestartAt = null;
  lastStartArgs = null; // a teacher stop must never auto-restart
  if (!child) return { ok: true, alreadyStopped: true, status: status() };
  const proc = child;
  child = null;
  dyingChild = proc;
  proc._proctifyIntentionalStop = true;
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
  start, stop, status, startSetup, checkEnvironment, checkEnvironmentCached,
  secret: () => secret,
  MODEL_PATH, DETECTOR_SCRIPT, VENV_PYTHON,
  _test: {
    pythonCandidates, windowsKnownPythonCandidates,
    probeProblem, redactLogLine, pushLog, setupStepFromLine,
  },
};
