const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.CBT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-supabase-'));
process.env.CBT_SYNC_PACKAGE_KEY = '33'.repeat(32);
const Database = require('better-sqlite3');
const db = new Database(':memory:');
db.exec(fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8'));
const svc = require('../src/services/hybridSync');
const supabaseSync = require('../src/services/supabaseSync');

const ENV_KEYS = ['CBT_SUPABASE_URL', 'CBT_SUPABASE_SERVICE_KEY',
  'CBT_LAB_PAIRING_TOKEN', 'CBT_SUPABASE_ANON_KEY',
  'CBT_SUPABASE_FACULTY_ID', 'CBT_LAB_NAME'];
function setEnv(values) {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, values);
}
function seed() {
  const sid = db.prepare("INSERT INTO subjects(name)VALUES('DSA')").run().lastInsertRowid;
  const cid = db.prepare("INSERT INTO classes(name)VALUES('III CSE-A')").run().lastInsertRowid;
  const st = db.prepare(`INSERT INTO students(admission_number,surname,first_name,class_id,password_hash)
    VALUES('TEST001','Test','One',?,'x')`).run(cid).lastInsertRowid;
  const q = db.prepare(`INSERT INTO questions(subject_id,class_id,question_text,option_a,option_b,option_c,option_d,correct_option)
    VALUES(?,?,'2+2?','3','4','5','6','B')`).run(sid, cid).lastInsertRowid;
  const ex = db.prepare(`INSERT INTO exams(title,subject_id,class_id,scheduled_date,scheduled_time,num_questions)
    VALUES('DSA Test',?,?,'2026-12-24','09:00',1)`).run(sid, cid).lastInsertRowid;
  db.prepare('INSERT INTO exam_questions(exam_id,question_id,marks)VALUES(?,?,1)').run(ex, q);
  db.prepare(`INSERT INTO kiosk_devices(device_id,system_number,approved,is_active,last_heartbeat)
    VALUES('dev1','PC-001',1,1,datetime('now'))`).run();
  return { ex, st };
}
const { ex, st } = seed();
let importedExamId = null; // set by the first pull; attempts go on this exam
function addAttempt() {
  db.prepare(`INSERT INTO exam_attempts(exam_id,student_id,question_order,expires_at,submitted_at,status,score,total_questions,percentage,passed)
    VALUES(?,?,'[]',datetime('now'),datetime('now'),'submitted',1,1,100,1)`)
    .run(importedExamId, st);
}
const examPkg = svc.buildExamPackage(db, ex);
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
const jsonRes = (data, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  text: async () => (data === null ? '' : JSON.stringify(data)),
});

test('unconfigured: status is booleans only, pull/push refuse', async () => {
  setEnv({});
  const s = supabaseSync.status();
  assert.equal(s.configured, false);
  assert.equal(s.mode, null);
  assert.equal(s.online_student_mode, false);
  await assert.rejects(() => supabaseSync.pullAndImport(db, null, async () => jsonRes([])),
    /not configured/);
  await assert.rejects(() => supabaseSync.pushResults(db, ex, async () => jsonRes([])),
    /not configured/);
});

test('status never exposes secrets; pairing token wins over service key', () => {
  setEnv({
    CBT_SUPABASE_URL: 'https://example.supabase.co/',
    CBT_SUPABASE_SERVICE_KEY: 'service-secret-value',
    CBT_LAB_PAIRING_TOKEN: 'proctify_lab_pairing-secret',
    CBT_SUPABASE_ANON_KEY: 'anon-public-value',
    CBT_LAB_NAME: 'Lab 2',
  });
  const s = supabaseSync.status();
  assert.equal(s.configured, true);
  assert.equal(s.mode, 'pairing_token');
  const text = JSON.stringify(s);
  for (const secret of ['service-secret-value', 'pairing-secret', 'anon-public-value']) {
    assert.equal(text.includes(secret), false, secret);
  }
});

test('service-key push before pull: faculty unknown, nothing sent', async () => {
  setEnv({
    CBT_SUPABASE_URL: 'https://example.supabase.co',
    CBT_SUPABASE_SERVICE_KEY: 'service-secret-value',
  });
  let calls = 0;
  await assert.rejects(
    () => supabaseSync.pushResults(db, ex, async () => { calls++; return jsonRes([]); }),
    /faculty is unknown/);
  assert.equal(calls, 0);
});

test('service-key pull latest published, import + auto-seat, mark pulled', async () => {
  setEnv({
    CBT_SUPABASE_URL: 'https://example.supabase.co',
    CBT_SUPABASE_SERVICE_KEY: 'service-secret-value',
    CBT_SUPABASE_FACULTY_ID: packageRow.faculty_id,
    CBT_LAB_NAME: 'Lab 2',
  });
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, opts });
    assert.equal(opts.headers.apikey, 'service-secret-value');
    assert.equal(opts.headers.Authorization, 'Bearer service-secret-value');
    if (opts.method === 'PATCH') return jsonRes(null, 204);
    return jsonRes([packageRow]);
  };
  const pulled = await supabaseSync.pullAndImport(db, null, fakeFetch);
  assert.equal(pulled.package_id, examPkg.package_id);
  assert.equal(pulled.seated, 1);
  assert.equal(pulled.faculty_id, packageRow.faculty_id);
  assert.equal(JSON.stringify(pulled).includes('service-secret-value'), false);
  const get = new URL(calls[0].url);
  assert.equal(get.pathname, '/rest/v1/packages');
  assert.equal(get.searchParams.get('status'), 'eq.published');
  assert.equal(get.searchParams.get('faculty_id'), `eq.${packageRow.faculty_id}`);
  assert.match(get.searchParams.get('order'), /published_at\.desc/);
  assert.equal(calls[1].opts.method, 'PATCH');
  const patch = JSON.parse(calls[1].opts.body);
  assert.equal(patch.pull_count, 1);
  assert.equal(patch.last_pulled_by_lab, 'Lab 2');
  assert.equal(patch.status, undefined); // stays published for other labs
  importedExamId = pulled.exam_id;
  const link = supabaseSync.getLink(db, pulled.exam_id);
  assert.equal(link.faculty_id, packageRow.faculty_id);
  assert.equal(link.remote_exam_id, packageRow.exam_draft_id);
});

test('service-key list + explicit package pull query', async () => {
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, opts });
    if (opts.method === 'PATCH') return jsonRes(null, 204);
    return jsonRes([packageRow]);
  };
  const list = await supabaseSync.listPackages(fakeFetch);
  assert.equal(list.length, 1);
  assert.equal(new URL(calls[0].url).searchParams.get('select').includes('package,'), false);
  importedExamId = (await supabaseSync.pullAndImport(db, examPkg.package_id, fakeFetch)).exam_id;
  const get = new URL(calls[1].url);
  assert.equal(get.searchParams.get('package_id'), `eq.${examPkg.package_id}`);
  assert.equal(get.searchParams.get('status'), 'in.(published,pulled)');
});

test('pairing-token list/pull go through lab RPCs scoped by token', async () => {
  setEnv({
    CBT_SUPABASE_URL: 'https://example.supabase.co',
    CBT_LAB_PAIRING_TOKEN: 'proctify_lab_pairing-secret',
    CBT_SUPABASE_ANON_KEY: 'anon-public-value',
    CBT_LAB_NAME: 'Lab 2',
  });
  const calls = [];
  const fakeFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, body });
    assert.equal(opts.headers.apikey, 'anon-public-value');
    assert.equal(body.p_token, 'proctify_lab_pairing-secret');
    if (url.endsWith('/rpc/lab_get_package_key')) return jsonRes(process.env.CBT_SYNC_PACKAGE_KEY);
    if (url.endsWith('/rpc/lab_list_packages')) return jsonRes([{ ...packageRow, package: undefined }]);
    if (url.endsWith('/rpc/lab_pull_package')) return jsonRes(packageRow);
    if (url.endsWith('/rpc/lab_mark_package_pulled')) return jsonRes(true);
    if (url.endsWith('/rpc/lab_push_results')) {
      return jsonRes({ id: 'row-2', faculty_id: packageRow.faculty_id, package_id: body.p_package_id });
    }
    throw new Error(`unexpected ${url}`);
  };
  const list = await supabaseSync.listPackages(fakeFetch);
  assert.equal(list.length, 1);
  const pulled = await supabaseSync.pullAndImport(db, null, fakeFetch);
  assert.equal(pulled.seated, 1);
  importedExamId = pulled.exam_id;
  assert.deepEqual(calls.map((c) => c.url.split('/rpc/')[1]),
    ['lab_list_packages', 'lab_get_package_key', 'lab_pull_package', 'lab_mark_package_pulled']);
  assert.equal(calls[2].body.p_package_id, null); // latest
});


test('service-key push results upserts portal row; re-push is a no-op', async () => {
  setEnv({
    CBT_SUPABASE_URL: 'https://example.supabase.co',
    CBT_SUPABASE_SERVICE_KEY: 'service-secret-value',
    CBT_LAB_NAME: 'Lab 2',
  });
  addAttempt();
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, opts });
    return jsonRes([{ id: 'row-1', faculty_id: packageRow.faculty_id }], 201);
  };
  const pushed = await supabaseSync.pushResults(db, importedExamId, fakeFetch);
  assert.equal(pushed.already_pushed, false);
  assert.equal(pushed.summary.submitted, 1);
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, '/rest/v1/results');
  assert.equal(url.searchParams.get('on_conflict'), 'faculty_id,package_id');
  assert.match(calls[0].opts.headers.Prefer, /merge-duplicates/);
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.faculty_id, packageRow.faculty_id);
  assert.equal(body.exam_draft_id, packageRow.exam_draft_id);
  assert.equal(body.exam_package_id, packageRow.id);
  assert.match(body.verified, /Signed by lab server/);
  assert.equal(body.package.format, 'proctify-sync-v1');
  assert.equal(body.package.kind, 'results');
  svc.verifyPackage(body.package);
  assert.deepEqual(body.attempts, [{
    admission_number: 'TEST001', name: 'Test One', score: 1, total: 1,
    percentage: 100, passed: true, status: 'submitted',
    submitted_at: body.attempts[0].submitted_at,
  }]);
  const again = await supabaseSync.pushResults(db, importedExamId, fakeFetch);
  assert.equal(again.already_pushed, true);
  assert.equal(calls.length, 1); // unchanged results: no second POST
  const forced = await supabaseSync.pushResults(db, importedExamId, fakeFetch, { force: true });
  assert.equal(forced.already_pushed, false);
  assert.equal(calls.length, 2);
});

test('pairing-token push results goes through lab_push_results RPC', async () => {
  setEnv({
    CBT_SUPABASE_URL: 'https://example.supabase.co',
    CBT_LAB_PAIRING_TOKEN: 'proctify_lab_pairing-secret',
    CBT_SUPABASE_ANON_KEY: 'anon-public-value',
    CBT_LAB_NAME: 'Lab 2',
  });
  const calls = [];
  const fakeFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, body });
    assert.equal(opts.headers.apikey, 'anon-public-value');
    assert.equal(body.p_token, 'proctify_lab_pairing-secret');
    if (url.endsWith('/rpc/lab_get_package_key')) return jsonRes(process.env.CBT_SYNC_PACKAGE_KEY);
    if (url.endsWith('/rpc/lab_list_packages')) return jsonRes([{ ...packageRow, package: undefined }]);
    if (url.endsWith('/rpc/lab_pull_package')) return jsonRes(packageRow);
    if (url.endsWith('/rpc/lab_mark_package_pulled')) return jsonRes(true);
    if (url.endsWith('/rpc/lab_push_results')) {
      return jsonRes({ id: 'row-2', faculty_id: packageRow.faculty_id, package_id: body.p_package_id });
    }
    throw new Error(`unexpected ${url}`);
  };
  const pushed = await supabaseSync.pushResults(db, importedExamId, fakeFetch, { force: true });
  assert.equal(pushed.remote_id, 'row-2');
  // Service-key push in between cleared the pairing cache, so the key
  // is retrieved again before results are built/signed.
  assert.deepEqual(calls.map((c) => c.url.split('/rpc/')[1]),
    ['lab_get_package_key', 'lab_push_results']);
  const pushBody = calls[1].body;
  assert.equal(pushBody.p_exam_package_id, packageRow.id);
  assert.equal(pushBody.p_package.kind, 'results');
  assert.equal(pushBody.p_attempts[0].admission_number, 'TEST001');
  assert.equal(JSON.stringify(pushed).includes('pairing-secret'), false);
});

test('no published package -> 404; upstream auth error is sanitized', async () => {
  setEnv({
    CBT_SUPABASE_URL: 'https://example.supabase.co',
    CBT_SUPABASE_SERVICE_KEY: 'service-secret-value',
  });
  await assert.rejects(
    () => supabaseSync.pullAndImport(db, null, async () => jsonRes([])),
    (e) => e.status === 404 && /No published package/.test(e.message));
  await assert.rejects(
    () => supabaseSync.listPackages(async () => jsonRes(
      { message: 'bad key service-secret-value' }, 401)),
    (e) => e.status === 401 && !e.message.includes('service-secret-value'));
  await assert.rejects(
    () => supabaseSync.listPackages(async () => { throw new Error('socket hang up'); }),
    (e) => e.status === 502 && /Cannot reach Supabase/.test(e.message));
});

test('migration + docs carry the Faculty Portal contract', () => {
  const root = path.join(__dirname, '../../..');
  const sql = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261224000000_faculty_portal.sql'), 'utf8');
  for (const table of ['profiles', 'classes', 'subjects', 'students',
    'questions', 'exams', 'packages', 'results', 'lab_pairings']) {
    assert.ok(sql.includes(`create table public.${table}`), table);
    assert.ok(sql.includes(`alter table public.${table} enable row level security`), table);
  }
  for (const needle of ['on_auth_user_created', 'handle_new_user',
    'faculty_id = auth.uid()', 'canonical_code', 'token_hash',
    'lab_list_packages', 'lab_pull_package', 'lab_mark_package_pulled',
    'lab_push_results', 'security definer']) {
    assert.ok(sql.includes(needle), needle);
  }
  const docs = fs.readFileSync(path.join(root, 'docs/FACULTY-PORTAL.md'), 'utf8');
  for (const needle of ['CBT_SUPABASE_URL', 'CBT_SUPABASE_SERVICE_KEY',
    'CBT_LAB_PAIRING_TOKEN', 'CBT_SUPABASE_ANON_KEY', 'CBT_SYNC_PACKAGE_KEY',
    'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_FACULTY_PORTAL_URL',
    'Google', '/api/sync/supabase/pull', '/api/sync/supabase/push-results']) {
    assert.ok(docs.includes(needle), needle);
  }
  const routes = fs.readFileSync(
    path.join(__dirname, '../src/routes/sync.js'), 'utf8');
  for (const route of ['/supabase/status', '/supabase/packages',
    '/supabase/pull', '/supabase/push-results/:examId']) {
    assert.ok(routes.includes(route), route);
  }
});
