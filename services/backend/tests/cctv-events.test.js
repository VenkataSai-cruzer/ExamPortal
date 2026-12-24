const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join(os.tmpdir(), 'cbt-cctv-test-' + Date.now());
const PORT = 3107;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let adminHeaders;

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123', CBT_DISCOVERY: '0',
      CBT_CCTV_WEBHOOK_SECRET: 'test-secret',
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

test('webhook rejects wrong secret', async () => {
  await assert.rejects(
    axios.post(`${BASE}/api/cctv/events/webhook`, { camera: 'lab_cam_1', label: 'cell phone' },
      { headers: { 'x-cctv-secret': 'wrong' } }),
    (err) => err.response.status === 403
  );
});

test('webhook ingests Frigate-shaped events and deduplicates', async () => {
  const payload = { after: { id: 'frigate-ev-1', camera: 'lab_cam_1', label: 'cell phone', top_score: 0.87 } };
  const first = await axios.post(`${BASE}/api/cctv/events/webhook`, payload,
    { headers: { 'x-cctv-secret': 'test-secret' } });
  assert.strictEqual(first.data.ok, true);
  assert.strictEqual(first.data.duplicate, false);
  const second = await axios.post(`${BASE}/api/cctv/events/webhook`, payload,
    { headers: { 'x-cctv-secret': 'test-secret' } });
  assert.strictEqual(second.data.duplicate, true);

  const list = await axios.get(`${BASE}/api/cctv/events`, { headers: adminHeaders });
  assert.strictEqual(list.data.events.length, 1);
  assert.strictEqual(list.data.events[0].label, 'cell phone');
  assert.strictEqual(list.data.events[0].camera, 'lab_cam_1');
});

test('setup wizard: save Camera 1 from stream URL, password never returned', async () => {
  const saved = await axios.put(`${BASE}/api/cctv/setup/1`, {
    name: 'Camera 1',
    stream_url: 'rtsp://admin:secretpw@192.168.1.64:554/Streaming/Channels/102',
    zone_preset: 'rows',
  }, { headers: adminHeaders });
  assert.strictEqual(saved.data.camera.slot, 1);
  assert.strictEqual(saved.data.camera.zone_preset, 'rows');
  assert.ok(!JSON.stringify(saved.data).includes('secretpw'));

  const setup = await axios.get(`${BASE}/api/cctv/setup`, { headers: adminHeaders });
  assert.strictEqual(setup.data.cameras[1].name, 'Camera 1');
  assert.strictEqual(setup.data.cameras[2], null);
  assert.strictEqual(setup.data.teacherReviewOnly, true);
  assert.ok(setup.data.checklist.some((c) => c.key === 'camera1' && c.done));
});

test('setup rejects public-internet camera URLs', async () => {
  await assert.rejects(
    axios.put(`${BASE}/api/cctv/setup/2`, {
      name: 'Camera 2', stream_url: 'rtsp://8.8.8.8:554/live', zone_preset: 'door',
    }, { headers: adminHeaders }),
    (err) => err.response.status === 400
  );
});

test('mock alerts prove pipeline: phone, leaving, wandering, count mismatch', async () => {
  for (const type of ['phone', 'standing_leaving', 'wandering', 'person_count_mismatch']) {
    const res = await axios.post(`${BASE}/api/cctv/mock-event`, { type }, { headers: adminHeaders });
    assert.strictEqual(res.status, 201);
    assert.strictEqual(res.data.event.alert_type, type);
    assert.strictEqual(res.data.event.source, 'mock');
  }
  const list = await axios.get(`${BASE}/api/cctv/events?limit=20`, { headers: adminHeaders });
  const types = list.data.events.map((e) => e.alert_type);
  for (const type of ['phone', 'standing_leaving', 'wandering', 'person_count_mismatch']) {
    assert.ok(types.includes(type), `missing ${type}`);
  }
  const mismatch = list.data.events.find((e) => e.alert_type === 'person_count_mismatch');
  assert.ok(mismatch.person_count > mismatch.expected_people);

  // Snapshot placeholder + acknowledge flow
  const snap = await axios.get(`${BASE}/api/cctv/events/${mismatch.id}/snapshot`,
    { headers: adminHeaders, responseType: 'text' });
  assert.ok(String(snap.data).includes('Snapshot unavailable'));
  const ack = await axios.post(`${BASE}/api/cctv/events/${mismatch.id}/acknowledge`, {},
    { headers: adminHeaders });
  assert.strictEqual(ack.status, 200);
});

test('alert settings: sound/popup toggles and expected-people override', async () => {
  const res = await axios.put(`${BASE}/api/cctv/settings`, {
    sound_enabled: false, popup_enabled: true, expected_people_override: 31,
  }, { headers: adminHeaders });
  assert.strictEqual(res.data.settings.sound_enabled, false);
  assert.strictEqual(res.data.settings.popup_enabled, true);
  assert.strictEqual(res.data.expectedPeople, 31);
});

test('webhook door-zone person becomes standing/leaving alert', async () => {
  const res = await axios.post(`${BASE}/api/cctv/events/webhook`,
    { after: { id: 'frigate-door-1', camera: 'lab_cam_2', label: 'person', current_zones: ['door'] } },
    { headers: { 'x-cctv-secret': 'test-secret' } });
  assert.strictEqual(res.data.ok, true);
  const list = await axios.get(`${BASE}/api/cctv/events?limit=5`, { headers: adminHeaders });
  assert.strictEqual(list.data.events[0].alert_type, 'standing_leaving');
});
