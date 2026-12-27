'use strict';

// ---------------------------------------------------------------------------
// Proctify Teacher — Electron main process
// Real desktop app: double-click opens the Teacher dashboard in its own
// window (not the browser). Closing the window hides it to the tray and
// the lab server keeps running for kiosks / mobile companion; Quit in
// the tray stops everything. No terminal is ever needed.
// ---------------------------------------------------------------------------

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  ipcMain,
  dialog,
  shell,
  clipboard,
  screen,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const https = require('https');
const net = require('net');
const http = require('http');

// electron-updater is a devDependency bundled at build time.
// In development it may not be installed; fail gracefully.
let autoUpdater = null;
try {
  autoUpdater = require('electron-updater').autoUpdater;
} catch (_) {
  // Running without update support (development without devDependencies).
}
const { ensureLinuxAutostart } = require('./linux-autostart');
// electron-updater supports Windows/macOS and Linux AppImage only. A .deb
// install (the recommended Linux lab package) cannot self-update without
// admin rights, so never start the updater there — no error loop; the
// lab installs the new .deb like the first one.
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
const CAN_AUTO_UPDATE = process.platform !== 'linux' || !!process.env.APPIMAGE;
// Autostart launches pass --hidden so login stays quiet; a manual launch
// on Linux opens the dashboard (many Linux desktops show no tray icon,
// so a double-click must visibly do something).
const HIDDEN_LAUNCH = process.argv.includes('--hidden');
// A manual double-click (any platform) opens the app window; only the
// login-autostart launch (--hidden) stays quiet in the tray.

function ensureAutostart() {
  if (!app.isPackaged) return;
  if (process.platform === 'linux') {
    // setLoginItemSettings is a no-op on Linux: write the freedesktop
    // autostart entry ourselves, refreshed on every launch.
    try {
      ensureLinuxAutostart({
        fileName: 'proctify-teacher.desktop',
        name: 'Proctify Teacher',
        comment: 'Starts the Proctify lab exam server at login',
        args: ['--hidden'],
      });
    } catch (e) { console.error('[autostart]', e.message); }
  } else {
    app.setLoginItemSettings({ openAtLogin: true, openAsHidden: true, args: ['--hidden'] });
  }
}

// ---------------------------------------------------------------------------
// Single-instance lock
// ---------------------------------------------------------------------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}
app.on('second-instance', () => {
  // Double-clicking the desktop/Start-menu shortcut while the server is
  // already running in the tray brings the app window forward.
  if (!app.isReady()) { pendingOpenDashboard = true; return; }
  if (needsFirstRun()) showFirstRunWindow(); else openDashboard();
});

// ---------------------------------------------------------------------------
// Constants / paths
// ---------------------------------------------------------------------------
const IS_PACKAGED = app.isPackaged;

const RESOURCES_PATH = IS_PACKAGED
  ? process.resourcesPath                        // e.g. C:\Program Files\Proctify Teacher\resources
  : path.join(__dirname, '..');                  // repo root in dev

const BACKEND_DIR = IS_PACKAGED
  ? path.join(RESOURCES_PATH, 'backend')
  : path.join(__dirname, '..', '..', 'services', 'backend');

const BACKEND_ENTRY = path.join(BACKEND_DIR, 'src', 'server.js');

// User-data directory:  %APPDATA%\Proctify Teacher\
// Persistent state: .env, database, certs.
function userData() { return app.getPath('userData'); }
// Preserve data from the pre-rename install (%APPDATA%\ExamPortal Server):
// copy once into the new folder, never overwrite existing Proctify data.
function migrateLegacyUserData() {
  try {
    const dest = userData();
    if (fs.existsSync(path.join(dest, '.env'))) return;
    const legacy = path.join(app.getPath('appData'), 'ExamPortal Server');
    if (!fs.existsSync(path.join(legacy, '.env'))) return;
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(legacy, dest, { recursive: true, force: false, errorOnExist: false });
  } catch (e) { console.error('[migrate] legacy data copy failed:', e.message); }
}

function envFilePath() { return path.join(userData(), '.env'); }
function dataDir()    { return path.join(userData(), 'data'); }
function certsDir()   { return path.join(userData(), 'certs'); }
function certFile()   { return path.join(certsDir(), 'cert.pem'); }
function keyFile()    { return path.join(certsDir(), 'key.pem'); }

// ---------------------------------------------------------------------------
// Tray icon assets
// These are real 16×16 solid-colour PNGs encoded as base64.
// Generated offline and embedded here so no external files are needed in dev.
// ---------------------------------------------------------------------------

// 16×16 solid #22c55e (green)
const ICON_GREEN_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAMAAAAoLQ9TAAAABGdBTUEAALGPC/xhBQAAACBj' +
  'SFJNAAB6JgAAgIQAAPoAAACA6AAAdTAAAOpgAAA6mAAAF3CculE8AAAAP1BMVEUAAAAiw' +
  'nUiwnUiwnUiwnUiwnUiwnUiwnUiwnUiwnUiwnUiwnUiwnUiwnUiwnUiwnUiwnUiwnUA' +
  'AAD////8nk2OAAAACnRSTlMACBMgLT5PXm6I5bQSAAAAAWJLR0QAiAUdSAAAAAdwSFlz' +
  'AAALEgAACxIB0t1+/AAAACRJREFUGNNjYGBkYmZhZWPn4OTi5uHl4xcQFBIWERUTl5CU' +
  'AgAIAAH/kgqY0AAAAABJRU5ErkJggg==';

// 16×16 solid #f59e0b (yellow/amber)
const ICON_YELLOW_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAMAAAAoLQ9TAAAABGdBTUEAALGPC/xhBQAAACBj' +
  'SFJNAAB6JgAAgIQAAPoAAACA6AAAdTAAAOpgAAA6mAAAF3CculE8AAAAP1BMVEUAAADy' +
  'ngPyngPyngPyngPyngPyngPyngPyngPyngPyngPyngPyngPyngPyngPyngPyngPyngP' +
  'AAAD////eFBOIAAAACnRSTlMACBMgLT5PXm6I5bQSAAAAAWJLR0QAiAUdSAAAAAdwSFlz' +
  'AAALEgAACxIB0t1+/AAAACRJREFUGNNjYGBkYmZhZWPn4OTi5uHl4xcQFBIWERUTl5CU' +
  'AgAIAAH/kgqY0AAAAABJRU5ErkJggg==';

// 16×16 solid #ef4444 (red)
const ICON_RED_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAMAAAAoLQ9TAAAABGdBTUEAALGPC/xhBQAAACBj' +
  'SFZNAAB6JgAAgIQAAPoAAACA6AAAdTAAAOpgAAA6mAAAF3CculE8AAAAP1BMVEUAAAD/' +
  'RET/RET/RET/RET/RET/RET/RET/RET/RET/RET/RET/RET/RET/RET/RET/RET/RET' +
  'AAAD////pOjoUAAAACnRSTlMACBMgLT5PXm6I5bQSAAAAAWJLR0QAiAUdSAAAAAdwSFlz' +
  'AAALEgAACxIB0t1+/AAAACRJREFUGNNjYGBkYmZhZWPn4OTi5uHl4xcQFBIWERUTl5CU' +
  'AgAIAAH/kgqY0AAAAABJRU5ErkJggg==';

/**
 * Build a tray NativeImage from a base64-encoded PNG string.
 * Falls back to a plain colored 1×1 image resized to 16×16 if the base64
 * decodes to an invalid PNG (can happen in dev without real assets).
 */
function makeTrayImage(b64, fallbackHtmlColor) {
  try {
    const buf = Buffer.from(b64, 'base64');
    const img = nativeImage.createFromBuffer(buf);
    if (!img.isEmpty()) return img;
  } catch (_) {}
  // Fallback: 1×1 pixel resized — no colour, but at least not crashing.
  const fallback = nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAA' +
    'DUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  );
  return fallback.resize({ width: 16, height: 16 });
}

const IMG_GREEN  = makeTrayImage(ICON_GREEN_B64,  '#22c55e');
const IMG_YELLOW = makeTrayImage(ICON_YELLOW_B64, '#f59e0b');
const IMG_RED    = makeTrayImage(ICON_RED_B64,    '#ef4444');

// ---------------------------------------------------------------------------
// Application state
// ---------------------------------------------------------------------------
/** @type {'starting'|'running'|'stopped'} */
let serverState   = 'stopped';
let serverPort    = 3000;
let primaryIP     = '—';
let connectedClients = 0;

/** @type {import('child_process').ChildProcess|null} */
let backendProc   = null;
let restartCount  = 0;
const MAX_RESTARTS = 5;
const RESTART_DELAY_MS = 3000;
let isQuitting    = false;

/** @type {Tray|null} */
let tray          = null;

/** @type {BrowserWindow|null} */
let firstRunWin   = null;
/** @type {BrowserWindow|null} */
let dashboardWin  = null;
let dashboardRetryTimer = null;
let dashboardWaitStartedAt = 0;
let dashboardLoaded = false;
let pendingOpenDashboard = false;

let healthPollTimer    = null;
let updateCheckTimer   = null;
let updateReady        = false;
let updateStatus       = 'Not checked yet';
let manualUpdateCheck  = false;
function writeUpdaterStatus(extra){ try{ fs.mkdirSync(app.getPath('userData'),{recursive:true});
  fs.writeFileSync(path.join(app.getPath('userData'),'updater-status.json'), JSON.stringify({
    version: app.getVersion(), channel: 'teacher',
    allowPrerelease: app.getVersion().includes('-'),
    canAutoUpdate: !!CAN_AUTO_UPDATE, packaged: !!app.isPackaged,
    status: updateStatus, updateReady, updatedAt: new Date().toISOString(), ...extra }, null, 2)); }catch(_){} }
function logUpdate(m){ updateStatus=m; writeUpdaterStatus(/failed/i.test(m) ? { lastError: m } : {}); try{fs.mkdirSync(app.getPath('userData'),{recursive:true}); fs.appendFileSync(path.join(app.getPath('userData'),'updater.log'),new Date().toISOString()+' '+m+'\n');}catch(_){} console.log('[updater]',m); updateTray(); }

// ---------------------------------------------------------------------------
// Helpers: LAN IP list
// ---------------------------------------------------------------------------
function getLocalIPs() {
  const ifaces = os.networkInterfaces();
  const result = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const isVirtual = /vmware|virtualbox|vethernet|docker|loopback/i.test(name);
        result.push({ ip: addr.address, virtual: isVirtual });
      }
    }
  }
  // Real adapters first
  result.sort((a, b) => Number(a.virtual) - Number(b.virtual));
  return result.map((r) => r.ip);
}

// ---------------------------------------------------------------------------
// Teacher app window (the dashboard, in the app — not the browser)
// The backend still serves the same pages on the LAN, so the mobile
// companion / Lab Companion on a phone keeps working unchanged.
// ---------------------------------------------------------------------------
function teacherProtocol() {
  return (fs.existsSync(certFile()) && fs.existsSync(keyFile())) ? 'https' : 'http';
}
function dashboardUrl() {
  return `${teacherProtocol()}://localhost:${serverPort}/admin/dashboard`;
}
function isTeacherOrigin(url) {
  try {
    const u = new URL(url);
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
      && Number(u.port || (u.protocol === 'https:' ? 443 : 80)) === Number(serverPort);
  } catch (_) { return false; }
}
function windowStateFile() { return path.join(userData(), 'teacher-window.json'); }
function loadWindowState() {
  try {
    const st = JSON.parse(fs.readFileSync(windowStateFile(), 'utf8'));
    if (st.width >= 900 && st.height >= 600 && Number.isFinite(st.x) && Number.isFinite(st.y)) {
      // A projector/second monitor that is no longer attached must not
      // restore the window off-screen where it can never be seen.
      const visible = screen.getAllDisplays().some(({ workArea: a }) =>
        st.x < a.x + a.width - 100 && st.x + st.width > a.x + 100 &&
        st.y < a.y + a.height - 60 && st.y + 60 > a.y);
      if (visible) return st;
      return { width: st.width, height: st.height, maximized: !!st.maximized };
    }
  } catch (_) {}
  return { width: 1280, height: 820, maximized: false };
}
function saveWindowState() {
  if (!dashboardWin || dashboardWin.isDestroyed()) return;
  try {
    const b = dashboardWin.getNormalBounds();
    fs.mkdirSync(userData(), { recursive: true });
    fs.writeFileSync(windowStateFile(), JSON.stringify({ ...b, maximized: dashboardWin.isMaximized() }));
  } catch (_) {}
}
function scheduleDashboardRetry() {
  if (dashboardRetryTimer || isQuitting) return;
  dashboardRetryTimer = setTimeout(() => {
    dashboardRetryTimer = null;
    if (dashboardWin && !dashboardWin.isDestroyed()) loadDashboard();
  }, 400); // backend usually answers within a second of spawn; a 1.5s
  // retry quantum added up to 1.5s of pure loading-screen time
  if (typeof dashboardRetryTimer.unref === 'function') dashboardRetryTimer.unref();
}
// Never navigate to the dashboard until the backend answers /api/health:
// navigating early replaces the loading screen with Chromium's blank
// white error page, and every retry repeats it — the window looks dead
// while the server is still starting (first launch, DB migration, cert
// generation can take a while on a lab PC).
function checkBackendHealth(done) {
  const protocol = teacherProtocol();
  const transport = protocol === 'https' ? https : http;
  let settled = false;
  const finish = (ok) => { if (!settled) { settled = true; done(ok); } };
  try {
    const req = transport.get(
      `${protocol}://localhost:${serverPort}/api/health`,
      { rejectUnauthorized: false, timeout: 3000 },
      (res) => { res.resume(); res.on('end', () => finish(res.statusCode >= 200 && res.statusCode < 300)); }
    );
    req.on('error', () => finish(false));
    req.on('timeout', () => { req.destroy(); finish(false); });
  } catch (_) { finish(false); }
}
function setLoadingStatus(status, detail) {
  if (!dashboardWin || dashboardWin.isDestroyed()) return;
  if (!dashboardWin.webContents.getURL().startsWith('file:')) return;
  const js = `(()=>{const s=document.getElementById('status');const d=document.getElementById('detail');`
    + `if(s)s.textContent=${JSON.stringify(status)};if(d)d.textContent=${JSON.stringify(detail)};})()`;
  dashboardWin.webContents.executeJavaScript(js).catch(() => {});
}
let dashboardLoadInFlight = false;
function loadDashboard() {
  if (!dashboardWin || dashboardWin.isDestroyed() || dashboardLoaded || dashboardLoadInFlight) return;
  dashboardLoadInFlight = true;
  if (!dashboardWaitStartedAt) dashboardWaitStartedAt = Date.now();
  checkBackendHealth((ok) => {
    dashboardLoadInFlight = false;
    if (!dashboardWin || dashboardWin.isDestroyed() || dashboardLoaded) return;
    if (ok) {
      dashboardWaitStartedAt = 0;
      dashboardWin.loadURL(dashboardUrl())
        .then(() => { dashboardLoaded = true; })
        .catch(() => { dashboardLoaded = false; showLoadingScreen(); scheduleDashboardRetry(); });
      return;
    }
    const waitedSec = Math.round((Date.now() - dashboardWaitStartedAt) / 1000);
    if (waitedSec >= 20) {
      // Show the actual backend failure, not just "taking too long":
      // last log lines name port-in-use / DB / cert / native-module
      // errors, and a diagnostics file is written for support.
      let tail = '';
      try {
        const log = fs.readFileSync(path.join(userData(), 'backend.log'), 'utf8');
        tail = log.trim().split(/\r?\n/).slice(-4).join(' | ').slice(-600);
      } catch (_) {}
      try {
        fs.writeFileSync(path.join(userData(), 'startup-diagnostics.json'), JSON.stringify({
          at: new Date().toISOString(), waitedSec, serverState, serverPort,
          platform: process.platform, arch: process.arch,
          appVersion: app.getVersion(), backendLogTail: tail,
          hint: 'Common causes: port already in use, antivirus/Smart App Control blocking the bundled node, corrupt database, missing VC++ runtime. Send backend.log + this file to support.',
        }, null, 2));
      } catch (_) {}
      setLoadingStatus(
        'The lab server is taking too long to start.',
        `Still retrying automatically (${waitedSec}s). Last server output: ${tail || '(none yet — server process may be blocked by antivirus)'} `
        + `— full details in ${path.join(userData(), 'backend.log')}`
      );
    } else if (waitedSec >= 5) {
      setLoadingStatus('Starting the lab server…', `Waiting for the server to answer (${waitedSec}s)…`);
    }
    scheduleDashboardRetry();
  });
}
function showLoadingScreen() {
  if (!dashboardWin || dashboardWin.isDestroyed()) return;
  if (!dashboardWin.webContents.getURL().startsWith('file:')) {
    dashboardWin.loadFile(path.join(__dirname, 'loading.html')).catch(() => {});
  }
}
function openDashboard() {
  if (dashboardWin && !dashboardWin.isDestroyed()) {
    if (dashboardWin.isMinimized()) dashboardWin.restore();
    dashboardWin.show();
    dashboardWin.focus();
    // Still on the starting screen, or the dashboard load failed while
    // the server was starting (retry only runs while visible): retry.
    if (dashboardWin.webContents.getURL().startsWith('file:') || serverState !== 'running') loadDashboard();
    return;
  }
  const st = loadWindowState();
  dashboardWin = new BrowserWindow({
    width: st.width, height: st.height, x: st.x, y: st.y,
    minWidth: 900, minHeight: 600,
    title: 'Proctify Teacher',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (st.maximized) dashboardWin.maximize();
  dashboardWin.setMenuBarVisibility(false);
  // Starting screen first; swaps to the dashboard as soon as the local
  // server answers (first launch / restart), retrying meanwhile.
  dashboardWin.loadFile(path.join(__dirname, 'loading.html')).catch(() => {});
  dashboardWin.once('ready-to-show', () => { dashboardWin.show(); dashboardWin.focus(); });
  // Start the health check now, in parallel with the loading screen,
  // instead of waiting for its did-finish-load: when the backend is
  // already running (reopen/update relaunch) the dashboard can load
  // immediately. In-flight guard prevents a duplicate navigation.
  loadDashboard();
  dashboardWin.webContents.on('render-process-gone', (_e, details) => {
    // Renderer crash (GPU/driver) also looks like a white window:
    // log it and return to the visible loading screen.
    try { fs.appendFileSync(path.join(userData(), 'crash.log'),
      `${new Date().toISOString()} render-process-gone ${JSON.stringify(details)}\n`); } catch (_) {}
    dashboardLoaded = false;
    showLoadingScreen();
    scheduleDashboardRetry();
  });
  dashboardWin.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3 && isTeacherOrigin(url)) {
      dashboardLoaded = false;
      showLoadingScreen(); // back to a visible status, never blank white
      scheduleDashboardRetry();
    }
  });
  // Stay inside the app for Teacher pages; real external links (support,
  // certificate verify) open in the default browser.
  dashboardWin.webContents.on('will-navigate', (e, url) => {
    if (isTeacherOrigin(url) || url.startsWith('file:')) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  dashboardWin.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('blob:') || url.startsWith('data:')) return { action: 'allow' };
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // Close = hide to tray; the lab server (kiosks, mobile) keeps running.
  // Only tray Quit (or an update restart) actually stops it.
  dashboardWin.on('close', (e) => {
    saveWindowState();
    if (!isQuitting) { e.preventDefault(); dashboardWin.hide(); }
    // No tray on this desktop (some Linux setups): hiding would leave an
    // invisible server with no way to quit it, so close means quit.
    if (!isQuitting && !tray) quitApp();
  });
  dashboardWin.on('closed', () => { dashboardWin = null; dashboardLoaded = false; dashboardWaitStartedAt = 0; });
}
function openDashboardInBrowser() {
  shell.openExternal(dashboardUrl());
}

// ---------------------------------------------------------------------------
// Tray menu + icon update
// ---------------------------------------------------------------------------
function updateTray() {
  if (!tray) return;

  let icon, tooltip;
  if (serverState === 'running') {
    icon    = IMG_GREEN;
    tooltip = updateReady
      ? `Proctify Teacher — update ready`
      : `Proctify Teacher — running on port ${serverPort}`;
  } else if (serverState === 'starting') {
    icon    = IMG_YELLOW;
    tooltip = 'Proctify Teacher — starting…';
  } else {
    icon    = IMG_RED;
    tooltip = 'Proctify Teacher — stopped';
  }

  tray.setImage(icon);
  tray.setToolTip(tooltip);

  const menu = Menu.buildFromTemplate([
    {
      label: 'Open Proctify Teacher',
      click() { if (needsFirstRun()) showFirstRunWindow(); else openDashboard(); },
    },
    {
      label: 'Copy mobile address',
      click() { clipboard.writeText(`${teacherProtocol()}://${primaryIP}:${serverPort}`); },
    },
    {
      label: 'Open in browser (advanced)',
      click() { openDashboardInBrowser(); },
    },
    { type: 'separator' },
    {
      label: `Server: ${primaryIP}:${serverPort}`,
      enabled: false,
    },
    {
      label: `Connected: ${connectedClients}`,
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'Restart Server',
      async click() {
        await stopBackend(true);
        restartCount = 0;
        startBackend();
      },
    },
    { type: 'separator' },
    ...(updateReady ? [{
      label: 'Restart to update',
      click() { restartToInstallUpdate('tray'); },
    }] : []),
    { label: `Version ${app.getVersion()} — ${updateStatus}`, enabled: false },
    {
      label: 'Check for Updates',
      click() { checkForUpdates(true); },
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click() {
        isQuitting = true;
        quitApp();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

// ---------------------------------------------------------------------------
// First-run detection
// ---------------------------------------------------------------------------
function needsFirstRun() {
  // Show the wizard if no usable .env has been written to userData yet.
  // Existence alone is not enough: a truncated/corrupt .env (crash or
  // full disk during setup) made the backend throw on JWT_SECRET and
  // crash-loop with no way back into setup. The admin password is only
  // needed to seed a fresh DB, so an existing DB does not need it here.
  try {
    const raw = fs.readFileSync(envFilePath(), 'utf8');
    const get = (k) => { const m = raw.match(new RegExp('^' + k + '=(.*)$', 'm')); return m ? m[1] : ''; };
    if (get('JWT_SECRET').length < 32) return true;
    if (get('CBT_ADMIN_PASSWORD').length >= 8) return false;
    return !fs.existsSync(path.join(dataDir(), 'cbt.db'));
  } catch (_) { return true; }
}

// ---------------------------------------------------------------------------
// Self-signed TLS certificate generation (inline, no external script needed)
// ---------------------------------------------------------------------------
function generateSelfSignedCert(outDir) {
  // Generate a 2048-bit RSA key pair and a self-signed X.509 certificate
  // using only Node's built-in `crypto` module (no forge, no openssl).
  // The cert covers localhost and all current LAN IPs as SANs.

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding:  { type: 'spki',  format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  // --- minimal DER/ASN.1 helpers ---
  function lenBytes(n) {
    if (n < 0x80) return Buffer.from([n]);
    if (n < 0x100) return Buffer.from([0x81, n]);
    return Buffer.from([0x82, (n >> 8) & 0xff, n & 0xff]);
  }
  function tlv(tag, value) {
    return Buffer.concat([Buffer.from([tag]), lenBytes(value.length), value]);
  }
  function seq(children) { return tlv(0x30, Buffer.concat(children)); }
  function oid(hex)       { return tlv(0x06, Buffer.from(hex, 'hex')); }
  function utf8str(s)     { return tlv(0x0c, Buffer.from(s, 'utf8')); }
  function ia5str(s)      { return tlv(0x16, Buffer.from(s, 'ascii')); }
  function integer(n)     {
    // minimal positive integer encoding
    let hex = n.toString(16);
    if (hex.length % 2) hex = '0' + hex;
    let buf = Buffer.from(hex, 'hex');
    if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0x00]), buf]);
    return tlv(0x02, buf);
  }
  function bitstring(data, unusedBits = 0) {
    return tlv(0x03, Buffer.concat([Buffer.from([unusedBits]), data]));
  }
  function octetstring(data) { return tlv(0x04, data); }
  function contextTag(n, constructed, inner) {
    const tag = (constructed ? 0xa0 : 0x80) | n;
    return tlv(tag, inner);
  }
  function utctime(d) {
    // UTCTime: YYMMDDHHmmssZ
    const pad = (n) => String(n).padStart(2, '0');
    const s =
      String(d.getUTCFullYear()).slice(-2) +
      pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) +
      pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + 'Z';
    return tlv(0x17, Buffer.from(s, 'ascii'));
  }

  // OIDs
  const OID_SHA256_RSA   = '2a864886f70d01010b'; // sha256WithRSAEncryption
  const OID_RSA_ENC      = '2a864886f70d010101'; // rsaEncryption
  const OID_COMMON_NAME  = '550403';
  const OID_ORG          = '55040a';
  const OID_SUBJECT_ALT  = '551d11';              // subjectAltName
  const OID_BASIC_CONSTR = '551d13';              // basicConstraints
  const OID_EXT_KEY_USAGE= '551d25';              // extKeyUsage
  const OID_SERVER_AUTH  = '2b06010505070301';    // id-kp-serverAuth
  const OID_CLIENT_AUTH  = '2b06010505070302';    // id-kp-clientAuth

  const ips = getLocalIPs();
  const now = new Date();
  const exp = new Date(now.getTime() + 10 * 365 * 24 * 60 * 60 * 1000); // 10 years

  // Build SubjectAltName extension value
  // generalName: dNSName [2] and iPAddress [7]
  const dnsNames = ['localhost', os.hostname()];
  const ipAddrs  = ['127.0.0.1', ...ips];
  const sanItems = [
    ...dnsNames.map((n) => tlv(0x82, Buffer.from(n, 'ascii'))),
    ...ipAddrs.map((ip) => {
      const parts = ip.split('.').map(Number);
      if (parts.length === 4 && parts.every((p) => p >= 0 && p <= 255)) {
        return tlv(0x87, Buffer.from(parts));
      }
      return null;
    }).filter(Boolean),
  ];
  const sanValue = octetstring(seq(sanItems));

  // basicConstraints: CA:FALSE
  const bcValue = octetstring(seq([]));

  // extKeyUsage: serverAuth, clientAuth
  const ekuValue = octetstring(seq([
    oid(OID_SERVER_AUTH),
    oid(OID_CLIENT_AUTH),
  ]));

  // Extensions sequence
  const extensions = contextTag(3, true, seq([
    seq([oid(OID_SUBJECT_ALT),  sanValue]),
    seq([oid(OID_BASIC_CONSTR), Buffer.from([0x01, 0x01, 0xff]), bcValue]),
    seq([oid(OID_EXT_KEY_USAGE), ekuValue]),
  ]));

  // Subject / Issuer DN
  // RDNs are SETs (0x31), not SEQUENCEs — encoding them as SEQUENCE made
  // OpenSSL reject the cert (ERR_OSSL_ASN1_WRONG_TAG) and a fresh install
  // crash-looped before the backend ever started.
  const rdn = (children) => tlv(0x31, Buffer.concat(children));
  const dn = seq([
    rdn([seq([oid(OID_COMMON_NAME), utf8str('Proctify Teacher')])]),
    rdn([seq([oid(OID_ORG),         utf8str('Proctify')])]),
  ]);

  // Public key info from PEM
  const pubKeyDer = Buffer.from(
    publicKey.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''),
    'base64'
  );

  // tbsCertificate
  const tbsCert = seq([
    contextTag(0, true, integer(2)),          // version: v3
    integer(Date.now()),                       // serialNumber
    seq([oid(OID_SHA256_RSA), tlv(0x05, Buffer.alloc(0))]), // signatureAlgorithm
    dn,                                        // issuer
    seq([utctime(now), utctime(exp)]),         // validity
    dn,                                        // subject
    Buffer.from(pubKeyDer),                    // subjectPublicKeyInfo
    extensions,
  ]);

  // Sign tbsCert with private key
  const sign = crypto.createSign('SHA256');
  sign.update(tbsCert);
  sign.end();
  const signature = sign.sign({ key: privateKey, dsaEncoding: 'der' });

  // Full certificate DER
  const certDer = seq([
    tbsCert,
    seq([oid(OID_SHA256_RSA), tlv(0x05, Buffer.alloc(0))]),
    bitstring(signature),
  ]);

  const certPem =
    '-----BEGIN CERTIFICATE-----\n' +
    certDer.toString('base64').match(/.{1,64}/g).join('\n') +
    '\n-----END CERTIFICATE-----\n';

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'cert.pem'), certPem, 'utf8');
  // Private key: owner-only permissions.
  fs.writeFileSync(path.join(outDir, 'key.pem'),  privateKey, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(path.join(outDir, 'key.pem'), 0o600); } catch (_) {} // mode is ignored when overwriting
}

// A missing/corrupt/mismatched cert must never crash-loop the backend:
// validate with OpenSSL's parser and regenerate when unusable. This also
// repairs installs created by the old broken cert generator.
function ensureValidCert() {
  try {
    const certPem = fs.readFileSync(certFile(), 'utf8');
    const keyPem = fs.readFileSync(keyFile(), 'utf8');
    const cert = new crypto.X509Certificate(certPem);
    const certPub = cert.publicKey.export({ type: 'spki', format: 'der' });
    const keyPub = crypto.createPublicKey(keyPem).export({ type: 'spki', format: 'der' });
    if (!certPub.equals(keyPub)) throw new Error('cert/key mismatch');
    if (new Date(cert.validTo) < new Date()) throw new Error('cert expired');
    if (new Date(cert.validFrom) > new Date(Date.now() + 5 * 60 * 1000)) throw new Error('cert not yet valid');
    return true;
  } catch (e) {
    try { generateSelfSignedCert(certsDir()); return true; }
    catch (genErr) { console.error('[cert] regeneration failed:', genErr.message); return false; }
  }
}
module.exports = { generateSelfSignedCert, ensureValidCert };

// ---------------------------------------------------------------------------
// Write .env file to userData
// ---------------------------------------------------------------------------
function writeEnvFile({ schoolName, adminUsername, adminPassword, port }) {
  const jwtSecret = crypto.randomBytes(64).toString('hex');
  const p = Number(port) || 3000;

  const lines = [
    `JWT_SECRET=${jwtSecret}`,
    `CBT_ADMIN_USERNAME=${adminUsername}`,
    `CBT_ADMIN_PASSWORD=${adminPassword}`,
    `PORT=${p}`,
    `CBT_DATA_DIR=${dataDir().replace(/\\/g, '/')}`,
    `CBT_TLS_CERT_FILE=${certFile().replace(/\\/g, '/')}`,
    `CBT_TLS_KEY_FILE=${keyFile().replace(/\\/g, '/')}`,
    `CBT_SCHOOL_NAME=${schoolName}`,
    '',
  ];
  fs.mkdirSync(userData(), { recursive: true });
  // The .env carries the admin credential and JWT secret: owner-only.
  // Write-then-rename so a crash/full disk mid-setup cannot leave a
  // truncated .env that suppresses the wizard but cannot start.
  const tmp = envFilePath() + '.tmp';
  fs.writeFileSync(tmp, lines.join('\n'), { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch (_) {}
  fs.renameSync(tmp, envFilePath());
}

// ---------------------------------------------------------------------------
// Read port from stored .env
// ---------------------------------------------------------------------------
function readPortFromEnv() {
  try {
    const raw = fs.readFileSync(envFilePath(), 'utf8');
    const m = raw.match(/^PORT=(\d+)/m);
    if (m) return parseInt(m[1], 10);
  } catch (_) {}
  return 3000;
}

// ---------------------------------------------------------------------------
// Backend process management
// ---------------------------------------------------------------------------
function buildEnvForBackend() {
  return {
    PORT:              String(serverPort),
    CBT_DATA_DIR:      dataDir(),
    CBT_TLS_CERT_FILE: certFile(),
    CBT_TLS_KEY_FILE:  keyFile(),
    // dotenv in the backend will also load the userData .env if CBT_ENV_FILE is set
    CBT_ENV_FILE:      envFilePath(),
    CBT_FRONTEND_DIST: path.join(RESOURCES_PATH, 'frontend', 'dist'),
    CBT_STUDENT_DIST: path.join(RESOURCES_PATH, 'frontend', 'dist-student'),
    CBT_SAMPLES_DIR: path.join(RESOURCES_PATH, 'samples'),
    CBT_DETECTOR_SCRIPT: path.join(RESOURCES_PATH, 'detector', 'proctify_detector.py'),
    CBT_DETECTOR_HOME: path.join(dataDir(), 'detector-runtime'),
    CBT_DETECTOR_SETUP_SCRIPT: path.join(RESOURCES_PATH, 'scripts', process.platform === 'win32' ? 'setup-native-detection.ps1' : 'setup-native-detection.sh'),
    PROCTIFY_DETECTOR_MODEL: fs.existsSync(path.join(RESOURCES_PATH, 'detector', 'models', 'yolox_tiny.onnx'))
      ? path.join(RESOURCES_PATH, 'detector', 'models', 'yolox_tiny.onnx')
      : path.join(dataDir(), 'detector-runtime', 'models', 'yolox_tiny.onnx'),
    // Tell dotenv where to find the env file (some versions honour --dotenv-path)
    DOTENV_CONFIG_PATH: envFilePath(),
  };
}

function startBackend() {
  if (backendProc) return; // already running
  ensureValidCert();

  serverState = 'starting';
  updateTray();

  if (!fs.existsSync(BACKEND_ENTRY)) {
    serverState = 'stopped';
    updateTray();
    dialog.showErrorBox(
      'Proctify Teacher',
      `Backend entry point not found:\n${BACKEND_ENTRY}\n\nThe installation may be corrupt.`
    );
    return;
  }

  // Resolve the runtime that will execute the backend entry point:
  // 1. a node binary bundled as an extra resource (packaged builds),
  // 2. a node binary found on PATH (works for node.exe on Windows and plain
  //    `node` elsewhere),
  // 3. the Electron binary itself in ELECTRON_RUN_AS_NODE mode, which needs
  //    no external node at all.
  // The chosen runtime may require extra env entries (see ELECTRON_RUN_AS_NODE).
  const runtime = resolveBackendRuntime();
  const nodeBin = runtime.bin;

  // Load the userData .env file into the environment before spawning so
  // the backend picks it up even when dotenv's config path override isn't
  // honoured by the version in use. Managed keys (data/certs/frontend
  // paths, port) are applied AFTER it: the .env stores absolute paths
  // from setup day, and a moved profile or restored data folder must not
  // point the backend back at the old location.
  const env = { ...process.env };
  try {
    const raw = fs.readFileSync(envFilePath(), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (m) env[m[1]] = m[2];
    }
  } catch (_) {}
  Object.assign(env, buildEnvForBackend());

  const proc = spawn(nodeBin, [BACKEND_ENTRY], {
    cwd: BACKEND_DIR,
    env: { ...env, ...runtime.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  backendProc = proc;

  // Packaged GUI apps have no visible console: persist backend output so
  // a lab failure is diagnosable after the fact. Rotate at ~5 MB.
  const logFile = path.join(userData(), 'backend.log');
  try {
    fs.mkdirSync(userData(), { recursive: true });
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 5 * 1024 * 1024) {
      fs.renameSync(logFile, logFile + '.old');
    }
    fs.appendFileSync(logFile, `\n--- backend start ${new Date().toISOString()} (${nodeBin}) ---\n`);
  } catch (_) {}
  const logChunk = (chunk) => { try { fs.appendFileSync(logFile, chunk); } catch (_) {} };

  let stdoutTail = '';
  proc.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    process.stdout.write(`[backend] ${text}`);
    logChunk(chunk);
    // The backend prints this exact string when it is ready; it can be
    // split across chunks, so match against a rolling tail.
    stdoutTail = (stdoutTail + text).slice(-256);
    if (stdoutTail.includes('CBT Server is running')) {
      serverState = 'running';
      restartCount = 0;
      updateTray();
    }
  });

  proc.stderr.on('data', (chunk) => {
    process.stderr.write(`[backend:err] ${chunk.toString()}`);
    logChunk(chunk);
  });

  // 'error' (spawn failed) and 'exit' can both fire, or only one of them;
  // handle the end of THIS process exactly once. An intentional stop
  // (Restart/Quit/update) must not schedule an auto-restart, and a stale
  // process exiting must not clear a newer backendProc.
  let endHandled = false;
  const onBackendEnd = (code, signal) => {
    if (endHandled) return;
    endHandled = true;
    if (backendProc === proc) backendProc = null;
    if (isQuitting || proc.__proctifyStopping) return;
    serverState = 'stopped';
    updateTray();
    if (restartCount < MAX_RESTARTS) {
      restartCount++;
      console.log(`[tray] backend exited (${code ?? signal}); restarting in ${RESTART_DELAY_MS}ms (attempt ${restartCount}/${MAX_RESTARTS})`);
      const t = setTimeout(startBackend, RESTART_DELAY_MS);
      if (typeof t.unref === 'function') t.unref();
    } else {
      console.error('[tray] backend exceeded max restarts — giving up');
      dialog.showErrorBox(
        'Proctify Teacher',
        `The server process crashed repeatedly and has been stopped.\nDetails: ${logFile}`
      );
    }
  };
  proc.on('exit', onBackendEnd);
  proc.on('error', (err) => {
    console.error('[tray] failed to spawn backend:', err.message);
    logChunk(Buffer.from(`[spawn error] ${err.message}\n`));
    onBackendEnd(null, err.message);
  });
}

/** Gracefully stop the backend process. */
function stopBackend(waitForExit = true) {
  return new Promise((resolve) => {
    if (!backendProc) { resolve(); return; }
    const proc = backendProc;
    backendProc = null;
    proc.__proctifyStopping = true;

    let done = false;
    let forceKill = null;
    const finish = () => { if (!done) { done = true; clearTimeout(forceKill); resolve(); } };

    proc.once('exit', finish);
    proc.once('error', finish);

    try { proc.kill('SIGTERM'); } catch (_) {}

    // Force-kill after 5 s if the process hasn't exited.
    forceKill = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch (_) {}
      finish();
    }, 5000);
    if (typeof forceKill.unref === 'function') forceKill.unref();

    if (!waitForExit) resolve();
  });
}

/**
 * Resolve the binary (and any extra env) used to run the backend.
 * Preference order: bundled node resource, node on PATH, then this Electron
 * executable with ELECTRON_RUN_AS_NODE=1 (always available, no external node).
 */
function resolveBackendRuntime() {
  const exe = process.execPath;
  // Packaged, execPath is "Proctify Teacher(.exe)" — still Electron, even
  // though the name is not "electron". Spawning it without
  // ELECTRON_RUN_AS_NODE would just relaunch this app (single-instance
  // lock) and the backend would never start.
  const isElectron = !!process.versions.electron
    || /electron(\.exe)?$/i.test(path.basename(exe));
  if (!isElectron) {
    return { bin: exe, env: {} }; // already plain node (dev: `node main.js`)
  }
  const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const bundled = path.join(RESOURCES_PATH, 'node-bin', exeName);
  if (fs.existsSync(bundled) && runtimeWorks(bundled)) {
    return { bin: bundled, env: {} };
  }
  const onPath = findNodeBin();
  if (onPath) {
    return { bin: onPath, env: {} };
  }
  return { bin: exe, env: { ELECTRON_RUN_AS_NODE: '1' } };
}

// A bundled node built on a newer CI image may not run on an older lab
// Ubuntu (glibc) or a different arch: existence is not proof. Probe once
// so resolution can fall back instead of crash-looping the backend.
const runtimeProbeCache = new Map();
function runtimeWorks(bin) {
  if (!runtimeProbeCache.has(bin)) {
    let ok = false;
    try {
      execFileSync(bin, ['--version'], { timeout: 5000, stdio: 'ignore', windowsHide: true });
      ok = true;
    } catch (e) { console.error('[backend] bundled runtime unusable:', bin, e.message); }
    runtimeProbeCache.set(bin, ok);
  }
  return runtimeProbeCache.get(bin);
}

/** Find the system `node` binary on PATH, or null when unavailable. */
function findNodeBin() {
  const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const candidates = process.env.PATH
    ? process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, exeName))
    : [];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  // No node on PATH: return null so the caller falls back to
  // ELECTRON_RUN_AS_NODE instead of spawning a bare 'node' that fails
  // with ENOENT and leaves the backend down.
  return null;
}

// ---------------------------------------------------------------------------
// Health polling
// ---------------------------------------------------------------------------
function startHealthPoll() {
  if (healthPollTimer) return;
  healthPollTimer = setInterval(pollHealth, 5000);
  pollHealth(); // immediate first check
}

function pollHealth() {
  const protocol = (fs.existsSync(certFile()) && fs.existsSync(keyFile())) ? 'https' : 'http';
  const url = `${protocol}://localhost:${serverPort}/api/health`;

  const transport = protocol === 'https' ? https : http;
  const req = transport.get(
    url,
    // Allow self-signed certs from our own server.
    { rejectUnauthorized: false, timeout: 4000 },
    (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          if (json && json.status) {
            serverState       = 'running';
            restartCount      = 0;
            connectedClients  = typeof json.connectedClients === 'number' ? json.connectedClients : connectedClients;
            primaryIP         = json.primaryIP || primaryIP;
            serverPort        = json.port      || serverPort;
            updateTray();
          }
        } catch (_) {}
      });
    }
  );
  req.on('error', () => {
    // No response — if we thought we were running, switch to starting/yellow
    // so the user knows something is wrong without declaring it fully stopped.
    if (serverState === 'running') {
      serverState = 'starting';
      updateTray();
    }
  });
  req.on('timeout', () => req.destroy());
}

// ---------------------------------------------------------------------------
// Auto-updater
// ---------------------------------------------------------------------------
// Restart-to-install is gated on NO live exam: restarting takes the
// lab server down under seated students. Checking/downloading stays
// ungated (background download during an exam is fine); only the
// restart waits. The portal command is also gated server-side
// (releases.js 409) — this re-check closes the race where an exam
// starts between the click and the restart, and covers the tray and
// the manual-check dialog, which never reach the backend route.
function fetchLiveExamState() {
  return new Promise((resolve) => {
    const protocol = teacherProtocol();
    const transport = protocol === 'https' ? https : http;
    const req = transport.get(
      `${protocol}://localhost:${serverPort}/api/health`,
      { rejectUnauthorized: false, timeout: 3000 },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          try {
            const json = JSON.parse(body);
            resolve(json && json.liveExam ? json.liveExam : null);
          } catch (_) { resolve(null); }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}
async function restartToInstallUpdate(source) {
  if (!updateReady || !autoUpdater) return false;
  const live = await fetchLiveExamState();
  // Unknown state blocks only while the backend is believed running
  // (it may be serving an exam we cannot see). A stopped backend
  // cannot be serving an exam, and blocking then would strand the
  // update behind the very failure a restart would fix.
  const blocked = live ? !!live.active : serverState === 'running';
  if (blocked) {
    const message = live && live.active
      ? 'Update ready — restart postponed: an exam is live in the lab. Restart to install after the exam ends.'
      : 'Update ready — restart postponed: could not confirm the lab is idle. Try again in a moment.';
    logUpdate(message);
    // Tray/dialog clicks are a person waiting for feedback; a portal
    // command must never pop a modal over a running exam (the status
    // above is what the portal banner shows instead).
    if (source === 'tray' || source === 'dialog') {
      dialog.showMessageBox({ type: 'info', title: 'Update Ready', message, buttons: ['OK'] });
    }
    return false;
  }
  isQuitting = true;
  await stopBackend(true);
  autoUpdater.quitAndInstall(true, true);
  return true;
}
function setupAutoUpdater() {
  if (!autoUpdater || !app.isPackaged || !CAN_AUTO_UPDATE) { updateStatus = CAN_AUTO_UPDATE ? 'Auto-update unavailable in this build' : 'Manual .deb update'; writeUpdaterStatus({}); return; }
  autoUpdater.channel = 'teacher';
  autoUpdater.allowPrerelease = app.getVersion().includes('-');
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => logUpdate('Checking for updates…'));
  autoUpdater.on('update-available', (info) => logUpdate(`Downloading update v${info.version}…`));
  autoUpdater.on('download-progress', (pr) => logUpdate(`Downloading update… ${Math.round(pr.percent)}%`));
  autoUpdater.on('update-not-available', () => {
    logUpdate(`Up to date (v${app.getVersion()})`);
    if (manualUpdateCheck) dialog.showMessageBox({ type:'info', title:'Updates', message:`Proctify Teacher is up to date (v${app.getVersion()}).`, buttons:['OK'] });
    manualUpdateCheck = false;
  });
  autoUpdater.on('update-downloaded', async (info) => {
    updateReady = true; logUpdate(`Update v${info.version} ready — restart to install`);
    // Never pop a modal over a running exam: a background download only
    // adds "Restart to update" to the tray. Prompt only when the teacher
    // explicitly checked for updates.
    if (!manualUpdateCheck) return;
    manualUpdateCheck = false;
    const r = await dialog.showMessageBox({ type:'info', title:'Update Ready', message:`Proctify Teacher v${info.version} downloaded.`, detail:'Restart now to install? Exam data is kept.', buttons:['Restart now','Later'], defaultId:0 });
    if (r.response === 0) await restartToInstallUpdate('dialog');
  });
  autoUpdater.on('error', (err) => {
    logUpdate(`Update check failed: ${err.message}`);
    if (manualUpdateCheck) dialog.showErrorBox('Update Check Failed', err.message + '\n\nYou can also download the latest installer from proctify.pages.dev/downloads — data is kept.');
    manualUpdateCheck = false;
  });
}
let updateCheckInFlight = false;
async function checkForUpdates(manual = false) {
  if (!autoUpdater || !app.isPackaged || !CAN_AUTO_UPDATE) {
    if (manual) dialog.showMessageBox({ type:'info', title:'Updates', message: !CAN_AUTO_UPDATE ? 'Install the new Proctify Teacher .deb from the Downloads page — exam data is kept.' : 'Auto-update is not available in this build. Download the latest installer from proctify.pages.dev/downloads — data is kept.', buttons:['OK'] });
    return;
  }
  if (updateReady) { logUpdate('Update ready — restart to install'); return; }
  if (updateCheckInFlight) { if (manual) manualUpdateCheck = true; return; }
  updateCheckInFlight = true;
  manualUpdateCheck = manual;
  logUpdate('Checking for updates…');
  try { await autoUpdater.checkForUpdates(); } catch (err) { /* error event reports */ }
  finally { updateCheckInFlight = false; }
}
let lastUpdaterCommandId = (()=>{ try{ return JSON.parse(fs.readFileSync(path.join(app.getPath('userData'),'updater-command.json'),'utf8')).id||0; }catch(_){ return 0; } })();
function pollUpdaterCommand() {
  try {
    const cmd = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'updater-command.json'), 'utf8'));
    if (!cmd || !cmd.id || cmd.id <= lastUpdaterCommandId) return;
    lastUpdaterCommandId = cmd.id; try{ fs.unlinkSync(path.join(app.getPath('userData'),'updater-command.json')); }catch(_){}
    if (cmd.action === 'check') checkForUpdates(true);
    else if (cmd.action === 'restart') {
      if (updateReady) restartToInstallUpdate('portal');
      else checkForUpdates(true);
    }
  } catch (_) { /* no command yet */ }
}
function startUpdateSchedule() {
  setInterval(pollUpdaterCommand, 3000);
  setTimeout(() => checkForUpdates(false), 10_000);
  updateCheckTimer = setInterval(() => checkForUpdates(false), 15 * 60 * 1000);
  if (typeof updateCheckTimer.unref === 'function') updateCheckTimer.unref();
}
// Probe-bind the chosen port the same way the backend will (0.0.0.0).
function checkPortAvailable(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (err) => {
      if (err.code === 'EADDRINUSE') resolve(`Port ${port} is already in use on this PC. Choose another port (for example 3001).`);
      else if (err.code === 'EACCES') resolve(`Port ${port} needs administrator rights on this PC. Choose a port above 1024 (for example 3000).`);
      else resolve(`Port ${port} cannot be used: ${err.message}`);
    });
    srv.listen(port, '0.0.0.0', () => srv.close(() => resolve(null)));
  });
}

// ---------------------------------------------------------------------------
// First-run BrowserWindow
// ---------------------------------------------------------------------------
function showFirstRunWindow() {
  if (firstRunWin) { firstRunWin.focus(); return; }

  firstRunWin = new BrowserWindow({
    width:           500,
    height:          520,
    resizable:       false,
    maximizable:     false,
    fullscreenable:  false,
    title:           'Proctify Teacher — Initial Setup',
    icon:            path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false,
      sandbox:          false,
    },
  });

  firstRunWin.setMenuBarVisibility(false);
  firstRunWin.loadFile(path.join(__dirname, 'first-run.html'));

  firstRunWin.on('closed', () => {
    firstRunWin = null;
    // Closed without finishing setup and no tray to reopen from: quit
    // instead of leaving an invisible process holding the single-instance
    // lock. After a successful submit needsFirstRun() is already false.
    if (!tray && !isQuitting && needsFirstRun()) quitApp();
  });
}

// IPC: renderer asks for local IPs
ipcMain.handle('get-local-ips', () => getLocalIPs());

// IPC: renderer submits first-run form
ipcMain.handle('first-run-submit', async (_event, data) => {
  try {
    if (!needsFirstRun()) return { ok: false, error: 'Proctify Teacher is already set up.' };
    const schoolName = String(data?.schoolName || '').trim();
    const adminUsername = String(data?.adminUsername || '').trim();
    const adminPassword = String(data?.adminPassword || '');

    // Basic validation (renderer already validates, this is a safety net).
    // CR/LF in any field would inject extra lines into the .env file.
    if (!schoolName || !adminUsername || !adminPassword) {
      return { ok: false, error: 'All fields are required.' };
    }
    if (/[\r\n]/.test(schoolName + adminUsername + adminPassword)) {
      return { ok: false, error: 'Fields must not contain line breaks.' };
    }
    if (adminPassword.length < 8) {
      return { ok: false, error: 'Password must be at least 8 characters.' };
    }
    const p = Number(data?.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      return { ok: false, error: 'Port must be a number between 1 and 65535.' };
    }
    // Fail in the wizard (where the port can still be changed), not as a
    // crash-looping backend after setup is marked done.
    const portError = await checkPortAvailable(p);
    if (portError) return { ok: false, error: portError };
    serverPort = p;

    // 1. Create the data directory
    fs.mkdirSync(dataDir(), { recursive: true });

    // 2. Generate self-signed TLS certificate
    try {
      generateSelfSignedCert(certsDir());
    } catch (certErr) {
      console.error('[first-run] cert generation failed:', certErr.message);
      // Non-fatal: startBackend retries via ensureValidCert / HTTP mode
    }

    // 3. Write userData .env last: it is the "setup done" marker, so a
    // failure above must leave the wizard reachable on next launch.
    fs.mkdirSync(userData(), { recursive: true });
    writeEnvFile({ schoolName, adminUsername, adminPassword, port: p });

    // 4. Start at login so the server is ready before the exam
    ensureAutostart();

    // 5. Close the wizard and launch the backend
    if (firstRunWin) {
      firstRunWin.close();
      firstRunWin = null;
    }

    startBackend();
    startHealthPoll();
    openDashboard(); // straight into the app window, no browser step

    return { ok: true };
  } catch (err) {
    console.error('[first-run] setup failed:', err);
    return { ok: false, error: err.message || 'Setup failed.' };
  }
});

// ---------------------------------------------------------------------------
// Quit helper
// ---------------------------------------------------------------------------
async function quitApp() {
  isQuitting = true;
  if (healthPollTimer) { clearInterval(healthPollTimer); healthPollTimer = null; }
  if (updateCheckTimer) { clearInterval(updateCheckTimer); updateCheckTimer = null; }
  await stopBackend(true);
  app.quit();
}

// The dashboard window loads https://localhost with our own self-signed
// lab certificate. Trust it only when it is exactly the cert this install
// generated (fingerprint match) and only for the local Teacher origin —
// every other certificate error stays rejected.
app.on('certificate-error', (event, _webContents, url, _error, certificate, callback) => {
  try {
    if (!isTeacherOrigin(url)) return callback(false);
    const ours = new crypto.X509Certificate(fs.readFileSync(certFile(), 'utf8'));
    const norm = (fp) => String(fp || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
    // Electron reports "sha256/<base64 hash of the whole cert DER>".
    // Accept that, or a plain cert fingerprint, only for OUR cert.
    const spkiPin = 'sha256/' + crypto.createHash('sha256').update(ours.raw).digest('base64');
    const oursFps = [ours.fingerprint, ours.fingerprint256, ours.fingerprint512].map(norm);
    if (certificate.fingerprint === spkiPin || oursFps.includes(norm(certificate.fingerprint))) {
      event.preventDefault();
      return callback(true);
    }
  } catch (e) { console.error('[cert] dashboard trust check failed:', e.message); }
  console.error('[cert] rejected certificate for', url);
  return callback(false);
});

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
app.whenReady().then(() => {
  migrateLegacyUserData();
  // Real app window + tray server: closing the window hides it (see
  // openDashboard), so window-all-closed must never quit the server.
  app.on('window-all-closed', (e) => { e.preventDefault?.(); });
  app.on('activate', () => { if (!needsFirstRun()) openDashboard(); });

  // ---- Create the tray (best-effort: some Linux desktops have none) ----
  try {
    tray = new Tray(IMG_YELLOW);
    tray.on('click', () => { if (needsFirstRun()) showFirstRunWindow(); else openDashboard(); });
    tray.on('double-click', () => { if (needsFirstRun()) showFirstRunWindow(); else openDashboard(); });
  } catch (e) {
    console.error('[tray] unavailable on this desktop:', e.message);
    tray = null;
  }
  updateTray(); // sets initial menu + tooltip

  // Keep login autostart registered (self-healing after update/move).
  if (!needsFirstRun()) ensureAutostart();

  // ---- First run or normal start ----
  if (needsFirstRun()) {
    showFirstRunWindow();
  } else {
    serverPort = readPortFromEnv();
    primaryIP  = getLocalIPs()[0] || '—';
    startBackend();
    startHealthPoll();
    // Manual double-click opens the app window on every platform;
    // login autostart passes --hidden and stays in the tray.
    if (!HIDDEN_LAUNCH || pendingOpenDashboard) openDashboard();
  }

  // ---- Auto-updater ----
  setupAutoUpdater();
  startUpdateSchedule();
});

app.on('before-quit', async (e) => {
  if (!isQuitting) {
    e.preventDefault();
    isQuitting = true;
    await stopBackend(true);
    app.quit();
  }
});
