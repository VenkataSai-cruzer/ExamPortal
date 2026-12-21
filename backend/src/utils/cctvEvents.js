const db = require('../db/db');

// AI CCTV event ingestion. Frigate (the recommended detector sidecar, see
// deployment/cctv/) detects people and cell phones on the lab cameras;
// events arrive here via its HTTP API poller or the webhook endpoint and
// are surfaced in Live Monitoring / projector mode as evidence for the
// teacher — never as automatic punishment.

const LABEL_TYPES = {
  'cell phone': 'cctv_phone',
  phone: 'cctv_phone',
  person: 'cctv_person',
};

function eventTypeForLabel(label) {
  return LABEL_TYPES[String(label || '').toLowerCase()] || 'cctv_object';
}

// The exam currently being written in the lab, if any.
function activeExamId() {
  const row = db.prepare(
    `SELECT e.id FROM exams e
     JOIN exam_attempts a ON a.exam_id = e.id AND a.status = 'in_progress'
     ORDER BY a.started_at DESC LIMIT 1`
  ).get();
  return row ? row.id : null;
}

function ingestCctvEvent({ source = 'frigate', externalId = null, camera = '', label = '', score = null, io = null } = {}) {
  const cleanLabel = String(label || '').trim().toLowerCase();
  if (!cleanLabel) return { ok: false, reason: 'label required' };
  const cleanCamera = String(camera || '').trim().slice(0, 100);
  const cleanScore = score === null || score === undefined ? null : Number(score);

  if (externalId) {
    const existing = db.prepare('SELECT id FROM cctv_events WHERE source = ? AND external_id = ?').get(source, String(externalId));
    if (existing) return { ok: true, duplicate: true, id: existing.id };
  }

  const examId = activeExamId();
  const result = db.prepare(
    `INSERT INTO cctv_events (source, external_id, camera, label, score, exam_id)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(source, externalId ? String(externalId) : null, cleanCamera, cleanLabel,
    Number.isFinite(cleanScore) ? cleanScore : null, examId);

  const event = db.prepare('SELECT * FROM cctv_events WHERE id = ?').get(result.lastInsertRowid);

  // Mirror into the live exam feed so the teacher/projector sees it.
  if (examId) {
    const type = eventTypeForLabel(cleanLabel);
    const detail = `${cleanCamera || 'camera'}: ${cleanLabel}` +
      (Number.isFinite(cleanScore) ? ` (${Math.round(cleanScore * 100)}% confidence)` : '');
    const inserted = db.prepare(
      'INSERT INTO exam_events (exam_id, type, detail) VALUES (?, ?, ?)'
    ).run(examId, type, detail);
    if (io) {
      const examEvent = db.prepare('SELECT * FROM exam_events WHERE id = ?').get(inserted.lastInsertRowid);
      io.to('admins').emit('live:event', examEvent);
    }
  }
  if (io) io.to('admins').emit('cctv:event', event);
  return { ok: true, duplicate: false, id: event.id, event };
}

module.exports = { ingestCctvEvent, eventTypeForLabel, activeExamId };
