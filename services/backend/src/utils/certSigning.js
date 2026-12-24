const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Cryptographically signed certificates (Ed25519).
//
// The signing keypair is generated once and stored in the data directory
// (cert-signing-key.pem, mode 0600) — never in the database and never in
// git. Back it up with the data directory: if it is lost, previously
// issued certificates can no longer be signature-verified (they still
// verify by database lookup, marked as legacy).
//
// Each certificate signs a canonical JSON payload of its key fields, so
// altering the score/name/exam after issue breaks verification even if
// someone edits the database. The public key is published at
// GET /api/verify/public-key so anyone can verify a signature offline.

const DATA_DIR = process.env.CBT_DATA_DIR || path.join(__dirname, '..', '..', 'data');
const KEY_FILE = path.join(DATA_DIR, 'cert-signing-key.pem');

let cached = null;

function loadOrCreateKeyPair() {
  if (cached) return cached;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let privateKey;
  if (fs.existsSync(KEY_FILE)) {
    privateKey = crypto.createPrivateKey(fs.readFileSync(KEY_FILE, 'utf8'));
  } else {
    const pair = crypto.generateKeyPairSync('ed25519');
    privateKey = pair.privateKey;
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    fs.writeFileSync(KEY_FILE, pem, { mode: 0o600 });
  }
  const publicKey = crypto.createPublicKey(privateKey);
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
  const keyId = crypto.createHash('sha256').update(publicPem).digest('hex').slice(0, 16);
  cached = { privateKey, publicKey, publicPem, keyId };
  return cached;
}

// Canonical JSON: sorted keys, no whitespace, stable across versions.
function canonicalPayload(fields) {
  const sorted = {};
  for (const key of Object.keys(fields).sort()) {
    sorted[key] = fields[key] === undefined ? null : fields[key];
  }
  return JSON.stringify(sorted);
}

function signCertificate(fields) {
  const { privateKey, keyId } = loadOrCreateKeyPair();
  const payload = canonicalPayload(fields);
  const signature = crypto.sign(null, Buffer.from(payload), privateKey).toString('base64url');
  return { payload, signature, keyId };
}

function verifyCertificateSignature(payload, signature) {
  if (!payload || !signature) return false;
  try {
    const { publicKey } = loadOrCreateKeyPair();
    return crypto.verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, 'base64url'));
  } catch (e) {
    return false;
  }
}

function getPublicKeyInfo() {
  const { publicPem, keyId } = loadOrCreateKeyPair();
  return { algorithm: 'Ed25519', key_id: keyId, public_key_pem: publicPem };
}

module.exports = { signCertificate, verifyCertificateSignature, getPublicKeyInfo, canonicalPayload, KEY_FILE };
