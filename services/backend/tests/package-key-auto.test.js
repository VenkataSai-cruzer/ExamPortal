const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.CBT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-pkgkey-'));
const KEY = '44'.repeat(32); // 32 bytes as 64 hex, as the portal stores it
process.env.CBT_SYNC_PACKAGE_KEY = KEY;
const Database = require('better-sqlite3');
const db = new Database(':memory:');
db.exec(fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8'));
const svc = require('../src/services/hybridSync');
const supabaseSync = require('../src/services/supabaseSync');

const ENV_KEYS = ['CBT_SUPABASE_URL', 'CBT_SUPABASE_SERVICE_KEY',
  'CBT_LAB_PAIRING_TOKEN', 'CBT_SUPABASE_ANON_KEY', 'CBT_SUPABASE_FACULTY_ID',
  'CBT_LAB_NAME', 'CBT_SYNC_PACKAGE_KEY'];
function setEnv(values) {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, values);
  supabaseSync.clearPackageKeyCache();
}
const paired = (token, extra = {}) => setEnv({
  CBT_SUPABASE_URL: 'https://example.supabase.co',
  CBT_LAB_PAIRING_TOKEN: token,
  CBT_SUPABASE_ANON_KEY: 'anon-public-value',
  ...extra,
});

// Seed one exam and build its package the way the portal publishes it:
// answer key encrypted with KEY, package HMAC-signed with KEY.
const sid = db.prepare("INSERT INTO subjects(name)VALUES('DSA')").run().lastInsertRowid;
const cid = db.prepare("INSERT INTO classes(name)VALUES('III CSE-A')").run().lastInsertRowid;
db.prepare(`INSERT INTO students(admission_number,surname,first_name,class_id,password_hash)
  VALUES('TEST001','Test','One',?,'x')`).run(cid);
const q = db.prepare(`INSERT INTO questions(subject_id,class_id,question_text,option_a,option_b,option_c,option_d,correct_option)
  VALUES(?,?,'2+2?','3','4','5','6','B')`).run(sid, cid).lastInsertRowid;
const ex = db.prepare(`INSERT INTO exams(title,subject_id,class_id,scheduled_date,scheduled_time,num_questions)
  VALUES('DSA Test',?,?,'2026-12-24','09:00',1)`).run(sid, cid).lastInsertRowid;
db.prepare('INSERT INTO exam_questions(exam_id,question_id,marks)VALUES(?,?,1)').run(ex, q);
db.prepare(`INSERT INTO kiosk_devices(device_id,system_number,approved,is_active,last_heartbeat)
  VALUES('dev1','PC-001',1,1,datetime('now'))`).run();
const built = svc.buildExamPackage(db, ex);
const { checksum, signature, signing_public_key, signing_key_id,
  signature_alg, hmac_signature, ...rest } = built;
const examPkg = {
  ...rest,
  checksum: svc.sha(rest),
  signature_alg: 'HMAC-SHA256',
  signature: crypto.createHmac('sha256', Buffer.from(KEY, 'hex'))
    .update(svc.canonical({ ...rest, checksum: svc.sha(rest) })).digest('base64url'),
};
const packageRow = {
  id: '11111111-1111-4111-8111-111111111111',
  faculty_id: '22222222-2222-4222-8222-222222222222',
  package_id: examPkg.package_id, kind: 'exam',
  exam_draft_id: '33333333-3333-4333-8333-333333333333',
  title: 'DSA Test', class_code: 'III-CSE-A', subject_code: 'DSA',
  checksum: examPkg.checksum, summary: examPkg.summary,
  status: 'published', seating_mode: 'normal',
  published_at: '2026-12-24T00:00:00Z', pulled_at: null, pull_count: 0,
  created_at: '2026-12-24T00:00:00Z', package: examPkg,
};
delete process.env.CBT_SYNC_PACKAGE_KEY;

const jsonRes = (data, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  text: async () => (data === null ? '' : JSON.stringify(data)),
});
// keyResult: value lab_get_package_key returns, or { status, message }.
function fakeFetch(keyResult, calls) {
  return async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, body });
    assert.equal(opts.headers.apikey, 'anon-public-value');
    if (url.endsWith('/rpc/lab_get_package_key')) {
      if (keyResult && typeof keyResult === 'object') {
        return jsonRes({ message: keyResult.message }, keyResult.status);
      }
      return jsonRes(keyResult);
    }
    if (url.endsWith('/rpc/lab_pull_package')) return jsonRes(packageRow);
    if (url.endsWith('/rpc/lab_mark_package_pulled')) return jsonRes(true);
    if (url.endsWith('/rpc/lab_push_results')) {
      return jsonRes({ id: 'row-2', faculty_id: packageRow.faculty_id, package_id: body.p_package_id });
    }
    throw new Error(`unexpected ${url}`);
  };
}
const rpcNames = (calls) => calls.map((c) => c.url.split('/rpc/')[1]);

test('migration: package_key column, owner-only RLS, token-gated RPC', () => {
  const root = path.join(__dirname, '../../..');
  const sql = fs.readFileSync(path.join(root,
    'supabase/migrations/20261224010000_lab_package_key.sql'), 'utf8');
  assert.match(sql, /alter table public\.lab_pairings\s+add column if not exists package_key text/);
  assert.match(sql, /alter table public\.lab_pairings enable row level security/);
  for (const op of ['select', 'insert', 'update', 'delete']) {
    assert.ok(sql.includes(`lab_pairings_${op}_own`), op);
  }
  assert.match(sql, /using \(faculty_id = auth\.uid\(\)\)/);
  assert.match(sql, /with check \(faculty_id = auth\.uid\(\)\)/);
  assert.match(sql, /revoke all on public\.lab_pairings from anon/);
  assert.match(sql, /create or replace function public\.lab_get_package_key\(p_token text\)\s+returns text\s+language plpgsql\s+security definer/);
  // Key only for a valid pairing: token hash + not revoked/expired,
  // and lab_pairing_faculty raises for an invalid token.
  assert.match(sql, /public\.lab_pairing_faculty\(p_token\)/);
  assert.match(sql, /token_hash = encode\(sha256\(convert_to\(p_token, 'UTF8'\)\), 'hex'\)/);
  assert.match(sql, /revoked_at is null/);
  assert.match(sql, /expires_at is null or expires_at > now\(\)/);
  assert.match(sql, /select package_key into v_key/);
  assert.match(sql, /revoke all on function public\.lab_get_package_key\(text\) from public/);
  assert.match(sql, /grant execute on function public\.lab_get_package_key\(text\)\s+to anon, authenticated/);
});

test('backend retrieves/caches key before pull, results and import verify', () => {
  const sync = fs.readFileSync(path.join(__dirname, '../src/services/supabaseSync.js'), 'utf8');
  assert.ok(sync.indexOf('await ensurePackageKey(fetchImpl);\n  const row = await fetchPackageRow')
    < sync.indexOf('svc.importExamPackage(db, pkg)'), 'pull: key before import verify');
  assert.ok(sync.indexOf('await ensurePackageKey(fetchImpl);\n  ensureTables(db);')
    < sync.indexOf('svc.buildResultsPackage(db, examId)'), 'results: key before build/sign');
  const routes = fs.readFileSync(path.join(__dirname, '../src/routes/sync.js'), 'utf8');
  assert.ok(routes.indexOf('await supabaseSync.ensurePackageKey()')
    < routes.indexOf('svc.importExamPackage(db,pkg)'), 'import route: key before verify');
});

test('status: paired lab needs no CBT_SYNC_PACKAGE_KEY; unpaired still does', () => {
  paired('pairing-token-auto-1');
  const s = supabaseSync.status();
  assert.equal(s.mode, 'pairing_token');
  assert.equal(s.package_key_auto, true);
  assert.equal(s.package_key_configured, true);
  assert.deepEqual(s.missing, []);
  assert.equal(JSON.stringify(s).includes('pairing-token-auto-1'), false);
  setEnv({});
  assert.deepEqual(supabaseSync.status().missing, []); assert.equal(supabaseSync.status().pairing_code_required, true);
});

test('paired pull without env key: key retrieved, cached, reused for results', async () => {
  paired('pairing-token-auto-2');
  const calls = [];
  const pulled = await supabaseSync.pullAndImport(db, null, fakeFetch(KEY, calls));
  assert.equal(pulled.seated, 1);
  assert.deepEqual(rpcNames(calls),
    ['lab_get_package_key', 'lab_pull_package', 'lab_mark_package_pulled']);
  assert.equal(svc.hasCachedPackageKey(), true);
  assert.equal(JSON.stringify(pulled).includes(KEY), false);

  // Same pairing: results push reuses the cache (no second retrieval)
  // and HMAC-signs with the retrieved key the portal will verify.
  const pushCalls = [];
  const pushed = await supabaseSync.pushResults(
    db, pulled.exam_id, fakeFetch(KEY, pushCalls), { force: true });
  assert.equal(pushed.already_pushed, false);
  assert.deepEqual(rpcNames(pushCalls), ['lab_push_results']);
  const pkg = pushCalls[0].body.p_package;
  const { checksum: c, signature: s, signing_public_key: spk, signing_key_id: skid,
    signature_alg: alg, hmac_signature: hmac, ...unsigned } = pkg;
  assert.equal(hmac, crypto.createHmac('sha256', Buffer.from(KEY, 'hex'))
    .update(svc.canonical({ ...unsigned, checksum: c })).digest('base64url'));
});

test('legacy pairing (no stored key) falls back to env key', async () => {
  paired('pairing-token-legacy-3', { CBT_SYNC_PACKAGE_KEY: KEY });
  const calls = [];
  const pulled = await supabaseSync.pullAndImport(db, null, fakeFetch(null, calls));
  assert.equal(pulled.seated, 1);
  assert.deepEqual(rpcNames(calls),
    ['lab_get_package_key', 'lab_pull_package', 'lab_mark_package_pulled']);
  assert.equal(svc.hasCachedPackageKey(), false); // env used, miss not cached
});

test('unmigrated Supabase (RPC missing) falls back to env key', async () => {
  paired('pairing-token-legacy-4', { CBT_SYNC_PACKAGE_KEY: KEY });
  const calls = [];
  const source = await supabaseSync.ensurePackageKey(
    fakeFetch({ status: 404, message: 'function not found' }, calls));
  assert.equal(source, 'env_fallback');
  assert.equal(svc.hasCachedPackageKey(), false);
});

test('legacy pairing with no stored key and no env: clear error, no pull', async () => {
  paired('pairing-token-legacy-5');
  const calls = [];
  await assert.rejects(
    () => supabaseSync.pullAndImport(db, null, fakeFetch(null, calls)),
    /no package key yet.*Recreate the lab pairing/s);
  assert.deepEqual(rpcNames(calls), ['lab_get_package_key']);
});

test('invalid pairing / invalid stored key: clear error, nothing cached', async () => {
  paired('pairing-token-bad-6');
  await assert.rejects(
    () => supabaseSync.ensurePackageKey(
      fakeFetch({ status: 401, message: 'Invalid, expired or revoked lab pairing token.' }, [])),
    /Could not retrieve this lab's package key/);
  assert.equal(svc.hasCachedPackageKey(), false);
  paired('pairing-token-bad-7');
  await assert.rejects(
    () => supabaseSync.ensurePackageKey(fakeFetch('short', [])),
    /not a valid 32-byte key/);
  assert.equal(svc.hasCachedPackageKey(), false);
});

test('direct import verify uses retrieved key; mismatch guidance names pairing', async () => {
  paired('pairing-token-auto-8');
  const calls = [];
  assert.equal(await supabaseSync.ensurePackageKey(fakeFetch(KEY, calls)), 'pairing');
  assert.equal(await supabaseSync.ensurePackageKey(fakeFetch(KEY, calls)), 'pairing_cache');
  assert.equal(calls.length, 1);
  const result = svc.importExamPackage(db, examPkg);
  assert.equal(result.seated, 1);
  // Wrong cached key: guidance points at the pairing, not hand-editing .env.
  svc.setCachedPackageKey('55'.repeat(32));
  assert.throws(() => svc.verifyPackage(examPkg),
    /auto-retrieved for this lab pairing does not match/);
  supabaseSync.clearPackageKeyCache();
});
