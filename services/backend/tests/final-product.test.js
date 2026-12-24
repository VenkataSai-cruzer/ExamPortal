const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { dedupePackages } = require('../src/services/supabaseSync');
const DATA_DIR = path.join(os.tmpdir(), 'cbt-final-product-' + Date.now());
const PORT = 3197; const BASE = `http://127.0.0.1:${PORT}`;
let serverProc; let H; let subjectId; let classId; let qid;
before(async () => {
  serverProc = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...testSpawnEnv(), CBT_DATA_DIR: DATA_DIR, PORT: String(PORT), CBT_ADMIN_PASSWORD: 'admin123' }, stdio: 'ignore' });
  for (let i = 0; i < 40; i++) { try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  const al = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin123' });
  H = { Authorization: `Bearer ${al.data.token}` };
  classId = (await axios.get(`${BASE}/api/meta/classes`, { headers: H })).data.classes[0].id;
  subjectId = (await axios.get(`${BASE}/api/meta/subjects`, { headers: H })).data.subjects[0].id;
  qid = (await axios.post(`${BASE}/api/questions`, { subject_id: subjectId, question_text: 'Q?', option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A' }, { headers: H })).data.id;
});
after(async () => { try { serverProc.kill(); } catch {} await new Promise((r) => setTimeout(r, 500)); fs.rmSync(DATA_DIR, { recursive: true, force: true }); });

test('duplicate published package versions collapse to latest', () => {
  const rows = [
    { package_id: 'new', exam_draft_id: 'e1', title: 'DSA' },
    { package_id: 'old', exam_draft_id: 'e1', title: 'DSA' },
    { package_id: 'other', exam_draft_id: 'e2', title: 'OS' },
  ];
  assert.deepStrictEqual(dedupePackages(rows).map((r) => r.package_id), ['new', 'other']);
});
test('pool-0 and pool-too-small exams are rejected at create', async () => {
  for (const body of [
    { title: 'Empty', subject_id: subjectId, class_id: classId, duration_minutes: 30, num_questions: 1, question_ids: [] },
    { title: 'Too many', subject_id: subjectId, class_id: classId, duration_minutes: 30, num_questions: 20, question_ids: [qid], question_delivery: 'random' },
  ]) {
    const r = await axios.post(`${BASE}/api/exams`, body, { headers: H, validateStatus: () => true });
    assert.strictEqual(r.status, 400, JSON.stringify(r.data));
    assert.match(r.data.error, /pool|questions/i);
  }
});
test('update cannot empty the pool', async () => {
  const created = await axios.post(`${BASE}/api/exams`, { title: 'Valid', subject_id: subjectId, class_id: classId, duration_minutes: 30, num_questions: 1, question_ids: [qid] }, { headers: H });
  const r = await axios.put(`${BASE}/api/exams/${created.data.id}`, { question_ids: [] }, { headers: H, validateStatus: () => true });
  assert.strictEqual(r.status, 400);
});
test('one-click detector setup route exists and is faculty-scoped', async () => {
  const anon = await axios.post(`${BASE}/api/cctv/native/setup`, {}, { validateStatus: () => true });
  assert.ok([401, 403].includes(anon.status));
});
