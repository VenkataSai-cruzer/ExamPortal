const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function findLatestManifest() {
  const out = path.join(process.cwd(), 'release-output');
  if (!fs.existsSync(out)) return null;
  const versions = fs.readdirSync(out).filter((d) => {
    try { return fs.statSync(path.join(out, d)).isDirectory(); } catch (e) { return false; }
  });
  if (versions.length === 0) return null;
  versions.sort((a, b) => fs.statSync(path.join(out, b)).mtimeMs - fs.statSync(path.join(out, a)).mtimeMs);
  const m = path.join(out, versions[0], 'manifest.json');
  return fs.existsSync(m) ? m : null;
}

const manifestPath = process.argv[2] || null;
const absManifest = path.resolve(manifestPath || findLatestManifest() || 'release-output/manifest.json');
if (!fs.existsSync(absManifest)) { console.error('Manifest not found'); process.exit(1); }
const dir = path.dirname(absManifest);
const manifest = JSON.parse(fs.readFileSync(absManifest, 'utf8'));
const version = manifest.version;
const repo = process.env.GITHUB_RELEASE_REPO;
if (!repo) { console.error('Set GITHUB_RELEASE_REPO=owner/repo'); process.exit(1); }

// verify first
console.log('Verifying release locally...');
execFileSync(process.execPath, [path.join(__dirname, 'release-verify.js'), absManifest], { stdio: 'inherit' });

if (!fs.existsSync(path.join(dir, 'manifest.sig'))) { console.error('Missing manifest.sig; sign first.'); process.exit(1); }

const tag = `v${version}`;
const notes = manifest.release_notes || `Release ${version}`;

// create release (ignore if exists)
try {
  execFileSync('gh', ['release', 'create', tag, '--repo', repo, '--title', tag, '--notes', notes], { stdio: 'inherit' });
} catch (e) {
  console.log('Release may already exist; continuing to upload assets.');
}

// upload only required files: manifest, signature, component packages
const requiredNames = new Set(['manifest.json', 'manifest.sig']);
for (const c of manifest.components || []) requiredNames.add(c.filename);
const files = fs.readdirSync(dir).filter((f) => {
  if (!requiredNames.has(f)) return false;
  const p = path.join(dir, f);
  return fs.statSync(p).isFile();
});

for (const f of files) {
  const fp = path.join(dir, f);
  try {
    execFileSync('gh', ['release', 'upload', tag, fp, '--repo', repo, '--clobber'], { stdio: 'inherit' });
  } catch (e) {
    console.error('Upload failed for', f);
    process.exit(1);
  }
}

// verify remote
console.log('Verifying remote release...');
const view = execFileSync('gh', ['release', 'view', tag, '--repo', repo, '--json', 'tagName,assets,isDraft'], { encoding: 'utf8' });
const parsed = JSON.parse(view);
const remoteNames = (parsed.assets || []).map((a) => a.name);
console.log('Remote assets:', remoteNames.join(', '));
// check all required present
for (const name of requiredNames) {
  if (!remoteNames.includes(name)) {
    console.error('Remote missing required asset:', name);
    process.exit(1);
  }
}
console.log('Published:', tag, 'to', repo);
console.log('Draft:', parsed.isDraft);
