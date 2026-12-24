const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.CBT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-pair-'));
delete process.env.CBT_SUPABASE_URL;
delete process.env.CBT_LAB_PAIRING_TOKEN;
delete process.env.CBT_SUPABASE_ANON_KEY;
const sync = require('../src/services/supabaseSync');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const jsonRes = (body, ok = true, status = 200) => ({
  ok, status, json: async () => body, text: async () => JSON.stringify(body),
});

test('exchange 6-digit code saves local config, no env needed', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push(url);
    if (url.endsWith('/pairing-config.json')) {
      return jsonRes({ supabaseUrl: 'https://example.supabase.co', anonKey: 'anon-public-value-123456' });
    }
    assert.match(url, /lab_exchange_pairing_code$/);
    assert.deepEqual(JSON.parse(opts.body), { p_code: '123456' });
    return jsonRes({
      pairing_token: 'proctify_lab_secret', lab_name: 'Home Lab',
      faculty_id: 'fac-1', package_key: 'ab'.repeat(32),
    });
  };
  const out = await sync.exchangePairingCode('123456', fetchImpl);
  assert.equal(out.paired, true);
  assert.equal(out.lab_name, 'Home Lab');
  assert.ok(!JSON.stringify(out).includes('secret'));
  const saved = JSON.parse(fs.readFileSync(sync.labConfigFile(), 'utf8'));
  assert.equal(saved.pairingToken, 'proctify_lab_secret');
  assert.equal(saved.packageKey, 'ab'.repeat(32));
  const st = sync.status();
  assert.equal(st.configured, true);
  assert.deepEqual(st.missing, []);
  assert.equal(await sync.ensurePackageKey(fetchImpl), 'pairing_code');
});

test('bad code rejected before network', async () => {
  await assert.rejects(() => sync.exchangePairingCode('12', async () => { throw new Error('no'); }), /6-digit/);
});

test('migration: hashed one-time 10-minute code, rate limited', () => {
  const sql = read('supabase/migrations/20261224020000_lab_pairing_code.sql');
  assert.match(sql, /pairing_code_hash/);
  assert.match(sql, /lab_exchange_pairing_code/);
  assert.match(sql, /pairing_code_expires_at > now\(\)/);
  assert.match(sql, /pairing_code_used_at = now\(\)/);
  assert.match(sql, /lab_pairing_code_attempts/);
  assert.match(sql, /grant execute on function public\.lab_exchange_pairing_code/);
});

test('portal shows code, teacher enters code, no env paste UI', () => {
  const portal = read('apps/faculty-portal/src/App.tsx');
  const teacher = read('apps/teacher/src/pages/admin/Sync.tsx');
  assert.match(portal, /Enter this code in Teacher → Receive Exam/);
  assert.doesNotMatch(portal, /Copy setup block/);
  assert.match(teacher, /6-digit pairing code/);
  assert.match(teacher, /Pair this lab/);
  assert.match(teacher, /Re-pair this lab/);
  assert.match(teacher, /Re-pair \/ replace pairing/);
  assert.match(teacher, /replaces the current pairing/);
  assert.doesNotMatch(teacher, /Paste the whole block/);
});

test('re-pair replaces saved pairing and wins over legacy env', async () => {
  process.env.CBT_SUPABASE_URL = 'https://old.supabase.co';
  process.env.CBT_LAB_PAIRING_TOKEN = 'old-env-token';
  process.env.CBT_SUPABASE_ANON_KEY = 'old-anon';
  const fetchImpl = async (url) => url.endsWith('/pairing-config.json')
    ? jsonRes({ supabaseUrl: 'https://new.supabase.co', anonKey: 'new-anon-public-value' })
    : jsonRes({ pairing_token: 'new-token', lab_name: 'New Lab', faculty_id: 'fac-2', package_key: 'cd'.repeat(32) });
  await sync.exchangePairingCode('654321', fetchImpl);
  let seen;
  await sync.listPackages(async (url, opts) => { seen = { url, body: JSON.parse(opts.body) }; return jsonRes([]); });
  assert.match(seen.url, /^https:\/\/new\.supabase\.co\//);
  assert.equal(seen.body.p_token, 'new-token');
  assert.equal(sync.status().lab_name, 'New Lab');
  delete process.env.CBT_SUPABASE_URL;
  delete process.env.CBT_LAB_PAIRING_TOKEN;
  delete process.env.CBT_SUPABASE_ANON_KEY;
});
