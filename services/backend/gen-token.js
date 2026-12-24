// Home test token generator — creates a real assignment token directly
// without needing a live kiosk agent sending heartbeats.
// Run from backend/ : node gen-token.js
const crypto = require('crypto');
const path = require('path');
const D = require('./node_modules/better-sqlite3');
const jwt = require('./node_modules/jsonwebtoken');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
const DEVICE_ID = 'home-test-virtual-01';
const HOSTNAME = 'HomeTestPC';
const EXAM_ID = 22; // DSA Mid-1 — III CSE
const STUDENT_ADM = '22B91A0506'; // Ananya Iyer

const db = new D(process.env.CBT_DATA_DIR + '/cbt.db');

// 1. Ensure virtual device exists and is approved/active
let dev = db.prepare('SELECT * FROM kiosk_devices WHERE device_id=?').get(DEVICE_ID);
if (!dev) {
  const token = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  db.prepare(`INSERT INTO kiosk_devices (device_id, hostname, device_token, registration_status, approved, is_active, last_heartbeat)
    VALUES (?,?,?,'registered',1,1,datetime('now'))`).run(DEVICE_ID, HOSTNAME, hash);
  console.log('Virtual device created');
} else {
  db.prepare(`UPDATE kiosk_devices SET approved=1, is_active=1, last_heartbeat=datetime('now') WHERE device_id=?`).run(DEVICE_ID);
  console.log('Virtual device updated: approved + online');
}

// 2. Get student
const s = db.prepare('SELECT * FROM students WHERE admission_number=?').get(STUDENT_ADM);
if (!s) { console.error('Student not found:', STUDENT_ADM); db.close(); process.exit(1); }
console.log(`Student: ${s.first_name} ${s.surname} (${s.admission_number}) class_id=${s.class_id}`);

// 3. Check exam exists and is published
const exam = db.prepare('SELECT * FROM exams WHERE id=?').get(EXAM_ID);
if (!exam || !exam.is_published) { console.error('Exam not found or not published'); db.close(); process.exit(1); }
console.log(`Exam: #${exam.id} "${exam.title}" class_id=${exam.class_id}`);

// 4. Clean old seating plans and sessions for this exam+device
db.prepare("UPDATE device_sessions SET status='expired' WHERE device_id=? AND exam_id=?").run(DEVICE_ID, EXAM_ID);
const oldPlans = db.prepare('SELECT id FROM seating_plans WHERE exam_id=?').all(EXAM_ID);
oldPlans.forEach(p => {
  db.prepare('DELETE FROM seating_assignments WHERE plan_id=?').run(p.id);
  db.prepare('DELETE FROM seating_plans WHERE id=?').run(p.id);
});

// 5. Create locked seating plan
const planRes = db.prepare(`INSERT INTO seating_plans (exam_id, mode, status, generated_by, locked_by, locked_at)
  VALUES (?,'normal','locked',1,1,datetime('now'))`).run(EXAM_ID);
db.prepare('INSERT INTO seating_assignments (plan_id, student_id, device_id, seat_position) VALUES (?,?,?,1)')
  .run(planRes.lastInsertRowid, s.id, DEVICE_ID);
console.log('Seating plan created and locked: #' + planRes.lastInsertRowid);

// 6. Generate assignment token directly (same logic as kioskLaunch.js)
const nonce = crypto.randomBytes(16).toString('hex');
const token = jwt.sign(
  { deviceId: DEVICE_ID, studentId: s.id, examId: EXAM_ID, nonce },
  JWT_SECRET, { expiresIn: '4h' }
);
const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
const expiresAt = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();

db.prepare(`INSERT INTO device_sessions (device_id, exam_id, student_id, assignment_token, status, expires_at, created_by)
  VALUES (?,?,?,?,'pending',?,1)`).run(DEVICE_ID, EXAM_ID, s.id, tokenHash, expiresAt);

db.close();

console.log('\n=== HOME TEST READY ===');
console.log(`Student : ${s.first_name} ${s.surname} (${s.admission_number})`);
console.log(`Exam    : #${exam.id} ${exam.title}`);
console.log('');
console.log('Open in browser (this PC):');
console.log(`  https://localhost:${PORT}/student-app/#/student/login?at=${token}`);
console.log('');
console.log('Open on phone / second device (same Wi-Fi):');
console.log(`  https://192.168.29.40:${PORT}/student-app/#/student/login?at=${token}`);
console.log('');
console.log('Expected: spinner → Ananya Iyer name → Start Exam button');
console.log('To test a different student or exam, edit EXAM_ID / STUDENT_ADM at the top.');
