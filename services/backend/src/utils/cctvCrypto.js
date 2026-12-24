const crypto = require('crypto');

const ALG = 'aes-256-gcm';

// AES-256-GCM is used here for sensitive stored credentials (CCTV camera
// passwords). The algorithm, random IV, and auth-tag verification are
// implemented correctly.
//
// FINDING (Milestone 1): key derivation falls back to JWT_SECRET when
// CBT_CCTV_KEY is not configured. This works today but couples CCTV
// credential encryption to the JWT secret and is not recommended for
// production. Set CBT_CCTV_KEY to a dedicated 16+ character secret to
// decouple CCTV credential encryption from JWT signing.
//
// Backward compatibility: existing encrypted passwords were derived with
// whatever secret was in effect at the time (CBT_CCTV_KEY or JWT_SECRET).
// As long as that secret is unchanged, decryption continues to work.
// Rotating the secret would invalidate existing encrypted passwords, so
// rotation must be coordinated with re-entry of camera credentials.
function getKey() {
  const secret = process.env.CBT_CCTV_KEY || process.env.JWT_SECRET || '';
  if (!secret || secret.length < 16) {
    throw new Error('CBT_CCTV_KEY (or JWT_SECRET) must be configured for CCTV credential encryption.');
  }
  return crypto.scryptSync(secret, 'cbt-cctv-salt', 32);
}

function encrypt(plain) {
  if (plain === null || plain === undefined || plain === '') return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALG, getKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function decrypt(payload) {
  if (!payload) return null;
  const [ivB64, tagB64, dataB64] = String(payload).split(':');
  if (!ivB64 || !tagB64 || !dataB64) return null;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');
  const decipher = crypto.createDecipheriv(ALG, getKey(), iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(data), decipher.final()]);
  return dec.toString('utf8');
}

module.exports = { encrypt, decrypt };