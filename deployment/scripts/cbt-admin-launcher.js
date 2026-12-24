// CBT Admin Launcher for the server computer.
// Communicates with the actual CBT server (HTTP health API + service controller)
// and with the SQLite database directly (read-only) to report:
//   - server status (Running/Stopped)
//   - server IP and port
//   - database health
//   - connected device count
//   - active examination status
//   - recent activity/error information
//   - application version
// Usage:
//   node deployment/scripts/cbt-admin-launcher.js [--open-portal] [--start] [--stop] [--restart]
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..', '..');

// Load backend/.env before reading PORT/CBT_DATA_DIR.
try {
  const dotenv = require(path.join(ROOT, 'services', 'backend', 'node_modules', 'dotenv'));
  dotenv.config({ path: path.join(ROOT, 'services', 'backend', '.env'), override: false });
} catch (e) {
  try { require('dotenv').config({ path: path.join(ROOT, 'services', 'backend', '.env'), override: false }); } catch (e2) {}
}

const service = require('./cbt-server-service.js');

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
}
const openPortalRequested = process.argv.includes('--open-portal');
const doStart = process.argv.includes('--start');
const doStop = process.argv.includes('--stop');
const doRestart = process.argv.includes('--restart');

const PORT = parseInt(process.env.PORT || '3000', 10);
const DATA_DIR = process.env.CBT_DATA_DIR || path.join(ROOT, 'services', 'backend', 'data');
const DB_PATH = path.join(DATA_DIR, 'cbt.db');
const APP_VERSION = (require(path.join(ROOT, 'package.json'))).version;

async function fetchJson(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
  } catch (e) { return null; }
}

async function getServerInfo() {
  const health = await fetchJson(`http://127.0.0.1:${PORT}/api/health`);
  if (health && health.status === 'ok') {
    return { reachable: true, port: health.port || PORT, ip: health.primaryIP || null, ips: health.localIPs || [] };
  }
  return { reachable: false, port: PORT, ip: null, ips: [] };
}

function dbInfo() {
  let mod;
  try {
    mod = require(path.join(ROOT, 'services', 'backend', 'node_modules', 'better-sqlite3'));
  } catch (e) {
    return { ok: false, error: 'better-sqlite3 not found: ' + e.message };
  }
  if (!fs.existsSync(DB_PATH)) {
    return { ok: false, error: 'Database file not found: ' + DB_PATH };
  }
  let db;
  try {
    db = new mod(DB_PATH, { readonly: true, fileMustExist: true });
  } catch (e) {
    return { ok: false, error: e.message };
  }
  try {
    let integrity = 'unknown';
    try { integrity = db.pragma('integrity_check', { simple: true }); } catch (e) {}
    let deviceCount = 0;
    try { deviceCount = db.prepare('SELECT COUNT(*) as c FROM kiosk_devices WHERE is_active = 1').get().c; } catch (e) {}
    let activeAttempts = 0;
    try { activeAttempts = db.prepare("SELECT COUNT(*) as c FROM exam_attempts WHERE status = 'in_progress'").get().c; } catch (e) {}
    let recentActivity = [];
    try {
      recentActivity = db.prepare('SELECT actor, action, details, created_at FROM activity_log ORDER BY id DESC LIMIT 10').all();
    } catch (e) {}
    let recentCommandErrors = [];
    try {
      recentCommandErrors = db.prepare("SELECT command, payload, status, created_at FROM device_commands WHERE status IN ('failed','expired') ORDER BY id DESC LIMIT 10").all();
    } catch (e) {}
    db.close();
    return { ok: true, integrity, deviceCount, activeAttempts, recentActivity, recentCommandErrors, dbPath: DB_PATH };
  } catch (e) {
    try { db.close(); } catch (e2) {}
    return { ok: false, error: e.message };
  }
}

async function serviceStatus() {
  try { return await service.status(); } catch (e) { return { running: false, error: e.message }; }
}

function openPortalUrl(ip) {
  const url = `http://${ip || '127.0.0.1'}:${PORT}/`;
  if (process.platform === 'win32') {
    require('child_process').exec(`start "" "${url}"`, () => {});
  } else if (process.platform === 'darwin') {
    require('child_process').exec(`open "${url}"`);
  } else {
    require('child_process').exec(`xdg-open "${url}"`);
  }
}

async function main() {
  // Perform requested actions BEFORE generating the final status report.
  if (doStart) { await service.start(); }
  if (doStop) { await service.stop(); }
  if (doRestart) { await service.restart(); }

  const st = await serviceStatus();
  const info = await getServerInfo();
  const db = dbInfo();

  const report = {
    appVersion: APP_VERSION,
    service: st,
    server: info,
    database: db,
  };
  if (openPortalRequested && info.ip) openPortalUrl(info.ip);

  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

module.exports = {
  main,
  serviceStatus,
  getServerInfo,
  dbInfo,
  openPortalUrl,
  argValue,
  PORT,
  DATA_DIR,
  DB_PATH,
  APP_VERSION,
  ROOT,
};
