const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Start Kiosk at lab scale: 30 PCs, one click.
// Proves (simulation layer): batched dispatch (5 per batch, heartbeat
// cannot deliver queued commands early), per-PC ack states
// sent/received/window_open/loading/lobby_ready/failed, honest lobby
// count (loading PC is NOT in lobby), Start Exam gate detail, and
// counts reconciling to seated. Electron window + real switch timing
// remain real-lab proof, not claimed here.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-launch-30pc-test-' + Date.now());
const PORT = 3117;
const BASE = `http://127.0.0.1:${PORT}`;
const N = 30;
let serverProc; let admin; let examId;
const pcs = []; // { deviceId, token }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hb = async (pc) => (await axios.post(`${BASE}/api/kiosk/heartbeat`,
  { agent: true, app_version: '2.0.0-beta.6', protocol_version: 1 },
  { headers: { Authorization: `Bearer ${pc.token}` } })).data;
const ack = async (pc, commandId, status) => axios.post(`${BASE}/api/kiosk/command-ack`,
  { commandId, status }, { headers: { Authorization: `Bearer ${pc.token}` } });
const launchStatus = async () =>
  (await axios.get(`${BASE}/api/exams/${examId}/launch-status`, { headers: admin })).data;

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123', CBT_KIOSK_BATCH_SIZE: '5', CBT_KIOSK_BATCH_MS: '400' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await sleep(500); }
  }
  const login = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  admin = { Authorization: `Bearer ${login.data.token}` };
  const classId = (await axios.post(`${BASE}/api/meta/classes`, { name: 'III CSE-A (30PC)' }, { headers: admin })).data.id;
  const subjectId = (await axios.post(`${BASE}/api/meta/subjects`, { name: 'OS (30PC)' }, { headers: admin })).data.id;
  for (let i = 1; i <= N; i++) {
    await axios.post(`${BASE}/api/students`, {
      admission_number: `30PC${String(i).padStart(3, '0')}`, surname: 'Sim', first_name: `S${i}`, class_id: classId,
    }, { headers: admin });
  }
  const q = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Q', option_a: 'A', option_b: 'B',
    option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: admin });
  examId = (await axios.post(`${BASE}/api/exams`, {
    title: '30PC Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 1, question_ids: [q.data.id],
  }, { headers: admin })).data.id;
  for (let i = 1; i <= N; i++) {
    const reg = await axios.post(`${BASE}/api/kiosk/register`, {
      device_id: `sim-pc-${i}`, hostname: `SIM-PC-${i}`, app_version: '2.0.0-beta.6', protocol_version: 1,
    });
    pcs.push({ deviceId: `sim-pc-${i}`, token: reg.data.device_token });
  }
  const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
  for (let i = 0; i < N; i++) {
    const dev = devices.find((d) => d.device_id === pcs[i].deviceId);
    await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`,
      { approved: true, is_active: true, system_number: `PC-${String(i + 1).padStart(3, '0')}`,
        lab_row: Math.ceil((i + 1) / 6), lab_seat: (i % 6) + 1 }, { headers: admin });
    await hb(pcs[i]);
  }
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await sleep(1000);
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('30 PCs: batched start, ack states, honest lobby count, gate', { timeout: 120000 }, async () => {
  const t0 = Date.now();
  const res = await axios.post(`${BASE}/api/exams/${examId}/start-kiosk`, {}, { headers: admin });
  assert.strictEqual(res.data.kioskLaunch.launched, N, 'all 30 sent/queued');
  const states0 = res.data.kioskLaunch.results.map((r) => r.launchState);
  assert.strictEqual(states0.filter((s) => s === 'sent').length, 5, 'first batch of 5 sent immediately');
  assert.strictEqual(states0.filter((s) => s === 'queued').length, 25, 'rest queued in batches');

  // Heartbeat must not deliver a queued (later-batch) command early.
  const early = await hb(pcs[N - 1]);
  assert.strictEqual(early.command, null, 'queued PC not delivered before its batch');

  // Wait for all batches to dispatch (6 batches x 400ms), then every
  // PC pulls its command, acks received + started (window_open).
  await sleep(2600);
  const cmds = [];
  for (const pc of pcs) {
    const h = await hb(pc);
    assert.ok(h.command && h.command.type === 'start', `${pc.deviceId} got start after batch`);
    cmds.push(h.command);
    await ack(pc, h.command.commandId, 'received');
    await ack(pc, h.command.commandId, 'started');
  }
  let st = await launchStatus();
  assert.strictEqual(st.counts.seated, N);
  assert.strictEqual(st.counts.lobbyReady, 0, 'honest: window open/loading is NOT lobby');
  assert.strictEqual(st.counts.loading, N, 'all 30 loading');
  assert.ok(st.pcs.every((p) => p.state === 'loading'));

  // Start Exam gate: blocked with loading detail, not a vague count.
  const gate = await axios.post(`${BASE}/api/exams/${examId}/start-exam`, {}, { headers: admin })
    .then(() => null).catch((e) => e.response);
  assert.strictEqual(gate.status, 409);
  assert.strictEqual(gate.data.code, 'LOBBY_NOT_READY');
  assert.strictEqual(gate.data.launchCounts.loading, N);

  // 29 students reach lobby (login + available confirms presence);
  // 1 PC fails. Lobby count must be exactly 29, failed exactly 1.
  for (let i = 0; i < N - 1; i++) {
    const login = await axios.post(`${BASE}/api/auth/student/login`,
      { assignmentToken: cmds[i].assignmentToken });
    const avail = await axios.get(`${BASE}/api/exam-session/available`,
      { headers: { Authorization: `Bearer ${login.data.token}` } });
    assert.strictEqual(avail.data.exams[0].identity_status, 'confirmed');
  }
  await ack(pcs[N - 1], cmds[N - 1].commandId, 'failed');
  st = await launchStatus();
  assert.strictEqual(st.counts.lobbyReady, N - 1, 'lobby = ready only');
  assert.strictEqual(st.counts.failed, 1);
  assert.strictEqual(st.counts.loading, 0);
  const c = st.counts;
  assert.strictEqual(c.lobbyReady + c.loading + c.queued + c.failed + c.absent + c.waiting, c.seated,
    'counts reconcile to seated');
  assert.ok(st.pcs.every((p) => p.systemNumber && p.secondsInState != null),
    'per-PC timeline present');
  console.log(`  30PC ✓ batched dispatch + states + honest counts in ${Date.now() - t0}ms (simulation)`);
});
