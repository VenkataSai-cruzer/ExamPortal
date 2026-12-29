const express = require('express');
const http = require('http');
const https = require('https');
const net = require('net');
const crypto = require('crypto');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { encrypt, decrypt } = require('../utils/cctvCrypto');
const { generateFrigateConfig } = require('../utils/frigateConfig');
const nativeDetector = require('../utils/nativeDetector');
const fs = require('fs');

const router = express.Router();
const { ingestCctvEvent, expectedPeopleCount, ALERT_MESSAGES } = require('../utils/cctvEvents');
const { createFailureRateLimiter } = require('../middleware/rateLimit');
// Secret-guarded detector endpoints: valid detector traffic is
// frequent and never counted; only failed-secret attempts burn the
// budget, so secret guessing from the LAN is throttled.
const cctvSecretLimiter = createFailureRateLimiter({
  windowMs: 15 * 60 * 1000, max: 30, keyFn: (req) => `cctv-secret:${req.ip}`,
});

// AI detection webhook: Frigate/MQTT bridges or any detector can POST
// { camera, label, score, id } here. Guarded by a shared secret header;
// disabled unless CBT_CCTV_WEBHOOK_SECRET is set.
router.post('/events/webhook', cctvSecretLimiter, (req, res) => {
  const provided = req.get('x-cctv-secret');
  const valid = provided && (provided === nativeDetector.secret()
    || (process.env.CBT_CCTV_WEBHOOK_SECRET
      && provided === process.env.CBT_CCTV_WEBHOOK_SECRET));
  if (!valid) return res.status(403).json({ error: 'Invalid secret.' });
  const body = req.body || {};
  // Accept both our shape and Frigate MQTT event shape ({ after: {...} }).
  const ev = body.after || body;
  const result = ingestCctvEvent({
    source: body.source || 'webhook',
    externalId: ev.id || null,
    camera: ev.camera,
    label: ev.label,
    score: ev.top_score ?? ev.score ?? null,
    zones: ev.current_zones || ev.zones || [],
    enteredZones: ev.entered_zones || [],
    personCount: ev.person_count ?? body.person_count ?? null,
    movement: ev.movement ?? null,
    alertType: ev.alert_type || body.alert_type || null,
    detail: ev.detail || body.detail || null,
    snapshotBase64: ev.snapshot_base64 || body.snapshot_base64 || null,
    io: req.app.get('io'),
  });
  if (!result.ok) return res.status(400).json({ error: result.reason });
  res.json({ ok: true, duplicate: !!result.duplicate, id: result.id });
});


// Native detector polls expected-people / fps with its shared secret.
router.get('/native/config', cctvSecretLimiter, (req, res) => {
  if (req.get('x-cctv-secret') !== nativeDetector.secret()) {
    return res.status(403).json({ error: 'Invalid secret.' });
  }
  res.json({ expected_people: expectedPeopleCount(), fps: getSettings().native_fps });
});

// ---- Live preview (MJPEG/snapshot) ----
// Saved HTTP cameras (Android IP Webcam etc.) preview through a short-lived
// signed token so an <img> can load MJPEG without exposing the admin token
// or camera password. RTSP previews come from Frigate latest.jpg when
// Frigate is configured; otherwise an explicit placeholder explains why.
function previewSecret() {
  return process.env.CBT_CCTV_KEY || process.env.JWT_SECRET || 'proctify-cctv-preview';
}
function signPreviewToken(slot) {
  // Bucketed expiry keeps the preview URL stable across 5s page polls
  // (otherwise the MJPEG <img> would reconnect/flicker every poll).
  const exp = Math.ceil(Date.now() / 600000) * 600 + 600;
  const payload = `${slot}.${exp}`;
  const sig = crypto.createHmac('sha256', previewSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function verifyPreviewToken(slot, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || Number(parts[0]) !== Number(slot)) return false;
  if (Number(parts[1]) < Math.floor(Date.now() / 1000)) return false;
  const expected = crypto.createHmac('sha256', previewSecret())
    .update(`${parts[0]}.${parts[1]}`).digest('base64url');
  const a = Buffer.from(expected); const b = Buffer.from(parts[2]);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// IP Webcam serves its control page at / and MJPEG at /video, JPEG at
// /shot.jpg. A teacher pasting just http://phone:8080 must still preview.
function previewPaths(cam) {
  const raw = (cam.path || '').trim();
  const pathOnly = raw.split('?')[0];
  if (!raw || pathOnly === '/') return { stream: '/video', snapshot: '/shot.jpg' };
  if (/shot\.jpg|snapshot/i.test(pathOnly)) return { stream: '/video', snapshot: raw };
  if (/\.mjpg|\/video/i.test(pathOnly)) return { stream: raw, snapshot: '/shot.jpg' };
  return { stream: raw, snapshot: raw };
}
function previewInfo(cam) {
  if (!cam) return null;
  const frigate = !!process.env.CBT_FRIGATE_URL;
  if (cam.protocol === 'rtsp' || cam.protocol === 'onvif') {
    return frigate
      ? { available: true, kind: 'frigate-snapshot', refreshMs: 1000,
          note: 'Preview refreshes from Frigate (latest frame). Detection boxes are in Frigate.' }
      : { available: false, kind: 'none', refreshMs: 0,
          note: 'RTSP preview needs Frigate/go2rtc running. Start deployment/cctv, set CBT_FRIGATE_URL, restart Proctify.' };
  }
  return { available: true, kind: 'mjpeg', refreshMs: 0,
    note: 'Live MJPEG preview from the camera/phone. Preview is not detection.' };
}
function placeholderSvg(res, title, detail) {
  const esc = (t) => String(t).replace(/[<>&"]/g, '');
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'no-store');
  return res.send(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">`
    + `<rect width="1280" height="720" fill="#111827"/>`
    + `<text x="640" y="330" fill="#f9fafb" font-family="sans-serif" font-size="36" text-anchor="middle">${esc(title)}</text>`
    + `<text x="640" y="385" fill="#9ca3af" font-family="sans-serif" font-size="22" text-anchor="middle">${esc(detail)}</text></svg>`);
}
function proxyPreview(req, res, cam) {
  const mode = req.query.mode === 'snapshot' ? 'snapshot' : 'stream';
  if (cam.protocol === 'rtsp' || cam.protocol === 'onvif') {
    const frigate = process.env.CBT_FRIGATE_URL;
    if (!frigate) return placeholderSvg(res, 'No RTSP preview yet',
      'Start Frigate (deployment/cctv), set CBT_FRIGATE_URL, restart Proctify.');
    const name = cam.slot ? `lab_cam_${cam.slot}` : 'lab_cam_1';
    return fetch(`${frigate.replace(/\/+$/, '')}/api/${name}/latest.jpg`)
      .then(async (up) => {
        if (!up.ok) return placeholderSvg(res, 'Frigate has no frame yet', `Camera ${name} in Frigate is not producing frames.`);
        res.setHeader('Content-Type', up.headers.get('content-type') || 'image/jpeg');
        res.setHeader('Cache-Control', 'no-store');
        return res.send(Buffer.from(await up.arrayBuffer()));
      })
      .catch(() => placeholderSvg(res, 'Frigate offline', 'Detection/preview service is not reachable.'));
  }
  const paths = previewPaths(cam);
  const targetPath = mode === 'snapshot' ? paths.snapshot : paths.stream;
  const url = withCredentials(`http://${cam.host}${cam.port ? ':' + cam.port : ''}${targetPath}`, cam);
  const client = url.startsWith('https') ? https : http;
  const upstreamReq = client.get(url, { timeout: 8000 }, (upstream) => {
    const type = upstream.headers['content-type'] || '';
    if (upstream.statusCode < 200 || upstream.statusCode >= 400 || /text\/html/i.test(type)) {
      upstream.resume();
      return placeholderSvg(res, 'Camera preview unavailable',
        'Stream reachable but no video at this path. For IP Webcam use /video (preview) — check the app is streaming.');
    }
    res.writeHead(200, {
      'Content-Type': type || (mode === 'snapshot' ? 'image/jpeg' : 'multipart/x-mixed-replace'),
      'Cache-Control': 'no-store',
    });
    upstream.pipe(res);
  });
  upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('timeout')));
  upstreamReq.on('error', () => {
    if (!res.headersSent) placeholderSvg(res, 'Camera offline', 'Keep the phone/camera app streaming on the same Wi-Fi/LAN.');
    else res.end();
  });
  req.on('close', () => upstreamReq.destroy());
}
router.get('/preview/:slot', (req, res) => {
  const slot = Number(req.params.slot);
  if (![1, 2].includes(slot) || !verifyPreviewToken(slot, req.query.token)) {
    return res.status(403).json({ error: 'Preview link expired. Reload the CCTV page.' });
  }
  const cam = db.prepare('SELECT * FROM cctv_cameras WHERE slot = ?').get(slot);
  if (!cam) return placeholderSvg(res, `Camera ${slot} not set up`, 'Save a camera URL first, then preview appears here.');
  return proxyPreview(req, res, cam);
});

router.use(requireAdmin);

// Recent AI detection events (person / cell phone) for the CCTV page.
router.get('/events', (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const excludeMock = ['1','true'].includes(String(req.query.exclude_mock || '').toLowerCase());
  const events = db.prepare(
    `SELECT * FROM cctv_events ${excludeMock ? "WHERE COALESCE(source,'') != 'mock'" : ''} ORDER BY id DESC LIMIT ?`
  ).all(limit);
  res.json({
    events: events.map((e) => ({ ...e, snapshot_url: `/api/cctv/events/${e.id}/snapshot` })),
    frigateConfigured: !!process.env.CBT_FRIGATE_URL,
    expectedPeople: expectedPeopleCount(),
  });
});

const ALLOWED_PROTOCOLS = ['mjpeg', 'snapshot', 'hls', 'webrtc', 'rtsp', 'onvif'];

function isPrivateHost(host) {
  if (!host) return false;
  const h = String(host).trim().toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1') return true;
  if (h.endsWith('.local')) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 127) return true;
  }
  return false;
}


const ZONE_PRESETS = ['rows', 'door', 'teacher_desk', 'full_room'];

function getSettings() {
  db.prepare('INSERT OR IGNORE INTO cctv_settings (id) VALUES (1)').run();
  const row = db.prepare('SELECT * FROM cctv_settings WHERE id = 1').get();
  return {
    sound_enabled: !!row.sound_enabled,
    popup_enabled: !!row.popup_enabled,
    expected_people_override: row.expected_people_override,
    native_fps: [2, 5, 10].includes(Number(row.native_fps)) ? Number(row.native_fps) : 5,
    native_enabled: !!row.native_enabled,
    native_auto_start: row.native_auto_start === undefined ? true : !!row.native_auto_start,
  };
}

// Parse a teacher-pasted stream URL (RTSP lab camera or phone IP-webcam
// HTTP/MJPEG) into stored camera fields. Credentials are split out and
// encrypted; the raw URL with password is never stored or returned.
function parseStreamUrl(raw) {
  const url = new URL(String(raw || '').trim());
  const scheme = url.protocol.replace(':', '').toLowerCase();
  const protocol = scheme === 'rtsp' ? 'rtsp'
    : scheme === 'http' || scheme === 'https' ? 'mjpeg' : null;
  if (!protocol) throw new Error('Use an rtsp:// camera URL or http:// phone IP-webcam URL.');
  if (!isPrivateHost(url.hostname)) {
    throw new Error('Camera must be on the private lab/home LAN (not public internet).');
  }
  return {
    protocol,
    host: url.hostname,
    port: url.port ? Number(url.port) : (protocol === 'rtsp' ? 554 : null),
    path: (url.pathname || '') + (url.search || '') || null,
    username: url.username ? decodeURIComponent(url.username) : null,
    password: url.password ? decodeURIComponent(url.password) : null,
  };
}

function streamUrlForDisplay(cam) {
  if (!cam) return '';
  const scheme = cam.protocol === 'rtsp' ? 'rtsp' : 'http';
  const port = cam.port ? `:${cam.port}` : '';
  const path = cam.path ? (cam.path.startsWith('/') ? cam.path : '/' + cam.path) : '';
  const user = cam.username ? `${encodeURIComponent(cam.username)}@` : '';
  return `${scheme}://${user}${cam.host}${port}${path}`;
}

// TCP reachability for RTSP, HTTP probe for phone/MJPEG. Private LAN only.
function testStreamTarget({ protocol, host, port, path, username, password }) {
  return new Promise((resolve) => {
    if (protocol === 'rtsp') {
      const socket = net.connect({ host, port: port || 554, timeout: 4000 });
      socket.once('connect', () => { socket.destroy(); resolve({ ok: true, status: 'reachable', message: 'Camera reachable on the LAN. Frigate will verify the actual video stream.' }); });
      socket.once('timeout', () => { socket.destroy(); resolve({ ok: false, status: 'offline', message: 'Connection timed out. Check camera power, IP address and same Wi-Fi/LAN.' }); });
      socket.once('error', () => resolve({ ok: false, status: 'offline', message: 'Connection failed. Check camera power, IP address and same Wi-Fi/LAN.' }));
      return;
    }
    const url = `http://${host}${port ? ':' + port : ''}${path || '/'}`;
    let target = url;
    if (username || password) {
      const u = new URL(url);
      if (username) u.username = username;
      if (password) u.password = password;
      target = u.toString();
    }
    const req = http.get(target, { timeout: 4000 }, (upstream) => {
      const ok = upstream.statusCode >= 200 && upstream.statusCode < 400;
      upstream.resume();
      req.destroy();
      resolve({ ok, status: ok ? 'online' : 'error', httpStatus: upstream.statusCode,
        message: ok ? 'Phone/camera stream reachable.' : `Camera answered HTTP ${upstream.statusCode}. Check the stream path.` });
    });
    req.once('timeout', () => { req.destroy(); resolve({ ok: false, status: 'offline', message: 'Connection timed out. Keep the phone app open and on the same Wi-Fi.' }); });
    req.once('error', () => resolve({ ok: false, status: 'offline', message: 'Connection failed. Keep the phone app open and on the same Wi-Fi.' }));
  });
}

function validateCamera(body) {
  const errors = [];
  const name = (body.name || '').trim();
  const protocol = body.protocol;
  const host = (body.host || '').trim();
  if (!name) errors.push('Camera name is required.');
  if (!ALLOWED_PROTOCOLS.includes(protocol)) errors.push('Invalid protocol.');
  if (!host) errors.push('Host is required.');
  if (host && !isPrivateHost(host)) errors.push('Host must be a private LAN address (not public internet).');
  if (body.bridge_url) {
    try {
      const u = new URL(body.bridge_url);
      if (!['http:', 'https:'].includes(u.protocol)) errors.push('Bridge URL must use http or https.');
      if (!isPrivateHost(u.hostname)) errors.push('Bridge URL host must be a private LAN address.');
    } catch (e) {
      errors.push('Invalid bridge URL.');
    }
  }
  if (body.port !== undefined && body.port !== null && body.port !== '') {
    const p = Number(body.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) errors.push('Invalid port.');
  }
  return errors;
}

function buildUpstreamUrl(cam) {
  const port = cam.port ? `:${cam.port}` : '';
  const path = cam.path ? (cam.path.startsWith('/') ? cam.path : '/' + cam.path) : '';
  let url = `http://${cam.host}${port}${path}`;
  // https if port 443
  if (cam.port === 443) url = `https://${cam.host}${port}${path}`;
  return url;
}

function withCredentials(url, cam) {
  if (!cam.username && !cam.password_enc) return url;
  try {
    const u = new URL(url);
    if (cam.username) u.username = cam.username;
    const pw = cam.password_enc ? decrypt(cam.password_enc) : null;
    if (pw) u.password = pw;
    return u.toString();
  } catch (e) {
    return url;
  }
}

function cameraRow(cam) {
  return {
    id: cam.id,
    name: cam.name,
    hall: cam.hall,
    protocol: cam.protocol,
    host: cam.host,
    port: cam.port,
    path: cam.path,
    username: cam.username,
    has_password: !!cam.password_enc,
    bridge_url: cam.bridge_url,
    slot: cam.slot || null,
    zone_preset: cam.zone_preset || 'rows',
    stream_url: streamUrlForDisplay(cam),
    enabled: !!cam.enabled,
    preview: cam.slot ? { ...previewInfo(cam),
      stream_url: `/api/cctv/preview/${cam.slot}?token=${signPreviewToken(cam.slot)}`,
      snapshot_url: `/api/cctv/preview/${cam.slot}?mode=snapshot&token=${signPreviewToken(cam.slot)}` } : previewInfo(cam),
    created_at: cam.created_at,
    updated_at: cam.updated_at,
  };
}


// ---- Simplified two-camera setup wizard API ----

// One call for the CCTV page: Camera 1/2 slots, alert settings, Frigate
// status, expected people, and a plain-language readiness checklist.
let frigateProbeCache = { at: 0, value: null };
async function frigateStatus() {
  const url = process.env.CBT_FRIGATE_URL || '';
  if (!url) return { configured: false, reachable: false, status: 'not_configured',
    message: 'Detection is OFF: Frigate is not configured. Preview/mock alerts work, but no person/phone detection runs.',
    startCommand: '.\\scripts\\start-cctv-detection.ps1',
    envHint: 'Then set CBT_FRIGATE_URL=http://127.0.0.1:5000 in backend/.env and restart Proctify.' };
  if (Date.now() - frigateProbeCache.at < 5000 && frigateProbeCache.value) return frigateProbeCache.value;
  let value;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    const up = await fetch(`${url.replace(/\/+$/, '')}/api/version`, { signal: ctrl.signal });
    clearTimeout(timer);
    value = up.ok
      ? { configured: true, reachable: true, status: 'connected',
          message: 'Detection ON: Frigate is connected. Person/phone/movement alerts will appear below and in Live Monitor.' }
      : { configured: true, reachable: false, status: 'error',
          message: `Detection OFF: Frigate answered HTTP ${up.status}. Check deployment/cctv containers.` };
  } catch (e) {
    value = { configured: true, reachable: false, status: 'offline',
      message: 'Detection OFF: CBT_FRIGATE_URL is set but Frigate is not reachable. Start it and check the URL.',
      startCommand: '.\\scripts\\start-cctv-detection.ps1' };
  }
  frigateProbeCache = { at: Date.now(), value };
  return value;
}

router.get('/setup', async (req, res) => {
  const rows = db.prepare('SELECT * FROM cctv_cameras ORDER BY slot ASC, id ASC').all();
  const bySlot = { 1: null, 2: null };
  for (const row of rows) {
    if (row.slot === 1 || row.slot === 2) bySlot[row.slot] = cameraRow(row);
  }
  const frigate = await frigateStatus();
  const native = { ...nativeDetector.status(),
    environment: nativeDetector.checkEnvironmentCached() };
  // Honest states: a spawned process with no frames is NOT detection
  // ON (wrong/changed camera IP is the common home failure), and a
  // crash must say so instead of falling back to a Frigate message.
  let detection;
  if (native.running && native.health && native.health.framesFlowing) {
    detection = { configured: true, reachable: true, status: 'native_running', kind: 'native',
      message: `Detection ON: native detector is receiving frames on this PC (no Docker), ${native.health.personCount} person(s) in view now. Person/phone/movement alerts will appear below and in Live Monitor.` };
  } else if (native.running) {
    detection = { configured: true, reachable: false, status: 'native_waiting_frames', kind: 'native',
      message: 'Detector process is running but NO camera frames yet. Check: phone/camera app is streaming, same Wi-Fi/LAN, the saved IP has not changed (hotspot IPs change — re-save the URL the app shows now), IP Webcam path is /video, and the firewall on this PC allows the detector (Python) on the lab/private network. See detector log below.' };
  } else if (native.nextRestartAt || (native.lastExit && !native.lastExit.stoppedByTeacher)) {
    detection = { configured: true, reachable: false, status: 'native_crashed', kind: 'native',
      message: `Detection OFF: native detector exited (code ${native.lastExit ? native.lastExit.code : '?'})`
        + (native.nextRestartAt ? ` and will auto-restart at ${new Date(native.nextRestartAt).toLocaleTimeString()}.` : '.')
        + ' See the detector log below for the error, fix it, then press Start detection.' };
  } else {
    detection = frigate;
  }
  const frigateConfigured = detection.reachable;
  res.json({
    detection,
    native,
    cameras: bySlot,
    otherCameras: rows.filter((r) => r.slot !== 1 && r.slot !== 2).map(cameraRow),
    settings: getSettings(),
    frigateConfigured,
    expectedPeople: expectedPeopleCount(),
    checklist: [
      { key: 'camera1', label: 'Camera 1 saved', done: !!bySlot[1] },
      { key: 'camera2', label: 'Camera 2 saved (optional at home)', done: !!bySlot[2] },
      { key: 'detection', label: 'Detection running (native, no Docker — or Frigate)', done: detection.reachable },
      { key: 'mock', label: 'Mock alert tested (no camera needed)', done: !!db.prepare("SELECT id FROM cctv_events WHERE source = 'mock' LIMIT 1").get() },
    ],
    teacherReviewOnly: true,
  });
});

// Save Camera 1 or 2 from a pasted stream URL + zone preset.
router.put('/setup/:slot', requireFacultyScope, async (req, res) => {
  const slot = Number(req.params.slot);
  if (![1, 2].includes(slot)) return res.status(400).json({ error: 'Slot must be 1 or 2.' });
  const name = String(req.body.name || `Camera ${slot}`).trim().slice(0, 80) || `Camera ${slot}`;
  const zonePreset = ZONE_PRESETS.includes(req.body.zone_preset) ? req.body.zone_preset : 'rows';
  let parsed;
  try {
    parsed = parseStreamUrl(req.body.stream_url);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid stream URL.' });
  }
  const existing = db.prepare('SELECT * FROM cctv_cameras WHERE slot = ?').get(slot);
  const passwordEnc = parsed.password ? encrypt(parsed.password)
    : (existing ? existing.password_enc : null);
  if (existing) {
    db.prepare(
      `UPDATE cctv_cameras SET name=?, protocol=?, host=?, port=?, path=?,
       username=?, password_enc=?, zone_preset=?, enabled=1,
       updated_at=datetime('now') WHERE id=?`
    ).run(name, parsed.protocol, parsed.host, parsed.port, parsed.path,
      parsed.username, passwordEnc, zonePreset, existing.id);
  } else {
    db.prepare(
      `INSERT INTO cctv_cameras
         (name, hall, protocol, host, port, path, username, password_enc, slot, zone_preset, enabled)
       VALUES (?, 'Lab', ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    ).run(name, parsed.protocol, parsed.host, parsed.port, parsed.path,
      parsed.username, passwordEnc, slot, zonePreset);
  }
  const detector = await restartDetectorIfRunning(process.env.PORT || 3000);
  logActivity('admin', 'CCTV_CAMERA_SAVED',
    `slot=${slot} name=${name}` + (detector.wasRunning
      ? ` detector=${detector.restarted ? 'restarted' : detector.stopped ? 'stopped-no-cameras' : 'restart-failed'}`
      : ''), req.ip);
  const saved = db.prepare('SELECT * FROM cctv_cameras WHERE slot = ?').get(slot);
  res.json({ camera: cameraRow(saved), detector,
    message: `Camera ${slot} saved.` + detectorRestartNote(detector) });
});

// Download a ready Frigate config.yml generated from saved Camera 1/2
// (Android IP Webcam /video MJPEG or lab RTSP). Admin-only: the file may
// contain camera passwords, so it is never returned in normal API JSON.
router.get('/frigate-config', (req, res) => {
  const rows = db.prepare(
    'SELECT * FROM cctv_cameras WHERE slot IN (1, 2) AND enabled = 1 ORDER BY slot ASC'
  ).all();
  if (!rows.length) {
    return res.status(400).json({ error: 'Save Camera 1 (or 2) first, then download the Frigate config.' });
  }
  const yaml = generateFrigateConfig(rows.map((cam) => ({
    ...cam,
    password: cam.password_enc ? decrypt(cam.password_enc) : null,
  })));
  logActivity('admin', 'CCTV_FRIGATE_CONFIG_DOWNLOADED', `cameras=${rows.length}`, req.ip);
  res.setHeader('Content-Type', 'text/yaml; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="config.yml"');
  res.setHeader('Cache-Control', 'no-store');
  return res.send(yaml);
});

// Test a pasted URL before saving (home phone test / lab RTSP).
router.post('/test-url', requireFacultyScope, async (req, res) => {
  let parsed;
  try {
    parsed = parseStreamUrl(req.body.stream_url);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid stream URL.' });
  }
  const result = await testStreamTarget(parsed);
  const paths = previewPaths({ path: parsed.path });
  res.json({ ...result,
    previewable: result.ok && parsed.protocol !== 'rtsp',
    preview_path: parsed.protocol === 'rtsp' ? null : paths.stream,
    snapshot_path: parsed.protocol === 'rtsp' ? null : paths.snapshot,
    message: result.ok && parsed.protocol !== 'rtsp'
      ? `${result.message} Live preview is shown below — save to keep it, then press Start detection. Preview alone is not detection.`
      : result.message });
});

router.put('/settings', requireFacultyScope, (req, res) => {
  const current = getSettings();
  const sound = req.body.sound_enabled === undefined ? current.sound_enabled : !!req.body.sound_enabled;
  const popup = req.body.popup_enabled === undefined ? current.popup_enabled : !!req.body.popup_enabled;
  let override = current.expected_people_override;
  if (req.body.expected_people_override !== undefined) {
    override = req.body.expected_people_override === null || req.body.expected_people_override === ''
      ? null : Math.max(0, Math.min(500, Number(req.body.expected_people_override) || 0));
  }
  const fps = [2, 5, 10].includes(Number(req.body.native_fps))
    ? Number(req.body.native_fps) : current.native_fps;
  const autoStart = req.body.native_auto_start === undefined
    ? current.native_auto_start : !!req.body.native_auto_start;
  db.prepare(
    `UPDATE cctv_settings SET sound_enabled=?, popup_enabled=?,
     expected_people_override=?, native_fps=?, native_auto_start=?,
     updated_at=datetime('now') WHERE id=1`
  ).run(sound ? 1 : 0, popup ? 1 : 0, override, fps, autoStart ? 1 : 0);
  res.json({ settings: getSettings(), expectedPeople: expectedPeopleCount() });
});

// Native detection (no Docker): backend spawns the Python detector with
// saved Camera 1/2. Start/stop/status for the CCTV page.
function nativeCameraList() {
  const rows = db.prepare(
    'SELECT * FROM cctv_cameras WHERE slot IN (1, 2) AND enabled = 1 ORDER BY slot ASC'
  ).all();
  return rows.map((cam) => {
    const scheme = cam.protocol === 'rtsp' ? 'rtsp'
      : cam.port === 443 ? 'https' : 'http';
    const paths = previewPaths(cam);
    const urlPath = cam.protocol === 'rtsp'
      ? (cam.path || '')
      : paths.stream;
    const url = new URL(`${scheme}://${cam.host}${cam.port ? ':' + cam.port : ''}${urlPath}`);
    if (cam.username) url.username = cam.username;
    if (cam.password_enc) {
      const pw = decrypt(cam.password_enc);
      if (pw) url.password = pw;
    }
    return { slot: cam.slot, name: cam.name, zone_preset: cam.zone_preset,
      url: url.toString() };
  });
}

router.get('/native/status', async (req, res) => {
  res.json({ native: { ...nativeDetector.status(),
    environment: nativeDetector.checkEnvironmentCached() } });
});

router.post('/native/setup', requireFacultyScope, async (req, res) => {
  const result = await nativeDetector.startSetup();
  if (!result.ok) return res.status(400).json({ error: result.error, native: nativeDetector.status() });
  logActivity('admin', 'CCTV_NATIVE_SETUP_STARTED', '', req.ip);
  res.json({ message: 'Setting up detection on this PC. This page updates itself.', native: nativeDetector.status() });
});
function nativeApiBase(port) {
  const tlsOn = process.env.CBT_TLS !== '0'
    && process.env.CBT_TLS_CERT_FILE && process.env.CBT_TLS_KEY_FILE;
  return `${tlsOn ? 'https' : 'http'}://127.0.0.1:${port}`;
}
async function startNativeDetection(port) {
  return nativeDetector.start({
    cameras: nativeCameraList(),
    fps: getSettings().native_fps,
    expectedPeople: expectedPeopleCount(),
    apiBase: nativeApiBase(port),
  });
}
function setNativeEnabled(enabled) {
  db.prepare(`UPDATE cctv_settings SET native_enabled=?,
    updated_at=datetime('now') WHERE id=1`).run(enabled ? 1 : 0);
}

// One-time setup: after detection is enabled once, every backend/
// Teacher start resumes it automatically (saved cameras reconnect in
// the detector, which retries forever if a camera is offline at
// boot). A deliberate Stop clears native_enabled and is respected.
// If the environment broke since (Python removed, half venv), setup
// re-runs automatically and detection starts after it; failures
// retry every minute with the reason visible in native status/logs.
let resumeTimer = null;
async function resumeNativeDetection(port) {
  const settings = getSettings();
  if (!settings.native_enabled || !settings.native_auto_start) {
    return { ok: false, skipped: true };
  }
  if (!nativeCameraList().length) return { ok: false, skipped: true };
  if (nativeDetector.status().running) return { ok: true, alreadyRunning: true };
  let result = await startNativeDetection(port);
  if (!result.ok && !nativeDetector.status().setup.running) {
    const setup = await nativeDetector.startSetup();
    if (setup.ok) {
      // Wait for setup (poll), then start.
      for (let i = 0; i < 180; i++) {
        await new Promise((r) => setTimeout(r, 5000));
        if (!nativeDetector.status().setup.running) break;
        if (!getSettings().native_enabled) return { ok: false, skipped: true };
      }
      result = await startNativeDetection(port);
    }
  }
  if (!result.ok) {
    console.error('CCTV auto-resume failed, retrying in 60s:', result.error);
    if (resumeTimer) clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => resumeNativeDetection(port).catch(() => {}), 60000);
    if (resumeTimer.unref) resumeTimer.unref();
  } else {
    console.log('CCTV detection auto-resumed (one-time setup).');
  }
  return result;
}

// The detector reads its camera list once, from stdin at spawn: saving
// a corrected camera IP (the common hotspot-IP-changed fix) or deleting
// a camera while detection runs otherwise leaves it streaming the OLD
// address until the teacher happens to stop/start it — detection looks
// ON but sees nothing. Restart it with the fresh list whenever it is
// running, including a pending crash-restart (which would respawn with
// the stale list). Never START a stopped detector here: a deliberate
// Stop is respected, and first-time setup stays an explicit Start.
// Deleting the last camera stops the detector (nothing to watch) but
// keeps native_enabled, so one-time auto-resume still applies once a
// camera is saved again and Teacher restarts.
async function restartDetectorIfRunning(port) {
  const before = nativeDetector.status();
  if (!before.running && !before.nextRestartAt) {
    return { restarted: false, wasRunning: false };
  }
  nativeDetector.stop();
  if (!nativeCameraList().length) {
    return { restarted: false, wasRunning: true, stopped: true,
      reason: 'no cameras saved' };
  }
  const result = await startNativeDetection(port);
  return { restarted: !!result.ok, wasRunning: true,
    error: result.ok ? null : (result.error || 'detector restart failed'),
    running: nativeDetector.status().running,
    pid: nativeDetector.status().pid };
}
function detectorRestartNote(detector) {
  if (!detector || !detector.wasRunning) return '';
  if (detector.restarted) return ' Detection restarted with the updated camera.';
  if (detector.stopped) return ' Detection stopped — no cameras saved.';
  return ` Detection restart failed: ${detector.error} Press Start detection on the CCTV page.`;
}

router.post('/native/start', requireFacultyScope, async (req, res) => {
  const port = process.env.PORT || 3000;
  const result = await startNativeDetection(port);
  if (!result.ok) return res.status(400).json({ error: result.error, native: result });
  setNativeEnabled(true);
  logActivity('admin', 'CCTV_NATIVE_STARTED', `pid=${result.status.pid}`, req.ip);
  res.json({ message: 'Detector started (no Docker) — waiting for first camera frames. It will now start automatically whenever Teacher opens.', native: result });
});

router.post('/native/stop', requireFacultyScope, (req, res) => {
  setNativeEnabled(false); // deliberate stop: respected across restarts
  if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null; }
  const result = nativeDetector.stop();
  logActivity('admin', 'CCTV_NATIVE_STOPPED', '', req.ip);
  res.json({ message: 'Native detection stopped.', native: result });
});

// Mock/simulated alert: proves the full alert pipeline (CCTV page, Live
// Monitor feed, pop-up/sound, snapshot) at home without Frigate/cameras.
router.post('/mock-event', requireFacultyScope, (req, res) => {
  const type = String(req.body.type || 'phone');
  const samples = {
    phone: { label: 'cell phone', zones: ['rows'] },
    person_count_mismatch: { label: 'person_count_mismatch', personCount: (expectedPeopleCount() || 1) + 1 },
    standing_leaving: { label: 'person', zones: ['door'] },
    wandering: { label: 'person', zones: ['rows', 'door', 'teacher_desk'] },
    teacher_desk: { label: 'person', zones: ['teacher_desk'] },
  };
  const sample = samples[type];
  if (!sample) return res.status(400).json({ error: 'Unknown mock alert type.' });
  const result = ingestCctvEvent({
    source: 'mock',
    externalId: `mock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    camera: String(req.body.camera || 'Camera 1 (mock)').slice(0, 80),
    label: sample.label,
    score: 0.9,
    zones: sample.zones || [],
    personCount: sample.personCount ?? null,
    expectedPeople: type === 'person_count_mismatch' ? (expectedPeopleCount() || 1) : null,
    detail: `TEST alert — ${ALERT_MESSAGES[type]}`,
    io: req.app.get('io'),
  });
  if (!result.ok) return res.status(400).json({ error: result.reason });
  res.status(201).json({ event: result.event, message: 'Mock alert sent. Check Live Monitor pop-up/sound and the alerts list.' });
});

router.post('/events/:id/acknowledge', (req, res) => {
  const existing = db.prepare('SELECT id FROM cctv_events WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Alert not found.' });
  db.prepare("UPDATE cctv_events SET acknowledged_at = datetime('now') WHERE id = ?").run(req.params.id);
  res.json({ message: 'Alert acknowledged.' });
});

// Snapshot for an alert: proxied from Frigate when available; otherwise a
// labelled placeholder (mock/home test) so the UI path is still provable.
router.get('/events/:id/snapshot', async (req, res) => {
  const event = db.prepare('SELECT * FROM cctv_events WHERE id = ?').get(req.params.id);
  if (!event) return res.status(404).json({ error: 'Alert not found.' });
  if (event.snapshot_path && fs.existsSync(event.snapshot_path)) {
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.send(fs.readFileSync(event.snapshot_path));
  }
  const frigate = process.env.CBT_FRIGATE_URL;
  if (frigate && event.source === 'frigate' && event.external_id
      && !String(event.external_id).startsWith('person-count-')) {
    try {
      const upstream = await fetch(
        `${frigate.replace(/\/+$/, '')}/api/events/${encodeURIComponent(event.external_id)}/snapshot.jpg`
      );
      if (upstream.ok) {
        res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
        res.setHeader('Cache-Control', 'private, max-age=300');
        return res.send(Buffer.from(await upstream.arrayBuffer()));
      }
    } catch (e) { /* fall through to placeholder */ }
  }
  const label = `${event.camera || 'Camera'} — ${event.alert_type || event.label}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360">`
    + `<rect width="640" height="360" fill="#111827"/>`
    + `<text x="320" y="165" fill="#f9fafb" font-family="sans-serif" font-size="22" text-anchor="middle">Snapshot unavailable</text>`
    + `<text x="320" y="200" fill="#9ca3af" font-family="sans-serif" font-size="16" text-anchor="middle">${label.replace(/[<>&"]/g, '')}</text>`
    + `<text x="320" y="228" fill="#9ca3af" font-family="sans-serif" font-size="14" text-anchor="middle">Frigate snapshot appears here in the lab</text></svg>`;
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'private, max-age=60');
  return res.send(svg);
});

// List cameras
router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM cctv_cameras ORDER BY hall ASC, name ASC').all();
  res.json({ cameras: rows.map(cameraRow) });
});

// Create
router.post('/', requireFacultyScope, async (req, res) => {
  const errors = validateCamera(req.body);
  if (errors.length) return res.status(400).json({ error: errors.join(' ') });

  const { name, hall, protocol, host, port, path, username, password, bridge_url, enabled } = req.body;
  const password_enc = password ? encrypt(password) : null;

  const result = db.prepare(
    `INSERT INTO cctv_cameras (name, hall, protocol, host, port, path, username, password_enc, bridge_url, enabled)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    name.trim(),
    (hall || '').trim() || null,
    protocol,
    host.trim(),
    port ? Number(port) : null,
    (path || '').trim() || null,
    (username || '').trim() || null,
    password_enc,
    (bridge_url || '').trim() || null,
    enabled === false ? 0 : 1
  );

  const detector = await restartDetectorIfRunning(process.env.PORT || 3000);
  logActivity('admin', 'CCTV_CAMERA_CREATED', `id=${result.lastInsertRowid} name=${name}`, req.ip);
  res.status(201).json({ id: result.lastInsertRowid, detector,
    message: 'Camera added.' + detectorRestartNote(detector) });
});

// Update
router.put('/:id', requireFacultyScope, async (req, res) => {
  const existing = db.prepare('SELECT * FROM cctv_cameras WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Camera not found.' });

  const merged = { ...existing, ...req.body };
  // If password not provided, keep existing
  const errors = validateCamera(merged);
  if (errors.length) return res.status(400).json({ error: errors.join(' ') });

  const password_enc = (req.body.password !== undefined && req.body.password !== '')
    ? encrypt(req.body.password)
    : existing.password_enc;

  db.prepare(
    `UPDATE cctv_cameras SET name=?, hall=?, protocol=?, host=?, port=?, path=?, username=?, password_enc=?, bridge_url=?, enabled=?, updated_at=datetime('now') WHERE id=?`
  ).run(
    (merged.name || '').trim(),
    (merged.hall || '').trim() || null,
    merged.protocol,
    (merged.host || '').trim(),
    merged.port ? Number(merged.port) : null,
    (merged.path || '').trim() || null,
    (merged.username || '').trim() || null,
    password_enc,
    (merged.bridge_url || '').trim() || null,
    merged.enabled === false ? 0 : (merged.enabled === true ? 1 : existing.enabled),
    req.params.id
  );

  const detector = await restartDetectorIfRunning(process.env.PORT || 3000);
  logActivity('admin', 'CCTV_CAMERA_UPDATED', `id=${req.params.id}`, req.ip);
  res.json({ detector, message: 'Camera updated.' + detectorRestartNote(detector) });
});

// Delete
router.delete('/:id', requireFacultyScope, async (req, res) => {
  const existing = db.prepare('SELECT * FROM cctv_cameras WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Camera not found.' });
  db.prepare('DELETE FROM cctv_cameras WHERE id = ?').run(req.params.id);
  const detector = await restartDetectorIfRunning(process.env.PORT || 3000);
  logActivity('admin', 'CCTV_CAMERA_DELETED',
    `id=${req.params.id}` + (detector.wasRunning
      ? ` detector=${detector.restarted ? 'restarted' : detector.stopped ? 'stopped-no-cameras' : 'restart-failed'}`
      : ''), req.ip);
  res.json({ detector, message: 'Camera deleted.' + detectorRestartNote(detector) });
});

// Test connection (server-side, no creds in response)
router.post('/:id/test', requireFacultyScope, async (req, res) => {
  const cam = db.prepare('SELECT * FROM cctv_cameras WHERE id = ?').get(req.params.id);
  if (!cam) return res.status(404).json({ error: 'Camera not found.' });
  if (!cam.enabled) return res.status(400).json({ error: 'Camera is disabled.' });

  if (cam.protocol === 'rtsp' || cam.protocol === 'onvif') {
    return res.json(await testStreamTarget({
      protocol: 'rtsp', host: cam.host, port: cam.port || 554,
    }));
  }

  const url = withCredentials(buildUpstreamUrl(cam), cam);
  const client = url.startsWith('https') ? https : http;
  const timeout = setTimeout(() => {
    // destroy
  }, 5000);

  const request = client.get(url, { timeout: 5000 }, (upstream) => {
    clearTimeout(timeout);
    const ok = upstream.statusCode >= 200 && upstream.statusCode < 400;
    upstream.resume();
    res.json({ ok, status: ok ? 'online' : 'error', httpStatus: upstream.statusCode });
  });
  request.on('error', (err) => {
    clearTimeout(timeout);
    res.json({ ok: false, status: 'offline', message: 'Connection failed.' });
  });
  request.on('timeout', () => {
    request.destroy();
    res.json({ ok: false, status: 'offline', message: 'Connection timed out.' });
  });
});

// Proxy MJPEG/snapshot stream (auth required)
router.get('/:id/stream', (req, res) => {
  const cam = db.prepare('SELECT * FROM cctv_cameras WHERE id = ?').get(req.params.id);
  if (!cam) return res.status(404).json({ error: 'Camera not found.' });
  if (!cam.enabled) return res.status(400).json({ error: 'Camera is disabled.' });

  if (cam.protocol !== 'mjpeg' && cam.protocol !== 'snapshot') {
    return res.status(400).json({ error: 'This camera type is not proxied. Use its bridge URL.' });
  }

  const url = withCredentials(buildUpstreamUrl(cam), cam);
  const client = url.startsWith('https') ? https : http;

  const upstreamReq = client.get(url, (upstream) => {
    if (upstream.statusCode < 200 || upstream.statusCode >= 400) {
      res.status(502).json({ error: 'Upstream camera error.' });
      upstream.resume();
      return;
    }
    // Forward headers relevant to streaming
    const headers = {};
    if (upstream.headers['content-type']) headers['Content-Type'] = upstream.headers['content-type'];
    if (upstream.headers['cache-control']) headers['Cache-Control'] = upstream.headers['cache-control'];
    res.writeHead(upstream.statusCode, headers);
    upstream.pipe(res);
  });

  upstreamReq.on('error', () => {
    if (!res.headersSent) res.status(502).json({ error: 'Camera connection failed.' });
  });

  req.on('close', () => {
    upstreamReq.destroy();
  });
});

router.resumeNativeDetection = resumeNativeDetection;
module.exports = router;