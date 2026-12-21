const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const manifestPath = process.argv[2] || 'release-output/manifest.json';
const abs = path.resolve(manifestPath);
if (!fs.existsSync(abs)) { console.error('Manifest not found:', abs); process.exit(1); }

let manifest;
try { manifest = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (e) { console.error('Invalid manifest JSON:', e.message); process.exit(1); }
if (!manifest.release_id || !manifest.version) { console.error('Manifest missing release_id/version'); process.exit(1); }

const keyId = manifest.key_id || 'cbt-dev-2026';
const keyPath = process.env.RELEASE_SIGNING_KEY_PATH || path.join(process.env.HOME || process.env.USERPROFILE, '.cbt-release-keys', 'release-signing-private.pem');
if (!fs.existsSync(keyPath)) { console.error('Private signing key not found:', keyPath); process.exit(1); }

const privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath));
const data = fs.readFileSync(abs);
const sig = crypto.sign(null, data, privateKey);
const sigPath = path.join(path.dirname(abs), 'manifest.sig');
fs.writeFileSync(sigPath, sig.toString('base64'));
console.log('Signed manifest ->', sigPath);
console.log('release_id:', manifest.release_id);
console.log('version:', manifest.version);
console.log('key_id:', keyId);
console.log('Signature (base64):', sig.toString('base64').slice(0, 24) + '...');
