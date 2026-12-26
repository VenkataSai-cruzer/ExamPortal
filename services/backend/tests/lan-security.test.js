// LAN security regression: the Teacher portal stays reachable on the
// lab LAN (teacher-student communication is through LAN), so every
// admin route must reject unauthenticated/student/device callers, an
// unapproved PC must stay unapproved, hostname+IP must not inherit an
// approved PC's identity, and the answer key must not reach a student
// while the exam is still live for others.
const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jwt = require('jsonwebtoken');

const DATA_DIR = path.join(os.tmpdir(), 'cbt-lan-sec-test-' + Date.now());
const PORT = 3219;
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = 'lan-security-test-secret-at-least-32-chars';
let serverProc, admin, classId, subjectId, examId, studentA, studentB;

async function req(method, p, { token, body } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j, t, headers: r.headers };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT), JWT_SECRET: SECRET, CBT_ADMIN_PASSWORD: 'AdminPass!2026', CBT_DISCOVERY: '0' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) break; } catch {}
    await sleep(400);
  }
  admin = (await req('POST', '/api/auth/admin/login', { body: { username: 'admin', password: 'AdminPass!2026' } })).j.token;
  classId = (await req('GET', '/api/meta/classes', { token: admin })).j.classes[0].id;
  subjectId = (await req('GET', '/api/meta/subjects', { token: admin })).j.subjects[0].id;
  for (let i = 0; i < 2; i++) {
    await req('POST', '/api/questions', { token: admin, body: { subject_id: subjectId, class_id: classId, question_text: `Q${i}`, option_a: 'a', option_b: 'b', option_c: 'c', option_d: 'd', correct_option: 'C' } });
  }
  const mkStudent = async (adm) => {
    await req('POST', '/api/students', { token: admin, body: { admission_number: adm, surname: 'S' + adm, first_name: 'F', class_id: classId } });
    const st = (await req('GET', '/api/students', { token: admin })).j.students.find((s) => s.admission_number === adm);
    const temp = (await req('POST', `/api/students/${st.id}/reset-password`, { token: admin, body: {} })).j.temporaryPassword;
    const l = await req('POST', '/api/auth/student/login', { body: { admissionNumber: adm, password: temp } });
    await req('POST', '/api/auth/student/change-password', { token: l.j.token, body: { currentPassword: temp, newPassword: 'StudentPass!1' } });
    return st;
  };
  studentA = await mkStudent('A001');
  studentB = await mkStudent('B002');
  examId = (await req('POST', '/api/exams', { token: admin, body: { title: 'LAN Exam', subject_id: subjectId, class_id: classId, scheduled_date: '2026-12-26', scheduled_time: '09:00', duration_minutes: 30, num_questions: 2, results_visibility: 'immediate' } })).j.id;
  const mkPc = async (id, host, sys, seat) => {
    const reg = await req('POST', '/api/kiosk/register', { body: { device_id: id, hostname: host } });
    const devs = (await req('GET', '/api/admin/kiosks/devices', { token: admin })).j.devices;
    await req('PATCH', `/api/admin/kiosks/devices/${devs.find((d) => d.device_id === id).id}`,
      { token: admin, body: { approved: true, system_number: sys, lab_row: 1, lab_seat: seat } });
    await req('POST', '/api/kiosk/heartbeat', { token: reg.j.device_token, body: {} });
    return reg.j.device_token;
  };
  await mkPc('approved-pc-0001', 'LAB-PC-01', 'PC-001', 1);
  await mkPc('approved-pc-0002', 'LAB-PC-02', 'PC-002', 2);
});
after(async () => {
  try { serverProc.kill(); } catch {}
  await sleep(600);
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test('unauthenticated LAN client gets 401 on every admin/results/key surface', async () => {
  const routes = [
    ['GET', '/api/reports/dashboard'], ['GET', '/api/students'], ['GET', '/api/questions'],
    ['GET', '/api/exams'], ['GET', `/api/results/exam/${examId}`], ['GET', '/api/certificates'],
    ['GET', '/api/admin/backups'], ['POST', '/api/admin/backup'], ['GET', '/api/cctv/events'],
    ['GET', '/api/cctv/setup'], ['GET', '/api/admin/kiosks/devices'], ['GET', '/api/admin/seating/plans'],
    ['GET', '/api/admin/live/exams'], ['GET', `/api/sync/exam/${examId}/package`],
    ['GET', '/api/sync/supabase/status'], ['GET', '/api/staff'], ['GET', '/api/auth/admin/me'],
    ['POST', `/api/exams/${examId}/start-exam`], ['POST', `/api/exams/${examId}/end-exam`],
    ['GET', '/api/exam-session/available'],
  ];
  for (const [m, p] of routes) {
    const r = await req(m, p, { body: m === 'POST' ? {} : undefined });
    assert.strictEqual(r.s, 401, `${m} ${p} -> ${r.s}`);
    assert.ok(!/correct_option/.test(r.t), `${m} ${p} leaked answer key`);
  }
  const root = await req('GET', '/api/health');
  assert.strictEqual(root.headers.get('x-frame-options'), 'DENY');
  assert.strictEqual(root.headers.get('cache-control'), 'no-store');
});

test('student password login from any LAN PC cannot reach admin or start without device binding', async () => {
  const login = await req('POST', '/api/auth/student/login', { body: { admissionNumber: 'B002', password: 'StudentPass!1' } });
  assert.strictEqual(login.s, 200);
  for (const p of ['/api/questions', '/api/results', '/api/students', '/api/cctv/events']) {
    assert.strictEqual((await req('GET', p, { token: login.j.token })).s, 403, p);
  }
  assert.strictEqual((await req('POST', `/api/exam-session/${examId}/start`, { token: login.j.token, body: {} })).s, 403);
});

test('unapproved PC registers pending and cannot act as student/admin', async () => {
  const reg = await req('POST', '/api/kiosk/register', { body: { device_id: 'rogue-pc-000001', hostname: 'ROGUE' } });
  assert.strictEqual(reg.j.approved, false);
  const hb = await req('POST', '/api/kiosk/heartbeat', { token: reg.j.device_token, body: {} });
  assert.strictEqual(hb.j.approved, false);
  assert.strictEqual((await req('GET', '/api/students', { token: reg.j.device_token })).s, 401);
  assert.strictEqual((await req('GET', '/api/exam-session/available', { token: reg.j.device_token })).s, 401);
});

test('hostname+IP alone does not inherit an approved PC; faculty approval merges the duplicate', async () => {
  // Attacker at LAB-PC-02 before kiosk (or taking its IP): new device
  // id, approved PC's hostname, no token.
  const reuse = await req('POST', '/api/kiosk/register', { body: { device_id: 'attacker-new-999', hostname: 'LAB-PC-02' } });
  assert.strictEqual(reuse.j.approved, false, 'must not inherit approval');
  assert.notStrictEqual(reuse.j.device_id, 'approved-pc-0002');
  assert.strictEqual(reuse.j.system_number, null);
  const hb = await req('POST', '/api/kiosk/heartbeat', { token: reuse.j.device_token, body: {} });
  assert.strictEqual(hb.j.approved, false, 'heartbeat merge must not upgrade a pending duplicate');
  // Faculty approve the duplicate in Laboratory -> merges into PC-002.
  const devs = (await req('GET', '/api/admin/kiosks/devices', { token: admin })).j.devices;
  const dup = devs.find((d) => d.device_id === 'attacker-new-999');
  const patched = await req('PATCH', `/api/admin/kiosks/devices/${dup.id}`, { token: admin, body: { approved: true } });
  assert.strictEqual(patched.j.merged, true);
  assert.strictEqual(patched.j.device.system_number, 'PC-002');
  const hb2 = await req('POST', '/api/kiosk/heartbeat', { token: reuse.j.device_token, body: {} });
  assert.strictEqual(hb2.j.approved, true);
  assert.strictEqual(hb2.j.device_id, 'approved-pc-0002');
});

test('questions only to assigned student after Start Exam; no answer key while exam is live', async () => {
  // Refresh heartbeats so both PCs are online for seating.
  const Database = require('better-sqlite3');
  assert.strictEqual((await req('POST', `/api/exams/${examId}/start-kiosk`, { token: admin, body: {} })).s, 200);
  // Mint assignment tokens the way kioskLaunch does (socket delivery
  // itself is covered by agent-launch tests).
  const mint = (deviceId, studentId) => {
    const token = jwt.sign({ deviceId, studentId, examId, nonce: crypto.randomBytes(8).toString('hex') }, SECRET, { expiresIn: '4h' });
    const db = new Database(path.join(DATA_DIR, 'cbt.db'));
    db.prepare('UPDATE device_sessions SET assignment_token = ? WHERE device_id = ? AND exam_id = ?')
      .run(crypto.createHash('sha256').update(token).digest('hex'), deviceId, examId);
    db.close();
    return token;
  };
  const assignA = mint('approved-pc-0001', studentA.id);
  const loginA = await req('POST', '/api/auth/student/login', { body: { assignmentToken: assignA } });
  assert.strictEqual(loginA.s, 200);
  const early = await req('POST', `/api/exam-session/${examId}/start`, { token: loginA.j.token, body: {} });
  assert.strictEqual(early.s, 403, 'no questions before Start Exam');
  assert.ok(!/SecretQ|correct_option/.test(early.t));

  assert.strictEqual((await req('POST', `/api/exams/${examId}/start-exam`, { token: admin, body: { confirmOverride: true } })).s, 200);
  const startA = await req('POST', `/api/exam-session/${examId}/start`, { token: loginA.j.token, body: {} });
  assert.strictEqual(startA.s, 200);
  assert.strictEqual(startA.j.questions.length, 2);
  assert.ok(!/correct_option|model_answer/.test(startA.t), 'answer key in start payload');

  const loginB = await req('POST', '/api/auth/student/login', { body: { admissionNumber: 'B002', password: 'StudentPass!1' } });
  assert.strictEqual((await req('GET', `/api/exam-session/attempt/${startA.j.attemptId}/review`, { token: loginB.j.token })).s, 404);
  assert.strictEqual((await req('POST', `/api/exam-session/attempt/${startA.j.attemptId}/answer`,
    { token: loginB.j.token, body: { questionId: startA.j.questions[0].id, selectedOption: 'C' } })).s, 404);

  for (const q of startA.j.questions) {
    await req('POST', `/api/exam-session/attempt/${startA.j.attemptId}/answer`, { token: loginA.j.token, body: { questionId: q.id, selectedOption: 'C' } });
  }
  assert.strictEqual((await req('POST', `/api/exam-session/attempt/${startA.j.attemptId}/submit`, { token: loginA.j.token, body: {} })).s, 200);
  const reviewLive = await req('GET', `/api/exam-session/attempt/${startA.j.attemptId}/review`, { token: loginA.j.token });
  assert.strictEqual(reviewLive.s, 200);
  assert.ok(!/correct_option/.test(reviewLive.t), 'answer key leaked while exam live for others');
  assert.ok(reviewLive.j.questions.every((q) => q.status === 'submitted' && q.awarded_marks === null));

  assert.strictEqual((await req('POST', `/api/exams/${examId}/end-exam`, { token: admin, body: {} })).s, 200);
  const reviewEnded = await req('GET', `/api/exam-session/attempt/${startA.j.attemptId}/review`, { token: loginA.j.token });
  assert.ok(/correct_option/.test(reviewEnded.t), 'full review after End Exam (immediate results)');
  assert.strictEqual((await req('GET', `/api/results/exam/${examId}`)).s, 401);
});

test('admin login brute force is rate limited', async () => {
  let last;
  for (let i = 0; i < 12; i++) {
    last = await req('POST', '/api/auth/admin/login', { body: { username: 'admin', password: 'wrong-' + i } });
  }
  assert.strictEqual(last.s, 429);
});
