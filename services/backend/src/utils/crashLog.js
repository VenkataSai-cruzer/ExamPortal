// Local crash capture — real apps record crashes before reporting them.
// Proctify is offline-first: crashes are appended to crash.log in the
// data directory and included in the diagnostics export. Nothing is
// uploaded automatically (no telemetry without explicit opt-in).
const fs = require('fs');
const path = require('path');

function crashLogPath(dataDir) {
  return path.join(dataDir, 'crash.log');
}

function recordCrash(dataDir, kind, err) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const entry = `\n--- ${kind} ${new Date().toISOString()} v${require('../../package.json').version} ---\n${(err && err.stack) || err}\n`;
    const file = crashLogPath(dataDir);
    if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024) {
      fs.renameSync(file, file + '.old');
    }
    fs.appendFileSync(file, entry);
  } catch (_) { /* never crash while recording a crash */ }
}

function installCrashHandlers(dataDir) {
  process.on('uncaughtException', (err) => {
    recordCrash(dataDir, 'uncaughtException', err);
    console.error('[crash]', err);
    // Match Node default: an uncaught exception leaves state unknown;
    // the Teacher watchdog restarts the backend.
    process.exit(1);
  });
  process.on('unhandledRejection', (err) => {
    recordCrash(dataDir, 'unhandledRejection', err);
    console.error('[crash] unhandledRejection', err);
  });
}

module.exports = { installCrashHandlers, recordCrash, crashLogPath };
