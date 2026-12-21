const express = require('express');
const http = require('http');
const https = require('https');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { encrypt, decrypt } = require('../utils/cctvCrypto');

const router = express.Router();
const { ingestCctvEvent } = require('../utils/cctvEvents');

// AI detection webhook: Frigate/MQTT bridges or any detector can POST
// { camera, label, score, id } here. Guarded by a shared secret header;
// disabled unless CBT_CCTV_WEBHOOK_SECRET is set.
router.post('/events/webhook', (req, res) => {
  const secret = process.env.CBT_CCTV_WEBHOOK_SECRET;
  if (!secret) return res.status(404).json({ error: 'Webhook not enabled.' });
  if (req.get('x-cctv-secret') !== secret) return res.status(403).json({ error: 'Invalid secret.' });
  const body = req.body || {};
  // Accept both our shape and Frigate MQTT event shape ({ after: {...} }).
  const ev = body.after || body;
  const result = ingestCctvEvent({
    source: body.source || 'webhook',
    externalId: ev.id || null,
    camera: ev.camera,
    label: ev.label,
    score: ev.top_score ?? ev.score ?? null,
    io: req.app.get('io'),
  });
  if (!result.ok) return res.status(400).json({ error: result.reason });
  res.json({ ok: true, duplicate: !!result.duplicate, id: result.id });
});

router.use(requireAdmin);

// Recent AI detection events (person / cell phone) for the CCTV page.
router.get('/events', (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const events = db.prepare(
    'SELECT * FROM cctv_events ORDER BY id DESC LIMIT ?'
  ).all(limit);
  res.json({ events, frigateConfigured: !!process.env.CBT_FRIGATE_URL });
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
    enabled: !!cam.enabled,
    created_at: cam.created_at,
    updated_at: cam.updated_at,
  };
}

// List cameras
router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM cctv_cameras ORDER BY hall ASC, name ASC').all();
  res.json({ cameras: rows.map(cameraRow) });
});

// Create
router.post('/', requireFacultyScope, (req, res) => {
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

  logActivity('admin', 'CCTV_CAMERA_CREATED', `id=${result.lastInsertRowid} name=${name}`, req.ip);
  res.status(201).json({ id: result.lastInsertRowid, message: 'Camera added.' });
});

// Update
router.put('/:id', requireFacultyScope, (req, res) => {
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

  logActivity('admin', 'CCTV_CAMERA_UPDATED', `id=${req.params.id}`, req.ip);
  res.json({ message: 'Camera updated.' });
});

// Delete
router.delete('/:id', requireFacultyScope, (req, res) => {
  const existing = db.prepare('SELECT * FROM cctv_cameras WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Camera not found.' });
  db.prepare('DELETE FROM cctv_cameras WHERE id = ?').run(req.params.id);
  logActivity('admin', 'CCTV_CAMERA_DELETED', `id=${req.params.id}`, req.ip);
  res.json({ message: 'Camera deleted.' });
});

// Test connection (server-side, no creds in response)
router.post('/:id/test', requireFacultyScope, async (req, res) => {
  const cam = db.prepare('SELECT * FROM cctv_cameras WHERE id = ?').get(req.params.id);
  if (!cam) return res.status(404).json({ error: 'Camera not found.' });
  if (!cam.enabled) return res.status(400).json({ error: 'Camera is disabled.' });

  // For rtsp/onvif, cannot test HTTP directly
  if (cam.protocol === 'rtsp' || cam.protocol === 'onvif') {
    return res.json({ ok: false, status: 'unsupported', message: 'RTSP/ONVIF cannot be tested over HTTP from the server. Configure a local bridge (MediaMTX) or use a browser-compatible stream.' });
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

module.exports = router;