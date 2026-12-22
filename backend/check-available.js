// Check why available exams returns empty for the student token
const https = require('https');
const D = require('./node_modules/better-sqlite3');
require('dotenv').config();

const PORT = process.env.PORT || 3000;
const db = new D('C:/cbt-data/cbt.db');

function req(method, p, body, token) {
  return new Promise((resolve, reject) => {
    const r = https.request({
      method, hostname: '127.0.0.1', port: PORT, path: p,
      rejectUnauthorized: false,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { try { resolve({ status: res.statusCode, data: JSON.parse(d) }); } catch { resolve({ status: res.statusCode, data: d }); } });
    });
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}

async function main() {
  // 1. Check student in DB
  const s = db.prepare("SELECT id, admission_number, class_id, active, active_token FROM students WHERE admission_number='22B91A0506'").get();
  console.log('student class_id:', s.class_id, 'active:', s.active, 'has_token:', !!s.active_token);

  // 2. Check exams for class 8 directly in DB
  const exams = db.prepare('SELECT id, title, is_published, is_released, class_id FROM exams WHERE is_published=1 AND (class_id IS NULL OR class_id=?)').all(s.class_id);
  console.log('exams in DB for class', s.class_id, ':', JSON.stringify(exams.map(e => ({ id: e.id, title: e.title, is_published: e.is_published, is_released: e.is_released }))));

  // 3. Get latest device session
  const sess = db.prepare("SELECT * FROM device_sessions WHERE device_id='home-test-virtual-01' ORDER BY id DESC LIMIT 1").get();
  console.log('session:', JSON.stringify({ id: sess?.id, exam_id: sess?.exam_id, status: sess?.status, student_id: sess?.student_id, expires_at: sess?.expires_at }));

  // 4. Login as student with assignment token from latest session
  const admin = (await req('POST', '/api/auth/admin/login', { username: 'admin', password: process.env.CBT_ADMIN_PASSWORD })).data.token;
  
  // Start kiosk again to get fresh token
  const latestPlan = db.prepare('SELECT id FROM seating_plans WHERE exam_id=22 ORDER BY id DESC LIMIT 1').get();
  console.log('latest plan:', latestPlan?.id);

  if (!latestPlan) { console.log('NO PLAN'); db.close(); return; }

  const start = await req('POST', '/api/admin/kiosks/start', { examId: 22, planId: latestPlan.id }, admin);
  const result = (start.data.results || []).find(r => r.deviceId === 'home-test-virtual-01');
  console.log('kiosk start result:', JSON.stringify(result ? { status: result.status, reason: result.reason, hasToken: !!result.assignmentToken } : start.data));

  if (!result?.assignmentToken) { db.close(); return; }

  // Login as student
  const stuLogin = await req('POST', '/api/auth/student/login', { assignmentToken: result.assignmentToken });
  console.log('student login status:', stuLogin.status, 'error:', stuLogin.data.error, 'hasToken:', !!stuLogin.data.token);

  if (!stuLogin.data.token) { db.close(); return; }

  // Check available
  const avail = await req('GET', '/api/exam-session/available', null, stuLogin.data.token);
  console.log('available response status:', avail.status);
  console.log('available exams:', JSON.stringify(avail.data));

  console.log('\n=== FRESH URL ===');
  console.log(`https://localhost:${PORT}/student-app/#/student/login?at=${result.assignmentToken}`);

  db.close();
}
main().catch(e => { console.error('ERROR:', e.message); db.close(); process.exit(1); });
