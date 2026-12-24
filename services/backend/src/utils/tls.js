const fs = require('fs');

// Optional TLS for the LAN. Without it, passwords and tokens travel in
// plaintext on a network full of student devices. Set both files in
// backend/.env to enable HTTPS:
//   CBT_TLS_CERT_FILE=/path/to/cert.pem
//   CBT_TLS_KEY_FILE=/path/to/key.pem
// Generate a local certificate with: node scripts/generate-lan-cert.js
// (or use mkcert so lab machines trust it without warnings).
// CBT_TLS=0 forces TLS off even when cert files are configured — used by
// the test harness so spawned servers always speak plain HTTP.
function loadTlsOptions(env = process.env) {
  if (env.CBT_TLS === '0') return null;
  const certFile = env.CBT_TLS_CERT_FILE;
  const keyFile = env.CBT_TLS_KEY_FILE;
  if (!certFile && !keyFile) return null;
  if (!certFile || !keyFile) {
    throw new Error('CBT_TLS_CERT_FILE and CBT_TLS_KEY_FILE must both be set to enable TLS.');
  }
  for (const [label, file] of [['CBT_TLS_CERT_FILE', certFile], ['CBT_TLS_KEY_FILE', keyFile]]) {
    if (!fs.existsSync(file)) {
      throw new Error(`${label} points to a missing file: ${file}`);
    }
  }
  return {
    cert: fs.readFileSync(certFile),
    key: fs.readFileSync(keyFile),
  };
}

module.exports = { loadTlsOptions };
