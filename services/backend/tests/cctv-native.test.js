const testSpawnEnv = require('./helpers/spawnEnv');
const { writeFakePython } = require('./helpers/fakePython');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join(os.tmpdir(), 'cbt-cctv-native-test-' + Date.now());
const PORT = 3113;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let adminHeaders;

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  const fakePython = writeFakePython(DATA_DIR);
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123', CBT_CCTV_WEBHOOK_SECRET: 'native-test-secret',
      CBT_PYTHON: fakePython,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const al = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  adminHeaders = { Authorization: `Bearer ${al.data.token}` };
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('native status reports environment without Docker', async () => {
  const res = await axios.get(`${BASE}/api/cctv/native/status`, { headers: adminHeaders });
  assert.strictEqual(res.data.native.running, false);
  assert.ok('modelExists' in res.data.native);
  assert.ok(res.data.native.environment);
});

test('native start without saved camera gives clear error', async () => {
  await assert.rejects(
    axios.post(`${BASE}/api/cctv/native/start`, {}, { headers: adminHeaders }),
    (err) => err.response.status === 400 && /Save Camera/.test(err.response.data.error)
  );
});

test('native start with saved phone root URL: /video, heartbeat health, stop', async () => {
  // Teacher pastes the IP Webcam root URL (with a password): the
  // detector must receive the /video MJPEG path, and the password must
  // never come back in status/logs.
  await axios.put(`${BASE}/api/cctv/setup/1`, {
    name: 'Camera 1', zone_preset: 'rows',
    stream_url: 'http://user:secretpw@192.168.1.50:8080',
  }, { headers: adminHeaders });

  const started = await axios.post(`${BASE}/api/cctv/native/start`, {},
    { headers: adminHeaders });
  assert.match(started.data.message, /waiting for first camera frames/);

  let status;
  for (let i = 0; i < 40; i++) {
    const res = await axios.get(`${BASE}/api/cctv/native/status`,
      { headers: adminHeaders });
    status = res.data.native;
    if (status.health && status.health.framesFlowing) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.strictEqual(status.running, true);
  assert.strictEqual(status.health.framesFlowing, true);
  assert.strictEqual(status.health.personCount, 1);
  assert.ok(status.health.cameras[0].fps_actual > 0);
  assert.ok(status.logs.some((l) => l.includes('192.168.1.50:8080/video')),
    `detector should get /video, logs: ${status.logs.join(' | ')}`);
  assert.ok(!JSON.stringify(status).includes('secretpw'));

  const setup = await axios.get(`${BASE}/api/cctv/setup`, { headers: adminHeaders });
  assert.strictEqual(setup.data.detection.status, 'native_running');
  assert.strictEqual(setup.data.detection.reachable, true);
  assert.strictEqual(
    setup.data.checklist.find((c) => c.key === 'detection').done, true);

  await axios.post(`${BASE}/api/cctv/native/stop`, {}, { headers: adminHeaders });
  const stopped = await axios.get(`${BASE}/api/cctv/native/status`,
    { headers: adminHeaders });
  assert.strictEqual(stopped.data.native.running, false);
  assert.strictEqual(stopped.data.native.lastExit.stoppedByTeacher, true);
});

test('camera save/delete restart a running detector; stopped detector stays stopped', async () => {
  // Camera 1 (192.168.1.50) is saved and detection was stopped above.
  // Saving while stopped must NOT start detection (deliberate Stop).
  const savedStopped = await axios.put(`${BASE}/api/cctv/setup/1`, {
    name: 'Camera 1', zone_preset: 'rows',
    stream_url: 'http://user:secretpw@192.168.1.50:8080',
  }, { headers: adminHeaders });
  assert.strictEqual(savedStopped.data.detector.wasRunning, false);
  let status = (await axios.get(`${BASE}/api/cctv/native/status`,
    { headers: adminHeaders })).data.native;
  assert.strictEqual(status.running, false, 'save does not start a stopped detector');

  await axios.post(`${BASE}/api/cctv/native/start`, {}, { headers: adminHeaders });
  status = (await axios.get(`${BASE}/api/cctv/native/status`,
    { headers: adminHeaders })).data.native;
  assert.strictEqual(status.running, true);
  const firstPid = status.pid;

  // The hotspot-IP-changed fix: re-save with the new address while
  // running — detector must restart onto the new stream by itself.
  const saved = await axios.put(`${BASE}/api/cctv/setup/1`, {
    name: 'Camera 1', zone_preset: 'rows',
    stream_url: 'http://user:secretpw@192.168.1.99:8080',
  }, { headers: adminHeaders });
  assert.strictEqual(saved.data.detector.restarted, true);
  assert.match(saved.data.message, /Detection restarted/);
  for (let i = 0; i < 40; i++) {
    status = (await axios.get(`${BASE}/api/cctv/native/status`,
      { headers: adminHeaders })).data.native;
    if (status.running && status.logs.some((l) => l.includes('192.168.1.99:8080/video'))) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.strictEqual(status.running, true);
  assert.notStrictEqual(status.pid, firstPid, 'detector process was replaced');
  assert.ok(status.logs.some((l) => l.includes('192.168.1.99:8080/video')),
    `detector should stream the new IP, logs: ${status.logs.join(' | ')}`);
  assert.ok(!JSON.stringify(saved.data).includes('secretpw'), 'password never in save response');

  // Deleting the only camera stops the detector (nothing to watch).
  const setup = await axios.get(`${BASE}/api/cctv/setup`, { headers: adminHeaders });
  const cameraId = setup.data.cameras[1].id;
  const deleted = await axios.delete(`${BASE}/api/cctv/${cameraId}`,
    { headers: adminHeaders });
  assert.strictEqual(deleted.data.detector.wasRunning, true);
  assert.strictEqual(deleted.data.detector.stopped, true);
  assert.match(deleted.data.message, /Detection stopped/);
  status = (await axios.get(`${BASE}/api/cctv/native/status`,
    { headers: adminHeaders })).data.native;
  assert.strictEqual(status.running, false);
  assert.strictEqual(status.nextRestartAt, null, 'no stale crash-restart with deleted camera');
});

test('detector --mock posts real events to the server webhook', async (t) => {
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const detector = path.join(__dirname, '..', '..', 'detector', 'proctify_detector.py');
  const result = await new Promise((resolve) => {
    const proc = spawn(python, [detector, '--mock'], {
      env: {
        ...process.env, PROCTIFY_API: BASE,
        PROCTIFY_CCTV_SECRET: 'native-test-secret',
      },
    });
    let out = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { out += d; });
    proc.on('error', (err) => resolve({ code: null, out: String(err) }));
    proc.on('close', (code) => resolve({ code, out }));
  });
  if (result.code === null) { t.skip('python3 not available'); return; }
  assert.strictEqual(result.code, 0, result.out);
  const list = await axios.get(`${BASE}/api/cctv/events?limit=50`,
    { headers: adminHeaders });
  const mockEvents = list.data.events
    .filter((e) => e.camera === 'Camera 1 (native mock)');
  const types = mockEvents.map((e) => e.alert_type);
  assert.ok(types.includes('phone'), `mock types: ${types.join(',')}`);
  assert.ok(types.includes('standing_leaving'), `mock types: ${types.join(',')}`);
});

test('native webhook alert_type + snapshot stored and served', async () => {
  // Minimal JPEG (SOI + EOI markers are enough for storage/serving path).
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
  const res = await axios.post(`${BASE}/api/cctv/events/webhook`, {
    source: 'native', id: 'native-test-1', camera: 'Camera 1',
    label: 'person', alert_type: 'standing_leaving', score: 0.91,
    zones: ['door'], detail: 'Person #3 entered door/exit zone — please review',
    snapshot_base64: jpeg.toString('base64'),
  }, { headers: { 'x-cctv-secret': 'native-test-secret' } });
  assert.strictEqual(res.data.ok, true);

  const list = await axios.get(`${BASE}/api/cctv/events`, { headers: adminHeaders });
  const ev = list.data.events.find((e) => e.source === 'native');
  assert.ok(ev);
  assert.strictEqual(ev.alert_type, 'standing_leaving');
  assert.ok(ev.snapshot_path && fs.existsSync(ev.snapshot_path));

  const snap = await axios.get(`${BASE}/api/cctv/events/${ev.id}/snapshot`, {
    headers: adminHeaders, responseType: 'arraybuffer',
  });
  assert.strictEqual(snap.headers['content-type'], 'image/jpeg');
  assert.ok(Buffer.from(snap.data).equals(jpeg));
});

test('native config requires secret and returns fps', async () => {
  await assert.rejects(
    axios.get(`${BASE}/api/cctv/native/config`),
    (err) => err.response.status === 403
  );
  const res = await axios.get(`${BASE}/api/cctv/native/config`,
    { headers: { 'x-cctv-secret': 'native-test-secret' } });
  assert.ok([2, 5, 10].includes(res.data.fps));
});

test('settings native_fps persists', async () => {
  const res = await axios.put(`${BASE}/api/cctv/settings`,
    { native_fps: 2 }, { headers: adminHeaders });
  assert.strictEqual(res.data.settings.native_fps, 2);
  const setup = await axios.get(`${BASE}/api/cctv/setup`, { headers: adminHeaders });
  assert.strictEqual(setup.data.settings.native_fps, 2);
  assert.ok(setup.data.native);
  assert.ok(setup.data.checklist.some((c) => c.key === 'detection'));
});
