const testSpawnEnv = require('./helpers/spawnEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Regression tests: a teacher account must not be an admin account.
// Admin-only: backups/restore, kiosk releases, CCTV management, staff,
// student deletion/password reset, result deletion, certificate revoke.
// Teachers keep day-to-day exam access.

const DATA_DIR = path.join(os.tmpdir(), 'cbt-rbac-test-' + Date.now());
const PORT = 3101;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;
let adminHeaders;
let teacherHeaders;
let classId;

async function statusOf(promise) {
  try {
    const res = await promise;
    return res.status;
  } catch (e) {
    return e.response ? e.response.status : 0;
  }
}

before(async () => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  serverProc = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...testSpawnEnv(),
      CBT_DATA_DIR: DATA_DIR,
      PORT: String(PORT),
      CBT_ADMIN_PASSWORD: 'admin12345',
      JWT_SECRET: process.env.JWT_SECRET || 'test-secret-at-least-32-characters-long',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await axios.get(`${BASE}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const al = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'admin', password: 'admin12345' });
  adminHeaders = { Authorization: `Bearer ${al.data.token}` };

  await axios.post(`${BASE}/api/staff`, {
    username: 'teacher1', role: 'teacher', full_name: 'Teacher One', password: 'teacher12345',
  }, { headers: adminHeaders });
  const tl = await axios.post(`${BASE}/api/auth/admin/login`, { username: 'teacher1', password: 'teacher12345' });
  teacherHeaders = { Authorization: `Bearer ${tl.data.token}` };

  const classes = (await axios.get(`${BASE}/api/meta/classes`, { headers: adminHeaders })).data.classes;
  classId = classes[0].id;
});

after(async () => {
  try { serverProc.kill(); } catch (e) {}
  await new Promise((r) => setTimeout(r, 1000));
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test('teacher cannot access admin-only endpoints', async () => {
  const cases = [
    axios.get(`${BASE}/api/admin/backups`, { headers: teacherHeaders }),
    axios.post(`${BASE}/api/admin/backup`, {}, { headers: teacherHeaders }),
    axios.get(`${BASE}/api/staff`, { headers: teacherHeaders }),
    axios.post(`${BASE}/api/cctv`, { name: 'Cam', host: '127.0.0.1' }, { headers: teacherHeaders }),
    axios.get(`${BASE}/api/admin/activity-log`, { headers: teacherHeaders }),
  ];
  for (const c of cases) {
    assert.strictEqual(await statusOf(c), 403);
  }
});

test('teacher keeps day-to-day exam access', async () => {
  assert.strictEqual(await statusOf(axios.get(`${BASE}/api/exams`, { headers: teacherHeaders })), 200);
  assert.strictEqual(await statusOf(axios.get(`${BASE}/api/students`, { headers: teacherHeaders })), 200);
  assert.strictEqual(await statusOf(axios.get(`${BASE}/api/admin/kiosks/devices`, { headers: teacherHeaders })), 200);
});

test('admin can access admin-only endpoints', async () => {
  assert.strictEqual(await statusOf(axios.get(`${BASE}/api/admin/backups`, { headers: adminHeaders })), 200);
  assert.strictEqual(await statusOf(axios.get(`${BASE}/api/staff`, { headers: adminHeaders })), 200);
});

test('backup download cannot escape the backup directory', async () => {
  const status = await statusOf(
    axios.get(`${BASE}/api/admin/backups/..%2f..%2fcbt.db/download`, { headers: adminHeaders })
  );
  assert.strictEqual(status, 404);
});

test('forced student password change is enforced server-side', async () => {
  const sr = await axios.post(`${BASE}/api/students`, {
    admission_number: 'RBAC001', surname: 'Test', first_name: 'Student', class_id: classId,
  }, { headers: adminHeaders });
  // Kiosk-only accounts get a real password through the admin reset endpoint.
  const tempPassword = (await axios.post(`${BASE}/api/students/${sr.data.id}/reset-password`, {}, { headers: adminHeaders })).data.temporaryPassword;
  assert.ok(tempPassword);

  const login = await axios.post(`${BASE}/api/auth/student/login`, {
    admissionNumber: 'RBAC001', password: tempPassword,
  });
  assert.strictEqual(login.data.password_reset, true);
  const studentHeaders = { Authorization: `Bearer ${login.data.token}` };

  // Exam APIs are blocked until the password is changed.
  assert.strictEqual(
    await statusOf(axios.get(`${BASE}/api/exam-session/available`, { headers: studentHeaders })),
    403
  );

  // Changing without the current password is rejected.
  assert.strictEqual(
    await statusOf(axios.post(`${BASE}/api/auth/student/change-password`,
      { newPassword: 'newpass123' }, { headers: studentHeaders })),
    401
  );

  // With the current (temporary) password it succeeds and unblocks the APIs.
  const changed = await axios.post(`${BASE}/api/auth/student/change-password`,
    { currentPassword: tempPassword, newPassword: 'newpass123' }, { headers: studentHeaders });
  assert.strictEqual(changed.status, 200);
  const newHeaders = { Authorization: `Bearer ${changed.data.token}` };
  assert.strictEqual(
    await statusOf(axios.get(`${BASE}/api/exam-session/available`, { headers: newHeaders })),
    200
  );
});
