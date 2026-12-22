const D = require('./node_modules/better-sqlite3');
const db = new D('C:/cbt-data/cbt.db');

// 1. Force virtual device online and approved
db.prepare("UPDATE kiosk_devices SET last_heartbeat=datetime('now'), approved=1, is_active=1 WHERE device_id='home-test-virtual-01'").run();
const dev = db.prepare("SELECT device_id, approved, is_active, last_heartbeat FROM kiosk_devices WHERE device_id='home-test-virtual-01'").get();
console.log('device:', JSON.stringify(dev));

// 2. Expire all old sessions for this device
db.prepare("UPDATE device_sessions SET status='expired' WHERE device_id='home-test-virtual-01'").run();

// 3. Delete old seating plans for exams 22 and 23
const plans = db.prepare('SELECT id FROM seating_plans WHERE exam_id IN (22,23)').all();
plans.forEach(p => {
  db.prepare('DELETE FROM seating_assignments WHERE plan_id=?').run(p.id);
  db.prepare('DELETE FROM seating_plans WHERE id=?').run(p.id);
});
console.log('deleted old plans:', plans.length);

// 4. Check student
const s = db.prepare("SELECT id, admission_number, class_id, active FROM students WHERE admission_number='22B91A0506'").get();
console.log('student:', JSON.stringify(s));

db.close();
console.log('DB prepared. Now run: node gen-token.js');
