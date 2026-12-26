const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Audit backend batch:
//  - CHECK_UPDATE must not shadow Start/Stop on the agent heartbeat
//  - seating mutations blocked in Kiosk Lobby / Live
//  - Stop Kiosk from Live == End Exam (certificates included)
//  - Publish Results blocked while an attempt is in_progress
//  - finalize failures returned, not swallowed
//  - admin seeded whenever the admin table is empty (not only new DB)
//  - back-to-Draft invalidates the publish-seating snapshot
//  - student heartbeat carries attemptStatus/examEnded (PR #97 client)
const DATA_DIR = path.join(os.tmpdir(), 'cbt-audit-backend-test-' + Date.now());
const PORT = 3145;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let admin; let classId; let subjectId; let questionId;
let examId; let draftPlanId;
const deviceTokens = {};
const dev = (n) => ({ Authorization: `Bearer ${deviceTokens[n]}` });
const heartbeat = (n) => axios.post(`${BASE}/api/kiosk/heartbeat`,
  { agent: true }, { headers: dev(n) }).then((r) => r.data);
async function req(method, url, body, headers = admin) {
  try {
    const r = await axios({ method, url: `${BASE}${url}`, data: body, headers });
    return { status: r.status, data: r.data };
  } catch (e) {
    if (e.response) return { status: e.response.status, data: e.response.data };
    throw e;
  }
}
function openDb(readonly = false) {
  const Database = require('better-sqlite3');
  return new Database(path.join(DATA_DIR, 'cbt.db'), readonly ? { readonly: true } : {});
}
async function waitHealth(base) {
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${base}/api/health`); return; }
    catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  throw new Error(`server did not start at ${base}`);
}
async function studentSession(exam, deviceN, answer, submit) {
  const asg = (await axios.get(`${BASE}/api/kiosk/assignment`, { headers: dev(deviceN) })).data;
  assert.ok(asg.assignment && asg.assignment.assignmentToken, 'assignment token');
  const login = await axios.post(`${BASE}/api/auth/student/login`,
    { assignmentToken: asg.assignment.assignmentToken });
  const headers = { Authorization: `Bearer ${login.data.token}` };
  const start = await axios.post(`${BASE}/api/exam-session/${exam}/start`, {}, { headers });
  await axios.post(`${BASE}/api/exam-session/attempt/${start.data.attemptId}/answer`,
    { questionId: start.data.questions[0].id, selectedOption: answer, clientUpdatedAt: Date.now() },
    { headers });
  if (submit) {
    await axios.post(`${BASE}/api/exam-session/attempt/${start.data.attemptId}/submit`, {}, { headers });
  }
  return { attemptId: start.data.attemptId, headers };
}
async function studentAttempt(exam, deviceN, answer, submit) {
  return (await studentSession(exam, deviceN, answer, submit)).attemptId;
}
const attemptHeartbeat = (s) => axios.post(
  `${BASE}/api/exam-session/attempt/${s.attemptId}/heartbeat`, {},
  { headers: s.headers }).then((r) => r.data);

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123', CBT_DISCOVERY: '0' },
    stdio: 'ignore',
  });
  await waitHealth(BASE);
  const login = await axios.post(`${BASE}/api/auth/admin/login`,
    { username: 'admin', password: 'admin123' });
  admin = { Authorization: `Bearer ${login.data.token}` };
  classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: admin })).data.classes[0].id;
  subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: admin })).data.subjects[0].id;
  const q = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Audit Q', option_a: 'A', option_b: 'B',
    option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: admin });
  questionId = q.data.id;
  for (const n of [1, 2, 3]) {
    await axios.post(`${BASE}/api/students`, {
      admission_number: `AUD00${n}`, surname: 'Audit', first_name: `Student${n}`, class_id: classId,
    }, { headers: admin });
    const reg = await axios.post(`${BASE}/api/kiosk/register`,
      { device_id: `audit-pc-${n}`, hostname: `AUDITLAB-${n}` });
    deviceTokens[n] = reg.data.device_token;
    await heartbeat(n);
    const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
    const d = devices.find((x) => x.device_id === `audit-pc-${n}`);
    await axios.patch(`${BASE}/api/admin/kiosks/devices/${d.id}`,
      { approved: true, is_active: true, system_number: `PC-00${n}`, lab_row: 1, lab_seat: n },
      { headers: admin });
    await heartbeat(n);
  }
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Audit Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 1, question_ids: [questionId],
  }, { headers: admin });
  examId = exam.data.id;
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('back-to-Draft invalidates snapshot; re-publish snapshots the edit', async () => {
  const plan = await axios.post(`${BASE}/api/admin/seating/plans`,
    { exam_id: examId, mode: 'normal' }, { headers: admin });
  await axios.post(`${BASE}/api/admin/seating/plans/${plan.data.planId}/lock`, {}, { headers: admin });
  const draft = await axios.post(`${BASE}/api/admin/seating/plans`,
    { exam_id: examId, mode: 'normal' }, { headers: admin });
  draftPlanId = draft.data.planId;

  await axios.post(`${BASE}/api/exams/${examId}/publish-seating`, {}, { headers: admin });
  let handle = openDb(true);
  let snaps = handle.prepare('SELECT payload FROM exam_snapshots WHERE exam_id = ?').all(examId);
  handle.close();
  assert.strictEqual(snaps.length, 1, 'publish-seating snapshots');
  assert.strictEqual(JSON.parse(snaps[0].payload).questions[0].correct_option, 'A');

  const back = await axios.post(`${BASE}/api/exams/${examId}/unpublish-seating`, {}, { headers: admin });
  assert.strictEqual(back.data.flow_state, 'draft');
  handle = openDb(true);
  snaps = handle.prepare('SELECT payload FROM exam_snapshots WHERE exam_id = ?').all(examId);
  handle.close();
  assert.strictEqual(snaps.length, 0, 'unbound snapshot invalidated on back-to-Draft');

  // Teacher fixes the answer key in Draft, then re-publishes.
  await axios.put(`${BASE}/api/questions/${questionId}`, {
    subject_id: subjectId, question_text: 'Audit Q (fixed)', option_a: 'A', option_b: 'B',
    option_c: 'C', option_d: 'D', correct_option: 'B',
  }, { headers: admin });
  await axios.post(`${BASE}/api/exams/${examId}/publish-seating`, {}, { headers: admin });
  handle = openDb(true);
  snaps = handle.prepare('SELECT payload FROM exam_snapshots WHERE exam_id = ?').all(examId);
  handle.close();
  assert.strictEqual(snaps.length, 1);
  assert.strictEqual(JSON.parse(snaps[0].payload).questions[0].correct_option, 'B',
    're-publish snapshots edited key, not the stale one');
});

test('seating blocked in lobby; CHECK_UPDATE does not shadow Start on heartbeat', async () => {
  await axios.post(`${BASE}/api/exams/${examId}/start-kiosk`, {}, { headers: admin });

  for (const [method, url, body] of [
    ['post', '/api/admin/seating/plans', { exam_id: examId, mode: 'normal' }],
    ['post', `/api/admin/seating/plans/${draftPlanId}/regenerate`, {}],
    ['post', `/api/admin/seating/plans/${draftPlanId}/lock`, {}],
    ['delete', `/api/admin/seating/plans/${draftPlanId}`, undefined],
  ]) {
    const r = await req(method, url, body);
    assert.strictEqual(r.status, 409, `${method} ${url} blocked in lobby: ${JSON.stringify(r.data)}`);
    assert.strictEqual(r.data.flow_state, 'kiosk_lobby');
  }

  // Queue CHECK_UPDATE after the START_KIOSK: heartbeat must still
  // deliver Start first, then the update check on the next heartbeat.
  await axios.post(`${BASE}/api/admin/releases/student-update`,
    { device_id: 'audit-pc-1' }, { headers: admin });
  const hb1 = await heartbeat(1);
  assert.ok(hb1.command, 'command delivered');
  assert.strictEqual(hb1.command.type, 'start', 'CHECK_UPDATE does not shadow Start');
  await axios.post(`${BASE}/api/kiosk/command-ack`,
    { commandId: hb1.command.commandId, status: 'started' }, { headers: dev(1) });
  const hb2 = await heartbeat(1);
  assert.ok(hb2.command, 'update check delivered next');
  assert.strictEqual(hb2.command.type, 'check_update');
  await axios.post(`${BASE}/api/kiosk/command-ack`,
    { commandId: hb2.command.commandId, status: 'update-check-started' }, { headers: dev(1) });
  assert.strictEqual((await heartbeat(1)).command, null, 'nothing left pending');

  const agent = fs.readFileSync(
    path.join(__dirname, '..', '..', 'kiosk-agent', 'agent.js'), 'utf8');
  assert.match(agent, /check_update/, 'agent handles heartbeat check_update');
});

test('seating blocked live; Stop from Live == End with certificates', async () => {
  await axios.post(`${BASE}/api/exams/${examId}/start-exam`, { confirmOverride: true }, { headers: admin });
  const create = await req('post', '/api/admin/seating/plans', { exam_id: examId, mode: 'toast' });
  assert.strictEqual(create.status, 409, 'seating create blocked while Live');
  assert.strictEqual(create.data.flow_state, 'live');

  // Student 1 answers the fixed key B and is still writing; student 2
  // submits a wrong answer. Stop must finalize + certificate like End.
  const writing = await studentSession(examId, 1, 'B', false);
  const submitted = await studentSession(examId, 2, 'A', true);

  // PR #97 client contract: heartbeat carries attemptStatus/examEnded
  // so a missed socket event still ends the writing screen.
  let hb = await attemptHeartbeat(writing);
  assert.strictEqual(hb.attemptStatus, 'in_progress');
  assert.strictEqual(hb.examEnded, false);
  assert.strictEqual(hb.flowState, 'live');
  hb = await attemptHeartbeat(submitted);
  assert.strictEqual(hb.attemptStatus, 'submitted',
    'finished attempt reported while exam still live');
  assert.strictEqual(hb.examEnded, false);

  const pubResults = await req('post', `/api/exams/${examId}/publish-results`, {});
  assert.strictEqual(pubResults.status, 409, 'no publish-results before End');

  const stop = await axios.post(`${BASE}/api/exams/${examId}/stop-kiosk`, {}, { headers: admin });
  assert.strictEqual(stop.data.flow_state, 'ended');
  assert.strictEqual(stop.data.finalizedCount, 1, 'writing attempt finalized by Stop');
  assert.deepStrictEqual(stop.data.finalizeFailures, []);
  assert.strictEqual(stop.data.certificates.generated, 1,
    'Stop from Live generates certificates like End Exam');
  const certs = (await axios.get(`${BASE}/api/certificates`,
    { headers: admin, params: { examId } })).data.certificates;
  assert.strictEqual(certs.length, 1);
  assert.strictEqual(certs[0].admission_number, 'AUD001');

  // End stopped the device sessions (binding gone): heartbeat and the
  // client's follow-up idempotent submit must still succeed for the
  // student's own finished attempt, or the writing screen never exits.
  hb = await attemptHeartbeat(writing);
  assert.strictEqual(hb.attemptStatus, 'submitted',
    'Stop/End finalized the writing attempt');
  assert.strictEqual(hb.examEnded, true, 'heartbeat reports the ended exam');
  assert.strictEqual(hb.flowState, 'ended');
  const resubmit = await axios.post(
    `${BASE}/api/exam-session/attempt/${writing.attemptId}/submit`,
    { auto: true }, { headers: writing.headers });
  assert.strictEqual(resubmit.data.submitted, true,
    'idempotent submit after End reaches the submitted screen');
});

test('publish-results blocked while an attempt is in_progress', async () => {
  const handle = openDb();
  const stu3 = handle.prepare(
    "SELECT id FROM students WHERE admission_number = 'AUD003'").get();
  const info = handle.prepare(`INSERT INTO exam_attempts
    (exam_id, student_id, question_order, expires_at, status)
    VALUES (?, ?, '[]', datetime('now', '+30 minutes'), 'in_progress')`)
    .run(examId, stu3.id);
  handle.close();

  const blocked = await req('post', `/api/exams/${examId}/publish-results`, {});
  assert.strictEqual(blocked.status, 409);
  assert.strictEqual(blocked.data.inProgressAttempts, 1);

  const handle2 = openDb();
  handle2.prepare('DELETE FROM exam_attempts WHERE id = ?').run(info.lastInsertRowid);
  handle2.close();
  const ok = await req('post', `/api/exams/${examId}/publish-results`, {});
  assert.strictEqual(ok.status, 200, `publish after resolving: ${JSON.stringify(ok.data)}`);
});

test('finalize failures are returned and block publish-results', async () => {
  for (const n of [1, 2, 3]) await heartbeat(n);
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'Audit Finalize Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '10:00', duration_minutes: 30,
    num_questions: 1, question_ids: [questionId],
  }, { headers: admin });
  const exam2 = exam.data.id;
  await axios.post(`${BASE}/api/exams/${exam2}/start-kiosk`, {}, { headers: admin });
  await axios.post(`${BASE}/api/exams/${exam2}/start-exam`, { confirmOverride: true }, { headers: admin });
  const attemptId = await studentAttempt(exam2, 1, 'B', false);

  // Corrupt the bound snapshot so finalization throws.
  let handle = openDb();
  const snap = handle.prepare(
    'SELECT id, payload FROM exam_snapshots WHERE exam_id = ?').get(exam2);
  handle.prepare('UPDATE exam_snapshots SET payload = ? WHERE id = ?')
    .run('not-json', snap.id);
  handle.close();

  const end = await axios.post(`${BASE}/api/exams/${exam2}/end-exam`, {}, { headers: admin });
  assert.strictEqual(end.data.finalizedCount, 0, 'failed finalize not counted');
  assert.strictEqual(end.data.finalizeFailures.length, 1, 'failure returned, not swallowed');
  assert.strictEqual(end.data.finalizeFailures[0].attemptId, attemptId);
  assert.ok(end.data.finalizeFailures[0].error, 'failure carries a reason');
  assert.match(end.data.message, /could not be finalized/);

  const blocked = await req('post', `/api/exams/${exam2}/publish-results`, {});
  assert.strictEqual(blocked.status, 409, 'in_progress attempt blocks publish-results');
  assert.strictEqual(blocked.data.inProgressAttempts, 1);

  // Repair and End again: finalizes cleanly now.
  handle = openDb();
  handle.prepare('UPDATE exam_snapshots SET payload = ? WHERE id = ?')
    .run(snap.payload, snap.id);
  handle.close();
  const end2 = await axios.post(`${BASE}/api/exams/${exam2}/end-exam`, {}, { headers: admin });
  assert.strictEqual(end2.data.finalizedCount, 1);
  assert.deepStrictEqual(end2.data.finalizeFailures, []);
});

test('admin seeded when admin table is empty on an existing DB', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-audit-seed-'));
  const port = 3146;
  const base = `http://127.0.0.1:${port}`;
  const spawnServer = (env) => spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: dir, PORT: String(port),
      CBT_DISCOVERY: '0', ...env },
    stdio: 'ignore',
  });
  let proc = spawnServer({ CBT_ADMIN_USERNAME: 'admin', CBT_ADMIN_PASSWORD: 'first-pass-1' });
  try {
    await waitHealth(base);
    proc.kill();
    await new Promise((r) => setTimeout(r, 1000));

    // Existing DB file, admin table emptied (crashed first run /
    // restore): next start must seed from env instead of locking out.
    const Database = require('better-sqlite3');
    const handle = new Database(path.join(dir, 'cbt.db'));
    handle.prepare('DELETE FROM admin').run();
    handle.prepare('DELETE FROM classes').run();
    handle.prepare('DELETE FROM subjects').run();
    handle.close();

    proc = spawnServer({ CBT_ADMIN_USERNAME: 'reseeded', CBT_ADMIN_PASSWORD: 'second-pass-1' });
    await waitHealth(base);
    const login = await axios.post(`${base}/api/auth/admin/login`,
      { username: 'reseeded', password: 'second-pass-1' });
    assert.ok(login.data.token, 'reseeded admin can log in');
    const headers = { Authorization: `Bearer ${login.data.token}` };
    const classes = (await axios.get(`${base}/api/meta/classes`, { headers })).data.classes;
    assert.strictEqual(classes.length, 0,
      'admin reseed on existing DB injects no dummy starter classes');
    proc.kill();
    await new Promise((r) => setTimeout(r, 1000));

    // Existing admin is never reset by a changed env password.
    proc = spawnServer({ CBT_ADMIN_USERNAME: 'reseeded', CBT_ADMIN_PASSWORD: 'third-pass-1' });
    await waitHealth(base);
    const still = await axios.post(`${base}/api/auth/admin/login`,
      { username: 'reseeded', password: 'second-pass-1' });
    assert.ok(still.data.token, 'existing admin password unchanged');
    await assert.rejects(
      axios.post(`${base}/api/auth/admin/login`,
        { username: 'reseeded', password: 'third-pass-1' }),
      'env password does not reset an existing admin');
  } finally {
    try { proc.kill(); } catch (e) {}
    await new Promise((r) => setTimeout(r, 500));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
