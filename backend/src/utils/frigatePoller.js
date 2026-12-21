const { ingestCctvEvent } = require('./cctvEvents');

// Polls a Frigate NVR instance for detection events and ingests them.
// Enable by setting CBT_FRIGATE_URL (e.g. http://127.0.0.1:5000) in
// backend/.env. Frigate runs on the same lab server via Docker — see
// deployment/cctv/. Polling its HTTP API avoids an MQTT dependency;
// events are deduplicated by Frigate event id, so overlap is harmless.

const LABELS = ['person', 'cell phone'];

async function pollFrigateOnce(baseUrl, io, fetchImpl = fetch) {
  const url = `${baseUrl.replace(/\/+$/, '')}/api/events?limit=50&labels=${encodeURIComponent(LABELS.join(','))}`;
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Frigate API ${res.status}`);
  const events = await res.json();
  let ingested = 0;
  for (const ev of Array.isArray(events) ? events : []) {
    const result = ingestCctvEvent({
      source: 'frigate',
      externalId: ev.id,
      camera: ev.camera,
      label: ev.label,
      score: ev.top_score ?? ev.score ?? null,
      io,
    });
    if (result.ok && !result.duplicate) ingested += 1;
  }
  return ingested;
}

function startFrigatePoller(app) {
  const baseUrl = process.env.CBT_FRIGATE_URL;
  if (!baseUrl) return null;
  const intervalMs = Math.max(2000, Number(process.env.CBT_FRIGATE_POLL_MS) || 5000);
  console.log(`Frigate CCTV integration enabled: polling ${baseUrl} every ${intervalMs / 1000}s`);
  const timer = setInterval(() => {
    pollFrigateOnce(baseUrl, app.get('io')).catch((err) => {
      console.error('Frigate poll failed:', err.message);
    });
  }, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}

module.exports = { startFrigatePoller, pollFrigateOnce, LABELS };
