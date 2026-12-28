// CBT Kiosk Agent - background Node process for student lab PCs.
// Responsibilities:
//  - load/create configuration (serverUrl, kiosk executable path)
//  - create or load a unique device identity and its device token
//  - register with the server (device must then be approved by staff)
//  - connect a Socket.IO socket and identify with the device token
//  - heartbeat (authenticated with the device token)
//  - launch/kill the Electron kiosk on authorized kiosk:start / kiosk:stop commands
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, exec } = require('child_process');
// Teacher serves HTTPS with a self-signed lab certificate; this agent
// only ever talks to that discovered lab server, so accept its cert.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

// Config/identity home per OS: %APPDATA%\cbt-agent on Windows,
// ~/.config/cbt-agent on Linux (XDG), ~/cbt-agent elsewhere.
const CFG_DIR = process.env.CBT_AGENT_HOME || (process.platform === 'win32'
  ? path.join(process.env.APPDATA || os.homedir(), 'cbt-agent')
  : process.platform === 'linux'
    ? path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'cbt-agent')
    : path.join(os.homedir(), 'cbt-agent'));
const CONFIG_FILE = path.join(CFG_DIR, 'config.json');
const DEVICE_ID_FILE = path.join(CFG_DIR, 'device-id.txt');
const DEVICE_TOKEN_FILE = path.join(CFG_DIR, 'device-token.txt');
const AGENT_LOCK_FILE = path.join(CFG_DIR, 'agent.lock');
const LOG_FILE = path.join(CFG_DIR, 'agent.log');
const STATUS_FILE = path.join(CFG_DIR, 'status.json');
// Hosted mode passes the real path via CBT_KIOSK_EXE; this default only
// matters for a standalone agent. Linux .deb installs to /opt/<Product>/
// with linux.executableName from apps/student-kiosk/package.json.
const DEFAULT_KIOSK_EXE = process.platform === 'win32'
  ? 'C:\\Program Files\\Proctify Student Kiosk\\Proctify Student Kiosk.exe'
  : '/opt/Proctify Student Kiosk/proctify-student-kiosk';

const ENV_KIOSK_EXE = process.env.CBT_KIOSK_EXE || null;

function log() {
  try {
    const line = `[${new Date().toISOString()}] ${[...arguments].join(' ')}`;
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch (e) { /* never fail because logging failed */ }
}

// Identity/config/status writes must survive a lab power cut mid-write:
// write a temp file and rename over the target, never truncate in place
// (a torn device-token.txt silently un-registers an approved PC).
function writeFileAtomic(file, content, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, mode ? { encoding: 'utf8', mode } : 'utf8');
  fs.renameSync(tmp, file);
  if (mode) { try { fs.chmodSync(file, mode); } catch (e) {} }
}

// Every Teacher request gets a hard timeout: a hung fetch (Teacher PC
// off, IP now black-holed) otherwise stalls registration/heartbeat for
// minutes and Start/Stop commands never arrive.
// Connection reuse: one keep-alive pool to the Teacher so heartbeat,
// acks and preload share TLS/TCP instead of a fresh handshake each
// time (30 PCs handshaking at once is part of the lobby-open load).
try {
  const { Agent, setGlobalDispatcher } = require('undici');
  setGlobalDispatcher(new Agent({
    connections: 4, keepAliveTimeout: 30000, keepAliveMaxTimeout: 60000,
    connect: { rejectUnauthorized: false },
  }));
} catch (e) { /* older Node without undici export: default pool */ }
function fetchTeacher(url, options = {}) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(8000) });
}

// Hostname reported to Teacher. CBT_AGENT_HOSTNAME exists for the
// virtual lab simulation (many virtual PCs on one host must register
// as distinct lab PCs, not merge into one hostname+IP identity);
// real PCs leave it unset and report their real hostname.
const AGENT_HOSTNAME = process.env.CBT_AGENT_HOSTNAME || os.hostname();

// Visible status for the Student Kiosk window: double-clicking the app
// must always show what this PC is doing (searching / waiting for
// approval / ready), never a silent nothing.
let agentStatus = { state: 'starting', message: 'Starting…', serverUrl: null, approved: null, systemNumber: null };
function writeStatus(patch) {
  agentStatus = { ...agentStatus, ...patch, hostname: AGENT_HOSTNAME, updatedAt: new Date().toISOString() };
  try { writeFileAtomic(STATUS_FILE, JSON.stringify(agentStatus, null, 2)); } catch (e) {}
}

function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (e) { return null; }
}

// Single-instance lock: refuse to run a second agent on the same PC.
// The lock file survives reboots, so a bare PID check can be fooled by
// PID reuse (an unrelated process now owns the old PID and the agent
// exits 3 forever). A live agent refreshes the lock mtime; only a
// fresh lock with a live PID counts as running.
function acquireLock() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(CFG_DIR, { recursive: true });
      const fd = fs.openSync(AGENT_LOCK_FILE, 'wx');
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      const touch = setInterval(() => {
        try { const now = new Date(); fs.utimesSync(AGENT_LOCK_FILE, now, now); } catch (e) {}
      }, 30000);
      if (touch.unref) touch.unref();
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') { log('lock acquisition failed:', e.message); return; }
      let alive = false; let fresh = false;
      try {
        const old = parseInt(fs.readFileSync(AGENT_LOCK_FILE, 'utf8').trim(), 10);
        fresh = Date.now() - fs.statSync(AGENT_LOCK_FILE).mtimeMs < 120000;
        if (!isNaN(old) && old !== process.pid) {
          try { process.kill(old, 0); alive = true; } catch (err) { alive = err.code === 'EPERM'; }
        }
      } catch (err) {}
      if (alive && fresh) {
        log('Another agent instance is running. Exiting.');
        process.exit(3); // 3 = another agent already runs; host must not respawn-loop
      }
      try { fs.unlinkSync(AGENT_LOCK_FILE); } catch (err) {} // stale lock: take over
    }
  }
}
acquireLock();
process.on('exit', () => {
  // Only remove our own lock, never a successor agent's.
  try {
    if (fs.readFileSync(AGENT_LOCK_FILE, 'utf8').trim() === String(process.pid)) fs.unlinkSync(AGENT_LOCK_FILE);
  } catch (e) {}
});
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

function loadOrCreateDeviceId() {
  try {
    const v = fs.readFileSync(DEVICE_ID_FILE, 'utf8').trim();
    if (v && v.length >= 8) return v;
  } catch (e) {}
  const id = (crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex'));
  try { writeFileAtomic(DEVICE_ID_FILE, id, 0o600); } catch (e) {}
  return id;
}

function loadDeviceToken() {
  try {
    const t = fs.readFileSync(DEVICE_TOKEN_FILE, 'utf8').trim();
    if (t) return t;
  } catch (e) {}
  return null;
}

function saveDeviceToken(token) {
  try { writeFileAtomic(DEVICE_TOKEN_FILE, token, 0o600); } catch (e) {}
}

const cfg = loadConfig();
let serverUrl = (process.env.CBT_AGENT_SERVER_URL || (cfg && cfg.serverUrl) || '').replace(/\/+$/, '');

function saveDiscoveredConfig(url) {
  try {
    fs.mkdirSync(CFG_DIR, { recursive: true });
    const existing = loadConfig() || {};
    writeFileAtomic(CONFIG_FILE, JSON.stringify({ ...existing, serverUrl: url }, null, 2));
  } catch (e) { log('Could not save discovered server config: ' + e.message); }
}

// No configured server? Find it on the LAN automatically and remember it.
// Keeps retrying so a PC switched on before the server still joins.
async function ensureServerUrl() {
  const { discoverServers, probeServerUrl } = require('./discover');
  if (serverUrl) {
    writeStatus({ state: 'connecting', message: 'Connecting to Teacher…', serverUrl });
    const reachable = await probeServerUrl(serverUrl, { timeoutMs: 2000 });
    if (reachable) return serverUrl;
    // Stale saved address (Teacher moved / fresh install on this PC):
    // do not stay silent forever — search again, same PC first.
    log(`Saved Teacher address ${serverUrl} is not answering; searching again.`);
    // Keep saved address: Teacher may be updating/rebooting; re-probe it every round (UDP can be firewall-blocked, TCP works).
  }
  for (;;) {
    writeStatus({ state: 'searching', message: 'Searching for Teacher on this PC and the lab network…', serverUrl: null });
    if (serverUrl && await probeServerUrl(serverUrl, { timeoutMs: 2000 })) return serverUrl;
    const found = await discoverServers({ verify: true });
    if (found.length) {
      serverUrl = found[0].url;
      log(`Discovered Teacher at ${serverUrl} (${found[0].name})`);
      saveDiscoveredConfig(serverUrl);
      writeStatus({ state: 'connecting', message: 'Teacher found. Registering this PC…', serverUrl });
      return serverUrl;
    }
    log('No Teacher found yet; retrying discovery in 10s. ' +
        'Check the Teacher app is running on the same network.');
    writeStatus({ state: 'searching', message: 'Teacher not found yet. Make sure Proctify Teacher is open on the same network. Retrying…', serverUrl: null });
    await new Promise((r) => setTimeout(r, 10000));
  }
}
// Kiosk executable path: env var > config > default.
const KIOSK_EXE = ENV_KIOSK_EXE ||
  (cfg && cfg.kioskExe) ||
  DEFAULT_KIOSK_EXE;

let deviceId = loadOrCreateDeviceId();
let deviceToken = loadDeviceToken();
// Server may return the canonical device_id for this physical PC
// (same hostname+IP already approved with a system number): adopt it
// so agent and Electron kiosk share one identity, never duplicates.
function adoptDeviceId(id) {
  if (!id || id === deviceId) return false;
  log(`Adopting canonical device identity ${id} (was ${deviceId})`);
  deviceId = id;
  try { writeFileAtomic(DEVICE_ID_FILE, deviceId, 0o600); } catch (e) {}
  return true;
}
function clearCredentials(newId) {
  deviceToken = null;
  try { fs.unlinkSync(DEVICE_TOKEN_FILE); } catch (e) {}
  if (newId) { deviceId = crypto.randomUUID(); try { writeFileAtomic(DEVICE_ID_FILE, deviceId, 0o600); } catch(e){} }
}
let recovering = false;
async function recoverRegistration(reason) {
  if (recovering) return; recovering = true;
  try {
    log(`Server does not recognise this PC (${reason}). Clearing old token and re-registering; teacher must approve this PC in Kiosks page.`);
    clearCredentials(false);
    try { await ensureRegistered(); }
    catch (e) {
      // Device id exists server-side with a different token: start fresh identity.
      log('Re-register with same id failed ('+e.message+'); creating new device identity.');
      clearCredentials(true);
      try { await ensureRegistered(); } catch (e2) { log('Re-registration failed: '+e2.message); return; }
    }
    if (socket && socket.connected) socket.emit('device:identify', { token: deviceToken });
    heartbeatOnce();
  } finally { recovering = false; }
}

// ---------------- registration ----------------

// Wire protocol with Teacher backend. Bump only on incompatible
// agent<->backend changes; Teacher decides compatibility from this,
// not from matching app version numbers (separate releases).
const PROTOCOL_VERSION = 1;
function logCompatibility(data) {
  const c = data && data.compatibility;
  if (c && c.status !== 'compatible') log(`Compatibility: ${c.status} — ${c.message}`);
}
// Old all-users (per-machine) install still present? The current copy is
// per-user (%LOCALAPPDATA%\Programs); anything under Program Files is the
// legacy copy the installer warns about locally. Report it so Teacher →
// Laboratory can flag exactly which PCs still need it uninstalled.
function detectLegacyCopy() {
  if (process.platform !== 'win32') return 0;
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'],
    'C:\\Program Files', 'C:\\Program Files (x86)'].filter(Boolean);
  for (const root of roots) {
    try {
      if (fs.existsSync(path.join(root, 'Proctify Student Kiosk', 'Proctify Student Kiosk.exe'))) return 1;
    } catch (e) { /* unreadable root: treat as not present */ }
  }
  return 0;
}
function readUpdaterStatus() {
  try { return JSON.parse(fs.readFileSync(path.join(CFG_DIR, 'updater-status.json'), 'utf8')).status || null; }
  catch (_) { return null; }
}
async function registerDevice() {
  if (deviceToken) return true;
  const res = await fetchTeacher(`${serverUrl}/api/kiosk/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      device_id: deviceId,
      hostname: AGENT_HOSTNAME,
      device_label: AGENT_HOSTNAME,
      app_version: process.env.CBT_AGENT_VERSION || (cfg && cfg.agentVersion) || 'unknown',
      update_status: readUpdaterStatus(),
      protocol_version: PROTOCOL_VERSION,
      legacy_copy: detectLegacyCopy(),
      os_info: `${process.platform} ${os.release()}`,
    }),
  });
  if (res.status === 403) {
    // Already registered: load the persisted token instead of creating a new one.
    const t = loadDeviceToken();
    if (!t) throw new Error('Device already registered but no stored token was found.');
    deviceToken = t;
    return true;
  }
  if (!res.ok) throw new Error(`Registration failed with status ${res.status}`);
  const data = await res.json();
  if (!data || !data.device_token) throw new Error('Registration response missing device_token');
  deviceToken = data.device_token;
  saveDeviceToken(deviceToken);
  adoptDeviceId(data.device_id);
  logCompatibility(data);
  if (data.system_number) log(`This PC is ${data.system_number}${data.approved ? ' (approved)' : ''}`);
  writeStatus({ state: data.approved ? 'ready' : 'pending_approval', approved: !!data.approved,
    systemNumber: data.system_number || null, serverUrl,
    message: data.approved ? 'Ready. Teacher can start the kiosk on this PC.'
      : 'Registered. Approve this PC in Teacher → Laboratory.' });
  return true;
}

let registerPromise = null;
function ensureRegistered() {
  if (deviceToken) return Promise.resolve(true);
  // Single-flight: bootstrap, heartbeat-401 recovery and socket
  // identify-failed can all ask at once; parallel registrations race
  // two tokens for one PC and whichever writes last wins by luck.
  if (registerPromise) return registerPromise;
  registerPromise = (async () => {
    // Retry briefly (server may still be starting) so the agent does not exit.
    for (let i = 0; i < 30 && !deviceToken; i++) {
      try {
        await registerDevice();
      } catch (e) {
        log(`Registration attempt ${i + 1} failed: ${e.message}`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    if (!deviceToken) throw new Error('Could not obtain a device token.');
    return true;
  })().finally(() => { registerPromise = null; });
  return registerPromise;
}

// ---------------- socket connection ----------------

let socket = null;
let kioskProcess = null;
let sessionTimer = null;
let activePayload = null;      // last kiosk:start payload (for relaunch)
let intentionalStop = false;   // true when teacher/agent asked to stop
let restartCount = 0;
const MAX_KIOSK_RESTARTS = 10;
let launchGeneration = 0;

function connect() {
  const io = require('socket.io-client');
  if (socket) { try { socket.removeAllListeners(); socket.disconnect(); } catch (e) {} socket = null; }
  // rejectUnauthorized: the Teacher's self-signed lab cert is not in any
  // CA store, and socket.io-client's ws transport ignores
  // NODE_TLS_REJECT_UNAUTHORIZED — without this the agent registers over
  // HTTPS but its socket never connects, so Start Kiosk never arrives.
  socket = io(serverUrl, { transports: ['websocket', 'polling'], reconnection: true, rejectUnauthorized: false });
  socket.on('connect', () => {
    log('Agent connected to server');
    if (deviceToken) socket.emit('device:identify', { token: deviceToken });
    heartbeatOnce();
  });
  socket.on('disconnect', () => log('Agent disconnected (will reconnect)'));
  socket.on('connect_error', (err) => log('connect_error: ' + (err && err.message)));
  socket.on('device:identified', () => log('Device identified'));
  socket.on('device:identify-failed', (p) => recoverRegistration((p && p.reason) || 'identify-failed'));
  socket.on('kiosk:start', (payload) => handleStart(payload));
  socket.on('kiosk:stop', (payload) => handleStop(payload));
  socket.on('kiosk:update-check', (payload) => handleCheckUpdate(payload));
  socket.on('device:ack', (payload) => log('device:ack ' + JSON.stringify(payload || {})));
}

// commandId -> { at, ack }. Socket + heartbeat both deliver the same
// command; duplicates must be RE-acked (the first ack may be the thing
// that was lost — without a re-ack the Teacher re-delivers on every
// heartbeat forever, minting a fresh assignment token each time).
// Entries expire: command ids restart if the Teacher database is
// reset, and a forever-remembered id would swallow the new Start.
const handledCommands = new Map();
function claimCommand(payload, defaultAck) {
  if (!payload || !payload.commandId) return true;
  const prev = handledCommands.get(payload.commandId);
  if (prev && Date.now() - prev.at < 10 * 60 * 1000) {
    deviceAck(payload.commandId, prev.ack || defaultAck);
    return false;
  }
  handledCommands.set(payload.commandId, { at: Date.now(), ack: null });
  if (handledCommands.size > 200) {
    for (const [id, v] of handledCommands) {
      if (Date.now() - v.at >= 10 * 60 * 1000) handledCommands.delete(id);
    }
    while (handledCommands.size > 200) handledCommands.delete(handledCommands.keys().next().value);
  }
  return true;
}
function deviceAck(commandId, status) {
  if (!commandId) return;
  const entry = handledCommands.get(commandId);
  if (entry) entry.ack = status;
  if (socket && socket.connected) socket.emit('device:ack', { commandId, status });
  // HTTP ack too: if the socket is the thing that is broken, the
  // command must still stop being re-delivered on every heartbeat.
  if (serverUrl && deviceToken) {
    fetchTeacher(`${serverUrl}/api/kiosk/command-ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deviceToken}` },
      body: JSON.stringify({ commandId, status }),
    }).catch(() => {});
  }
}

// ---------------- kiosk process control ----------------

const HOSTED = process.env.CBT_KIOSK_HOSTED === '1';
// The agent itself runs inside the Student Kiosk exe with
// ELECTRON_RUN_AS_NODE=1 (host spawns it that way). That flag must
// NEVER leak into a kiosk launch: the spawned exe then runs as plain
// Node, rejects --assignment-token, and exits — Start Kiosk acked
// 'started' but no window ever opened (real Windows beta.5 bug).
function kioskLaunchEnv(extra) {
  const env = { ...process.env, ...(extra || {}) };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}
function stopKioskProcess() {
  if (HOSTED) {
    // Kiosk window lives in the agent host process: ask it to close the
    // window; never taskkill the host or the agent dies with it.
    try {
      const p = spawn(KIOSK_EXE, ['--stop-kiosk'], { detached: true, stdio: 'ignore', env: kioskLaunchEnv() });
      p.on('error', (e) => log('Stop kiosk spawn failed: ' + e.message));
      p.unref();
    } catch (e) { log('Stop kiosk spawn failed: ' + e.message); }
    kioskProcess = null;
    return;
  }
  if (kioskProcess) {
    // POSIX: detached spawn = own process group, kill the group so no
    // Electron helper processes survive. Windows: taskkill below.
    try {
      if (process.platform !== 'win32' && kioskProcess.pid) process.kill(-kioskProcess.pid, 'SIGTERM');
      else kioskProcess.kill();
    } catch (e) { try { kioskProcess.kill(); } catch (_) {} }
    kioskProcess = null;
  }
  if (process.platform === 'win32') {
    exec('taskkill /IM "Proctify Student Kiosk.exe" /F', () => {});
  }
}

function resolveKioskLaunch(skipExe) {
  if (!skipExe && fs.existsSync(KIOSK_EXE)) return { cmd: KIOSK_EXE, prefixArgs: [], label: KIOSK_EXE };
  if (!skipExe && KIOSK_EXE !== DEFAULT_KIOSK_EXE) {
    // Stale config (e.g. old E:\Exam Portal\... path deleted): do not fail
    // with ENOENT — fall back to the dev Electron kiosk and say so clearly.
    log(`Configured kiosk exe not found: ${KIOSK_EXE} — falling back to dev Electron kiosk. Remove kioskExe from config.json or install Student Kiosk.`);
  }
  const devDir = process.env.CBT_KIOSK_DEV_DIR || (cfg && cfg.kioskDevDir) || path.resolve(__dirname, '..', '..', 'apps', 'student-kiosk');
  const electronExe = path.join(devDir, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
  if (fs.existsSync(electronExe) && fs.existsSync(path.join(devDir, 'main.js'))) {
    return { cmd: electronExe, prefixArgs: [devDir], label: `dev Electron kiosk (${devDir})` };
  }
  if (process.env.CBT_KIOSK_DEV === '1' && fs.existsSync(path.join(devDir, 'package.json'))) {
    return { cmd: process.platform === 'win32' ? 'npm.cmd' : 'npm', prefixArgs: ['start','--prefix',devDir,'--'], label: `dev npm kiosk (${devDir})`, shell: process.platform==='win32' };
  }
  return null;
}
function launchKiosk(payload, isFallbackRetry) {
  const args = [];
  if (payload.assignmentToken) args.push('--assignment-token=' + payload.assignmentToken);
  const launchEnv = kioskLaunchEnv();
  if (payload.assignmentToken) launchEnv.CBT_ASSIGNMENT_TOKEN = payload.assignmentToken;
  const generation = ++launchGeneration;
  const launch = resolveKioskLaunch(isFallbackRetry);
  if (!launch) {
    log(`Kiosk app not found at ${KIOSK_EXE} and no dev student-kiosk found. Install Student Kiosk, or run npm install in apps/student-kiosk (dev), or set CBT_KIOSK_EXE/CBT_KIOSK_DEV_DIR.`);
    if (payload && payload.commandId) deviceAck(payload.commandId, 'failed');
    return;
  }
  if (payload.serverUrl) launchEnv.CBT_SERVER_URL = payload.serverUrl;
  else if (serverUrl) launchEnv.CBT_SERVER_URL = serverUrl;
  // Also as an arg: when the hidden agent host is already running, the
  // launch env never reaches it (single-instance), but argv does.
  if (launchEnv.CBT_SERVER_URL) args.push(`--server-url=${launchEnv.CBT_SERVER_URL}`);
  if (process.env.CBT_KIOSK_WINDOWED === '1') launchEnv.CBT_KIOSK_WINDOWED = '1';
  log(`Launching kiosk: ${launch.label}${launchEnv.CBT_KIOSK_WINDOWED === '1' ? ' (dev windowed, Alt+Tab to admin works)' : ''}`);
  kioskProcess = spawn(launch.cmd, [...launch.prefixArgs, ...args], { detached: true, stdio: 'ignore', env: launchEnv, shell: !!launch.shell });
  kioskProcess.on('spawn', () => {
    // Ack only once the OS actually started the kiosk: acking
    // 'started' synchronously and 'failed' on a later ENOENT raced,
    // and the Teacher could keep 'started' for a kiosk that never opened.
    if (payload && payload.commandId) deviceAck(payload.commandId, 'started');
  });
  kioskProcess.on('error', (err) => {
    log('Failed to launch kiosk: ' + (err && err.message));
    kioskProcess = null;
    // ENOENT on a stale configured exe: retry once with dev Electron.
    if (!isFallbackRetry && err && err.code === 'ENOENT') {
      log('Retrying kiosk launch with dev Electron fallback...');
      launchKiosk(payload, true);
      return;
    }
    if (payload && payload.commandId) deviceAck(payload.commandId, 'failed');
  });
  kioskProcess.on('exit', (code) => {
    if (generation !== launchGeneration) return; // superseded by a newer launch
    kioskProcess = null;
    if (HOSTED) {
      // Second instance handed the token to the host window and exits 0.
      // Non-zero = launch really failed; override the spawn ack so the
      // Teacher shows need-attention instead of waiting forever.
      if (code !== 0) {
        log(`Kiosk launcher exited with code ${code}; window did not open.`);
        if (payload && payload.commandId) deviceAck(payload.commandId, 'failed');
      }
      return;
    }
    if (intentionalStop || !activePayload) return;
    // Unexpected exit mid-session (crash or student closed it): relaunch so
    // the student lands back in the locked exam instead of the desktop.
    if (restartCount >= MAX_KIOSK_RESTARTS) {
      log(`Kiosk exited (code ${code}); restart limit reached, giving up.`);
      if (payload && payload.commandId) deviceAck(payload.commandId, 'failed');
      return;
    }
    restartCount += 1;
    const delay = Math.min(2000 * restartCount, 15000);
    log(`Kiosk exited unexpectedly (code ${code}); relaunching in ${delay}ms (restart ${restartCount}/${MAX_KIOSK_RESTARTS}).`);
    setTimeout(() => {
      if (!intentionalStop && activePayload && !kioskProcess) {
        try { launchKiosk(activePayload); } catch (e) { log('Kiosk relaunch failed: ' + e.message); }
      }
    }, delay);
  });
  log(`Kiosk launched (pid ${kioskProcess.pid})`);
}

let pendingLaunchTimer = null;
let lastStopAt = 0;
function handleStart(payload) {
  if (!claimCommand(payload, 'started')) return; // socket + heartbeat both delivered
  // Real-time state for Teacher: command received on this PC, then
  // preload — warm the Teacher connection + lobby page cache while
  // the window spawns, so lobby load is not a cold TLS+download.
  if (payload && payload.commandId) deviceAck(payload.commandId, 'received');
  const warmUrl = (payload && payload.serverUrl) || serverUrl;
  if (warmUrl) {
    fetchTeacher(`${warmUrl}/student-app/`, { method: 'GET' })
      .then((r) => r.arrayBuffer()).catch(() => {});
  }
  intentionalStop = false;
  restartCount = 0;
  activePayload = payload || {};
  const mine = activePayload;
  // Session watchdog: expire after 4h (same as the backend session).
  if (sessionTimer) clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => handleStop({ examId: payload && payload.examId }), 4 * 60 * 60 * 1000);
  const launchNow = () => {
    pendingLaunchTimer = null;
    if (intentionalStop || activePayload !== mine) return;
    try { launchKiosk(activePayload); }
    catch (e) {
      log('Failed to launch kiosk: ' + e.message);
      if (payload && payload.commandId) deviceAck(payload.commandId, 'failed');
    }
  };
  // A Stop just before this Start is still in flight (hosted: the
  // --stop-kiosk process; standalone Windows: async taskkill by image
  // name). Launching immediately races it — the stop can land after
  // the start and destroy/kill the NEW kiosk. Give it time to finish.
  const stopDelay = Math.max(0, 1500 - (Date.now() - lastStopAt));
  if (kioskProcess) {
    // Kiosk (or its hosted launcher) still running: wait for it to exit
    // before launching, so the new assignment token is delivered to a
    // fresh window instead of a dying one. Never image-name taskkill
    // here — it can execute after the relaunch and kill the new kiosk.
    log('Kiosk already running; waiting for it to exit before relaunch with the new assignment');
    const old = kioskProcess;
    kioskProcess = null;
    launchGeneration += 1; // suppress the old exit handler's supervision relaunch
    if (!HOSTED) {
      try {
        if (process.platform !== 'win32' && old.pid) process.kill(-old.pid, 'SIGTERM');
        else old.kill();
      } catch (e) { try { old.kill(); } catch (_) {} }
    }
    let launched = false;
    const go = () => { if (!launched) { launched = true; pendingLaunchTimer = setTimeout(launchNow, stopDelay); } };
    old.once('exit', go);
    setTimeout(go, 3000); // never wait forever on a wedged process
    return;
  }
  if (stopDelay > 0) pendingLaunchTimer = setTimeout(launchNow, stopDelay);
  else launchNow();
}

function handleCheckUpdate(payload) {
  if (!claimCommand(payload, 'update-check-started')) return;
  try {
    const p = spawn(KIOSK_EXE, ['--check-update'], { detached: true, stdio: 'ignore', env: kioskLaunchEnv() });
    p.on('error', (e) => log('Update check spawn failed: ' + e.message));
    p.unref();
    deviceAck(payload && payload.commandId, 'update-check-started');
  } catch (e) { deviceAck(payload && payload.commandId, 'update-check-failed'); }
}

function handleStop(payload) {
  if (!claimCommand(payload, 'stopped')) return;
  intentionalStop = true;
  activePayload = null;
  restartCount = 0;
  lastStopAt = Date.now();
  if (pendingLaunchTimer) { clearTimeout(pendingLaunchTimer); pendingLaunchTimer = null; }
  if (sessionTimer) { clearTimeout(sessionTimer); sessionTimer = null; }
  stopKioskProcess();
  log('Kiosk stop requested');
  if (payload && payload.commandId) deviceAck(payload.commandId, 'stopped');
}

// ---------------- heartbeat ----------------

// Teacher IP changes (DHCP, Teacher PC swapped) while student PCs stay
// on: the socket/heartbeat would retry the stale address forever and
// every PC stays offline until reboot. If heartbeats have failed for a
// minute, search the LAN again and move to the Teacher's new address.
let lastHeartbeatOkAt = Date.now();
let lastRediscoverAt = 0;
let rediscovering = false;
async function maybeRediscover() {
  if (rediscovering || Date.now() - lastHeartbeatOkAt < 60000) return;
  if (Date.now() - lastRediscoverAt < 30000) return;
  rediscovering = true;
  lastRediscoverAt = Date.now();
  try {
    const { discoverServers } = require('./discover');
    const found = await discoverServers({ verify: true });
    const next = found.find((f) => f.url !== serverUrl);
    if (!next) return;
    log(`Teacher address changed: ${serverUrl} -> ${next.url}; reconnecting.`);
    serverUrl = next.url;
    saveDiscoveredConfig(serverUrl);
    writeStatus({ state: 'connecting', message: 'Teacher found at a new address. Reconnecting…', serverUrl });
    lastHeartbeatOkAt = Date.now(); // give the new address a minute before searching again
    connect();
    heartbeatOnce(); // 401 here (different Teacher DB) triggers re-registration
  } catch (e) { /* keep retrying the old address */ }
  finally { rediscovering = false; }
}

let heartbeatInFlight = false;
async function heartbeatOnce() {
  if (!deviceToken || !serverUrl || heartbeatInFlight) return;
  heartbeatInFlight = true;
  try {
    const res = await fetchTeacher(`${serverUrl}/api/kiosk/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deviceToken}` },
      body: JSON.stringify({ app_version: process.env.CBT_AGENT_VERSION || (cfg && cfg.agentVersion) || 'unknown', update_status: readUpdaterStatus(), protocol_version: PROTOCOL_VERSION, legacy_copy: detectLegacyCopy(), agent: true }),
    });
    if (res.status === 401 || res.status === 403) { recoverRegistration(`heartbeat ${res.status}`); return; }
    if (res.ok) {
      lastHeartbeatOkAt = Date.now();
      const data = await res.json().catch(() => null);
      if (data) {
        writeStatus({ state: data.approved ? 'ready' : 'pending_approval', approved: !!data.approved,
          systemNumber: data.system_number || null, serverUrl,
          message: data.approved ? 'Ready. Teacher can start the kiosk on this PC.'
            : 'Registered. Approve this PC in Teacher → Laboratory.' });
      }
      logCompatibility(data);
      if (data && adoptDeviceId(data.device_id) && socket && socket.connected) {
        socket.emit('device:identify', { token: deviceToken });
      }
      // Command pull fallback (see backend heartbeat): Start/Stop must
      // arrive even when the socket never connected.
      if (data && data.command) {
        const c = data.command;
        log(`Heartbeat command: ${c.type} #${c.commandId}`);
        if (c.type === 'start') handleStart(c);
        else if (c.type === 'stop') handleStop(c);
        else if (c.type === 'check_update') handleCheckUpdate(c);
      }
    } else if (res.status !== 401 && res.status !== 403) {
      maybeRediscover();
    }
  } catch (e) { maybeRediscover(); /* retry on next tick */ }
  finally { heartbeatInFlight = false; }
}
setInterval(heartbeatOnce, 2000);

(async function bootstrap() {
  await ensureServerUrl();
  // Retry registration in the background until a token is obtained, then connect.
  const tryRegister = async () => {
    if (deviceToken) return true;
    try {
      await ensureRegistered();
      log(`Agent ready. Device: ${deviceId}`);
      return true;
    } catch (e) {
      log('Registration failed: ' + e.message);
      return false;
    }
  };
  if (deviceToken) await heartbeatOnce();
  if (!(await tryRegister())) {
    writeStatus({ state: 'error', message: 'Could not register with Teacher yet. Retrying automatically…', serverUrl });
    const timer = setInterval(async () => {
      if (await tryRegister()) { clearInterval(timer); connect(); }
    }, 10000);
    return;
  }
  connect();
})();
