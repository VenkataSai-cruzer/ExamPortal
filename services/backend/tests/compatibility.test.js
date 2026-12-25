'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const {
  PROTOCOL_VERSION, compareVersions, evaluateStudent,
} = require('../src/utils/compatibility');

test('version compare handles prereleases', () => {
  assert.strictEqual(compareVersions('0.1.0-beta.2', '0.1.0-beta.10'), -1);
  assert.strictEqual(compareVersions('0.1.0', '0.1.0-beta.9'), 1);
  assert.strictEqual(compareVersions('0.2.0-beta.1', '0.1.9'), 1);
  assert.strictEqual(compareVersions('junk', '0.1.0'), null);
});

test('current student is compatible with existing teacher', () => {
  const r = evaluateStudent({ app_version: '0.1.0-beta.5', protocol_version: PROTOCOL_VERSION });
  assert.strictEqual(r.status, 'compatible');
  assert.strictEqual(r.allowed, true);
});

test('independent student version still compatible on same protocol', () => {
  const r = evaluateStudent({ app_version: '0.3.0-beta.1', protocol_version: PROTOCOL_VERSION });
  assert.strictEqual(r.status, 'compatible');
});

test('legacy agent without handshake is allowed but flagged', () => {
  const r = evaluateStudent({ app_version: '0.1.0-beta.5' });
  assert.strictEqual(r.status, 'update-needed');
  assert.strictEqual(r.allowed, true);
});

test('too-new protocol is blocked with teacher-update message', () => {
  const r = evaluateStudent({ app_version: '9.0.0', protocol_version: PROTOCOL_VERSION + 1 });
  assert.strictEqual(r.status, 'too-new');
  assert.strictEqual(r.allowed, false);
  assert.match(r.message, /Update Proctify Teacher/);
});

test('below version floor is blocked with student-update message', () => {
  const r = evaluateStudent({ app_version: '0.0.9', protocol_version: PROTOCOL_VERSION });
  assert.strictEqual(r.status, 'too-old');
  assert.strictEqual(r.allowed, false);
  assert.match(r.message, /Update Student Kiosk/);
});
