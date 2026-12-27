const { app, BrowserWindow, Menu, shell, ipcMain, dialog, session, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');

// Local crash capture (no upload): append to crash.log in userData so
// support can read it via the diagnostics export.
function recordCrash(kind, err) {
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'crash.log');
    if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, file + '.old');
    fs.appendFileSync(file, `\n--- ${kind} ${new Date().toISOString()} v${app.getVersion()} ---\n${(err && err.stack) || err}\n`);
  } catch (_) {}
}
process.on('uncaughtException', (err) => { recordCrash('uncaughtException', err); console.error('[crash]', err); });
process.on('unhandledRejection', (err) => { recordCrash('unhandledRejection', err); console.error('[crash]', err); });


const DEVICE_ID_FILE = 'device-id.txt';
const DEVICE_TOKEN_FILE = 'device-token.txt';

const CONFIG_FILE = 'kiosk-config.json';
let mainWindow = null;
let setupWindow = null;
// True once this window holds a teacher assignment. A manually opened
// kiosk with no assignment must stay closable, or a student who opens
// it before the exam is trapped fullscreen with no way back (Teacher
// Stop only reaches seated PCs in an exam).
let kioskHasAssignment = false;
// URL the kiosk window is currently showing/loading, and a generation
// counter so a superseded load can never flip the window to the
// unavailable page (second Start Kiosk white-screen bug).
let currentKioskUrl = null;
let kioskLoadGeneration = 0;
// Set by createKioskWindow so did-fail-load / renderer-crash handlers
// (registered before the retry loop exists) can restart the load cycle
// instead of leaving a blank white window.
let kioskRetryLoad = null;
// did-fail-load and the loadWithRetry catch both fire for one failed
// load. kioskFailHandledAt alone did NOT dedupe them: did-fail-load
// fires first and schedules a retry, then the loadURL rejection runs
// the catch, which scheduled a second retry -- two loops reloading
// the same page ~1s apart, each superseding the other, so the lobby
// never finished loading and the student sat on "Connecting to
// examination server..." while Laboratory showed the PC online
// (agent heartbeat is a separate path). One shared retry timer:
// whichever handler schedules first wins, the other is a no-op.
let kioskFailHandledAt = 0;
let kioskRetryTimer = null;
let kioskRetryPending = false;
function scheduleKioskRetry(fn) {
  if (kioskRetryTimer) { kioskRetryPending = true; return; }
  kioskRetryTimer = setTimeout(() => {
    kioskRetryTimer = null;
    const again = kioskRetryPending; kioskRetryPending = false;
    fn();
    if (again) scheduleKioskRetry(fn);
  }, 1000);
}
// Set by createKioskWindow: a fresh assignment for the EXISTING window
// must go through the same single-flight load cycle, not a direct
// loadURL that bumps the generation and kills the retry loop (after
// which did-fail-load restarted a stale-generation loop that exited
// immediately, leaving the unavailable page up forever).
let kioskReloadAssignment = null;
let serverUrl = null;
let isQuitting = false;
// Dev/testing on the SAME PC as the teacher panel: CBT_KIOSK_WINDOWED=1
// opens a normal window (Alt+Tab to admin works, no always-on-top).
// Production default (env unset) is fullscreen kiosk, unchanged.
const WINDOWED = process.env.CBT_KIOSK_WINDOWED === '1';
// Installed lab PCs start hidden with --agent at login: this process hosts
// the background agent (auto-discovery, registration, launch commands) and
// no window opens until the teacher starts the kiosk. The agent then
// launches this same exe; single-instance routing opens the kiosk window.
const AGENT_MODE = process.argv.includes('--agent');
let agentProc = null;
let installingUpdate = false;
// Identity/config writes must survive a lab power cut mid-write: temp
// file + rename, never truncate in place (a torn device-token.txt
// silently un-registers an approved PC).
function writeFileAtomic(file, content, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, mode ? { encoding: 'utf8', mode } : 'utf8');
  fs.renameSync(tmp, file);
  if (mode) { try { fs.chmodSync(file, mode); } catch (e) {} }
}
let autoUpdater = null;
try { autoUpdater = require('electron-updater').autoUpdater; } catch (_) {}
const { ensureLinuxAutostart, launchPath } = require('./linux-autostart');
// electron-updater supports Windows/macOS and Linux AppImage only. A .deb
// install (the recommended Linux lab package) cannot self-update without
// admin rights, so never start the updater there — no error loop; the
// lab installs the new .deb like the first one.
const CAN_AUTO_UPDATE = process.platform !== 'linux' || !!process.env.APPIMAGE;
let updateDownloaded = false;
let updateStatus = 'Not checked yet';
function logUpdate(m){ updateStatus=m; try{ fs.writeFileSync(path.join(sharedIdentityDir(),'updater-status.json'),
  JSON.stringify({ version: app.getVersion(), channel: 'student', status: m, updatedAt: new Date().toISOString() })); }catch(_){} try{fs.appendFileSync(path.join(app.getPath('userData'),'updater.log'),new Date().toISOString()+' '+m+'\n');}catch(_){} console.log('[updater]',m); if(typeof publishStatus==='function') publishStatus({}); }
// Any visible window means a student/teacher is looking at this PC:
// the fullscreen kiosk, or the status window someone opened. A hidden
// (closed-to-tray) status window does not count — it exists for the
// whole login session after one manual open.
function anyWindowOpen() {
  if (mainWindow && !mainWindow.isDestroyed()) return true;
  return !!(setupWindow && !setupWindow.isDestroyed() && setupWindow.isVisible());
}
async function examActive() {
  deviceToken = loadDeviceToken() || deviceToken; // agent may have rotated it
  if (!serverUrl || !deviceToken) return anyWindowOpen();
  try {
    // requestJson, not fetch: fetch rejects the Teacher's self-signed
    // lab certificate, so this always failed closed and a downloaded
    // update never installed while idle.
    const r = await requestJson('GET', `${serverUrl}/api/kiosk/exam-active`, null, deviceToken);
    // Teacher unreachable / token rejected: fail OPEN only when no
    // window is open. With no kiosk window nobody is writing on this
    // PC, so installing cannot interrupt an exam — but failing closed
    // here stranded downloaded updates forever on PCs whose Teacher
    // was off, moved, or had rotated this device's token. A visible
    // window still blocks: unknown state + a student in front of the
    // screen is exactly when we must not restart under them.
    if (!r.ok) return anyWindowOpen();
    return !!(r.data && r.data.active);
  } catch (_) { return anyWindowOpen(); }
}
function setupAutoUpdater() {
  if (!autoUpdater || !app.isPackaged || !CAN_AUTO_UPDATE) { updateStatus = CAN_AUTO_UPDATE ? 'Auto-update unavailable in this build' : 'Manual .deb update'; return; }
  autoUpdater.channel = 'student';
  autoUpdater.allowPrerelease = app.getVersion().includes('-');
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => logUpdate('Checking for updates…'));
  autoUpdater.on('update-available', (info) => logUpdate(`Downloading update v${info.version}…`));
  autoUpdater.on('download-progress', (pr) => logUpdate(`Downloading update… ${Math.round(pr.percent)}%`));
  autoUpdater.on('update-not-available', () => logUpdate(`Up to date (v${app.getVersion()})`));
  autoUpdater.on('update-downloaded', async (info) => {
    updateDownloaded = true;
    logUpdate(`Update v${info.version} ready — installs when idle / on quit`);
    await installDownloadedUpdateIfIdle();
    const t=setInterval(()=>{ installDownloadedUpdateIfIdle().then(ok=>{if(ok)clearInterval(t);}); },30000);
  });
  autoUpdater.on('error', (e) => logUpdate(`Update check failed: ${e.message}`));
}
async function installDownloadedUpdateIfIdle() {
  // Downloaded update must not wait forever behind a status window or a
  // finished exam: retry on every schedule tick until truly idle.
  if (!updateDownloaded || anyWindowOpen() || await examActive()) return false;
  isQuitting = true; installingUpdate = true; autoUpdater.quitAndInstall(true, false); return true;
}
let updateCheckInFlight=false;
async function checkReleaseUpdate() {
  if (updateCheckInFlight) return updateStatus; updateCheckInFlight=true;
  try { return await checkReleaseUpdateInner(); } finally { updateCheckInFlight=false; }
}
async function checkReleaseUpdateInner() {
  // Checking/downloading must never be blocked by exam state (that made
  // updates silently never happen); only installing waits for idle.
  if (!autoUpdater || !app.isPackaged || !CAN_AUTO_UPDATE) { logUpdate(updateStatus); return updateStatus; }
  if (await installDownloadedUpdateIfIdle()) return updateStatus;
  logUpdate('Checking for updates…');
  try { await autoUpdater.checkForUpdates(); } catch (_) { /* error event reports */ }
  return updateStatus;
}
function startBundledAgent() {
  if (agentProc) return;
  const { spawn } = require('child_process');
  const agentScript = app.isPackaged
    ? path.join(process.resourcesPath, 'kiosk-agent', 'agent.js')
    : path.join(__dirname, '..', '..', 'services', 'kiosk-agent', 'agent.js');
  if (!fs.existsSync(agentScript)) { console.error('[agent] bundled agent not found:', agentScript); return; }
  // Detached + unref: the agent is an independent background process,
  // NOT a child that dies with this window/host. Closing the kiosk or
  // status window, the host crashing, or quitting the host must leave
  // the agent heartbeating so Teacher still sees this PC online and
  // Start Kiosk can launch a fresh window process. (Proven beta.10:
  // window close killed the agent, PC went offline, Start did nothing.)
  agentProc = spawn(process.execPath, [agentScript], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CBT_KIOSK_EXE: launchPath(), CBT_KIOSK_HOSTED: '1', CBT_AGENT_VERSION: app.getVersion() },
    stdio: 'ignore', windowsHide: true, detached: true,
  });
  agentProc.unref();
  agentProc.on('error', (e) => console.error('[agent] spawn failed:', e.message));
  agentProc.on('exit', (code) => {
    agentProc = null;
    if (isQuitting) return;
    // Exit 3 = another agent already runs on this PC: respawning at
    // once would loop, but never respawning leaves this PC offline
    // forever if that other agent later dies. Retry slowly instead.
    setTimeout(startBundledAgent, code !== 3 ? 5000 : 60000);
  });
}

function getConfigPath() {
  return path.join(app.getPath('userData'), CONFIG_FILE);
}

function loadConfig() {
  if (process.env.CBT_SERVER_URL) return process.env.CBT_SERVER_URL.replace(/\/+$/, '');
  // Own saved config first, then the background agent's discovered-server
  // config (shared cbt-agent folder): on a fresh PC the agent discovers
  // the Teacher before anyone opens the kiosk, and the hidden host must
  // use that instead of showing the setup window on Start Kiosk.
  for (const file of [getConfigPath(), path.join(sharedIdentityDir(), 'config.json')]) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed.serverUrl === 'string' && parsed.serverUrl.trim()) {
        return parsed.serverUrl.trim().replace(/\/+$/, '');
      }
    } catch (err) {}
  }
  return null;
}

function saveConfig(serverUrlInput) {
  const value = String(serverUrlInput || '').trim();
  if (!/^https?:\/\//i.test(value)) {
    throw new Error('Server URL must start with http:// or https://');
  }
  let url;
  try {
    url = new URL(value);
  } catch (err) {
    throw new Error('Invalid server URL.');
  }
  if (!url.hostname) throw new Error('Invalid server hostname.');
  const normalized = `${url.protocol}//${url.host}`;
  writeFileAtomic(getConfigPath(), JSON.stringify({ serverUrl: normalized }, null, 2));
  return normalized;
}

function getServerOrigin() {
  try {
    return new URL(serverUrl).origin;
  } catch (err) {
    return null;
  }
}

// Agent + kiosk are ONE lab PC and must present ONE device identity.
// The background agent keeps it in %APPDATA%\cbt-agent (Windows) /
// ~/.config/cbt-agent (Linux); the kiosk uses the same folder so both
// components share device_id + token. (Previously each kept its own
// file and the server merged them by hostname+IP, which any LAN user
// on that PC could claim — the server no longer trusts that.)
function sharedIdentityDir() {
  if (process.env.CBT_AGENT_HOME) return process.env.CBT_AGENT_HOME;
  if (process.platform === 'win32') return path.join(process.env.APPDATA || os.homedir(), 'cbt-agent');
  if (process.platform === 'linux') return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'cbt-agent');
  return path.join(os.homedir(), 'cbt-agent');
}
function getDeviceIdPath() { return path.join(sharedIdentityDir(), DEVICE_ID_FILE); }
function getDeviceTokenPath() { return path.join(sharedIdentityDir(), DEVICE_TOKEN_FILE); }
// One-time migration: identity files from the old per-app userData
// folder move to the shared folder (canonical id adopted earlier is
// preserved, so an already-approved PC stays approved).
function migrateIdentityFiles() {
  for (const name of [DEVICE_ID_FILE, DEVICE_TOKEN_FILE]) {
    try {
      const dest = path.join(sharedIdentityDir(), name);
      const src = path.join(app.getPath('userData'), name);
      if (!fs.existsSync(dest) && fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
      }
    } catch (err) {}
  }
}

function loadOrCreateDeviceId() {
  migrateIdentityFiles();
  try {
    const v = fs.readFileSync(getDeviceIdPath(), 'utf8').trim();
    if (v && v.length >= 8) return v;
  } catch (err) {}
  const id = (crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex'));
  try { writeFileAtomic(getDeviceIdPath(), id, 0o600); } catch (err) {}
  return id;
}

function loadDeviceToken() {
  migrateIdentityFiles();
  try { return fs.readFileSync(getDeviceTokenPath(), 'utf8').trim() || null; } catch (err) { return null; }
}
function saveDeviceToken(token) {
  try { writeFileAtomic(getDeviceTokenPath(), token, 0o600); } catch (err) {}
}

let deviceId = null;
let deviceToken = null;
let heartbeatTimer = null;
let updateTimer = null;

// Teacher serves HTTPS with a self-signed lab certificate; Node fetch in
// the Electron main process rejects it, which made registration fail
// silently. Talk to the configured Teacher origin with http/https
// directly (same trust model as the agent and the cert-verify pin).
function requestJson(method, urlString, body, token, timeoutMs) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(urlString); } catch (e) { reject(e); return; }
    const lib = target.protocol === 'https:' ? require('https') : require('http');
    const payload = body ? JSON.stringify(body) : null;
    const req = lib.request(target, {
      method, rejectUnauthorized: false, timeout: timeoutMs || 8000,
      headers: { 'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}) },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(text); } catch (e) {}
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Teacher did not answer in time')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function deviceRegister() {
  if (!serverUrl) return null;
  if (!deviceId) deviceId = loadOrCreateDeviceId();
  try {
    const res = await requestJson('POST', `${serverUrl}/api/kiosk/register`, {
        device_id: deviceId,
        hostname: os.hostname(),
        device_label: os.hostname(),
        app_version: app.getVersion(),
        os_info: `${process.platform} ${os.release()}`,
      }, deviceToken);
    if (!res.ok) return null;
    const data = res.data;
    if (data && data.device_token) {
      deviceToken = data.device_token;
      saveDeviceToken(deviceToken);
    }
    // Adopt canonical identity for this physical PC (agent + kiosk
    // share one approved system, never duplicate rows).
    if (data && data.device_id && data.device_id !== deviceId) {
      deviceId = data.device_id;
      try { writeFileAtomic(getDeviceIdPath(), deviceId, 0o600); } catch (err) {}
    }
    return data;
  } catch (err) { return null; }
}

async function deviceHeartbeat() {
  if (!serverUrl || !deviceToken) return null;
  try {
    const res = await requestJson('POST', `${serverUrl}/api/kiosk/heartbeat`,
      { app_version: app.getVersion() }, deviceToken);
    if (res.ok) {
      const data = res.data;
      if (data && data.device_id && data.device_id !== deviceId) {
        deviceId = data.device_id;
        try { writeFileAtomic(getDeviceIdPath(), deviceId, 0o600); } catch (err) {}
      }
      return data;
    }
  } catch (err) {}
  return null;
}

// Raw download from the configured Teacher origin (self-signed lab
// cert): fetch() rejects that cert, which silently broke the whole
// LAN update path on HTTPS Teachers.
function requestBuffer(urlString, token) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(urlString); } catch (e) { reject(e); return; }
    const lib = target.protocol === 'https:' ? require('https') : require('http');
    const req = lib.get(target, {
      rejectUnauthorized: false, timeout: 30000,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error(`download failed (HTTP ${res.statusCode})`));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 512 * 1024 * 1024) { req.destroy(new Error('update file too large')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Teacher did not answer in time')));
    req.on('error', reject);
  });
}

async function checkForUpdates() {
  // Teacher-hosted LAN update silently runs a Windows .exe (/S). On Linux
  // a .deb needs admin rights and an AppImage updates via electron-updater,
  // so never download an installer we cannot install (no retry loop).
  if (process.platform !== 'win32') return;
  deviceToken = loadDeviceToken() || deviceToken;
  if (!serverUrl || !deviceToken) return;
  const report = (body) => requestJson('POST', `${serverUrl}/api/kiosk/updates/result`, body, deviceToken).catch(() => {});
  try {
    // Don't update during active exams
    if (await examActive()) return;
    const res = await requestJson('GET',
      `${serverUrl}/api/kiosk/updates/latest?version=${encodeURIComponent(app.getVersion())}&platform=${process.platform}`,
      null, deviceToken);
    if (!res.ok) return;
    const data = res.data;
    if (!data || !data.available) return;
    await report({ from_version: app.getVersion(), to_version: data.version, status: 'started' });
    const downloadUrl = /^https?:\/\//i.test(data.downloadUrl || '')
      ? data.downloadUrl : `${serverUrl}${data.downloadUrl}`;
    // Only ever download the installer from the configured Teacher.
    if (new URL(downloadUrl).origin !== getServerOrigin()) throw new Error('update download is not from the configured Teacher');
    const buf = await requestBuffer(downloadUrl, deviceToken);
    // verify checksum
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    if (hash !== data.checksum) throw new Error('checksum mismatch');
    const tmpPath = path.join(app.getPath('temp'), path.basename(data.filename || ''));
    if (!/\.exe$/i.test(tmpPath)) throw new Error('unsupported update file');
    fs.writeFileSync(tmpPath, buf);
    // spawn installer silently
    const { spawn } = require('child_process');
    installingUpdate = true; if (agentProc) { try { agentProc.kill(); } catch (e) {} agentProc = null; }
    const child = spawn(tmpPath, ['/S'], { detached: true, stdio: 'ignore' });
    child.on('error', (e) => report({ from_version: app.getVersion(), to_version: data.version, status: 'failed', details: e.message }));
    child.on('exit', (code) => {
      report({ from_version: app.getVersion(), to_version: data.version,
        status: code === 0 ? 'success' : 'failed', details: `exit=${code}` });
    });
    child.unref();
  } catch (err) {
    await report({ from_version: app.getVersion(), to_version: null, status: 'failed', details: String(err && err.message) });
  }
}


// ---- Visible status (double-click must never open "nothing") ----
let kioskStatus = { state: 'starting', message: 'Starting…', serverUrl: null, approved: null, systemNumber: null };
let statusRefreshPromise = null;
function readAgentStatus() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(sharedIdentityDir(), 'status.json'), 'utf8'));
    // Stale status must never be shown as current (beta.12: window said
    // "Ready" from an old status.json while Teacher saw the PC offline).
    // The agent rewrites status on every heartbeat cycle; >30s old = dead.
    if (s && s.updatedAt && Date.now() - Date.parse(s.updatedAt) > 30000) return null;
    return s;
  } catch (e) { return null; }
}
function publishStatus(patch) {
  kioskStatus = { ...kioskStatus, ...patch, hostname: os.hostname(), version: app.getVersion(), updateStatus, updateReady: updateDownloaded };
  if (setupWindow && !setupWindow.isDestroyed()) {
    setupWindow.webContents.send('kiosk-status', kioskStatus);
  }
  return kioskStatus;
}
async function refreshKioskStatus() {
  if (statusRefreshPromise) return statusRefreshPromise;
  statusRefreshPromise = (async () => {
    publishStatus({ state: 'searching', message: 'Searching for Teacher on this PC and the lab network…' });
    startBundledAgent(); // registration + launch commands; lock-safe
    if (!serverUrl) serverUrl = loadConfig();
    if (serverUrl) {
      const { probeServerUrl } = require('./discover');
      // A failed/slow probe must NEVER clear the saved Teacher address
      // (same root-cause class as the beta.12 agent bug): after an
      // update the Teacher can be busy for a few seconds, the 2s
      // probe times out, and clearing serverUrl sent manual open into
      // full discovery -- "Teacher not found / offline" while the
      // background agent was online at that exact address, and it
      // also poisoned the global serverUrl the kiosk load and the
      // certificate pin read. Keep the address; heartbeat/register
      // below is the real test, discovery only fills a missing one.
      await probeServerUrl(serverUrl, { timeoutMs: 2000 }).catch(() => null);
    }
    if (!serverUrl) {
      const { discoverServers } = require('./discover');
      const found = await discoverServers({ verify: true });
      if (found.length) {
        serverUrl = found[0].url;
        try { saveConfig(serverUrl); } catch (e) {}
        try {
          const shared = path.join(sharedIdentityDir(), 'config.json');
          const existing = (() => { try { return JSON.parse(fs.readFileSync(shared, 'utf8')); } catch (e) { return {}; } })();
          writeFileAtomic(shared, JSON.stringify({ ...existing, serverUrl }, null, 2));
        } catch (e) {}
      }
    }
    if (!serverUrl) {
      const agent = readAgentStatus();
      return publishStatus({ state: 'searching', serverUrl: null, approved: null, systemNumber: null,
        message: (agent && agent.message) || 'Teacher not found yet. Make sure Proctify Teacher is open on the same network, then press Retry.' });
    }
    publishStatus({ state: 'connecting', serverUrl, message: 'Teacher found. Registering this PC…' });
    deviceToken = loadDeviceToken();
    let data = deviceToken ? await deviceHeartbeat() : null;
    if (!data) { data = await deviceRegister(); if (data) data = await deviceHeartbeat() || data; }
    if (!data) {
      const agent = readAgentStatus();
      if (agent && agent.serverUrl === serverUrl && agent.state !== 'searching') {
        return publishStatus({ state: agent.state, serverUrl, approved: agent.approved,
          systemNumber: agent.systemNumber, message: agent.message });
      }
      return publishStatus({ state: 'error', serverUrl,
        message: 'Teacher found but this PC could not register yet. Press Retry.' });
    }
    return publishStatus({ state: data.approved ? 'ready' : 'pending_approval', serverUrl,
      approved: !!data.approved, systemNumber: data.system_number || null,
      message: data.approved ? 'Ready. Teacher can start the kiosk on this PC.'
        : 'Registered. Approve this PC in Teacher → Laboratory, then press Retry.' });
  })().catch((e) => publishStatus({ state: 'error', message: `Could not check status: ${e.message}. Press Retry.` }))
    .finally(() => { statusRefreshPromise = null; });
  return statusRefreshPromise;
}

function createStatusWindow() {
  if (setupWindow && !setupWindow.isDestroyed()) {
    if (setupWindow.isMinimized()) setupWindow.restore();
    setupWindow.show(); setupWindow.focus();
    refreshKioskStatus();
    return setupWindow;
  }
  setupWindow = new BrowserWindow({
    width: 480,
    height: 560,
    resizable: false,
    fullscreen: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
      devTools: false,
    },
    title: 'Proctify Student Kiosk',
  });
  Menu.setApplicationMenu(null);
  setupWindow.loadFile(path.join(__dirname, 'setup.html'));
  // Closing hides the status window; the agent keeps running so the
  // Teacher can open the kiosk. Double-clicking the app shows it again.
  setupWindow.on('close', (event) => {
    if (!isQuitting) { event.preventDefault(); setupWindow.hide(); setTimeout(()=>installDownloadedUpdateIfIdle(),500); }
  });
  setupWindow.on('closed', () => { setupWindow = null; });
  setupWindow.webContents.on('did-finish-load', () => {
    publishStatus({});
    refreshKioskStatus();
  });
  return setupWindow;
}

const BLOCKED_SHORTCUTS = new Set([
  'F12', 'F5', 'F11', 'PrintScreen', 'F1',
]);

function isBlockedShortcut(input) {
  if (WINDOWED) return false; // dev windowed testing: teacher must reach admin
  if (BLOCKED_SHORTCUTS.has(input.key)) return true;
  const ctrl = input.control || input.meta;
  if (ctrl && (input.key === 'r' || input.key === 'R')) return true;
  if (ctrl && input.shift && (input.key === 'i' || input.key === 'I' || input.key === 'j' || input.key === 'J' || input.key === 'c' || input.key === 'C')) return true;
  if (ctrl && (input.key === 'u' || input.key === 'U' || input.key === 'w' || input.key === 'W' || input.key === 'n' || input.key === 'N' || input.key === 't' || input.key === 'T')) return true;
  if (input.alt && (input.key === 'F4' || input.key === 'ArrowLeft' || input.key === 'ArrowRight')) return true;
  if (input.key === 'Escape') return true;
  return false;
}

function createKioskWindow(assignmentTokenOverride) {
  const origin = getServerOrigin();
  if (!origin) {
    dialog.showErrorBox('Configuration Error', 'No valid server URL configured.');
    app.quit();
    return;
  }

  mainWindow = new BrowserWindow({
    kiosk: !WINDOWED,
    fullscreen: !WINDOWED,
    frame: WINDOWED,
    width: WINDOWED ? 1100 : undefined,
    height: WINDOWED ? 750 : undefined,
    autoHideMenuBar: true,
    alwaysOnTop: !WINDOWED,
    resizable: WINDOWED,
    movable: WINDOWED,
    minimizable: WINDOWED,
    maximizable: WINDOWED,
    closable: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      devTools: false,
      preload: path.join(__dirname, 'preload.js'),
    },
    title: WINDOWED ? 'Proctify Student Kiosk (dev windowed)' : 'ExamPortal Student Kiosk',
    backgroundColor: '#f8fafc',
  });

  Menu.setApplicationMenu(null);

  // Lock navigation to the configured server origin and student area.
  // Read the origin live, not the one captured at window creation: if
  // the Teacher's IP changes and a new Start arrives, the new origin
  // must be allowed or every in-page navigation is blocked.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    // Local loading/unavailable pages are ours: never block or redirect
    // them (the Teacher window already allows file: for the same reason).
    if (url.startsWith('file:')) return;
    try {
      const u = new URL(url);
      const currentOrigin = getServerOrigin() || origin;
      if (u.origin !== currentOrigin) {
        event.preventDefault();
        return;
      }
      if (!u.pathname.startsWith('/student-app')) {
        event.preventDefault();
        mainWindow.loadURL(`${currentOrigin}/student-app/`);
        return;
      }
    } catch (err) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // No right-click menu in the exam window.
  mainWindow.webContents.on('context-menu', (event) => event.preventDefault());

  // Stay on top of other windows for the whole exam (not in dev windowed).
  if (!WINDOWED) mainWindow.setAlwaysOnTop(true, 'screen-saver');

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (isBlockedShortcut(input)) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('devtools-opened', () => {
    mainWindow.webContents.closeDevTools();
  });

  // Lockdown hardening (matters most on Linux, where the window manager
  // owns Super/Alt+Tab and Electron cannot block them): if focus or
  // fullscreen is lost, take it straight back. The 5s interval below is
  // the backstop.
  if (!WINDOWED) {
    // Best-effort OS shortcut capture. Windows owns Alt+Tab/Win key at
    // OS level and Electron globalShortcut may refuse them; then the
    // blur handler below is the enforcement: immediate refocus +
    // kiosk/fullscreen reapply, and the exam page reports tab_switch
    // to Teacher Live Monitor. A signed low-level keyboard hook is
    // the only way to fully suppress the Windows switcher.
    for (const accel of ['Alt+Tab', 'Alt+Escape', 'Super+Tab', 'CommandOrControl+Escape']) {
      try { globalShortcut.register(accel, () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus(); }); } catch (e) {}
    }
    const reclaim = () => {
      if (!mainWindow || mainWindow.isDestroyed() || isQuitting) return;
      try {
        if (!mainWindow.isKiosk()) mainWindow.setKiosk(true);
        if (!mainWindow.isFullScreen()) mainWindow.setFullScreen(true);
        mainWindow.setAlwaysOnTop(true, 'screen-saver');
        mainWindow.show(); mainWindow.focus(); mainWindow.moveTop();
      } catch (e) {}
    };
    mainWindow.on('blur', reclaim);
    mainWindow.on('leave-full-screen', reclaim);
    mainWindow.on('minimize', reclaim);
    mainWindow.on('closed', () => { try { globalShortcut.unregisterAll(); } catch (e) {} });
  }

  mainWindow.webContents.on('did-navigate', (_event, url) => {
    // Root cause of the remaining white flash: did-navigate also fires
    // for the local loading.html/unavailable.html, whose pathname is not
    // /student-app, so this handler immediately loadURL'd the LAN page
    // over the loading screen (blank white while it loaded, racing the
    // retry loop) and bounced the unavailable page back to a dead
    // Teacher. Local pages are never redirected.
    if (url.startsWith('file:')) return;
    try {
      const u = new URL(url);
      if (!u.pathname.startsWith('/student-app')) {
        mainWindow.loadURL(`${getServerOrigin() || origin}/student-app/`);
      }
    } catch (err) {
      // ignore
    }
  });

  // Renderer crash/hang also looks like a white window. reload() just
  // repaints the crashed page white; go back to the visible local
  // loading screen and restart the load cycle instead.
  const recoverKioskWindow = () => {
    if (!mainWindow || mainWindow.isDestroyed() || isQuitting) return;
    mainWindow.loadFile(path.join(__dirname, 'loading.html')).catch(() => {})
      .finally(() => { if (kioskRetryLoad) kioskRetryLoad(); });
  };
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('Renderer process gone:', details && details.reason);
    recordCrash('kiosk-render-process-gone', details && details.reason);
    setTimeout(recoverKioskWindow, 1500);
  });
  mainWindow.webContents.on('crashed', () => setTimeout(recoverKioskWindow, 1500));
  mainWindow.on('unresponsive', () => setTimeout(recoverKioskWindow, 3000));
  // A failed main-frame load (Teacher down mid-navigation, TLS, reset)
  // leaves Chromium's blank white error page unless we replace it:
  // show the local unavailable page and keep retrying. ERR_ABORTED
  // (-3) is a superseded load, not a failure.
  mainWindow.webContents.on('did-fail-load', (_event, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || !url || url.startsWith('file:')) return;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (Date.now() - kioskFailHandledAt < 2000) return;
    kioskFailHandledAt = Date.now();
    currentKioskUrl = null;
    mainWindow.loadFile(path.join(__dirname, 'unavailable.html')).catch(() => {});
    scheduleKioskRetry(() => { if (kioskRetryLoad) kioskRetryLoad(); });
  });

  // Assignment token passed by the Background Agent (on-demand exam binding).
  // Prefer app.commandLine (reliable for packaged Electron apps) and fall back to argv/env.
  // Token from the launch that asked for this window wins: in the
  // hidden host process, app.commandLine/argv/env are the HOST's
  // (no token), so reading only those lost the assignment and the
  // student sat on "Waiting for your exam".
  let assignmentToken = assignmentTokenOverride || app.commandLine.getSwitchValue('assignment-token') || null;
  if (!assignmentToken) {
    for (const a of process.argv) {
      if (a.startsWith('--assignment-token=')) assignmentToken = a.split('=').slice(1).join('=');
    }
  }
  if (!assignmentToken && process.env.CBT_ASSIGNMENT_TOKEN) assignmentToken = process.env.CBT_ASSIGNMENT_TOKEN;
  kioskHasAssignment = !!assignmentToken;
  // Alt+F4 / window close must not end an assigned exam: the hosted
  // agent cannot see the window close, so the student would land on
  // the desktop mid-exam with no relaunch. Teacher Stop uses
  // destroy() (bypasses 'close'), and quit/update set isQuitting.
  mainWindow.on('close', (event) => {
    if (!WINDOWED && kioskHasAssignment && !isQuitting) {
      event.preventDefault();
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
    }
  });
  const targetUrlFor = (tok) => tok
    ? `${serverUrl}/student-app/?at=${encodeURIComponent(tok)}`
    : `${serverUrl}/student-app/`;
  const generation = ++kioskLoadGeneration;
  let kioskLoadRunning = false;
  let pendingAssignmentReload = false;
  // loadURL resolves only at did-finish-load; a slow subresource kept
  // the 20s race running and then tore down a page that was already
  // usable, restarting the load forever. DOM ready on the Teacher
  // origin is success: the lobby is on screen from there.
  const loadPage = (url) => new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      try { mainWindow.webContents.removeListener('dom-ready', onDomReady); } catch (e) {}
      try { mainWindow.webContents.removeListener('did-navigate', onNavigate); } catch (e) {}
    };
    const done = (fn, value) => { if (settled) return; settled = true; cleanup(); fn(value); };
    const onDomReady = () => {
      try {
        if (/^https?:/.test(mainWindow.webContents.getURL())) done(resolve);
      } catch (e) {}
    };
    const timer = setTimeout(() => done(reject, new Error('Kiosk page load timed out')), 6000);
    const onNavigate = (_e, navUrl) => {
      if (/^https?:/.test(navUrl || '')) done(resolve);
    };
    mainWindow.webContents.on('dom-ready', onDomReady);
    mainWindow.webContents.on('did-navigate', onNavigate);
    mainWindow.loadURL(url).then(() => done(resolve), (err) => done(reject, err));
  });
  let kioskLoadAttempt = 0;
  const loadWithRetry = async () => {
    // Single flight: did-fail-load, the catch below, launch-retry and
    // renderer recovery can all ask for a load in the same second;
    // parallel cycles reload over each other and never finish.
    if (kioskLoadRunning) return;
    if (!mainWindow || mainWindow.isDestroyed() || generation !== kioskLoadGeneration) return;
    kioskLoadRunning = true;
    try {
      // Manual Open (no token passed): ask Teacher for this PC's
      // current assignment instead of showing Waiting forever.
      if (!assignmentToken) {
        deviceToken = loadDeviceToken();
        if (deviceToken) {
          const res = await requestJson('GET', `${serverUrl}/api/kiosk/assignment`, null, deviceToken);
          if (res.ok && res.data && res.data.assignment) {
            assignmentToken = res.data.assignment.assignmentToken;
            kioskHasAssignment = true;
          }
        }
      }
      // Probe the Teacher before EVERY navigation, first attempt
      // included, with a short timeout: the agent being online in
      // Laboratory proves this address answers, so a healthy probe
      // goes straight to the lobby; an unhealthy one retries in 1s
      // instead of sitting in a 20s loadURL hang on the loading page.
      // Keep the loading/unavailable page on screen while retrying so
      // retries never flash a blank white window.
      if (kioskLoadAttempt > 0) {
        const health = await requestJson('GET', `${serverUrl}/api/health`, null, null, 1200).catch(() => null);
        if (!health || !health.ok) throw new Error('Teacher not reachable yet');
      }
      kioskLoadAttempt += 1;
      if (!mainWindow || mainWindow.isDestroyed() || generation !== kioskLoadGeneration) return;
      currentKioskUrl = targetUrlFor(assignmentToken);
      await loadPage(currentKioskUrl);
    } catch (err) {
      if (!mainWindow || mainWindow.isDestroyed() || generation !== kioskLoadGeneration) return;
      // ERR_ABORTED (-3): this navigation was superseded by a newer
      // one (launch-retry re-issue, redirect). The newer load owns the
      // window; showing unavailable here caused the white/unavailable
      // flip-flop on the second Start Kiosk.
      if (err && (err.code === 'ERR_ABORTED' || err.errno === -3)) return;
      recordCrash('kiosk-load-failed', `${err && (err.code || err.errno || '')} ${err && err.message} attempt=${kioskLoadAttempt}`);
      kioskFailHandledAt = Date.now();
      currentKioskUrl = null;
      try { await mainWindow.loadFile(path.join(__dirname, 'unavailable.html')); } catch (e) {}
      scheduleKioskRetry(() => loadWithRetry());
    } finally {
      kioskLoadRunning = false;
      if (pendingAssignmentReload) {
        pendingAssignmentReload = false;
        loadWithRetry();
      }
    }
  };
  kioskRetryLoad = () => loadWithRetry();
  kioskReloadAssignment = (tok) => {
    assignmentToken = tok;
    kioskHasAssignment = !!tok;
    // A new assignment during an in-flight load must not be lost to
    // single-flight, and must not reload over it either: queue it.
    if (kioskLoadRunning) pendingAssignmentReload = true;
    else loadWithRetry();
  };
  // Instant local loading screen first: the window must never sit
  // blank white while the LAN page loads (slow on second start).
  mainWindow.loadFile(path.join(__dirname, 'loading.html')).catch(() => {}).finally(() => loadWithRetry());

  // Device registration + heartbeat + update checks
  (async () => {
    deviceToken = loadDeviceToken();
    if (!deviceToken) await deviceRegister();
    await deviceHeartbeat();
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(deviceHeartbeat, 10000);
    // Global update timer is separate: kiosk window must never kill it.
    setTimeout(() => { checkForUpdates(); checkReleaseUpdate(); }, 15000);
  })();

  // Periodically ensure kiosk mode stays active (not in dev windowed).
  const kioskInterval = WINDOWED ? null : setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      if (kioskInterval) clearInterval(kioskInterval);
      return;
    }
    try {
      if (!mainWindow.isKiosk()) mainWindow.setKiosk(true);
      if (!mainWindow.isFullScreen()) mainWindow.setFullScreen(true);
    } catch (err) {
      // ignore transient window state errors
    }
  }, 5000);

  mainWindow.on('closed', () => {
    if (kioskInterval) clearInterval(kioskInterval);
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    kioskHasAssignment = false;
    currentKioskUrl = null;
    kioskRetryLoad = null;
    kioskReloadAssignment = null;
    if (kioskRetryTimer) { clearTimeout(kioskRetryTimer); kioskRetryTimer = null; }
    kioskLoadGeneration += 1;
    mainWindow = null;
  });
}

// Single instance lock.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    // A new launch may carry a fresh assignment token. Reload the kiosk with it.
    // Parse ONLY the new launch's argv: app.commandLine/env here are
    // the hidden host's own, which carry no (or a stale) token.
    let newToken = null;
    for (const a of argv) {
      if (a.startsWith('--assignment-token=')) newToken = a.split('=').slice(1).join('=');
    }
    if (argv.includes('--stop-kiosk')) {
      // destroy(), not close(): kiosk/fullscreen guards must not keep
      // the exam window alive after Teacher Stop Kiosk.
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
      mainWindow = null;
      kioskHasAssignment = false;
      if (setupWindow && !setupWindow.isDestroyed()) setupWindow.hide();
      return; // background only: agent Ready, no visible window
    }
    // Agent passes the Teacher URL as an arg: env vars do not cross the
    // single-instance boundary into this hidden host process.
    for (const a of argv) {
      if (a.startsWith('--server-url=')) serverUrl = a.slice('--server-url='.length).replace(/\/+$/, '');
    }
    if (argv.includes('--check-update')) { checkReleaseUpdate(); return; }
    if (argv.includes('--agent')) return; // autostart while already running
    if (!newToken) {
      // Plain double-click: always show visible status, even when the
      // hidden agent host has been running since login/install.
      if (!mainWindow) { createStatusWindow(); return; }
    }
    let justCreatedKiosk = false;
    if (!mainWindow) {
      if (!serverUrl) serverUrl = loadConfig();
      if (serverUrl) { if (setupWindow && !setupWindow.isDestroyed()) setupWindow.hide(); createKioskWindow(newToken); justCreatedKiosk = true; }
      else createStatusWindow();
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!WINDOWED) { try { mainWindow.setKiosk(true); mainWindow.setFullScreen(true); mainWindow.setAlwaysOnTop(true, 'screen-saver'); } catch (e) {} }
      mainWindow.show(); mainWindow.focus();
      if (newToken && serverUrl && !justCreatedKiosk) {
        kioskHasAssignment = true;
        const url = `${serverUrl}/student-app/?at=${encodeURIComponent(newToken)}`;
        // Launch-retry re-issues Start while the window is already
        // opening the same assignment: reloading supersedes the
        // in-flight load (ERR_ABORTED) and blanked the window. A
        // genuinely new assignment goes through the window's own
        // single-flight load cycle (health probe + deduped retry);
        // a direct loadURL here bumped the generation, killed the
        // retry loop, and left the unavailable page up forever.
        if (url !== currentKioskUrl) {
          currentKioskUrl = url;
          // Loading screen first: a direct LAN loadURL sits blank
          // white until the page arrives.
          mainWindow.loadFile(path.join(__dirname, 'loading.html')).catch(() => {})
            .finally(() => {
              if (mainWindow && !mainWindow.isDestroyed() && kioskReloadAssignment) {
                kioskReloadAssignment(newToken);
              }
            });
        }
      }
    }
  });
}

app.whenReady().then(() => {
  // Restrict permissions in the renderer.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  // Lab TLS: the Teacher serves a self-signed lab certificate by design,
  // so accept certificate errors for the configured Teacher origin only
  // (pinned to that one host; every other origin uses normal CA checks).
  // This must not depend on an env var: the hidden agent host never
  // receives the launch env the agent sets for the second instance.
  session.defaultSession.setCertificateVerifyProc((request, callback) => {
    try {
      const allowedHost = serverUrl ? new URL(serverUrl).hostname : null;
      callback(allowedHost && request.hostname === allowedHost ? 0 : -2);
    } catch (e) {
      callback(-2);
    }
  });

  // Auto-start only the hidden agent at login; the kiosk window itself is
  // on-demand from the teacher. Windows: login item + installer scheduled
  // task. Linux: setLoginItemSettings is a no-op, so write the freedesktop
  // autostart entry ourselves (refreshed every launch).
  if (app.isPackaged && process.platform === 'linux') {
    try {
      ensureLinuxAutostart({
        fileName: 'proctify-student-kiosk-agent.desktop',
        name: 'Proctify Student Kiosk Agent',
        comment: 'Starts the hidden Proctify agent so the teacher can open the exam kiosk',
        args: ['--agent'],
      });
    } catch (e) { console.error('[autostart]', e.message); }
  } else if (app.isPackaged && (process.platform === 'darwin' || process.platform === 'win32')) {
    // Windows per-user install: the installer registers autostart only
    // for the installing account, so re-register the login item (HKCU)
    // on every launch — any lab account that opens the kiosk once then
    // gets the hidden agent at its own next login.
    app.setLoginItemSettings({ openAtLogin: true, openAsHidden: true, args: ['--agent'] });
  }
  serverUrl = loadConfig();
  setupAutoUpdater();
  // Schedule in EVERY mode: double-click/status launch previously never
  // checked, and a 4-hour interval made a fresh release invisible.
  setTimeout(checkReleaseUpdate, 60000);
  updateTimer = setInterval(checkReleaseUpdate, 15 * 60 * 1000);
  if (process.argv.includes('--stop-kiosk')) {
    // Transient launch when no host was running: nothing to stop.
    // Never open a status window for it; agent stays detached.
    startBundledAgent();
    setTimeout(() => app.quit(), 500);
    return;
  }
  if (process.argv.includes('--check-update')) {
    startBundledAgent();
    deviceToken = loadDeviceToken();
    setTimeout(checkReleaseUpdate, 1000); // hidden host, no window
    return;
  }
  if (AGENT_MODE) {
    startBundledAgent();
    deviceToken = loadDeviceToken();
    return;
  }
  const hasAssignment = !!app.commandLine.getSwitchValue('assignment-token') ||
    process.argv.some((a) => a.startsWith('--assignment-token=')) || !!process.env.CBT_ASSIGNMENT_TOKEN;
  if (hasAssignment && serverUrl) {
    createKioskWindow();
  } else {
    createStatusWindow(); // double-click always shows status + registers
  }
});

try { const { ipcMain } = require('electron'); ipcMain.handle('close-kiosk', () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy(); mainWindow = null; kioskHasAssignment = false; if (setupWindow && !setupWindow.isDestroyed()) setupWindow.hide(); return true; }); } catch (e) {}
app.on('window-all-closed', () => {
  // Never quit on window close: this host is the hidden agent host
  // between exams. Closing kiosk/status windows returns to background
  // (agent detached + host hidden), double-click shows status again,
  // Start Kiosk reopens the window via second-instance.
  return;
});

app.on('before-quit', () => {
  isQuitting = true;
  // Agent survives host quit (detached). Kill it ONLY while an update
  // installer replaces the exe it runs from; the installer's scheduled
  // task restarts the agent immediately after install.
  if (installingUpdate && agentProc) { try { agentProc.kill(); } catch (e) {} agentProc = null; }
});

ipcMain.handle('get-config', async () => {
  const cfg = loadConfig();
  return cfg ? { serverUrl: cfg } : null;
});

ipcMain.handle('discover-server', async () => {
  const { discoverServers } = require('./discover');
  const found = await discoverServers({ verify: true });
  return found;
});

ipcMain.handle('save-config', async (_event, serverUrlInput) => {
  try {
    const normalized = saveConfig(serverUrlInput);
    serverUrl = normalized;
    try {
      const shared = path.join(sharedIdentityDir(), 'config.json');
      const existing = (() => { try { return JSON.parse(fs.readFileSync(shared, 'utf8')); } catch (e) { return {}; } })();
      writeFileAtomic(shared, JSON.stringify({ ...existing, serverUrl: normalized }, null, 2));
    } catch (e) {}
    refreshKioskStatus();
    return { ok: true, serverUrl: normalized };
  } catch (err) {
    throw new Error(err && err.message ? err.message : 'Failed to save configuration.');
  }
});

ipcMain.handle('get-status', async () => kioskStatus);
ipcMain.handle('refresh-status', async () => refreshKioskStatus());
ipcMain.handle('install-update', async () => { if(!updateDownloaded) return publishStatus({}); if(await examActive()){ logUpdate('Update ready — will install after the exam'); return publishStatus({}); } isQuitting=true; installingUpdate=true; autoUpdater.quitAndInstall(true,false); return publishStatus({}); });
ipcMain.handle('check-update', async () => { await checkReleaseUpdate(); return publishStatus({}); });
ipcMain.handle('open-kiosk', async () => {
  if (!serverUrl) await refreshKioskStatus();
  if (!serverUrl) throw new Error('Teacher not found yet. Press Retry first.');
  if (setupWindow && !setupWindow.isDestroyed()) setupWindow.hide();
  if (!mainWindow) createKioskWindow();
  else { if (!WINDOWED) { try { mainWindow.setKiosk(true); mainWindow.setFullScreen(true); } catch (e) {} } mainWindow.show(); mainWindow.focus(); }
  return { ok: true };
});
