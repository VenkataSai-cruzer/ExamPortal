const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { liveExamState } = require('../utils/liveExam');

const router = express.Router();
// Installed version is the shipped package version, always. The old
// CBT_APP_VERSION env override could report a version that was never
// installed, so it is gone (nothing set it).
const installedVersion = () => require('../../package.json').version;
router.use(requireAdmin);

const { DATA_DIR } = db;
const RELEASES_DIR = path.join(DATA_DIR, 'releases');
if (!fs.existsSync(RELEASES_DIR)) fs.mkdirSync(RELEASES_DIR, { recursive: true });

function sha256Buffer(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function sha256File(filePath) { return sha256Buffer(fs.readFileSync(filePath)); }

const PUBLIC_KEY_PATH = process.env.RELEASE_PUBLIC_KEY_PATH || path.join(__dirname, '..', '..', 'config', 'release-public.pem');

function getPublicKey(keyId) {
  if (!keyId) {
    if (!fs.existsSync(PUBLIC_KEY_PATH)) return null;
    return crypto.createPublicKey(fs.readFileSync(PUBLIC_KEY_PATH));
  }
  const safe = String(keyId).replace(/[^a-zA-Z0-9._-]/g, '');
  const p = path.join(__dirname, '..', '..', 'config', 'release-keys', safe + '.pem');
  if (fs.existsSync(p)) return crypto.createPublicKey(fs.readFileSync(p));
  if (keyId === 'cbt-dev-2026' && fs.existsSync(PUBLIC_KEY_PATH)) {
    return crypto.createPublicKey(fs.readFileSync(PUBLIC_KEY_PATH));
  }
  return null;
}

function verifyManifestSignature(manifestBuf, sigBase64, keyId) {
  const pk = getPublicKey(keyId);
  if (!pk) throw new Error('Release public key not configured for key_id=' + (keyId || 'default'));
  if (!sigBase64) throw new Error('Missing manifest signature.');
  const sig = Buffer.from(String(sigBase64).trim(), 'base64');
  const ok = crypto.verify(null, manifestBuf, pk, sig);
  if (!ok) throw new Error('Invalid manifest signature.');
  return true;
}

function githubConfig() {
  // Legacy RELEASE_HOST_URL / RELEASE_HOST_TOKEN fallbacks removed:
  // the release path is GitHub (GITHUB_RELEASE_REPO) or manual import.
  const repo = process.env.GITHUB_RELEASE_REPO || null;
  const token = process.env.GITHUB_RELEASE_TOKEN || process.env.GITHUB_TOKEN || null;
  return { repo, token };
}

async function ghFetch(url) {
  const { token } = githubConfig();
  const headers = { 'Accept': 'application/vnd.github+json', 'User-Agent': 'cbt-server' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(`GitHub API ${r.status}: ${await r.text()}`);
  return r;
}

async function downloadAsset(asset, destPath) {
  const { token } = githubConfig();
  const headers = { 'Accept': 'application/octet-stream', 'User-Agent': 'cbt-server' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const tryUrl = async (url) => {
    const r = await fetch(url, { headers, redirect: 'follow' });
    if (!r.ok) throw new Error(`Asset download failed ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    fs.writeFileSync(destPath, buf);
    return buf;
  };
  try { return await tryUrl(asset.url); }
  catch (e) {
    if (asset.browser_download_url) return await tryUrl(asset.browser_download_url);
    throw e;
  }
}

function compareVersions(a, b) {
  const pa = String(a || '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

async function checkGitHubReleases() {
  const { repo, token } = githubConfig();
  if (!repo) {
    return { message: 'GITHUB_RELEASE_REPO not configured; manual import only.', newReleases: 0, imported: 0 };
  }
  let imported = 0;
  const errors = [];
  try {
    const r = await ghFetch(`https://api.github.com/repos/${repo}/releases`);
    const releases = await r.json();
    const list = Array.isArray(releases) ? releases : [releases];
    for (const rel of list) {
      const assets = rel.assets || [];
      const manifestAsset = assets.find((a) => a.name === 'manifest.json');
      const sigAsset = assets.find((a) => a.name === 'manifest.sig');
      if (!manifestAsset) continue;

      const tmpManifest = path.join(RELEASES_DIR, `.manifest-${rel.id}.json`);
      let manifestBuf;
      try { manifestBuf = await downloadAsset(manifestAsset, tmpManifest); }
      catch (e) { errors.push('manifest download failed: ' + e.message); continue; }
      let manifest;
      try { manifest = JSON.parse(manifestBuf.toString('utf8')); }
      catch (e) { try { fs.unlinkSync(tmpManifest); } catch (_) {} ; errors.push('invalid manifest json'); continue; }
      if (!manifest.release_id || !manifest.version) { try { fs.unlinkSync(tmpManifest); } catch (_) {} ; continue; }

      const exists = db.prepare('SELECT 1 FROM releases WHERE release_id = ? OR version = ?').get(manifest.release_id, manifest.version);
      if (exists) { try { fs.unlinkSync(tmpManifest); } catch (_) {} ; continue; }

      let sigBase64 = null;
      if (sigAsset) {
        const tmpSig = path.join(RELEASES_DIR, `.manifest-${rel.id}.sig`);
        try {
          const sigBuf = await downloadAsset(sigAsset, tmpSig);
          sigBase64 = sigBuf.toString('utf8').trim();
          try { fs.unlinkSync(tmpSig); } catch (_) {}
        } catch (e) { errors.push('sig download failed: ' + e.message); }
      }

      try {
        verifyManifestSignature(manifestBuf, sigBase64, manifest.key_id);
      } catch (err) {
        console.error('Signature verification failed for', manifest.release_id, err.message);
        try { fs.unlinkSync(tmpManifest); } catch (_) {}
        continue;
      }

      const manifestDest = path.join(RELEASES_DIR, `${manifest.release_id}-manifest.json`);
      fs.copyFileSync(tmpManifest, manifestDest);
      try { fs.unlinkSync(tmpManifest); } catch (_) {}

      try {
        db.prepare(`INSERT INTO releases (release_id, version, release_date, release_notes, manifest_json, manifest_sig, status, published_by) VALUES (?,?,?,?,?,?,?,?)`)
          .run(manifest.release_id, manifest.version, manifest.release_date || rel.published_at || null, manifest.release_notes || null, JSON.stringify(manifest), sigBase64, 'detected', manifest.published_by || 'developer');
      } catch (e) {
        console.error('DB insert failed:', e.message);
        errors.push('db insert failed: ' + e.message);
        continue;
      }

      const compIns = db.prepare(`INSERT INTO release_components (release_id, component, version, filename, size_bytes, sha256, min_version) VALUES (?,?,?,?,?,?,?)`);
      for (const c of manifest.components || []) {
        compIns.run(manifest.release_id, c.component, c.version || manifest.version, c.filename, c.size_bytes || null, c.sha256, c.min_version || null);
      }

      let allOk = true;
      for (const c of manifest.components || []) {
        const asset = assets.find((a) => a.name === c.filename);
        if (!asset) { console.error('Missing asset for', c.filename); allOk = false; continue; }
        const dest = path.join(RELEASES_DIR, `${manifest.release_id}-${c.filename}`);
        try {
          const buf = await downloadAsset(asset, dest);
          const hash = sha256Buffer(buf);
          if (hash !== c.sha256) { console.error('Checksum mismatch', c.filename); allOk = false; continue; }
          if (c.size_bytes != null && buf.length !== c.size_bytes) { console.error('Size mismatch', c.filename); allOk = false; continue; }
          db.prepare(`INSERT INTO release_packages (release_id, component, filename, filepath, sha256) VALUES (?,?,?,?,?)`).run(manifest.release_id, c.component, c.filename, dest, hash);
        } catch (err) {
          console.error('Download failed for', c.filename, err.message);
          allOk = false;
        }
      }

      db.prepare(`UPDATE releases SET status = ? WHERE release_id = ?`).run(allOk ? 'downloaded' : 'detected', manifest.release_id);

      const devices = db.prepare('SELECT device_id FROM kiosk_devices WHERE is_active = 1').all();
      for (const d of devices) {
        for (const c of manifest.components || []) {
          if (c.component === 'electron' || c.component === 'agent') {
            db.prepare(`INSERT OR IGNORE INTO device_update_jobs (release_id, device_id, component, target_version, status) VALUES (?,?,?,?, 'pending')`).run(manifest.release_id, d.device_id, c.component, c.version || manifest.version);
          }
        }
      }

      imported++;
      logActivity('system', 'RELEASE_DETECTED', `${manifest.release_id} ${manifest.version} (verified=${allOk})`, null);
    }
  } catch (e) {
    console.error('GitHub release check failed:', e.message);
    errors.push(e.message);
  }
  return { message: `Checked private GitHub releases. Imported ${imported} new release(s).`, newReleases: imported, imported, errors };
}

// Routes

router.get('/', (req, res) => {
  try {
    const rows = db.prepare('SELECT * FROM releases ORDER BY created_at DESC').all();
    const releases = rows.map((r) => {
      const manifest = JSON.parse(r.manifest_json);
      const approval = db.prepare('SELECT * FROM update_approvals WHERE release_id = ? ORDER BY approved_at DESC LIMIT 1').get(r.release_id);
      const pkgs = db.prepare('SELECT * FROM release_packages WHERE release_id = ?').all(r.release_id);
      const downloaded = pkgs.length > 0 && pkgs.length >= (manifest.components || []).length;
      const verified = r.status !== 'detected' && downloaded;
      return { ...r, manifest, approved: !!approval, approval: approval || null, packages: pkgs, downloaded, verified, changed_components: (manifest.components || []).map((c) => c.component) };
    });
    res.json({ releases, installedVersion: installedVersion() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/history', (req, res) => {
  try {
    const history = db.prepare('SELECT * FROM server_update_history ORDER BY started_at DESC LIMIT 100').all();
    res.json({ history });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/device-jobs', (req, res) => {
  try {
    const jobs = db.prepare(`SELECT duj.*, r.version as release_version FROM device_update_jobs duj LEFT JOIN releases r ON r.release_id = duj.release_id ORDER BY duj.created_at DESC LIMIT 500`).all();
    res.json({ jobs });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/check', requireFacultyScope, async (req, res) => {
  try {
    const result = await checkGitHubReleases();
    res.json(result);
  } catch (e) {
    console.error('Release check failed:', e.message);
    res.status(500).json({ error: e.message, message: 'Release check failed; existing system continues.' });
  }
});

// Teacher auto-update diagnostics. The Electron shell writes
// updater-status.json next to the data dir on every updater event; without
// this the status was only in the tray menu and "auto-update not working"
// was undiagnosable from the portal.
router.get('/updater-status', (req, res) => {
  const candidates = [
    process.env.CBT_UPDATER_STATUS_FILE,
    path.join(DATA_DIR, '..', 'updater-status.json'),
    path.join(DATA_DIR, 'updater-status.json'),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return res.json({ available: true, ...data });
    } catch (_) { /* try next */ }
  }
  res.json({ available: false,
    status: 'No updater status reported yet. On Windows/AppImage the Teacher checks 10 seconds after launch, then every 15 minutes; the .deb package updates manually. If this stays empty on Windows, restart the Teacher app once.' });
});

// In-app update controls (real-app flow): portal writes a command file the
// Teacher Electron shell polls; no tray hunt, no manual download.
router.post('/updater-command', requireFacultyScope, (req, res) => {
  const action = req.body && req.body.action;
  if (!['check', 'restart'].includes(action)) return res.status(400).json({ error: 'action must be check or restart' });
  // Checking/downloading an update is always safe; RESTARTING the
  // Teacher to install it is not — it takes the lab server down under
  // seated students. Gate restart on no live exam (the Electron shell
  // re-checks at install time in case an exam starts in between).
  if (action === 'restart') {
    const live = liveExamState(db);
    if (live.active) {
      return res.status(409).json({
        error: 'An exam is live in the lab — the Teacher update will restart after the exam ends. End the exam first, then restart to install.',
        liveExam: true, flowState: live.flowState,
        inProgressAttempts: live.inProgressAttempts,
      });
    }
  }
  const file = process.env.CBT_UPDATER_COMMAND_FILE || path.join(DATA_DIR, '..', 'updater-command.json');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ id: Date.now(), action, at: new Date().toISOString() }));
  } catch (e) { return res.status(500).json({ error: 'Could not reach Teacher app: ' + e.message }); }
  res.json({ message: action === 'check' ? 'Checking for Teacher update…' : 'Restarting Teacher to install update…' });
});

// Update all / one student PC: command over the existing device channel;
// agent triggers its updater, install only when idle/no exam, version +
// update_status heartbeat back into Laboratory for confirmation.
router.post('/student-update', requireFacultyScope, (req, res) => {
  const deviceId = req.body && req.body.device_id;
  const devices = deviceId
    ? db.prepare('SELECT device_id FROM kiosk_devices WHERE device_id = ? AND is_active = 1').all(deviceId)
    : db.prepare('SELECT device_id FROM kiosk_devices WHERE is_active = 1 AND approved = 1').all();
  if (!devices.length) return res.status(404).json({ error: 'No approved student PCs found.' });
  const io = req.app.get('io');
  for (const d of devices) {
    const cmd = db.prepare(`INSERT INTO device_commands (device_id, command, payload, status) VALUES (?,?,?, 'sent')`)
      .run(d.device_id, 'CHECK_UPDATE', JSON.stringify({}));
    db.prepare(`UPDATE kiosk_devices SET update_status = 'Update requested from Teacher…' WHERE device_id = ?`).run(d.device_id);
    if (io) io.to(`device:${d.device_id}`).emit('kiosk:update-check', { commandId: cmd.lastInsertRowid });
  }
  logActivity('admin', 'STUDENT_UPDATE_REQUESTED', `devices=${devices.length}`, req.ip);
  res.json({ message: `Update requested on ${devices.length} student PC(s). Each installs when idle (no exam) and reports its new version in Laboratory.`, count: devices.length });
});

router.get('/:id', (req, res) => {
  try {
    const r = db.prepare('SELECT * FROM releases WHERE release_id = ?').get(req.params.id);
    if (!r) return res.status(404).json({ error: 'Release not found.' });
    const manifest = JSON.parse(r.manifest_json);
    const approval = db.prepare('SELECT * FROM update_approvals WHERE release_id = ? ORDER BY approved_at DESC LIMIT 1').get(r.release_id);
    const pkgs = db.prepare('SELECT * FROM release_packages WHERE release_id = ?').all(r.release_id);
    res.json({ release: { ...r, manifest, approved: !!approval, approval, packages: pkgs } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/:id/approve', requireFacultyScope, (req, res) => {
  try {
    const r = db.prepare('SELECT * FROM releases WHERE release_id = ?').get(req.params.id);
    if (!r) return res.status(404).json({ error: 'Release not found.' });
    // verify signature again
    const manifest = JSON.parse(r.manifest_json);
    try { verifyManifestSignature(Buffer.from(r.manifest_json), r.manifest_sig, manifest.key_id); }
    catch (e) { return res.status(400).json({ error: 'Signature verification failed: ' + e.message }); }
    const notes = (req.body && req.body.notes) || null;
    db.prepare('INSERT INTO update_approvals (release_id, approved_by, notes) VALUES (?,?,?)').run(r.release_id, req.admin.id, notes);
    logActivity('admin', 'RELEASE_APPROVED', r.release_id, req.ip);
    res.json({ message: 'Release approved.', release_id: r.release_id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/:id/install', requireFacultyScope, async (req, res) => {
  try {
    const r = db.prepare('SELECT * FROM releases WHERE release_id = ?').get(req.params.id);
    if (!r) return res.status(404).json({ error: 'Release not found.' });
    const manifest = JSON.parse(r.manifest_json);

    // approval enforcement
    const approval = db.prepare('SELECT * FROM update_approvals WHERE release_id = ? ORDER BY approved_at DESC LIMIT 1').get(r.release_id);
    if (!approval) return res.status(403).json({ error: 'Release must be approved by an administrator before installation.' });

    // active exam block
    const active = db.prepare("SELECT COUNT(*) as c FROM exam_attempts WHERE status = 'in_progress'").get().c;
    if (active > 0) return res.status(409).json({ error: 'Cannot install update while an examination is in progress.' });

    // signature verification
    try { verifyManifestSignature(Buffer.from(r.manifest_json), r.manifest_sig, manifest.key_id); }
    catch (e) { return res.status(400).json({ error: 'Invalid manifest signature: ' + e.message }); }

    // package verification
    const pkgs = db.prepare('SELECT * FROM release_packages WHERE release_id = ?').all(r.release_id);
    for (const c of manifest.components || []) {
      const pkg = pkgs.find((p) => p.component === c.component);
      if (!pkg) return res.status(400).json({ error: 'Missing downloaded package for ' + c.component });
      if (!fs.existsSync(pkg.filepath)) return res.status(400).json({ error: 'Package file missing on disk: ' + c.filename });
      const buf = fs.readFileSync(pkg.filepath);
      const hash = sha256Buffer(buf);
      if (hash !== c.sha256 || hash !== pkg.sha256) return res.status(400).json({ error: 'Checksum mismatch for ' + c.filename });
      if (c.size_bytes != null && buf.length !== c.size_bytes) return res.status(400).json({ error: 'Size mismatch for ' + c.filename });
    }

    // version compatibility
    const current = installedVersion();
    for (const c of manifest.components || []) {
      if (c.min_version && compareVersions(current, c.min_version) < 0) {
        return res.status(400).json({ error: `Version incompatible: current ${current} < required ${c.min_version} for ${c.component}` });
      }
    }

    // database backup
    const backupDir = path.join(DATA_DIR, 'backups');
    if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(backupDir, `cbt-preinstall-${r.release_id}-${timestamp}.db`);
    try { await db.backup(backupPath); }
    catch (e) { return res.status(500).json({ error: 'Database backup failed: ' + e.message }); }

    // verify backup
    let backupOk = false;
    try {
      const bdb = new Database(backupPath, { readonly: true });
      const chk = bdb.pragma('integrity_check');
      bdb.close();
      backupOk = (chk === 'ok' || (Array.isArray(chk) && chk.length && chk[0].integrity_check === 'ok'));
    } catch (e) { backupOk = false; }
    if (!backupOk) {
      try { fs.unlinkSync(backupPath); } catch (_) {}
      return res.status(500).json({ error: 'Database backup verification failed.' });
    }

    // stage in separate version directory
    const stageDir = path.join(DATA_DIR, 'staging', r.version);
    if (fs.existsSync(stageDir)) fs.rmSync(stageDir, { recursive: true, force: true });
    fs.mkdirSync(stageDir, { recursive: true });
    for (const pkg of pkgs) {
      if (fs.existsSync(pkg.filepath)) {
        fs.copyFileSync(pkg.filepath, path.join(stageDir, pkg.filename));
      }
    }
    // write stage manifest
    fs.writeFileSync(path.join(stageDir, 'manifest.json'), r.manifest_json);
    if (r.manifest_sig) fs.writeFileSync(path.join(stageDir, 'manifest.sig'), r.manifest_sig);

    // record history
    const histRes = db.prepare(`INSERT INTO server_update_history (release_id, version, status, performed_by, performer_name, backup_ref, previous_version) VALUES (?,?,?,?,?,?,?)`)
      .run(r.release_id, r.version, 'staged', req.admin.id, req.admin.username || 'admin', path.basename(backupPath), current);

    db.prepare(`UPDATE releases SET status = ? WHERE release_id = ?`).run('staged', r.release_id);

    logActivity('admin', 'RELEASE_STAGED', `${r.release_id} backup=${path.basename(backupPath)} stage=${stageDir}`, req.ip);

    // spawn separate updater process (detached) to apply when safe; does not block
    try {
      const { spawn } = require('child_process');
      const updater = path.join(__dirname, '..', '..', '..', 'scripts', 'server-updater.js');
      if (fs.existsSync(updater)) {
        const child = spawn(process.execPath, [updater, '--release=' + r.release_id, '--version=' + r.version, '--dataDir=' + DATA_DIR, '--backup=' + backupPath, '--stage=' + stageDir], {
          detached: true, stdio: 'ignore', env: { ...process.env },
        });
        child.unref();
      }
    } catch (e) { console.error('Updater spawn failed:', e.message); }

    res.json({
      message: 'Release verified, database backed up and verified, and staged. Application update will be applied by updater process; server restart required. Not yet installed.',
      historyId: histRes.lastInsertRowid,
      backup: path.basename(backupPath),
      stageDir,
      status: 'staged',
    });
  } catch (e) {
    console.error('Install failed:', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/:id/rollback', requireFacultyScope, (req, res) => {
  try {
    const r = db.prepare('SELECT * FROM releases WHERE release_id = ?').get(req.params.id);
    if (!r) return res.status(404).json({ error: 'Release not found.' });
    const active = db.prepare("SELECT COUNT(*) as c FROM exam_attempts WHERE status = 'in_progress'").get().c;
    if (active > 0) return res.status(409).json({ error: 'Cannot rollback while an examination is in progress.' });
    db.prepare(`UPDATE releases SET status = 'rolled_back' WHERE release_id = ?`).run(r.release_id);
    db.prepare(`UPDATE server_update_history SET status = 'rolled_back', finished_at = datetime('now') WHERE release_id = ?`).run(r.release_id);
    logActivity('admin', 'RELEASE_ROLLBACK', r.release_id, req.ip);
    res.json({ message: 'Rollback recorded. Restore application from previous version and database from backup, then restart server.' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Scheduler
let schedulerHandle = null;
function startReleaseScheduler(intervalMs) {
  if (schedulerHandle) return;
  const ms = intervalMs || parseInt(process.env.RELEASE_CHECK_INTERVAL_MS || '300000', 10);
  schedulerHandle = setInterval(() => {
    checkGitHubReleases().then((r) => {
      if (r && r.imported > 0) console.log('Scheduled release check imported', r.imported);
    }).catch((e) => console.error('Scheduled release check failed:', e.message));
  }, ms);
  if (schedulerHandle.unref) schedulerHandle.unref();
}

module.exports = router;
module.exports.checkGitHubReleases = checkGitHubReleases;
module.exports.startReleaseScheduler = startReleaseScheduler;
module.exports.verifyManifestSignature = verifyManifestSignature;
module.exports.getPublicKey = getPublicKey;
