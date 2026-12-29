const { ingestCctvEvent, expectedPeopleCount } = require('./cctvEvents');

// Polls a Frigate NVR instance for detection events and ingests them.
// Enable by setting CBT_FRIGATE_URL (e.g. http://127.0.0.1:5000) in
// backend/.env. Frigate runs on the same lab server via Docker — see
// deployment/cctv/. Polling its HTTP API avoids an MQTT dependency;
// events are deduplicated by Frigate event id, so overlap is harmless.
//
// Zones (rows / door / teacher_desk, configured in Frigate) turn plain
// person tracks into teacher-review proxies: door-zone entry, movement
// across zones, teacher-desk presence. A person-count mismatch alert is
// raised at most once per minute when the number of currently tracked
// people differs from the seated-student expectation. Occlusion can merge
// or split tracks, so counts are evidence to look — never proof.

const LABELS = ['person', 'cell phone'];

async function pollFrigateOnce(baseUrl, io, fetchImpl = fetch) {
  const url = `${baseUrl.replace(/\/+$/, '')}/api/events?limit=50&labels=${encodeURIComponent(LABELS.join(','))}`;
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Frigate API ${res.status}`);
  const events = await res.json();
  const list = Array.isArray(events) ? events : [];
  let ingested = 0;
  for (const ev of list) {
    const result = ingestCctvEvent({
      source: 'frigate',
      externalId: ev.id,
      camera: ev.camera,
      label: ev.label,
      score: ev.top_score ?? ev.score ?? null,
      zones: ev.current_zones || ev.zones || [],
      enteredZones: ev.entered_zones || [],
      io,
    });
    if (result.ok && !result.duplicate) ingested += 1;
  }

  // Person-count mismatch: distinct person tracks still open (no end_time).
  const expected = expectedPeopleCount();
  if (expected !== null && expected > 0) {
    // Distinct tracks per camera, then the best single view: the
    // same person tracked by both lab cameras is one person, not two.
    const tracksByCamera = new Map();
    for (const ev of list) {
      if (ev.label !== 'person' || ev.end_time) continue;
      const cam = ev.camera || 'unknown';
      if (!tracksByCamera.has(cam)) tracksByCamera.set(cam, new Set());
      tracksByCamera.get(cam).add(ev.id);
    }
    const activePeople = Math.max(0,
      ...[...tracksByCamera.values()].map((ids) => ids.size));
    if (activePeople > 0 && activePeople !== expected) {
      const bucket = Math.floor(Date.now() / 60000);
      const result = ingestCctvEvent({
        source: 'frigate',
        externalId: `person-count-${bucket}`,
        camera: 'lab cameras',
        label: 'person_count_mismatch',
        personCount: activePeople,
        expectedPeople: expected,
        io,
      });
      if (result.ok && !result.duplicate) ingested += 1;
    }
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
