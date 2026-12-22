const https = require('https');
const D = require('./node_modules/better-sqlite3');
const jwt = require('./node_modules/jsonwebtoken');
const crypto = require('crypto');
require('dotenv').config();

const PORT = process.env.PORT || 3000;
const db = new D(process.env.CBT_DATA_DIR + '/cbt.db');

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
  const s = db.prepare("SELECT * FROM students WHERE admission_number='22B91A0506'").get();
  const sess = db.prepare("SELECT * FROM device_sessions WHERE student_id=? ORDER BY id DESC LIMIT 1").get(s.id);
  console.log('latest session:', JSON.stringify({ id: sess?.id, exam_id: sess?.exam_id, status: sess?.status, expires: sess?.expires_at }));

  // Build a valid student token matching what loginWithToken stored
  const token = jwt.sign(
    { id: s.id, role: 'student', admissionNumber: s.admission_number,
      deviceId: 'home-test-virtual-01', examId: 22, deviceSessionId: sess?.id },
    process.env.JWT_SECRET, { expiresIn: '4h' }
  );
  // Store it as active_token
  db.prepare('UPDATE students SET active_token=? WHERE id=?').run(
    crypto.createHash('sha256').update(token).digest('hex'), s.id
  );
  console.log('token stored as active_token');

  // Check /me
  const me = await req('GET', '/api/auth/student/me', null, token);
  console.log('/me status:', me.status, 'admission:', me.data.student?.admission_number);

  // Check available
  const avail = await req('GET', '/api/exam-session/available', null, token);
  console.log('/available status:', avail.status);
  console.log('/available data:', JSON.stringify(avail.data));

  // Direct DB check
  const exams = db.prepare('SELECT id, title, is_published, is_released, class_id FROM exams WHERE is_published=1 AND (class_id IS NULL OR class_id=?)').all(s.class_id);
  console.log('DB exams for class', s.class_id, ':', exams.map(e => `#${e.id} published=${e.is_published} released=${e.is_released}`).join(', '));

  db.close();
}
main().catch(e => { console.error(e.message); db.close(); });
