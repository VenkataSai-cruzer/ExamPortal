// beta.10 backend cleanup regressions: malformed login cannot crash,
// launch-scoped lobby presence, per-lab hybrid idempotency, CCTV
// double-count / expected-people multiplying, descriptive questions
// without dummy options, legacy release env removal, rate limits.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const axios = require('axios');
const testSpawnEnv = require('./helpers/spawnEnv');

process.env.CBT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-b10-'));
process.env.CBT_SYNC_PACKAGE_KEY = '44'.repeat(32);
process.env.CBT_ADMIN_PASSWORD = 'admin12345';
process.env.JWT_SECRET = 'b10-test-secret-b10-test-secret-123456';
const Database = require('better-sqlite3');
const schema = fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8');
const memDb = () => { const d = new Database(':memory:'); d.exec(schema); return d; };

// ---------------- spawned server: auth types + error handler ----------------
const PORT = 3223;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let adminHeaders;

before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-b10-srv-'));
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: dataDir, PORT: String(PORT), CBT_ADMIN_PASSWORD: 'admin123' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; }
    catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const login = await axios.post(`${BASE}/api/auth/admin/login`,
    { username: 'admin', password: 'admin123' });
  adminHeaders = { Authorization: `Bearer ${login.data.token}` };
});
after(() => { if (serverProc) serverProc.kill(); });

test('malformed login types answer 400, never hang/crash, server stays up', async () => {
  const bad = [
    ['/api/auth/admin/login', { username: 123, password: 'x' }],
    ['/api/auth/admin/login', { username: 'admin', password: { a: 1 } }],
    ['/api/auth/admin/login', { username: ['admin'], password: 'x' }],
    ['/api/auth/admin/login', { username: 'admin', password: 'x', totpCode: 123456 }],
    ['/api/auth/student/login', { admissionNumber: 42, password: 'x' }],
    ['/api/auth/student/login', { assignmentToken: { t: 1 } }],
    ['/api/auth/student/login', { admissionNumber: 'T1', password: ['x'] }],
  ];
  for (const [url, body] of bad) {
    const res = await axios.post(BASE + url, body,
      { validateStatus: () => true, timeout: 5000 });
    assert.equal(res.status, 400, `${url} ${JSON.stringify(body)}`);
    assert.match(String(res.data.error), /must be text/);
  }
  // Array body and malformed JSON also answer JSON, not HTML/hang.
  const arr = await axios.post(`${BASE}/api/auth/admin/login`, [1, 2],
    { validateStatus: () => true, timeout: 5000 });
  assert.equal(arr.status, 400);
  const raw = await axios.post(`${BASE}/api/auth/admin/login`, '{not json',
    { headers: { 'Content-Type': 'application/json' },
      validateStatus: () => true, timeout: 5000 });
  assert.equal(raw.status, 400);
  assert.match(String(raw.data.error), /not valid JSON/);
  // Unknown API route is JSON 404, health + real login still work.
  const nf = await axios.get(`${BASE}/api/no-such-route`, { validateStatus: () => true });
  assert.equal(nf.status, 404);
  assert.equal(nf.data.error, 'Not found.');
  const health = await axios.get(`${BASE}/api/health`);
  assert.equal(health.data.status, 'ok');
  const ok = await axios.post(`${BASE}/api/auth/admin/login`,
    { username: 'admin', password: 'admin123' });
  assert.ok(ok.data.token);
});

test('descriptive question create + edit without dummy options/key', async () => {
  const subjects = (await axios.get(`${BASE}/api/meta/subjects`,
    { headers: adminHeaders })).data.subjects;
  const created = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjects[0].id, question_type: 'descriptive',
    question_text: 'Explain paging.', model_answer: 'Pages...',
  }, { headers: adminHeaders });
  assert.equal(created.status, 201);
  const edited = await axios.put(`${BASE}/api/questions/${created.data.id}`, {
    question_type: 'descriptive', question_text: 'Explain paging and segmentation.',
    option_a: '', option_b: '', option_c: '', option_d: '', correct_option: '',
    model_answer: 'Pages and segments...',
  }, { headers: adminHeaders });
  assert.equal(edited.status, 200);
  const got = (await axios.get(`${BASE}/api/questions/${created.data.id}`,
    { headers: adminHeaders })).data.question;
  assert.equal(got.question_type, 'descriptive');
  assert.match(got.question_text, /segmentation/);
  // MCQ still requires real options; non-text fields are 400.
  const badMcq = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjects[0].id, question_type: 'mcq', question_text: 'Q?',
  }, { headers: adminHeaders, validateStatus: () => true });
  assert.equal(badMcq.status, 400);
  const badType = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjects[0].id, question_type: 'descriptive', question_text: { x: 1 },
  }, { headers: adminHeaders, validateStatus: () => true });
  assert.equal(badType.status, 400);
});

// ---------------- launch-scoped presence ----------------
test('presence from a previous launch / another PC is not lobby-ready', () => {
  const db = memDb();
  const { presenceCounts, isPresenceForLaunch } = require('../src/utils/presence');
  const { launchStatusForExam } = require('../src/utils/launchState');
  const cid = db.prepare("INSERT INTO classes(name)VALUES('III CSE-A')").run().lastInsertRowid;
  const sid = db.prepare("INSERT INTO subjects(name)VALUES('DSA')").run().lastInsertRowid;
  const examId = db.prepare(`INSERT INTO exams(title,subject_id,class_id,scheduled_date,scheduled_time,flow_state)
    VALUES('T',?,?,date('now'),'09:00','kiosk_lobby')`).run(sid, cid).lastInsertRowid;
  const st = db.prepare(`INSERT INTO students(admission_number,surname,first_name,class_id,password_hash)
    VALUES('001','A','One',?,'x')`).run(cid).lastInsertRowid;
  db.prepare(`INSERT INTO kiosk_devices(device_id,system_number,approved,is_active,last_heartbeat)
    VALUES('dev1','PC-001',1,1,datetime('now'))`).run();
  const plan = db.prepare("INSERT INTO seating_plans(exam_id,mode,status)VALUES(?,'normal','locked')")
    .run(examId).lastInsertRowid;
  db.prepare('INSERT INTO seating_assignments(plan_id,student_id,device_id,seat_position)VALUES(?,?,?,1)')
    .run(plan, st, 'dev1');
  // Confirmed in a PREVIOUS launch (10 min ago); new launch just sent.
  db.prepare(`INSERT INTO exam_presence(exam_id,student_id,status,confirmed_at,device_id)
    VALUES(?,?,'confirmed',datetime('now','-10 minutes'),'dev1')`).run(examId, st);
  db.prepare(`INSERT INTO device_commands(device_id,command,payload,status,created_at)
    VALUES('dev1','START_KIOSK',?,'sent',datetime('now'))`)
    .run(JSON.stringify({ examId }));
  let status = launchStatusForExam(db, examId);
  assert.equal(status.counts.lobbyReady, 0, 'stale presence must not count as lobby');
  assert.equal(status.counts.ready, 0);
  assert.equal(status.counts.online, 1, 'online = shared heartbeat window');
  assert.equal(status.pcs[0].online, true);
  assert.equal(status.pcs[0].ready, false);
  assert.equal(presenceCounts(db, examId).confirmed, 0);
  // Lobby re-confirms in this launch -> ready.
  db.prepare(`UPDATE exam_presence SET confirmed_at=datetime('now','+1 second')
    WHERE exam_id=? AND student_id=?`).run(examId, st);
  status = launchStatusForExam(db, examId);
  assert.equal(status.counts.lobbyReady, 1);
  assert.equal(status.counts.ready, 1);
  assert.equal(presenceCounts(db, examId).confirmed, 1);
  // Confirmation from another PC never counts for the seated PC.
  assert.equal(isPresenceForLaunch(
    { status: 'confirmed', device_id: 'devX', confirmed_at: '2999-01-01' },
    null, 'dev1'), false);
});

// ---------------- CCTV counts ----------------
test('expected people uses latest locked plan only (no multiplying)', () => {
  const db = require('../src/db/db'); // singleton on CBT_DATA_DIR above
  const { expectedPeopleCount } = require('../src/utils/cctvEvents');
  db.prepare('UPDATE cctv_settings SET expected_people_override=NULL WHERE id=1').run();
  const cid = db.prepare("INSERT INTO classes(name)VALUES('B10-CCTV')").run().lastInsertRowid;
  const sid = db.prepare("INSERT INTO subjects(name)VALUES('B10-CCTV-SUB')").run().lastInsertRowid;
  const examId = db.prepare(`INSERT INTO exams(title,subject_id,class_id,scheduled_date,scheduled_time,flow_state,updated_at)
    VALUES('B10 CCTV',?,?,date('now'),'09:00','kiosk_lobby',datetime('now','+1 hour'))`)
    .run(sid, cid).lastInsertRowid;
  const students = [1, 2].map((n) => db.prepare(
    `INSERT INTO students(admission_number,surname,first_name,class_id,password_hash)
     VALUES(?,?,?,?,'x')`).run(`B10CCTV${n}`, 'A', `S${n}`, cid).lastInsertRowid);
  // Three locked plans for the same exam (seating regenerated twice).
  for (let i = 0; i < 3; i++) {
    const plan = db.prepare("INSERT INTO seating_plans(exam_id,mode,status)VALUES(?,'normal','locked')")
      .run(examId).lastInsertRowid;
    students.forEach((st, j) => db.prepare(
      'INSERT INTO seating_assignments(plan_id,student_id,device_id,seat_position)VALUES(?,?,?,?)')
      .run(plan, st, `b10dev${j}`, j + 1));
  }
  db.prepare(`INSERT INTO exam_presence(exam_id,student_id,status,absent_at)
    VALUES(?,?,'absent',datetime('now'))`).run(examId, students[0]);
  // 2 seated - 1 absent = 1 expected in lobby (old code: 6 - 3 = 3).
  assert.equal(expectedPeopleCount(), 1);
  db.prepare("UPDATE exams SET flow_state='ended' WHERE id=?").run(examId);
});

test('frigate person count is best single camera view, not sum', async () => {
  const db = require('../src/db/db');
  db.prepare('UPDATE cctv_settings SET expected_people_override=2 WHERE id=1').run();
  const before = db.prepare(
    "SELECT COUNT(*) c FROM cctv_events WHERE alert_type='person_count_mismatch'").get().c;
  const { pollFrigateOnce } = require('../src/utils/frigatePoller');
  const events = [];
  for (const cam of ['cam1', 'cam2']) {
    for (const n of [1, 2]) {
      events.push({ id: `${cam}-${n}-${Date.now()}`, camera: cam, label: 'person',
        end_time: null, current_zones: [], entered_zones: [] });
    }
  }
  await pollFrigateOnce('http://frigate.invalid', null,
    async () => ({ ok: true, json: async () => events }));
  const afterCount = db.prepare(
    "SELECT COUNT(*) c FROM cctv_events WHERE alert_type='person_count_mismatch'").get().c;
  // Same 2 people on both cameras == expected 2: no mismatch.
  assert.equal(afterCount, before);
  db.prepare('UPDATE cctv_settings SET expected_people_override=NULL WHERE id=1').run();
  const src = fs.readFileSync(path.join(__dirname, '../src/utils/nativeDetector.js'), 'utf8');
  assert.doesNotMatch(src, /personCount: cameras\.reduce\(\(sum/);
});

// ---------------- hybrid: per-lab + idempotent ----------------
test('hybrid dedupe is per lab; link stores lab_pairing_id', () => {
  const supabaseSync = require('../src/services/supabaseSync');
  const rows = [
    { exam_draft_id: 'd1', lab_pairing_id: 'lab-a', package_id: 'p2' },
    { exam_draft_id: 'd1', lab_pairing_id: 'lab-a', package_id: 'p1' },
    { exam_draft_id: 'd1', lab_pairing_id: 'lab-b', package_id: 'p3' },
  ];
  const deduped = supabaseSync.dedupePackages(rows);
  assert.deepEqual(deduped.map((r) => r.package_id), ['p2', 'p3']);
  const db = memDb();
  supabaseSync.recordLink(db, 7, { id: 'row1', package_id: 'p2',
    exam_draft_id: 'd1', faculty_id: 'f1', lab_pairing_id: 'lab-a' });
  assert.equal(supabaseSync.getLink(db, 7).lab_pairing_id, 'lab-a');
});

test('descriptive package imports; results package id is content-stable', () => {
  const svc = require('../src/services/hybridSync');
  const prep = memDb();
  const sid = prep.prepare("INSERT INTO subjects(name)VALUES('DSA')").run().lastInsertRowid;
  const cid = prep.prepare("INSERT INTO classes(name)VALUES('III CSE-A')").run().lastInsertRowid;
  prep.prepare(`INSERT INTO students(admission_number,surname,first_name,class_id,password_hash)
    VALUES('001','A','One',?,'x')`).run(cid);
  const q = prep.prepare(`INSERT INTO questions(subject_id,class_id,question_text,option_a,option_b,option_c,option_d,correct_option,question_type,model_answer)
    VALUES(?,?,'Explain paging.','','','','','A','descriptive','Pages...')`).run(sid, cid).lastInsertRowid;
  const ex = prep.prepare(`INSERT INTO exams(title,subject_id,class_id,scheduled_date,scheduled_time,num_questions)
    VALUES('DSA Test',?,?,date('now'),'09:00',1)`).run(sid, cid).lastInsertRowid;
  prep.prepare('INSERT INTO exam_questions(exam_id,question_id,marks)VALUES(?,?,5)').run(ex, q);
  const pkg = svc.buildExamPackage(prep, ex);
  const lab = memDb();
  lab.prepare(`INSERT INTO kiosk_devices(device_id,system_number,approved,is_active,last_heartbeat)
    VALUES('dev1','PC-001',1,1,datetime('now'))`).run();
  const imported = svc.importExamPackage(lab, pkg);
  assert.equal(imported.questions, 1);
  const row = lab.prepare('SELECT * FROM questions').get();
  assert.equal(row.question_type, 'descriptive');
  assert.equal(row.model_answer, 'Pages...');
  const r1 = svc.buildResultsPackage(prep, ex);
  const r2 = svc.buildResultsPackage(prep, ex);
  assert.equal(r1.package_id, r2.package_id, 'unchanged results re-push upserts one row');
  svc.verifyPackage(r1);
});

test('re-pull of same complete package is already_imported, seating untouched', async () => {
  const svc = require('../src/services/hybridSync');
  const supabaseSync = require('../src/services/supabaseSync');
  const db = memDb();
  const sid = db.prepare("INSERT INTO subjects(name)VALUES('DSA')").run().lastInsertRowid;
  const cid = db.prepare("INSERT INTO classes(name)VALUES('III CSE-A')").run().lastInsertRowid;
  db.prepare(`INSERT INTO students(admission_number,surname,first_name,class_id,password_hash)
    VALUES('001','A','One',?,'x')`).run(cid);
  const q = db.prepare(`INSERT INTO questions(subject_id,class_id,question_text,option_a,option_b,option_c,option_d,correct_option)
    VALUES(?,?,'2+2?','3','4','5','6','B')`).run(sid, cid).lastInsertRowid;
  const ex = db.prepare(`INSERT INTO exams(title,subject_id,class_id,scheduled_date,scheduled_time,num_questions)
    VALUES('DSA Test',?,?,date('now'),'09:00',1)`).run(sid, cid).lastInsertRowid;
  db.prepare('INSERT INTO exam_questions(exam_id,question_id,marks)VALUES(?,?,1)').run(ex, q);
  db.prepare(`INSERT INTO kiosk_devices(device_id,system_number,approved,is_active,last_heartbeat)
    VALUES('dev1','PC-001',1,1,datetime('now'))`).run();
  const pkg = svc.buildExamPackage(db, ex);
  const row = { id: 'row-1', faculty_id: 'fac-1', package_id: pkg.package_id,
    exam_draft_id: 'draft-1', lab_pairing_id: 'lab-a', title: 'DSA Test',
    checksum: pkg.checksum, summary: pkg.summary, status: 'published',
    seating_mode: 'normal', pull_count: 0, package: pkg };
  const saved = { ...process.env };
  Object.assign(process.env, { CBT_SUPABASE_URL: 'https://example.supabase.co',
    CBT_SUPABASE_SERVICE_KEY: 'svc', CBT_SUPABASE_FACULTY_ID: 'fac-1' });
  delete process.env.CBT_LAB_PAIRING_TOKEN;
  try {
    let patches = 0;
    const fakeFetch = async (url, opts) => {
      if (opts && opts.method === 'PATCH') { patches++; return { ok: true, status: 204, text: async () => '' }; }
      return { ok: true, status: 200, text: async () => JSON.stringify([row]) };
    };
    const first = await supabaseSync.pullAndImport(db, null, fakeFetch);
    assert.equal(first.already_imported, false);
    assert.equal(first.lab_pairing_id, 'lab-a');
    assert.equal(patches, 1);
    const planBefore = db.prepare(
      'SELECT MAX(id) id FROM seating_plans WHERE exam_id=?').get(first.exam_id).id;
    const second = await supabaseSync.pullAndImport(db, null, fakeFetch);
    assert.equal(second.already_imported, true);
    assert.equal(second.exam_id, first.exam_id);
    assert.equal(db.prepare(
      'SELECT MAX(id) id FROM seating_plans WHERE exam_id=?').get(first.exam_id).id,
      planBefore, 're-pull must not rebuild seating');
    assert.equal(supabaseSync.getLink(db, first.exam_id).lab_pairing_id, 'lab-a');
  } finally {
    for (const k of ['CBT_SUPABASE_URL', 'CBT_SUPABASE_SERVICE_KEY',
      'CBT_SUPABASE_FACULTY_ID', 'CBT_LAB_PAIRING_TOKEN']) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
});

// ---------------- legacy release env + rate limiter ----------------
test('legacy CBT_APP_VERSION / RELEASE_HOST path is gone from backend', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/releases.js'), 'utf8');
  assert.doesNotMatch(src, /process\.env\.CBT_APP_VERSION/);
  assert.doesNotMatch(src, /process\.env\.RELEASE_HOST/);
  assert.match(src, /require\('\.\.\/\.\.\/package\.json'\)\.version/);
});

test('failure limiter counts only failures and answers 429 with Retry-After', () => {
  const { createFailureRateLimiter } = require('../src/middleware/rateLimit');
  const limiter = createFailureRateLimiter({ windowMs: 60000, max: 2, keyFn: () => 'k' });
  const run = (status) => {
    let out = { status: null, headers: {} };
    const res = { statusCode: status, _finish: null,
      on: (ev, fn) => { res._finish = fn; },
      setHeader: (k, v) => { out.headers[k] = v; },
      status: (c) => { out.status = c; return res; }, json: () => res };
    let nexted = false;
    limiter({ ip: '1.2.3.4' }, res, () => { nexted = true; });
    if (res._finish) res._finish();
    return { ...out, nexted };
  };
  assert.equal(run(200).nexted, true);
  assert.equal(run(401).nexted, true);
  assert.equal(run(401).nexted, true);
  const blocked = run(401);
  assert.equal(blocked.nexted, false);
  assert.equal(blocked.status, 429);
  assert.ok(blocked.headers['Retry-After']);
});
