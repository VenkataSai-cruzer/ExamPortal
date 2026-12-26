// CBT Server service controller.
// Provides start / stop / restart / status / install / uninstall for the
// CBT server (Node/Express backend + Socket.IO), independent of any terminal.
// On Windows, `install` also registers a logon scheduled task so the server
// starts when Windows boots. A watchdog restarts the backend process if it
// crashes ("automatically restarts after an unexpected crash").
//
// Configuration is loaded from services/backend/.env BEFORE PORT/CBT_DATA_DIR are read.
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SERVER_ENTRY = path.join(ROOT, 'services', 'backend', 'src', 'server.js');
const BACKEND_DIR = path.join(ROOT, 'services', 'backend');
const BACKEND_ENV = path.join(BACKEND_DIR, '.env');

// Load services/backend/.env before reading any configuration. This keeps PORT and
// CBT_DATA_DIR aligned with the server process that will be spawned.
function loadBackendEnv() {
  const candidates = [
    path.join(BACKEND_DIR, 'node_modules', 'dotenv'),
    'dotenv',
  ];
  for (const mod of candidates) {
    try {
      require(mod).config({ path: BACKEND_ENV, override: false });
      return;
    } catch (e) {
      // try next candidate
    }
  }
}
loadBackendEnv();

const DATA_DIR = process.env.CBT_DATA_DIR || path.join(BACKEND_DIR, 'data');
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {}

const PORT = parseInt(process.env.PORT || '3000', 10);
const STATE_FILE = process.env.CBT_SERVICE_STATE || path.join(DATA_DIR, 'cbt-server-service.json');
const LOG_FILE = process.env.CBT_SERVICE_LOG || path.join(DATA_DIR, 'cbt-server-service.log');
try { fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true }); } catch (e) {}
try { fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true }); } catch (e) {}

let child = null;
let watchdog = null;
let serviceInstalled = false;
let stopping = false;
let managed = false; // true when this controller is responsible for crash recovery

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) { return null; }
}
function writeState(state) {
  try {
    if (state === null) {
      try { fs.unlinkSync(STATE_FILE); } catch (e) {}
    } else {
      fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
    }
  } catch (e) {}
}

function backendPid() {
  const st = readState();
  if (!st || !st.pid) return null;
  return st.pid;
}

function isPidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) {
    return e.code === 'EPERM';
  }
}

function localAddressPort(addr) {
  if (!addr) return '';
  const idx = String(addr).lastIndexOf(':');
  return idx >= 0 ? String(addr).slice(idx + 1) : '';
}

function findListeningPid(port) {
  const target = String(port);
  if (process.platform === 'win32') {
    try {
      const out = require('child_process').execFileSync('netstat.exe', ['-ano', '-p', 'tcp'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
      });
      const lines = String(out).split(/\r?\n/);
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 5) continue;
        if (parts[0].toUpperCase() !== 'TCP') continue;
        if (!parts[3].toUpperCase().includes('LISTEN')) continue;
        if (localAddressPort(parts[1]) !== target) continue;
        const pid = parts[parts.length - 1];
        if (/^\d+$/.test(pid)) return Number(pid);
      }
    } catch (e) {}
    return null;
  }
  // Linux: /proc/net/tcp lists listening sockets with their inode;
  // map the inode back to a process via /proc/<pid>/fd symlinks.
  // (Reading /proc/<pid>/net/tcp per process is wrong: it is the same
  // network-namespace table for every process.)
  try {
    const fs = require('fs');
    const hexPort = Number(port).toString(16).toUpperCase().padStart(4, '0');
    const inodes = new Set();
    for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
      let content;
      try { content = fs.readFileSync(file, 'utf8'); } catch (e) { continue; }
      for (const line of content.split(/\r?\n/)) {
        const cols = line.trim().split(/\s+/);
        if (cols.length < 10) continue;
        const localPort = (cols[1] || '').split(':')[1] || '';
        if (localPort.toUpperCase() === hexPort && (cols[3] || '').toUpperCase() === '0A') {
          inodes.add(cols[9]);
        }
      }
    }
    if (!inodes.size) return null;
    for (const entry of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      let fds;
      try { fds = fs.readdirSync('/proc/' + entry + '/fd'); } catch (e) { continue; }
      for (const fd of fds) {
        try {
          const link = fs.readlinkSync('/proc/' + entry + '/fd/' + fd);
          const m = /^socket:\[(\d+)\]$/.exec(link);
          if (m && inodes.has(m[1])) return Number(entry);
        } catch (e) {}
      }
    }
  } catch (e) {}
  return null;
}

function getProcessCommandLine(pid) {
  if (!pid) return '';
  if (process.platform === 'win32') {
    try {
      const out = require('child_process').execFileSync('powershell.exe', [
        '-NoProfile', '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`,
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
      return String(out || '').trim();
    } catch (e) {
      return '';
    }
  }
  try {
    return require('fs').readFileSync('/proc/' + pid + '/cmdline', 'utf8').replace(/\0/g, ' ').trim();
  } catch (e) {
    return '';
  }
}

function isCbServerProcess(pid) {
  const cmd = getProcessCommandLine(pid).toLowerCase();
  return !!cmd && cmd.includes('server.js');
}

async function reconcileState() {
  const st = readState();
  if (st && st.pid && isPidAlive(st.pid)) {
    return;
  }
  // Stale or missing state: never terminate anything. Reconcile only when the
  // configured port is healthy and the listener is identifiable as this server.
  const healthy = await isHealthy();
  if (!healthy) {
    if (st && st.pid && !isPidAlive(st.pid)) writeState(null);
    return;
  }
  const pid = findListeningPid(PORT);
  if (pid && isCbServerProcess(pid)) {
    writeState({
      pid,
      started_at: new Date().toISOString(),
      port: PORT,
      dataDir: DATA_DIR,
      managed: false,
      reconciled: true,
    });
  }
}

function backendRunning() {
  const pid = backendPid();
  return !!pid && isPidAlive(pid);
}

function killPid(pid, force) {
  if (!pid) return false;
  try {
    process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
    return true;
  } catch (e) {
    if (process.platform === 'win32') {
      try {
        require('child_process').execFileSync('taskkill.exe', ['/PID', String(pid), '/T'].concat(force ? ['/F'] : []), { stdio: 'ignore' });
        return true;
      } catch (e2) {}
    }
    return false;
  }
}

function waitForHealth(timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = async () => {
      if (Date.now() - started > timeoutMs) return resolve(false);
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/api/health`);
        if (res.ok) return resolve(true);
      } catch (e) { /* not up yet */ }
      await sleep(500);
      check();
    };
    check();
  });
}

async function isHealthy() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/health`);
    return res.ok;
  } catch (e) {
    return false;
  }
}

async function healthCheck(timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 2000);
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: controller.signal });
    clearTimeout(timer);
    let data = null;
    try { data = await res.json(); } catch (e) {}
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, status: 0, error: e && e.message ? e.message : String(e) };
  }
}

async function start() {
  await reconcileState();
  // Prevent duplicate backend processes: never spawn if one is already answering.
  if (await isHealthy()) {
    console.log('CBT server is already responding on port ' + PORT + ' (not starting a duplicate).');
    return statusSync();
  }

  const existingPid = backendPid();
  if (existingPid && isPidAlive(existingPid)) {
    console.log('CBT server is already running (pid ' + existingPid + ').');
    return statusSync();
  }
  if (existingPid && !isPidAlive(existingPid)) {
    writeState(null);
  }

  stopping = false;
  managed = true;

  return new Promise((resolve) => {
    let logFd = null;
    try {
      logFd = fs.openSync(LOG_FILE, 'a');
    } catch (e) {
      logFd = null;
    }
    const p = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: BACKEND_DIR,
      detached: true,
      stdio: ['ignore', logFd !== null ? logFd : 'ignore', logFd !== null ? logFd : 'ignore'],
      env: { ...process.env, PORT: String(PORT), CBT_DATA_DIR: DATA_DIR },
    });
    if (logFd !== null) {
      try { fs.closeSync(logFd); } catch (e) {}
    }
    p.unref();

    p.on('error', (err) => {
      console.error('CBT server process failed to start: ' + (err && err.message ? err.message : err));
    });
    p.on('exit', (code, signal) => {
      console.log('CBT server process exited (code ' + code + ', signal ' + signal + ').');
      const st = readState();
      if (!st || st.pid !== p.pid) {
        child = null;
        return;
      }
      if (stopping) {
        // Intentional shutdown: clear recovery state.
        writeState(null);
      } else {
        // Unexpected crash: preserve recovery state so the watchdog can restart.
        writeState({
          ...st,
          pid: null,
          crashed_at: new Date().toISOString(),
          exitCode: code,
          signal: signal,
          managed: true,
        });
      }
      child = null;
    });

    writeState({ pid: p.pid, started_at: new Date().toISOString(), port: PORT, dataDir: DATA_DIR, managed: true });
    child = p;
    console.log('CBT server starting (pid ' + p.pid + ')...');

    waitForHealth(20000).then((ok) => {
      if (ok) console.log('CBT server is healthy on port ' + PORT + '.');
      else console.log('CBT server did not become healthy within 20s (check ' + LOG_FILE + ').');
      resolve(statusSync());
    });
  });
}

async function stop() {
  stopping = true;
  await reconcileState();
  const pid = backendPid();
  if (!pid) {
    if (await isHealthy()) {
      console.log('CBT server is responding but is not tracked by this service manager; not terminating it.');
      stopping = false;
      return status();
    }
    console.log('CBT server is not running.');
    writeState(null);
    stopping = false;
    return statusSync();
  }
  if (!isPidAlive(pid)) {
    console.log('CBT server process is not alive (stale pid ' + pid + ').');
    writeState(null);
    stopping = false;
    return statusSync();
  }

  console.log('Stopping CBT server (pid ' + pid + ')...');
  killPid(pid, false);

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && isPidAlive(pid)) {
    await sleep(250);
  }
  if (isPidAlive(pid)) {
    console.log('CBT server did not exit after SIGTERM; forcing kill (pid ' + pid + ').');
    killPid(pid, true);
    await sleep(500);
  }
  writeState(null);
  child = null;
  stopping = false;
  console.log('CBT server stopped.');
  return statusSync();
}

async function restart() {
  await stop();
  await sleep(500);
  stopping = false;
  managed = true;
  await reconcileState();
  return start();
}

function taskExists(execFileSyncImpl) {
  const exec = execFileSyncImpl || require('child_process').execFileSync;
  // Platform guard only for the real schtasks.exe; injected impls (tests)
  // run anywhere.
  if (process.platform !== 'win32' && !execFileSyncImpl) return false;
  try {
    exec('schtasks.exe', ['/Query', '/TN', 'CBT Server'], { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

function buildScheduledTaskCommand(root, nodePath, scriptPath) {
  // Quote every path so Windows Task Scheduler handles spaces such as
  // "E:\Exam Portal" correctly.
  return 'cmd.exe /c cd /d "' + root + '" && "' + nodePath + '" "' + scriptPath + '" run';
}

function statusSync() {
  const pid = backendPid();
  const running = !!pid && isPidAlive(pid);
  return {
    running,
    pid: pid || null,
    port: PORT,
    entry: SERVER_ENTRY,
    dataDir: DATA_DIR,
    stateFile: STATE_FILE,
    logFile: LOG_FILE,
    installed: taskExists(),
    watchdog: !!watchdog,
  };
}

async function status() {
  await reconcileState();
  const base = statusSync();
  const health = await healthCheck(1500);
  return { ...base, health: health.ok, healthDetail: health.data || health.error || null };
}

function install() {
  if (process.platform !== 'win32') {
    console.log('Not Windows - skipping scheduled task install.');
    serviceInstalled = false;
    return { ...statusSync(), installed: false, installError: 'Not Windows' };
  }
  const taskName = 'CBT Server';
  const nodePath = process.execPath;
  const scriptPath = path.join(__dirname, 'cbt-server-service.js');
  // Start from the project root so the service can resolve paths and load services/backend/.env.
  const taskCommand = buildScheduledTaskCommand(ROOT, nodePath, scriptPath);
  try {
    require('child_process').execFileSync('schtasks.exe', ['/Create', '/TN', taskName, '/TR', taskCommand, '/SC', 'ONSTART', '/RL', 'HIGHEST', '/F'], { stdio: 'pipe' });
    serviceInstalled = true;
    console.log('Scheduled task created: ' + taskName);
    return { ...statusSync(), installed: true };
  } catch (e) {
    serviceInstalled = false;
    const detail = (e && (e.stderr || e.stdout)) ? String(e.stderr || e.stdout).trim() : (e && e.message ? e.message : String(e));
    console.error('Scheduled task creation failed: ' + detail);
    return { ...statusSync(), installed: false, installError: detail };
  }
}

function uninstall() {
  if (process.platform !== 'win32') {
    console.log('Not Windows - nothing to uninstall.');
    return;
  }
  try {
    require('child_process').execFileSync('schtasks.exe', ['/Delete', '/TN', 'CBT Server', '/F'], { stdio: 'ignore' });
    console.log('Scheduled task deleted.');
  } catch (e) {
    console.warn('Scheduled task deletion failed or task did not exist: ' + (e && e.message ? e.message : e));
  }
}

async function watchdogCheck() {
  if (stopping) return;
  const st = readState();
  if (!st) return;
  if (st.managed !== true && !taskExists() && !managed) return;
  const pid = st.pid;
  if (pid && isPidAlive(pid)) return;
  // Avoid duplicate starts if the backend is already answering.
  if (await isHealthy()) return;
  console.log('CBT server process not running - restarting watchdog.');
  managed = true;
  try { await start(); } catch (e) { console.error('Watchdog restart failed:', e && e.message ? e.message : e); }
}

function ensureWatchdog() {
  if (watchdog) return;
  watchdog = setInterval(() => {
    watchdogCheck().catch((e) => console.error('Watchdog check failed:', e && e.message ? e.message : e));
  }, 5000);
  if (typeof watchdog.unref === 'function') watchdog.unref();
}

function stopWatchdog() {
  if (watchdog) { clearInterval(watchdog); watchdog = null; }
}

function init() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {}
  ensureWatchdog();
}

function run() {
  managed = true;
  init();
  start().then(() => {
    console.log('CBT server service running in foreground (watchdog active).');
  }).catch((e) => console.error(e));
  const shutdown = (signal) => {
    console.log('Received ' + signal + '; shutting down service...');
    stopping = true;
    stop().finally(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  if (process.platform === 'win32') process.on('SIGBREAK', () => shutdown('SIGBREAK'));
  setInterval(() => {}, 60000);
}

module.exports = { start, stop, restart, status, statusSync, install, uninstall, init, run, ensureWatchdog, stopWatchdog, backendRunning, healthCheck, taskExists, buildScheduledTaskCommand, findListeningPid, getProcessCommandLine, isCbServerProcess, reconcileState, PORT, DATA_DIR, STATE_FILE, LOG_FILE, ROOT };
if (require.main === module) {
  const cmd = process.argv[2];
  init();
  switch (cmd) {
    case 'run': run(); break;
    case 'start': start().then(() => process.exit(0)).catch(() => process.exit(1)); break;
    case 'stop': stop().then(() => process.exit(0)).catch(() => process.exit(1)); break;
    case 'restart': restart().then(() => process.exit(0)).catch(() => process.exit(1)); break;
    case 'status': status().then((s) => { console.log(JSON.stringify(s, null, 2)); process.exit(0); }).catch(() => process.exit(1)); break;
    case 'install': {
      const r = install();
      console.log(JSON.stringify(r, null, 2));
      process.exit(r && r.installed === false && process.platform === 'win32' ? 1 : 0);
      break;
    }
    case 'uninstall': uninstall(); break;
    default:
      console.log('Usage: node cbt-server-service.js start|stop|restart|status|install|uninstall|run');
  }
}
