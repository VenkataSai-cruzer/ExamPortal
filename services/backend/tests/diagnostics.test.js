const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildDiagnostics, redact } = require('../src/utils/diagnostics');
const { loadFlags } = require('../src/utils/featureFlags');
const { recordCrash } = require('../src/utils/crashLog');

test('redact removes secrets and JWTs', () => {
  const out = redact('password=hunter2 token: abc eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature');
  assert.ok(!out.includes('hunter2'));
  assert.ok(!out.includes('eyJhbGciOiJIUzI1NiJ9'));
});

test('diagnostics bundle has version, counts, flags, no secret values', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-diag-'));
  fs.writeFileSync(path.join(dir, 'backend.log'), 'started password=hunter2\n');
  const fakeDb = {
    DATA_DIR: dir,
    prepare: (sql) => ({
      get: () => (sql.includes('integrity') ? { integrity_check: 'ok' } : { n: 3 }),
    }),
  };
  const bundle = buildDiagnostics(fakeDb);
  assert.match(bundle.version, /^\d+\.\d+\.\d+/);
  assert.strictEqual(bundle.database.integrity, 'ok');
  assert.strictEqual(bundle.database.counts.students, 3);
  assert.strictEqual(bundle.featureFlags.telemetryOptIn, false);
  assert.ok(!JSON.stringify(bundle).includes('hunter2'));
});

test('feature flags default off, file and env override', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-flags-'));
  assert.strictEqual(loadFlags(dir).crashReportOptIn, false);
  fs.writeFileSync(path.join(dir, 'feature-flags.json'), JSON.stringify({ crashReportOptIn: true }));
  assert.strictEqual(loadFlags(dir).crashReportOptIn, true);
  process.env.CBT_FLAG_CRASH_REPORT_OPT_IN = 'off';
  try { assert.strictEqual(loadFlags(dir).crashReportOptIn, false); }
  finally { delete process.env.CBT_FLAG_CRASH_REPORT_OPT_IN; }
});

test('crash log records locally', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-crash-'));
  recordCrash(dir, 'test', new Error('boom'));
  assert.match(fs.readFileSync(path.join(dir, 'crash.log'), 'utf8'), /boom/);
});
