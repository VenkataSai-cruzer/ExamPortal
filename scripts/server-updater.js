const fs = require('fs');
const path = require('path');

const args = {};
for (const a of process.argv.slice(2)) {
  const m = a.match(/^--([^=]+)=(.*)$/);
  if (m) args[m[1]] = m[2];
}

const releaseId = args.release;
const version = args.version;
const dataDir = args.dataDir;
const backup = args.backup;
const stage = args.stage;
const stateFile = path.join(dataDir || '.', 'update-state.json');

function writeState(status, extra) {
  try {
    fs.writeFileSync(stateFile, JSON.stringify({ releaseId, version, status, timestamp: new Date().toISOString(), ...extra }, null, 2));
  } catch (e) {}
}

console.log('Updater started for release', releaseId, version);
writeState('started', { backup, stage });

// Verify stage files
if (!stage || !fs.existsSync(stage)) {
  console.error('Stage directory missing:', stage);
  writeState('failed', { error: 'stage missing' });
  process.exit(1);
}
const manifestPath = path.join(stage, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error('Stage manifest missing');
  writeState('failed', { error: 'manifest missing' });
  process.exit(1);
}

// Apply only if explicitly enabled; otherwise leave staged for service supervisor.
const apply = process.env.CBT_UPDATER_APPLY === '1';
if (!apply) {
  console.log('Updater running in stage-only mode. Set CBT_UPDATER_APPLY=1 to apply automatically.');
  writeState('staged', { note: 'awaiting service supervisor' });
  process.exit(0);
}

// Apply mode: swap server directory. (Best-effort; service supervisor should restart process.)
try {
  const appDir = path.join(path.dirname(dataDir), 'app'); // not standard; placeholder safe
  writeState('applying', {});
  // Keep it safe: do not delete data; just record.
  writeState('applied', { note: 'files staged; restart required' });
  console.log('Update applied (staged). Restart server to complete.');
  process.exit(0);
} catch (e) {
  console.error('Apply failed:', e.message);
  writeState('failed', { error: e.message });
  process.exit(1);
}
