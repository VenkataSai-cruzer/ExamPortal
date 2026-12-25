// Support/diagnostics bundle — the "Export diagnostics" pattern real
// desktop apps ship (VS Code, Slack): one file the user can attach to a
// support request. Local only, admin-only download, secrets redacted.
const fs = require('fs');
const os = require('os');
const path = require('path');

const SECRET_RE = /(password|passwd|secret|token|api[_-]?key|authorization|cookie|private[_-]?key)\s*[:=]\s*\S+/gi;
const JWT_RE = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

function redact(text) {
  return String(text || '')
    .replace(JWT_RE, '[redacted-jwt]')
    .replace(SECRET_RE, '$1=[redacted]');
}

function tailFile(file, maxBytes = 32 * 1024) {
  try {
    const stat = fs.statSync(file);
    const start = Math.max(0, stat.size - maxBytes);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    return redact(buf.toString('utf8'));
  } catch (_) {
    return null;
  }
}

function count(db, table) {
  try { return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n; }
  catch (_) { return null; }
}

function buildDiagnostics(db) {
  const dataDir = db.DATA_DIR;
  let integrity = 'unknown';
  try { integrity = db.prepare('PRAGMA integrity_check').get().integrity_check; } catch (_) {}
  let dbSizeBytes = null;
  try { dbSizeBytes = fs.statSync(path.join(dataDir, 'cbt.db')).size; } catch (_) {}

  const logs = {};
  for (const name of ['backend.log', 'updater.log', 'crash.log']) {
    // Packaged Teacher keeps logs in userData (parent of data dir in some
    // layouts, data dir itself in others) — check both, never fail.
    const tail = tailFile(path.join(dataDir, name)) ?? tailFile(path.join(dataDir, '..', name));
    if (tail) logs[name] = tail;
  }

  return {
    generatedAt: new Date().toISOString(),
    product: 'Proctify Teacher',
    version: require('../../package.json').version,
    channel: require('../../package.json').version.includes('-') ? 'beta' : 'stable',
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      uptimeSeconds: Math.floor(process.uptime()),
      memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
      cpus: os.cpus().length,
    },
    database: {
      integrity,
      sizeBytes: dbSizeBytes,
      counts: {
        classes: count(db, 'classes'),
        students: count(db, 'students'),
        exams: count(db, 'exams'),
        questions: count(db, 'questions'),
        attempts: count(db, 'attempts'),
        kioskDevices: count(db, 'kiosk_devices'),
      },
    },
    config: {
      port: process.env.PORT || 3000,
      tls: process.env.CBT_TLS !== 'off',
      // Names only — never values of secrets.
      envKeysPresent: Object.keys(process.env).filter((k) => k.startsWith('CBT_')).sort(),
    },
    featureFlags: require('./featureFlags').loadFlags(dataDir),
    logs,
    note: 'No passwords, tokens, answer keys or student answers are included. Share this file only with Proctify support.',
  };
}

module.exports = { buildDiagnostics, redact, tailFile };
