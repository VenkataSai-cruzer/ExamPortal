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

// Visible status for the Student Kiosk window: double-clicking the app
// must always show what this PC is doing (searching / waiting for
// approval / ready), never a silent nothing.
let agentStatus = { state: 'starting', message: 'Starting…', serverUrl: null, approved: null, systemNumber: null };
function writeStatus(patch) {
  agentStatus = { ...agentStatus, ...patch, hostname: os.hostname(), updatedAt: new Date().toISOString() };
  try {
    fs.mkdirSync(CFG_DIR, { recursive: true });
    fs.writeFileSync(STATUS_FILE, JSON.stringify(agentStatus, null, 2), 'utf8');
  } catch (e) {}
}

function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (e) { return null; }
}

// Single-instance lock: refuse to run a second agent on the same PC.
function acquireLock() {
  try {
    if (fs.existsSync(AGENT_LOCK_FILE)) {
      const old = parseInt(fs.readFileSync(AGENT_LOCK_FILE, 'utf8').trim(), 10);
      let alive = false;
      if (!isNaN(old) && old !== process.pid) {
        try { process.kill(old, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
      }
      if (alive) {
        log(`Another agent instance is running (pid ${old}). Exiting.`);
        process.exit(3); // 3 = another agent already runs; host must not respawn-loop
      }
    }
    fs.mkdirSync(CFG_DIR, { recursive: true });
    fs.writeFileSync(AGENT_LOCK_FILE, String(process.pid), 'utf8');
  } catch (e) { log('lock acquisition failed:', e.message); }
}
acquireLock();
process.on('exit', () => { try { fs.unlinkSync(AGENT_LOCK_FILE); } catch (e) {} });
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

function loadOrCreateDeviceId() {
  try {
    const v = fs.readFileSync(DEVICE_ID_FILE, 'utf8').trim();
    if (v && v.length >= 8) return v;
  } catch (e) {}
  const id = (crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex'));
  try {
    fs.mkdirSync(CFG_DIR, { recursive: true });
    fs.writeFileSync(DEVICE_ID_FILE, id, 'utf8');
  } catch (e) {}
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
  try {
    fs.mkdirSync(CFG_DIR, { recursive: true });
    fs.writeFileSync(DEVICE_TOKEN_FILE, token, 'utf8');
  } catch (e) {}
}

const cfg = loadConfig();
let serverUrl = (process.env.CBT_AGENT_SERVER_URL || (cfg && cfg.serverUrl) || '').replace(/\/+$/, '');

function saveDiscoveredConfig(url) {
  try {
    fs.mkdirSync(CFG_DIR, { recursive: true });
    const existing = loadConfig() || {};
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ ...existing, serverUrl: url }, null, 2), 'utf8');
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
    serverUrl = '';
  }
  for (;;) {
    writeStatus({ state: 'searching', message: 'Searching for Teacher on this PC and the lab network…', serverUrl: null });
    const found = await discoverServers();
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
  try { fs.mkdirSync(CFG_DIR, { recursive: true }); fs.writeFileSync(DEVICE_ID_FILE, deviceId, 'utf8'); } catch (e) {}
  return true;
}
function clearCredentials(newId) {
  deviceToken = null;
  try { fs.unlinkSync(DEVICE_TOKEN_FILE); } catch (e) {}
  if (newId) { deviceId = crypto.randomUUID(); try { fs.mkdirSync(CFG_DIR,{recursive:true}); fs.writeFileSync(DEVICE_ID_FILE, deviceId); } catch(e){} }
}
let recovering = false;
async function recoverRegistration(reason) {
  if (recovering) return; recovering = true;
  log(`Server does not recognise this PC (${reason}). Clearing old token and re-registering; teacher must approve this PC in Kiosks page.`);
  clearCredentials(false);
  try { await ensureRegistered(); }
  catch (e) {
    // Device id exists server-side with a different token: start fresh identity.
    log('Re-register with same id failed ('+e.message+'); creating new device identity.');
    clearCredentials(true);
    try { await ensureRegistered(); } catch (e2) { log('Re-registration failed: '+e2.message); recovering=false; return; }
  }
  recovering = false;
  if (socket && socket.connected) socket.emit('device:identify', { token: deviceToken });
  heartbeatOnce();
}

// ---------------- registration ----------------

async function registerDevice() {
  if (deviceToken) return true;
  const res = await fetch(`${serverUrl}/api/kiosk/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      device_id: deviceId,
      hostname: os.hostname(),
      device_label: os.hostname(),
      app_version: (cfg && cfg.agentVersion) || 'agent-1.0.0',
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
  if (data.system_number) log(`This PC is ${data.system_number}${data.approved ? ' (approved)' : ''}`);
  writeStatus({ state: data.approved ? 'ready' : 'pending_approval', approved: !!data.approved,
    systemNumber: data.system_number || null, serverUrl,
    message: data.approved ? 'Ready. Teacher can start the kiosk on this PC.'
      : 'Registered. Approve this PC in Teacher → Laboratory.' });
  return true;
}

async function ensureRegistered() {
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
  socket.on('device:ack', (payload) => log('device:ack ' + JSON.stringify(payload || {})));
}

const handledCommands = new Set();
function deviceAck(commandId, status) {
  if (!commandId) return;
  if (socket && socket.connected) socket.emit('device:ack', { commandId, status });
  // HTTP ack too: if the socket is the thing that is broken, the
  // command must still stop being re-delivered on every heartbeat.
  if (serverUrl && deviceToken) {
    fetch(`${serverUrl}/api/kiosk/command-ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deviceToken}` },
      body: JSON.stringify({ commandId, status }),
    }).catch(() => {});
  }
}

// ---------------- kiosk process control ----------------

const HOSTED = process.env.CBT_KIOSK_HOSTED === '1';
function stopKioskProcess() {
  if (HOSTED) {
    // Kiosk window lives in the agent host process: ask it to close the
    // window; never taskkill the host or the agent dies with it.
    try {
      const p = spawn(KIOSK_EXE, ['--stop-kiosk'], { detached: true, stdio: 'ignore' });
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
  const launchEnv = { ...process.env };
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
    if (HOSTED) return; // launcher exited after handing token to host window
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

function handleStart(payload) {
  if (payload && payload.commandId) {
    if (handledCommands.has(payload.commandId)) return; // socket + heartbeat both delivered
    handledCommands.add(payload.commandId);
  }
  intentionalStop = false;
  restartCount = 0;
  activePayload = payload || {};
  // If a kiosk is already running, stop it first so the new assignment token
  // is actually delivered (otherwise the existing window keeps the old token).
  if (kioskProcess) {
    log('Kiosk already running; stopping it to relaunch with the new assignment');
    const old = kioskProcess;
    kioskProcess = null;
    // Suppress the supervision relaunch for this deliberate restart: the
    // exit handler checks kioskProcess identity via activePayload swap below.
    try { old.kill(); } catch (e) {}
    stopKioskProcess();
  }
  try {
    launchKiosk(activePayload);
    if (payload && payload.commandId) deviceAck(payload.commandId, 'started');
    // Session watchdog: expire after 4h (same as the backend session).
    if (sessionTimer) clearTimeout(sessionTimer);
    sessionTimer = setTimeout(() => handleStop({ examId: payload && payload.examId }), 4 * 60 * 60 * 1000);
  } catch (e) {
    log('Failed to launch kiosk: ' + e.message);
    if (payload && payload.commandId) deviceAck(payload.commandId, 'failed');
  }
}

function handleStop(payload) {
  if (payload && payload.commandId) {
    if (handledCommands.has(payload.commandId)) return;
    handledCommands.add(payload.commandId);
  }
  intentionalStop = true;
  activePayload = null;
  restartCount = 0;
  if (sessionTimer) { clearTimeout(sessionTimer); sessionTimer = null; }
  stopKioskProcess();
  log('Kiosk stop requested');
  if (payload && payload.commandId) deviceAck(payload.commandId, 'stopped');
}

// ---------------- heartbeat ----------------

async function heartbeatOnce() {
  if (!deviceToken || !serverUrl) return;
  try {
    const res = await fetch(`${serverUrl}/api/kiosk/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deviceToken}` },
      body: JSON.stringify({ app_version: (cfg && cfg.agentVersion) || 'agent-1.0.0', agent: true }),
    });
    if (res.status === 401 || res.status === 403) { recoverRegistration(`heartbeat ${res.status}`); return; }
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data) {
        writeStatus({ state: data.approved ? 'ready' : 'pending_approval', approved: !!data.approved,
          systemNumber: data.system_number || null, serverUrl,
          message: data.approved ? 'Ready. Teacher can start the kiosk on this PC.'
            : 'Registered. Approve this PC in Teacher → Laboratory.' });
      }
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
      }
    }
  } catch (e) { /* retry on next tick */ }
}
setInterval(heartbeatOnce, 5000);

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
