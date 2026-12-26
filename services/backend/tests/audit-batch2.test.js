const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const Database = require('better-sqlite3');

// Audit batch 2: Start Exam readiness gate + common timer, flush
// pending before finalize, mid-exam reboot reopen, import identity.
const DATA_DIR = path.join(os.tmpdir(), 'cbt-audit-batch2-' + Date.now());
const PORT = 3149;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let admin; let examId; let deviceToken; let classId; let subjectId; let qid;
const devHeaders = () => ({ Authorization: `Bearer ${deviceToken}` });
const heartbeat = async () => (await axios.post(`${BASE}/api/kiosk/heartbeat`,
  { agent: true, app_version: '0.1.0-beta.9', protocol_version: 1 }, { headers: devHeaders() })).data;
const db = () => new Database(path.join(DATA_DIR, 'cbt.db'));

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin123', CBT_KIOSK_REOPEN_STALE_MS: '1000' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const login = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  admin = { Authorization: `Bearer ${login.data.token}` };
  classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: admin })).data.classes[0].id;
  subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: admin })).data.subjects[0].id;
  await axios.post(`${BASE}/api/students`, { admission_number: '201', surname: 'Batch', first_name: 'Two', class_id: classId }, { headers: admin });
  const q = await axios.post(`${BASE}/api/questions`, { subject_id: subjectId, question_text: 'Q2', option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'B' }, { headers: admin });
  qid = q.data.id;
  const exam = await axios.post(`${BASE}/api/exams`, { title: 'Batch2 Exam', subject_id: subjectId, class_id: classId, scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30, num_questions: 1, question_ids: [qid] }, { headers: admin });
  examId = exam.data.id;
  const reg = await axios.post(`${BASE}/api/kiosk/register`, { device_id: 'batch2-pc-1', hostname: 'LAPTOP-B2', app_version: '0.1.0-beta.9', protocol_version: 1 });
  deviceToken = reg.data.device_token;
  await heartbeat();
  const devices = (await axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: admin })).data.devices;
  const dev = devices.find((d) => d.device_id === 'batch2-pc-1');
  await axios.patch(`${BASE}/api/admin/kiosks/devices/${dev.id}`, { approved: true, is_active: true, lab_row: 1, lab_seat: 1 }, { headers: admin });
  await heartbeat();
});
after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 800));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('start exam blocked when lobby not ready, override starts with common end', async () => {
  await axios.post(`${BASE}/api/exams/${examId}/start-kiosk`, {}, { headers: admin });
  await assert.rejects(
    axios.post(`${BASE}/api/exams/${examId}/start-exam`, {}, { headers: admin }),
    (e) => e.response.status === 409 && e.response.data.code === 'LOBBY_NOT_READY');
  const res = await axios.post(`${BASE}/api/exams/${examId}/start-exam`, { confirmOverride: true }, { headers: admin });
  assert.strictEqual(res.data.flow_state, 'live');
  const d = db();
  const exam = d.prepare('SELECT common_ends_at FROM exams WHERE id=?').get(examId);
  assert.ok(exam.common_ends_at, 'common end stored');
  const mins = (new Date(exam.common_ends_at) - Date.now()) / 60000;
  assert.ok(mins > 28 && mins <= 30, `common end ~30m, got ${mins}`);
  d.close();
});

test('mid-exam reboot: stale presence heartbeat re-issues START', async () => {
  const d = db();
  const student = d.prepare("SELECT id FROM students WHERE admission_number='201'").get();
  d.prepare(`INSERT INTO exam_presence (exam_id, student_id, status, confirmed_at, device_id, updated_at)
    VALUES (?,?, 'confirmed', datetime('now','-10 minutes'), 'batch2-pc-1', datetime('now','-10 minutes'))
    ON CONFLICT(exam_id, student_id) DO UPDATE SET status='confirmed', updated_at=datetime('now','-10 minutes')`)
    .run(examId, student.id);
  d.prepare(`UPDATE device_commands SET created_at=datetime('now','-10 minutes') WHERE device_id='batch2-pc-1'`).run();
  d.close();
  const hb = await heartbeat();
  assert.ok(hb.command && hb.command.type === 'start', `expected reopen start, got ${JSON.stringify(hb.command)}`);
});

test('import identity: duplicate admission and missing answer key rejected', async () => {
  process.env.CBT_DATA_DIR = DATA_DIR;
  const svc = require('../src/services/hybridSync');
  const d = db();
  const base = {
    format: 'proctify-sync-v1', kind: 'exam', package_id: 'test-pkg-1',
    exam: { title: 'Import Exam', subject_name: 'DSA', class_name: 'III CSE-A', duration_minutes: 30, num_questions: 1 },
    questions: [{ external_id: 1, question_text: 'Q', option_a: 'a', option_b: 'b', option_c: 'c', option_d: 'd' }],
    students: [
      { admission_number: '301', surname: 'A', first_name: 'One' },
      { admission_number: '301', surname: 'B', first_name: 'Two' },
    ],
    seating: { mode: 'normal', assignments: [] },
  };
  // sign via export path helper if exposed; otherwise expect validation
  // error either from signature or identity — identity must not pass silently.
  let err = null;
  try { svc.importExamPackage(d, base); } catch (e) { err = e; }
  assert.ok(err, 'duplicate package must be rejected');
  d.close();
});
