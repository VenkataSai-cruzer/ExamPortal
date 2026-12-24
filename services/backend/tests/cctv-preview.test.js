const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs'); const path = require('path'); const os = require('os');
const DATA_DIR = path.join(os.tmpdir(), 'cbt-cctv-preview-' + Date.now());
const PORT = 3111; const CAM_PORT = 18081;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let camServer; let adminHeaders;
const JPEG = Buffer.from([0xff,0xd8,0xff,0xd9]);
before(async () => {
  camServer = http.createServer((req, res) => {
    if (req.url === '/') { res.setHeader('Content-Type','text/html'); return res.end('<html>IP Webcam</html>'); }
    if (req.url === '/video') { res.setHeader('Content-Type','multipart/x-mixed-replace; boundary=frame'); return res.end('--frame\r\nContent-Type: image/jpeg\r\n\r\n' + JPEG.toString('binary')); }
    if (req.url === '/shot.jpg') { res.setHeader('Content-Type','image/jpeg'); return res.end(JPEG); }
    res.statusCode = 404; res.end();
  });
  await new Promise((r) => camServer.listen(CAM_PORT, '127.0.0.1', r));
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT), CBT_ADMIN_PASSWORD: 'admin123' },
    stdio: 'ignore' });
  for (let i=0;i<40;i++){ try{ await axios.get(`${BASE}/api/health`); break;}catch{ await new Promise(r=>setTimeout(r,500)); } }
  const al = await axios.post(`${BASE}/api/auth/admin/login`, { username:'admin', password:'admin123' });
  adminHeaders = { Authorization: `Bearer ${al.data.token}` };
});
after(async () => {
  try{serverProc.kill();}catch(e){}
  try{camServer.close();}catch(e){}
  await new Promise(r=>setTimeout(r,500));
  try{fs.rmSync(DATA_DIR,{recursive:true,force:true});}catch(e){}
});
test('root IP-webcam URL: test derives /video preview, detection explicitly OFF', async () => {
  const t = await axios.post(`${BASE}/api/cctv/test-url`, { stream_url: `http://127.0.0.1:${CAM_PORT}/` }, { headers: adminHeaders });
  assert.strictEqual(t.data.ok, true);
  assert.strictEqual(t.data.previewable, true);
  assert.strictEqual(t.data.preview_path, '/video');
  assert.strictEqual(t.data.snapshot_path, '/shot.jpg');
  const setup = await axios.get(`${BASE}/api/cctv/setup`, { headers: adminHeaders });
  assert.strictEqual(setup.data.detection.status, 'not_configured');
  assert.strictEqual(setup.data.detection.reachable, false);
  assert.match(setup.data.detection.message, /Detection is OFF/);
  assert.match(setup.data.detection.startCommand, /start-cctv-detection/);
});
test('saved phone camera previews MJPEG + snapshot via signed token only', async () => {
  const saved = await axios.put(`${BASE}/api/cctv/setup/1`,
    { name:'Android Test', stream_url:`http://127.0.0.1:${CAM_PORT}/`, zone_preset:'rows' },
    { headers: adminHeaders });
  assert.strictEqual(saved.data.camera.preview.kind, 'mjpeg');
  const stream = await axios.get(`${BASE}${saved.data.camera.preview.stream_url}`, { responseType:'text' });
  assert.match(String(stream.headers['content-type']), /multipart/);
  const snap = await axios.get(`${BASE}${saved.data.camera.preview.snapshot_url}`, { responseType:'arraybuffer' });
  assert.match(String(snap.headers['content-type']), /image\/jpeg/);
  await assert.rejects(axios.get(`${BASE}/api/cctv/preview/1?token=bad`),
    (err) => err.response.status === 403);
});
test('RTSP without Frigate: explicit no-preview placeholder, not fake video', async () => {
  const saved = await axios.put(`${BASE}/api/cctv/setup/2`,
    { name:'Lab Cam', stream_url:'rtsp://admin:pw@192.168.1.64:554/Streaming/Channels/102', zone_preset:'door' },
    { headers: adminHeaders });
  assert.strictEqual(saved.data.camera.preview.available, false);
  assert.match(saved.data.camera.preview.note, /Frigate/);
  const img = await axios.get(`${BASE}${saved.data.camera.preview.stream_url}`, { responseType:'text' });
  assert.match(String(img.data), /No RTSP preview yet/);
});
