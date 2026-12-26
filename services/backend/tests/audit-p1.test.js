const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Audit P1 batch (docs/BUG-BATCH-BETA12-13.md): faculty labels on exams,
// old all-users copy flag in Laboratory, import-preview resume, and CCTV
// retry (already handled — asserted so it cannot silently regress).
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const DATA_DIR = path.join(os.tmpdir(), 'cbt-audit-p1-test-' + Date.now());
const PORT = 3221;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let admin;
let subjectId;
let examId;

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const login = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  admin = { Authorization: `Bearer ${login.data.token}` };
  subjectId = (await axios.post(`${BASE}/api/meta/subjects`, { name: 'DSA-AuditP1' }, { headers: admin })).data.id;
  const classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: admin })).data.classes[0].id;
  const q = await axios.post(`${BASE}/api/questions`, {
    subject_id: subjectId, question_text: 'Stack LIFO?', option_a: 'A', option_b: 'B',
    option_c: 'C', option_d: 'D', correct_option: 'A',
  }, { headers: admin });
  const exam = await axios.post(`${BASE}/api/exams`, {
    title: 'DSA Audit P1 Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 1, question_ids: [q.data.id],
  }, { headers: admin });
  examId = exam.data.id;
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('faculty label: exam list/detail name the faculty assigned to the subject', async () => {
  let exams = (await axios.get(`${BASE}/api/exams`, { headers: admin })).data.exams;
  let exam = exams.find((e) => e.id === examId);
  assert.ok(exam, 'exam listed');
  assert.ok(!exam.faculty_label, 'no faculty assigned yet -> no label');

  const staff = await axios.post(`${BASE}/api/staff`,
    { username: 'dsa.ravi', full_name: 'Ravi Kumar', role: 'teacher', password: 'teacher123' },
    { headers: admin });
  await axios.put(`${BASE}/api/staff/${staff.data.id}/subjects`,
    { subjectIds: [subjectId] }, { headers: admin });

  exams = (await axios.get(`${BASE}/api/exams`, { headers: admin })).data.exams;
  exam = exams.find((e) => e.id === examId);
  assert.strictEqual(exam.faculty_label, 'Ravi Kumar');

  const detail = (await axios.get(`${BASE}/api/exams/${examId}`, { headers: admin })).data.exam;
  assert.strictEqual(detail.faculty_label, 'Ravi Kumar');

  // UI shows and searches the label; Add Faculty inputs have real labels.
  const examsPage = read('apps/teacher/src/pages/admin/Exams.tsx');
  assert.ok(examsPage.includes('Faculty: {exam.faculty_label}'));
  assert.ok(examsPage.includes('exam.faculty_label ||'));
  const settings = read('apps/teacher/src/pages/admin/Settings.tsx');
  assert.ok(settings.includes('Faculty username'));
  assert.ok(settings.includes('Faculty full name'));
});

test('old-copy flag: register/heartbeat report it, Laboratory lists it, removal clears it', async () => {
  const reg = await axios.post(`${BASE}/api/kiosk/register`, {
    device_id: 'audit-p1-pc-legacy', hostname: 'LAB-OLD', legacy_copy: 1,
  });
  const token = { Authorization: `Bearer ${reg.data.device_token}` };

  let devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
  let device = devices.find((d) => d.device_id === 'audit-p1-pc-legacy');
  assert.ok(device, 'device listed in Laboratory');
  assert.strictEqual(device.legacy_copy, 1);
  assert.ok((device.flag_reasons || []).some((r) => /Old all-users copy/.test(r)),
    'flag reason explains the old copy');

  // Heartbeat without the field (older agent / kiosk window) keeps it.
  await axios.post(`${BASE}/api/kiosk/heartbeat`, { agent: true }, { headers: token });
  devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
  device = devices.find((d) => d.device_id === 'audit-p1-pc-legacy');
  assert.strictEqual(device.legacy_copy, 1, 'absent field must not clear the flag');

  // Old copy uninstalled -> agent reports 0 -> flag clears by itself.
  await axios.post(`${BASE}/api/kiosk/heartbeat`, { agent: true, legacy_copy: 0 }, { headers: token });
  devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
  device = devices.find((d) => d.device_id === 'audit-p1-pc-legacy');
  assert.strictEqual(device.legacy_copy, 0);
  assert.ok(!(device.flag_reasons || []).some((r) => /Old all-users copy/.test(r)));

  // Agent detection + Laboratory badge are wired.
  const agent = read('services/kiosk-agent/agent.js');
  assert.ok(agent.includes('function detectLegacyCopy()'));
  assert.ok(agent.includes('legacy_copy: detectLegacyCopy()'));
  const kiosksPage = read('apps/teacher/src/pages/admin/Kiosks.tsx');
  assert.ok(kiosksPage.includes('Old all-users copy — uninstall'));
  assert.ok(kiosksPage.includes('legacyCopyCount'));
});

test('import resume: unsaved universal preview persists and resumes with edits', () => {
  const preview = read('apps/teacher/src/components/ImportPreview.tsx');
  assert.ok(preview.includes('proctify-import-preview-${kind}'), 'per-kind stored preview');
  assert.ok(preview.includes('localStorage.setItem(storageKey'), 'rows+edits persisted');
  assert.ok(preview.includes('Resumed your unsaved'), 'resume is visible, not silent');
  assert.ok(preview.includes('Discard resumed import'), 'teacher can discard it');
  assert.ok(preview.includes('clearStoredPreview();'), 'cleared on cancel/new file');
  assert.ok(preview.includes('7 * 24 * 60 * 60 * 1000'), 'stale previews expire');
});

test('CCTV retry already handled: crash restart, resume retry, camera reconnect', () => {
  const detector = read('services/backend/src/utils/nativeDetector.js');
  assert.ok(detector.includes('function scheduleRestart()'), 'crash auto-restart with backoff');
  assert.ok(detector.includes('restartCount = 0'), 'restart budget resets after healthy run');
  const cctv = read('services/backend/src/routes/cctv.js');
  assert.ok(cctv.includes('retrying in 60s'), 'auto-resume retries until detection is up');
  const py = read('services/detector/proctify_detector.py');
  assert.ok(py.includes('backoff = min(backoff * 2, 15)'), 'offline camera reconnect backoff');
});
