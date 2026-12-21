const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-access-'));
const PORT = 3103;
const BASE = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, CBT_DATA_DIR: DATA, PORT: String(PORT), CBT_ADMIN_PASSWORD: 'TestPassword123', JWT_SECRET: 'x'.repeat(40) };
const proc = spawn('node', ['src/server.js'], { cwd: path.join(process.cwd(), 'backend'), env, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitHealth() { for (let i = 0; i < 60; i++) { try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch (e) {} await sleep(250); } throw new Error('server did not start'); }
async function api(method, url, body, headers) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...(headers || {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch (e) { data = text; }
  return { status: res.status, data };
}
const results = [];
function record(name, pass, detail) { results.push({ name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'}: ${name}${detail ? ' - ' + detail : ''}`); }

(async () => {
  await waitHealth();
  const adminLogin = await api('POST', `${BASE}/api/auth/admin/login`, { username: 'admin', password: 'TestPassword123' });
  const HA = { Authorization: `Bearer ${adminLogin.data.token}` };
  record('Admin login', adminLogin.status === 200 && !!adminLogin.data.token, `status=${adminLogin.status}`);

  // Create teacher staff account
  const staffRes = await api('POST', `${BASE}/api/staff`, { username: 'teacher1', password: 'TeacherPass123', role: 'teacher', full_name: 'Teacher One' }, HA);
  record('Create teacher account', staffRes.status === 201 || staffRes.status === 200, `status=${staffRes.status}`);
  const teacherLogin = await api('POST', `${BASE}/api/auth/admin/login`, { username: 'teacher1', password: 'TeacherPass123' });
  record('Teacher login', teacherLogin.status === 200 && !!teacherLogin.data.token, `status=${teacherLogin.status}`);
  const HT = { Authorization: `Bearer ${teacherLogin.data.token}` };
  // Teacher can access admin exams list
  const teacherExams = await api('GET', `${BASE}/api/exams`, null, HT);
  record('Teacher accesses admin exams', teacherExams.status === 200, `status=${teacherExams.status}`);

  // Student creation
  const cls = await api('GET', `${BASE}/api/meta/classes`, null, HA);
  const classId = cls.data.classes[0].id;
  await api('POST', `${BASE}/api/students`, { admission_number: 'STU100', surname: 'S', first_name: 'Student', class_id: classId }, HA);
  const students = await api('GET', `${BASE}/api/students?search=STU100`, null, HA);
  const studentId = students.data.students[0].id;
  const resetRes = await api('POST', `${BASE}/api/students/${studentId}/reset-password`, {}, HA);
  const tempPw = resetRes.data.temporaryPassword;

  // Student browser login (no assignment token)
  const studentLogin = await api('POST', `${BASE}/api/auth/student/login`, { admissionNumber: 'STU100', password: tempPw });
  record('Student browser login (no token)', studentLogin.status === 200, `status=${studentLogin.status}`);
  const HS = { Authorization: `Bearer ${studentLogin.data.token}` };

  // Student browser exam access denied (no device binding)
  const avail = await api('GET', `${BASE}/api/exam-session/available`, null, HS);
  record('Student browser exam access denied', avail.status === 403, `status=${avail.status}`);
  const startAttempt = await api('POST', `${BASE}/api/exam-session/1/start`, null, HS);
  record('Student browser start attempt denied', startAttempt.status === 403, `status=${startAttempt.status}`);

  // Invalid assignment token
  const badAssignLogin = await api('POST', `${BASE}/api/auth/student/login`, { admissionNumber: 'STU100', password: tempPw, assignmentToken: 'invalid.token.here' });
  record('Invalid assignment token rejected', badAssignLogin.status === 403, `status=${badAssignLogin.status}`);

  // Device registration (unapproved)
  const deviceId = 'test-device-' + Date.now();
  const reg = await api('POST', `${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: 'labpc', device_label: 'labpc', app_version: '1.0', os_info: 'win' });
  record('Device registration (pending approval)', reg.status === 200 && reg.data.approved === false, `status=${reg.status} approved=${reg.data.approved}`);
  const deviceToken = reg.data.device_token;
  const HD = { Authorization: `Bearer ${deviceToken}` };
  // heartbeat works for unapproved device
  const hb = await api('POST', `${BASE}/api/kiosk/heartbeat`, { app_version: '1.0' }, HD);
  record('Unapproved device heartbeat allowed', hb.status === 200, `status=${hb.status}`);

  // Approve device via admin
  const kiosks = await api('GET', `${BASE}/api/admin/kiosks/devices`, null, HA);
    const devRow = (kiosks.data.devices || []).find((d) => d.device_id === deviceId);
  const approveRes = await api('PATCH', `${BASE}/api/admin/kiosks/devices/${devRow.id}`, { approved: 1, is_active: 1 }, HA);
  record('Device approval', approveRes.status === 200, `status=${approveRes.status}`);

  // Unapproved device cannot access exam via binding: create a device session manually? Instead verify getDeviceBinding rejects unapproved by checking a second unapproved device's exam access impossible without session.
  // Assignment token validation: a valid flow requires seating assignment; skip full flow but verify invalid token already tested.

  console.log('\n===== SUMMARY =====');
  const passed = results.filter((r) => r.pass).length;
  console.log(`Passed: ${passed}/${results.length}`);
  for (const r of results) if (!r.pass) console.log(`  FAIL: ${r.name} - ${r.detail}`);
  fs.writeFileSync(path.join(process.cwd(), 'tests/manual/access-separation-results.json'), JSON.stringify(results, null, 2));

  proc.kill();
  process.exit(results.every((r) => r.pass) ? 0 : 1);
})().catch((e) => { console.error('ERROR', e.stack || e.message); proc.kill(); process.exit(1); });
