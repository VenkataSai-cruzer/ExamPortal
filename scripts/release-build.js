const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');
const archiver = require('archiver');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'release-output');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { version: process.env.RELEASE_VERSION || null, components: null, notes: process.env.RELEASE_NOTES || '', publisher: process.env.RELEASE_PUBLISHER || 'developer', electron: false };
  for (const a of args) {
    if (a.startsWith('--version=')) opts.version = a.split('=')[1];
    else if (a.startsWith('--components=')) opts.components = a.split('=')[1].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a.startsWith('--notes=')) opts.notes = a.split('=').slice(1).join('=');
    else if (a === '--electron') opts.electron = true;
  }
  if (!opts.version) {
    console.error('Usage: node scripts/release-build.js --version=X.Y.Z [--components=server,staff-frontend,student-frontend,agent,electron] [--electron] [--notes=...]');
    process.exit(1);
  }
  return opts;
}

function validSemver(v) {
  return /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v);
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const data = fs.readFileSync(filePath);
  hash.update(data);
  return hash.digest('hex');
}

const opts = parseArgs();
const version = opts.version;
if (!validSemver(version)) { console.error('Invalid semantic version:', version); process.exit(1); }

const releasesIndex = path.join(OUT, 'releases.json');
let index = [];
if (fs.existsSync(releasesIndex)) {
  try { index = JSON.parse(fs.readFileSync(releasesIndex, 'utf8')); } catch (e) { index = []; }
}
if (index.includes(version) || fs.existsSync(path.join(OUT, version))) {
  console.error('Duplicate version already built:', version);
  process.exit(1);
}

const baseComponents = opts.components || ['server', 'staff-frontend', 'student-frontend', 'agent'];
const components = [...baseComponents];
if (opts.electron && !components.includes('electron')) components.push('electron');
const unique = [...new Set(components)];
const allowed = ['server', 'staff-frontend', 'student-frontend', 'agent', 'electron'];
for (const c of unique) {
  if (!allowed.includes(c)) { console.error('Unknown component:', c); process.exit(1); }
}

const releaseDir = path.join(OUT, version);
fs.mkdirSync(releaseDir, { recursive: true });

function run(cmd, cwd = ROOT) {
  console.log('> ' + cmd);
  execSync(cmd, { cwd, stdio: 'inherit' });
}

// Build steps
if (unique.includes('staff-frontend')) run('npm run build:frontend');
if (unique.includes('student-frontend')) run('npm run build:frontend:student');
if (unique.includes('electron')) {
  run('npm run dist:win', path.join(ROOT, 'apps', 'student-kiosk'));
}

function zipDirectory(srcDir, outPath, ignore) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(srcDir)) { reject(new Error('Missing source dir: ' + srcDir)); return; }
    const entries = fs.readdirSync(srcDir);
    if (entries.length === 0) { reject(new Error('Empty source dir: ' + srcDir)); return; }
    const output = fs.createWriteStream(outPath);
    const archive = archiver('zip', { zlib: { level: 9 } });
    output.on('close', () => resolve(archive.pointer()));
    archive.on('error', reject);
    archive.pipe(output);
    archive.glob('**/*', { cwd: srcDir, ignore: ignore || [], dot: true });
    archive.finalize();
  });
}

const built = [];

async function addZipComponent(component, srcDir, filename, ignore) {
  if (!fs.existsSync(srcDir)) { console.error('Missing package source for', component, srcDir); process.exit(1); }
  const outPath = path.join(releaseDir, filename);
  const size = await zipDirectory(srcDir, outPath, ignore);
  if (!size || size <= 0) { console.error('Empty archive for', component); process.exit(1); }
  const sha = sha256File(outPath);
  built.push({ component, version, filename, size_bytes: size, sha256: sha, min_version: null, required: true });
  console.log(`Built ${component}: ${filename} (${size} bytes) ${sha}`);
}

async function main() {
  for (const c of unique) {
    if (c === 'server') {
      const stage = path.join(releaseDir, '_server_stage');
      if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
      fs.mkdirSync(stage, { recursive: true });
      const backend = path.join(ROOT, 'services', 'backend');
      function copyDir(src, dest) {
        if (!fs.existsSync(src)) return;
        fs.mkdirSync(dest, { recursive: true });
        for (const e of fs.readdirSync(src, { withFileTypes: true })) {
          const s = path.join(src, e.name);
          const d = path.join(dest, e.name);
          if (e.isDirectory()) copyDir(s, d);
          else fs.copyFileSync(s, d);
        }
      }
      copyDir(path.join(backend, 'src'), path.join(stage, 'src'));
      for (const f of ['package.json', 'package-lock.json']) {
        const p = path.join(backend, f);
        if (fs.existsSync(p)) fs.copyFileSync(p, path.join(stage, f));
      }
      // ensure src exists
      if (!fs.existsSync(path.join(stage, 'src'))) { console.error('Server source missing'); process.exit(1); }
      await addZipComponent('server', stage, 'server.zip', []);
      fs.rmSync(stage, { recursive: true, force: true });
    } else if (c === 'staff-frontend') {
      const dist = path.join(ROOT, 'apps', 'teacher', 'dist');
      if (!fs.existsSync(dist)) { console.error('Staff frontend build missing'); process.exit(1); }
      await addZipComponent('staff-frontend', dist, 'staff-frontend.zip', []);
    } else if (c === 'student-frontend') {
      const dist = path.join(ROOT, 'apps', 'teacher', 'dist-student');
      if (!fs.existsSync(dist)) { console.error('Student frontend build missing'); process.exit(1); }
      await addZipComponent('student-frontend', dist, 'student-frontend.zip', []);
    } else if (c === 'agent') {
      const agentDir = path.join(ROOT, 'services', 'kiosk-agent');
      if (!fs.existsSync(agentDir)) { console.error('Agent source missing'); process.exit(1); }
      await addZipComponent('agent', agentDir, 'agent.zip', ['node_modules']);
    } else if (c === 'electron') {
      const distDir = path.join(ROOT, 'dist-electron-student');
      if (!fs.existsSync(distDir)) { console.error('Electron dist missing'); process.exit(1); }
      const exes = fs.readdirSync(distDir).filter((f) => f.endsWith('.exe'));
      if (exes.length === 0) { console.error('No electron installer exe found'); process.exit(1); }
      const exe = exes[0];
      const src = path.join(distDir, exe);
      const dest = path.join(releaseDir, exe);
      fs.copyFileSync(src, dest);
      const size = fs.statSync(dest).size;
      const sha = sha256File(dest);
      if (size <= 0) { console.error('Empty electron installer'); process.exit(1); }
      built.push({ component: 'electron', version, filename: exe, size_bytes: size, sha256: sha, min_version: null, required: true });
      console.log(`Built electron: ${exe} (${size} bytes) ${sha}`);
    }
  }

  if (built.length !== unique.length) {
    console.error('Not all components built'); process.exit(1);
  }

  const manifest = {
    release_id: `rel-${version}`,
    version,
    release_date: new Date().toISOString(),
    release_notes: opts.notes,
    published_by: opts.publisher,
    key_id: 'cbt-dev-2026',
    components: built,
  };

  fs.writeFileSync(path.join(releaseDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  index.push(version);
  fs.writeFileSync(releasesIndex, JSON.stringify(index, null, 2));

  console.log('Manifest written to', path.join(releaseDir, 'manifest.json'));
  console.log('Built components:', built.map((b) => b.component).join(', '));
}

main().catch((e) => { console.error(e); process.exit(1); });
