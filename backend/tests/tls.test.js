const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadTlsOptions } = require('../src/utils/tls');

test('TLS disabled when no cert configured', () => {
  assert.strictEqual(loadTlsOptions({}), null);
});

test('TLS requires both cert and key', () => {
  assert.throws(() => loadTlsOptions({ CBT_TLS_CERT_FILE: '/tmp/x.pem' }), /both be set/);
  assert.throws(() => loadTlsOptions({ CBT_TLS_KEY_FILE: '/tmp/x.pem' }), /both be set/);
});

test('TLS fails clearly when files are missing', () => {
  assert.throws(
    () => loadTlsOptions({ CBT_TLS_CERT_FILE: '/nope/cert.pem', CBT_TLS_KEY_FILE: '/nope/key.pem' }),
    /missing file/
  );
});

test('TLS loads cert and key when present', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-tls-'));
  const cert = path.join(dir, 'cert.pem');
  const key = path.join(dir, 'key.pem');
  fs.writeFileSync(cert, 'CERT');
  fs.writeFileSync(key, 'KEY');
  const opts = loadTlsOptions({ CBT_TLS_CERT_FILE: cert, CBT_TLS_KEY_FILE: key });
  assert.strictEqual(opts.cert.toString(), 'CERT');
  assert.strictEqual(opts.key.toString(), 'KEY');
  fs.rmSync(dir, { recursive: true, force: true });
});
