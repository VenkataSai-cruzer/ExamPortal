#!/usr/bin/env node
// Generate a self-signed TLS certificate for the lab LAN server.
//
//   node scripts/generate-lan-cert.js
//
// Writes services/backend/certs/cert.pem + services/backend/certs/key.pem (gitignored) with
// SANs for localhost and this machine's LAN IPs, then prints the .env lines
// to enable HTTPS. Requires openssl on PATH.
//
// Browsers/kiosks will warn about a self-signed cert until it is trusted.
// For a warning-free setup use mkcert (https://github.com/FiloSottile/mkcert):
// install its local CA on lab machines once, then generate the cert with
// mkcert instead and point CBT_TLS_CERT_FILE/CBT_TLS_KEY_FILE at it.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const outDir = path.join(__dirname, '..', 'services', 'backend', 'certs');
fs.mkdirSync(outDir, { recursive: true });
const certFile = path.join(outDir, 'cert.pem');
const keyFile = path.join(outDir, 'key.pem');

const ips = ['127.0.0.1'];
for (const ifaces of Object.values(os.networkInterfaces())) {
  for (const iface of ifaces || []) {
    if (iface.family === 'IPv4' && !iface.internal) ips.push(iface.address);
  }
}
const san = ['DNS:localhost', ...ips.map((ip) => `IP:${ip}`)].join(',');

try {
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyFile, '-out', certFile,
    '-days', '825', '-subj', '/CN=ExamPortal LAN Server',
    '-addext', `subjectAltName=${san}`,
  ], { stdio: 'inherit' });
} catch (e) {
  console.error('openssl failed. Install openssl, or use mkcert to create the certificate.');
  process.exit(1);
}

console.log('');
console.log('Certificate written to services/backend/certs/ (keep key.pem private).');
console.log('Add these lines to services/backend/.env, then restart the server:');
console.log(`  CBT_TLS_CERT_FILE=${certFile}`);
console.log(`  CBT_TLS_KEY_FILE=${keyFile}`);
console.log('');
console.log('Students/teachers then connect via https://<server-ip>:<PORT>.');
console.log('Install/trust this certificate (or a mkcert CA) on lab machines to avoid browser warnings.');
