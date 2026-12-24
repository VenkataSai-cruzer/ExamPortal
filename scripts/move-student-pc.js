#!/usr/bin/env node
// Interim "move student to a spare PC" helper (no repo code changes).
//
// Staff flow this implements:
//   1. Reassign a seated student to a spare, approved kiosk PC via the
//      audited backend endpoint (POST /api/admin/seating/plans/:id/reassign).
//   2. Queue a START_KIOSK device command for that one spare PC. The server
//      delivers pending commands the moment the device's background agent
//      (re)connects, so restarting the agent (tray -> Exit, then relaunch) or
//      rebooting that PC opens the kiosk with a fresh assignment token.
//   3. The student logs in on the spare PC with their admission number and
//      their exam password; the server resumes the same attempt with answers
//      and server-authoritative timer intact.
//
// Usage (interactive if args omitted):
//   node scripts/move-student-pc.js                          # guided prompts
//   node scripts/move-student-pc.js list [examId]            # seats + free PCs
//   node scripts/move-student-pc.js <admissionNumber> <spareDeviceIdOrHostname>
//
// Env: ADMIN_USER (default admin), ADMIN_PASS / CBT_ADMIN_PASSWORD,
//      EXAMPORTAL_URL (default https://127.0.0.1:3000).

const fs = require('fs');
const path = require('path');
const https = require('https');
const readline = require('readline');

const ROOT = path.join(__dirname, '..');
const BACKEND = path.join(ROOT, 'services', 'backend');
const ENV_FILE = path.join(BACKEND, '.env');

// ---- backend/.env parsing (JWT-independent; password + data dir) ----
const env = {};
for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2];
}
const BASE = (process.env.EXAMPORTAL_URL
  || (env.CBT_TLS_CERT_FILE ? 'https' : 'http') + '://127.0.0.1:' + (env.PORT || '3000')).replace(/\/+$/, '');
const ADMIN_USER = process.env.ADMIN_USER || env.CBT_ADMIN_USERNAME || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || process.env.CBT_ADMIN_PASSWORD || env.CBT_ADMIN_PASSWORD || '';
const DATA_DIR = env.CBT_DATA_DIR || path.join(BACKEND, 'data');
const DB_PATH = path.join(DATA_DIR, 'cbt.db');

const Database = require(path.join(BACKEND, 'node_modules', 'better-sqlite3'));
const db = new Database(DB_PATH);

// ---- HTTPS helper that tolerates the self-signed LAN cert ----
function request(method, urlPath, body, token) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE);
    const req = https.request({
      method, hostname: u.hostname, port: u.port || 443, path: urlPath,
      rejectUnauthorized: false, // self-signed LAN certificate
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let data = {};
        try { data = JSON.parse(raw); } catch (e) {}
        resolve({ status: res.statusCode, data });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((r) => rl.question(q, (a) => { rl.close(); r((a || '').trim()); }));
}

async function adminLogin() {
  if (!ADMIN_PASS) throw new Error('Admin password missing: set ADMIN_PASS or CBT_ADMIN_PASSWORD in backend/.env.');
  const r = await request('POST', '/api/auth/admin/login', { username: ADMIN_USER, password: ADMIN_PASS });
  if (r.status !== 200 || !r.data.token) throw new Error('Admin login failed: ' + JSON.stringify(r.data));
  return r.data.token;
}

function latestLockedPlanForStudent(studentId) {
  return db.prepare(`
    SELECT sp.id AS plan_id, sp.exam_id, sp.status, sa.device_id AS current_device
    FROM seating_assignments sa JOIN seating_plans sp ON sp.id = sa.plan_id
    WHERE sa.student_id = ? AND sp.status = 'locked'
    ORDER BY sp.id DESC LIMIT 1`).get(studentId);
}

function listSeats(examId) {
  const plans = examId
    ? db.prepare(`SELECT * FROM seating_plans WHERE exam_id = ? ORDER BY id DESC`).all(examId)
    : db.prepare(`SELECT * FROM seating_plans ORDER BY id DESC LIMIT 10`).all();
  for (const p of plans) {
    console.log(`\nPlan #${p.id} exam=${p.exam_id} mode=${p.mode} status=${p.status}`);
    const rows = db.prepare(`
      SELECT sa.device_id, s.admission_number, s.surname, s.first_name
      FROM seating_assignments sa JOIN students s ON s.id = sa.student_id
      WHERE sa.plan_id = ? ORDER BY sa.seat_position`).all(p.id);
    for (const r of rows) console.log(`  ${r.admission_number.padEnd(16)} ${String(r.device_id).padEnd(34)} ${r.surname} ${r.first_name}`);
    if (p.status === 'locked') {
      const seated = new Set(rows.map((r) => r.device_id));
      const free = db.prepare(`SELECT device_id, hostname FROM kiosk_devices WHERE approved = 1 AND is_active = 1`).all()
        .filter((d) => !seated.has(d.device_id));
      console.log(`  Spare PCs (approved, active, unseated): ${free.length}`);
      for (const d of free.slice(0, 12)) console.log(`    ${d.device_id}  (${d.hostname || 'no hostname'})`);
      if (free.length > 12) console.log(`    ... ${free.length - 12} more`);
    }
  }
  if (!plans.length) console.log('No seating plans found.');
}

async function move(admission, target) {
  const student = db.prepare('SELECT * FROM students WHERE admission_number = ?').get(String(admission).trim());
  if (!student) throw new Error(`No student with admission number ${admission}.`);
  const plan = latestLockedPlanForStudent(student.id);
  if (!plan) throw new Error(`No locked seating plan found containing ${admission}.`);
  const dev = db.prepare(
    'SELECT * FROM kiosk_devices WHERE device_id = ? OR hostname = ? OR device_label = ?').get(target, target, target);
  if (!dev) throw new Error(`No kiosk PC matches "${target}". Run "list" to see device ids/hostnames.`);
  if (!dev.approved || !dev.is_active) throw new Error(`PC ${dev.device_id} is not approved/active. Approve it in the Kiosks page first.`);
  const clash = db.prepare(
    'SELECT * FROM seating_assignments WHERE plan_id = ? AND device_id = ?').get(plan.plan_id, dev.device_id);
  if (clash && clash.student_id !== student.id) {
    throw new Error(`Spare PC ${dev.device_id} is already seated to another student in this plan.`);
  }

  console.log(`Moving ${student.admission_number} (${student.surname} ${student.first_name})`);
  console.log(`  from PC: ${plan.current_device}`);
  console.log(`  to PC:   ${dev.device_id} (${dev.hostname || 'no hostname'})`);
  console.log(`  plan #${plan.plan_id}, exam #${plan.exam_id}`);
  const ok = await ask('Proceed? type YES to confirm: ');
  if (ok.toUpperCase() !== 'YES') { console.log('Cancelled. Nothing changed.'); return; }

  const token = await adminLogin();
  const r = await request('POST', `/api/admin/seating/plans/${plan.plan_id}/reassign`,
    { student_id: student.id, new_device_id: dev.device_id }, token);
  if (r.status !== 200) throw new Error('Reassign failed: ' + JSON.stringify(r.data));

  const payload = JSON.stringify({ examId: plan.exam_id, admissionNumber: student.admission_number, viaMoveHelper: true });
  const ins = db.prepare(
    `INSERT INTO device_commands (device_id, command, payload, status) VALUES (?,?,?, 'sent')`)
    .run(dev.device_id, 'START_KIOSK', payload);
  console.log(`Reassigned (audited) and queued START_KIOSK command #${ins.lastInsertRowid} for ${dev.device_id}.`);

  console.log('\nNow on the spare PC:');
  console.log('  1. Restart its background kiosk agent (tray icon -> Exit, then relaunch "ExamPortal Kiosk Agent"),');
  console.log('     or simply reboot that PC.');
  console.log('  2. The kiosk opens by itself on that PC for this student.');
  console.log('  3. The student logs in with their admission number and exam password;');
  console.log('     their answers and remaining time resume exactly where they left off.');
}

async function main() {
  const [, , cmd, arg2] = process.argv;
  console.log(`ExamPortal — move student to spare PC (${BASE})`);
  try {
    if (cmd === 'list') return listSeats(arg2 ? Number(arg2) : undefined);
    const admission = cmd || await ask('Student admission number: ');
    const target = arg2 || await ask('Spare PC device id or hostname: ');
    if (!admission || !target) throw new Error('Both admission number and spare PC are required.');
    await move(admission, target);
  } catch (e) {
    console.error('ERROR:', e.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
main();
