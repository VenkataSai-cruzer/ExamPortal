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
