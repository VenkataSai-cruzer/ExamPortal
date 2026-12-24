const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Isolate the signing key in a temp data dir before requiring the util.
process.env.CBT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-sign-'));
const { signCertificate, verifyCertificateSignature, getPublicKeyInfo, canonicalPayload, KEY_FILE } =
  require('../src/utils/certSigning');

const fields = {
  certificate_number: 'CERT-20261221-ABC',
  admission_number: 'T001',
  student_name: 'Test Student',
  exam_id: 1,
  exam_title: 'Maths',
  score: 18,
  total_questions: 20,
  percentage: 90,
  passed: 1,
  issuer_name: 'Admin',
};

test('signed certificate verifies', () => {
  const { payload, signature, keyId } = signCertificate(fields);
  assert.ok(keyId);
  assert.strictEqual(verifyCertificateSignature(payload, signature), true);
});

test('tampering with the payload breaks verification', () => {
  const { payload, signature } = signCertificate(fields);
  const tampered = payload.replace('"score":18', '"score":20');
  assert.notStrictEqual(tampered, payload);
  assert.strictEqual(verifyCertificateSignature(tampered, signature), false);
  const tamperedName = payload.replace('Test Student', 'Someone Else');
  assert.strictEqual(verifyCertificateSignature(tamperedName, signature), false);
});

test('canonical payload is key-order independent', () => {
  const reversed = {};
  for (const k of Object.keys(fields).reverse()) reversed[k] = fields[k];
  assert.strictEqual(canonicalPayload(reversed), canonicalPayload(fields));
});

test('public key info published, private key file is owner-only', () => {
  const info = getPublicKeyInfo();
  assert.strictEqual(info.algorithm, 'Ed25519');
  assert.match(info.public_key_pem, /BEGIN PUBLIC KEY/);
  assert.ok(fs.existsSync(KEY_FILE));
  if (process.platform !== 'win32') {
    assert.strictEqual(fs.statSync(KEY_FILE).mode & 0o777, 0o600);
  }
});

test('garbage signatures fail safely', () => {
  const { payload } = signCertificate(fields);
  assert.strictEqual(verifyCertificateSignature(payload, 'not-a-signature'), false);
  assert.strictEqual(verifyCertificateSignature(null, null), false);
});
