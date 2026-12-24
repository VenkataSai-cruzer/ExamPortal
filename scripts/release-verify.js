const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const manifestPath = process.argv[2] || 'release-output/manifest.json';
const abs = path.resolve(manifestPath);
const dir = path.dirname(abs);

function fail(msg) { console.error('VERIFY FAILED:', msg); process.exit(1); }

if (!fs.existsSync(abs)) fail('Manifest not found: ' + abs);
let m;
try { m = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (e) { fail('Invalid JSON'); }

if (!m.release_id || !m.version || !Array.isArray(m.components)) fail('Manifest missing fields');
if (!m.key_id) fail('Manifest missing key_id');

for (const c of m.components) {
  if (!c.component || !c.filename || !c.sha256) fail('Component missing fields: ' + JSON.stringify(c));
  const pkgPath = path.join(dir, c.filename);
  if (!fs.existsSync(pkgPath)) fail('Missing package file: ' + c.filename);
  const buf = fs.readFileSync(pkgPath);
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  if (hash !== c.sha256) fail('Checksum mismatch for ' + c.filename);
  if (c.size_bytes != null && buf.length !== c.size_bytes) fail('Size mismatch for ' + c.filename);
  if (buf.length === 0) fail('Empty package file: ' + c.filename);
}
console.log('All package checksums/sizes valid (' + m.components.length + ' packages).');

// signature required
const sigPath = path.join(dir, 'manifest.sig');
if (!fs.existsSync(sigPath)) fail('Missing manifest.sig; signature required.');
const keyId = m.key_id;
let pubKeyPath = process.env.RELEASE_PUBLIC_KEY_PATH || path.join(__dirname, '..', 'services', 'backend', 'config', 'release-public.pem');
const keyFile = path.join(__dirname, '..', 'services', 'backend', 'config', 'release-keys', keyId + '.pem');
if (fs.existsSync(keyFile)) pubKeyPath = keyFile;
if (!fs.existsSync(pubKeyPath)) fail('Public key not found: ' + pubKeyPath);
const publicKey = crypto.createPublicKey(fs.readFileSync(pubKeyPath));
const sig = Buffer.from(fs.readFileSync(sigPath, 'utf8').trim(), 'base64');
const data = fs.readFileSync(abs);
const ok = crypto.verify(null, data, publicKey, sig);
if (!ok) fail('Invalid manifest signature');
console.log('Manifest signature valid (key_id=' + keyId + ').');

console.log('Manifest valid:', m.release_id, m.version, 'components=' + m.components.length);
