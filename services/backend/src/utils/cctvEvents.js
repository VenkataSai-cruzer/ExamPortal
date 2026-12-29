const fs = require('fs');
const path = require('path');
const db = require('../db/db');

// AI CCTV event ingestion. Frigate (deployment/cctv/) tracks people and
// cell phones on the two lab cameras; events arrive via its HTTP API poller
// or the webhook and are surfaced in Live Monitor / CCTV as evidence for
// the teacher to review — never as automatic punishment, marks deduction,
// or disqualification. Movement alerts are honest proxies: a person
// entering the door zone, crossing zones, or appearing at the teacher desk
// is flagged for a human to look, not treated as proof of anything.

const ALERT_TYPES = {
  phone: 'cctv_phone',
  person: 'cctv_person',
  person_count_mismatch: 'cctv_person_count',
  standing_leaving: 'cctv_leaving',
  wandering: 'cctv_wandering',
  teacher_desk: 'cctv_teacher_desk',
  object: 'cctv_object',
};

function eventTypeForLabel(label) {
  const l = String(label || '').trim().toLowerCase();
  if (l === 'cell phone' || l === 'phone') return ALERT_TYPES.phone;
  if (l === 'person') return ALERT_TYPES.person;
  return ALERT_TYPES[l] || ALERT_TYPES.object;
}

function normaliseZones(zones) {
  if (!zones) return [];
  const list = Array.isArray(zones) ? zones : String(zones).split(',');
  return list.map((z) => String(z).trim().toLowerCase().replace(/[\s-]+/g, '_')).filter(Boolean);
}

// Classify a detector event into a teacher-facing alert. Pure + exported
// for tests. Inputs mirror Frigate event fields where available.
function classifyCctvAlert({
  label = '', zones = [], enteredZones = [], personCount = null,
  expectedPeople = null, movement = null, alertType = null,
} = {}) {
  const l = String(label || '').trim().toLowerCase();
  const allZones = [...normaliseZones(zones), ...normaliseZones(enteredZones)];
  if (alertType && ALERT_TYPES[alertType]) return alertType;
  if (l === 'cell phone' || l === 'phone') return 'phone';
  if (l === 'person_count_mismatch') return 'person_count_mismatch';
  if (personCount !== null && personCount !== undefined
      && expectedPeople !== null && expectedPeople !== undefined
      && Number(expectedPeople) > 0 && Number(personCount) !== Number(expectedPeople)) {
    return 'person_count_mismatch';
  }
  // Wandering proxy first: one tracked person crossing several zones, or a
  // detector-reported high movement score. Standing up itself cannot be
  // distinguished reliably from sitting by a bounding box alone.
  if (new Set(allZones).size >= 3 || Number(movement) >= 0.8) return 'wandering';
  if (allZones.some((z) => z.includes('door') || z.includes('exit') || z.includes('entrance'))) {
    return 'standing_leaving';
  }
  if (allZones.some((z) => z.includes('teacher'))) return 'teacher_desk';
  if (l === 'person') return 'person';
  return 'object';
}

const ALERT_MESSAGES = {
  phone: 'Phone detected — please review',
  person: 'Person detected',
  person_count_mismatch: 'Person count does not match seated students — please review',
  standing_leaving: 'Person near door/exit zone — standing/leaving proxy, please review',
  wandering: 'Person moving across zones — wandering proxy, please review',
  teacher_desk: 'Person at teacher-desk zone — please review',
  object: 'CCTV detection — please review',
};

// The exam currently in the lab (lobby or live), if any.
function activeExam() {
  return db.prepare(
    `SELECT id, title, flow_state FROM exams
     WHERE flow_state IN ('kiosk_lobby', 'live')
     ORDER BY updated_at DESC, id DESC LIMIT 1`
  ).get()
    || db.prepare(
      `SELECT e.id, e.title, e.flow_state FROM exams e
       JOIN exam_attempts a ON a.exam_id = e.id AND a.status = 'in_progress'
       ORDER BY a.started_at DESC LIMIT 1`
    ).get()
    || null;
}

function activeExamId() {
  const exam = activeExam();
  return exam ? exam.id : null;
}

// Expected people = seated students for the active exam, minus students
// faculty marked absent (+1 teacher when live), unless the teacher set
// an override in CCTV settings (home test). A known absentee must never
// trigger a person-count mismatch.
function expectedPeopleCount() {
  try {
    const settings = db.prepare('SELECT expected_people_override FROM cctv_settings WHERE id = 1').get();
    if (settings && settings.expected_people_override !== null
        && settings.expected_people_override !== undefined) {
      return Number(settings.expected_people_override);
    }
  } catch (e) { /* settings table appears via migration */ }
  const exam = activeExam();
  if (!exam) return null;
  let seated = 0;
  try {
    // Latest locked plan only, distinct students: counting every
    // plan ever generated for the exam multiplied expected people
    // (regenerate seating twice -> 3x the class expected on camera).
    seated = db.prepare(
      `SELECT COUNT(DISTINCT sa.student_id) AS c FROM seating_assignments sa
       WHERE sa.plan_id = (SELECT id FROM seating_plans
         WHERE exam_id = ? AND status = 'locked' ORDER BY id DESC LIMIT 1)`
    ).get(exam.id).c;
  } catch (e) { seated = 0; }
  if (seated) {
    try {
      const absent = db.prepare(
        `SELECT COUNT(DISTINCT ep.student_id) AS c FROM exam_presence ep
         JOIN seating_assignments sa ON sa.student_id = ep.student_id
           AND sa.plan_id = (SELECT id FROM seating_plans
             WHERE exam_id = ep.exam_id AND status = 'locked'
             ORDER BY id DESC LIMIT 1)
         WHERE ep.exam_id = ? AND ep.status = 'absent'`
      ).get(exam.id).c;
      seated = Math.max(0, seated - absent);
      // Everyone absent: only the teacher (when live) is expected.
      if (!seated) return exam.flow_state === 'live' ? 1 : null;
    } catch (e) { /* presence table appears via migration */ }
  }
  if (!seated) {
    seated = db.prepare(
      "SELECT COUNT(DISTINCT student_id) AS c FROM exam_attempts WHERE exam_id = ? AND status = 'in_progress'"
    ).get(exam.id).c;
  }
  if (!seated) return null;
  return seated + (exam.flow_state === 'live' ? 1 : 0);
}

function ingestCctvEvent({
  source = 'frigate', externalId = null, camera = '', label = '', score = null,
  zones = [], enteredZones = [], personCount = null, expectedPeople = null,
  movement = null, alertType = null, detail = null, io = null,
  snapshotBase64 = null,
} = {}) {
  const cleanLabel = String(label || '').trim().toLowerCase();
  if (!cleanLabel) return { ok: false, reason: 'label required' };
  const cleanCamera = String(camera || '').trim().slice(0, 100);
  const cleanScore = score === null || score === undefined ? null : Number(score);
  const zoneList = [...new Set([...normaliseZones(zones), ...normaliseZones(enteredZones)])];
  const clampCount = (v) => (v === null || v === undefined || !Number.isFinite(Number(v))
    ? null : Math.max(0, Math.round(Number(v))));
  const expected = expectedPeople === null || expectedPeople === undefined
    ? expectedPeopleCount() : clampCount(expectedPeople);
  const cleanPersonCount = clampCount(personCount);
  const alert = classifyCctvAlert({
    label: cleanLabel, zones: zoneList, personCount: cleanPersonCount,
    expectedPeople: expected, movement, alertType,
  });
  const message = detail || ALERT_MESSAGES[alert] || ALERT_MESSAGES.object;

  if (externalId) {
    const existing = db.prepare('SELECT id FROM cctv_events WHERE source = ? AND external_id = ?').get(source, String(externalId));
    if (existing) return { ok: true, duplicate: true, id: existing.id };
  }

  const examId = activeExamId();
  const result = db.prepare(
    `INSERT INTO cctv_events
       (source, external_id, camera, label, alert_type, zone, detail,
        person_count, expected_people, score, exam_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    source, externalId ? String(externalId) : null, cleanCamera, cleanLabel,
    alert, zoneList.join(',') || null, message,
    Number.isFinite(cleanPersonCount) ? cleanPersonCount : null,
    Number.isFinite(expected) ? expected : null,
    Number.isFinite(cleanScore) ? cleanScore : null, examId
  );

  // Native detector sends a JPEG snapshot with the alert. Cap size and
  // verify JPEG magic before writing under the data directory.
  if (snapshotBase64 && String(snapshotBase64).length <= 700000) {
    try {
      const buf = Buffer.from(String(snapshotBase64), 'base64');
      if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf.length <= 512 * 1024) {
        const dir = path.join(db.DATA_DIR || path.join(__dirname, '..', '..', 'data'),
          'cctv-snapshots');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `event-${result.lastInsertRowid}.jpg`);
        fs.writeFileSync(file, buf);
        db.prepare('UPDATE cctv_events SET snapshot_path = ? WHERE id = ?')
          .run(file, result.lastInsertRowid);
      }
    } catch (e) { /* snapshot is evidence bonus, never block the alert */ }
  }

  const event = db.prepare('SELECT * FROM cctv_events WHERE id = ?').get(result.lastInsertRowid);
  event.snapshot_url = `/api/cctv/events/${event.id}/snapshot`;

  // Mirror into the live exam feed so the teacher sees it in Live Monitor.
  // Ordinary person detections stay on the CCTV page only — mirroring every
  // seated student would flood the feed.
  if (examId && alert !== 'person') {
    const type = ALERT_TYPES[alert] || ALERT_TYPES.object;
    const counts = alert === 'person_count_mismatch'
      ? ` (saw ${cleanPersonCount}, expected ${expected})` : '';
    // Mock alerts are mirrored too (to prove the pipeline) but must
    // never read as a real detection in the live feed.
    const feedDetail = `${source === 'mock' ? 'TEST (mock) — ' : ''}${cleanCamera || 'camera'}: ${message}${counts}` +
      (Number.isFinite(cleanScore) ? ` (${Math.round(cleanScore * 100)}% confidence)` : '');
    const inserted = db.prepare(
      'INSERT INTO exam_events (exam_id, type, detail) VALUES (?, ?, ?)'
    ).run(examId, type, feedDetail);
    if (io) {
      const examEvent = db.prepare('SELECT * FROM exam_events WHERE id = ?').get(inserted.lastInsertRowid);
      io.to('admins').emit('live:event', examEvent);
    }
  }
  if (io) io.to('admins').emit('cctv:event', event);
  return { ok: true, duplicate: false, id: event.id, event };
}

module.exports = {
  ingestCctvEvent, eventTypeForLabel, activeExamId, activeExam,
  classifyCctvAlert, expectedPeopleCount, ALERT_TYPES, ALERT_MESSAGES,
};
