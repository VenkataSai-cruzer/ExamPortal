const axios = require('axios');
const fs = require('fs');
const BASE = 'http://127.0.0.1:3000';

async function main() {
  const state = JSON.parse(fs.readFileSync('recovery-test-state.json', 'utf8'));
  const headers = { Authorization: 'Bearer ' + state.token };

  // Student tries to access CCTV cameras - should fail
  try {
    await axios.get(BASE + '/api/cctv/cameras', { headers });
    console.log('CCTV cameras: ACCESSIBLE (FAIL - should be blocked)');
  } catch (err) {
    console.log('CCTV cameras: BLOCKED (' + (err.response ? err.response.status : err.message) + ') - PASS');
  }

  // Student tries to access staff list - should fail
  try {
    await axios.get(BASE + '/api/staff', { headers });
    console.log('Staff list: ACCESSIBLE (FAIL - should be blocked)');
  } catch (err) {
    console.log('Staff list: BLOCKED (' + (err.response ? err.response.status : err.message) + ') - PASS');
  }

  // Admin login and access CCTV - should work (or at least not 403)
  const adminLogin = await axios.post(BASE + '/api/auth/admin/login', { username: 'admin', password: 'admin123' });
  const adminToken = adminLogin.data.token;
  const adminHeaders = { Authorization: 'Bearer ' + adminToken };
  try {
    const res = await axios.get(BASE + '/api/cctv/cameras', { headers: adminHeaders });
    console.log('Admin CCTV access: OK (' + res.status + ')');
  } catch (err) {
    console.log('Admin CCTV access: ' + (err.response ? err.response.status : err.message));
  }

  // Teacher permission test
  // Create a teacher
  const createRes = await axios.post(BASE + '/api/staff', {
    username: 'testteacher',
    role: 'teacher',
    full_name: 'Test Teacher',
  }, { headers: adminHeaders });
  const teacherPwd = createRes.data.temporaryPassword;
  console.log('Created teacher with password:', teacherPwd);

  // Teacher login
  const teacherLogin = await axios.post(BASE + '/api/auth/admin/login', {
    username: 'testteacher',
    password: teacherPwd,
  });
  const teacherToken = teacherLogin.data.token;
  const teacherHeaders = { Authorization: 'Bearer ' + teacherToken };

  // Teacher tries to create staff - should fail
  try {
    await axios.post(BASE + '/api/staff', { username: 'another', role: 'teacher' }, { headers: teacherHeaders });
    console.log('Teacher create staff: ALLOWED (FAIL - should be blocked)');
  } catch (err) {
    console.log('Teacher create staff: BLOCKED (' + (err.response ? err.response.status : err.message) + ') - PASS');
  }

  // Teacher tries to access CCTV - should work (staff access)
  try {
    await axios.get(BASE + '/api/cctv/cameras', { headers: teacherHeaders });
    console.log('Teacher CCTV access: OK');
  } catch (err) {
    console.log('Teacher CCTV access: ' + (err.response ? err.response.status : err.message));
  }

  // Clean up teacher
  const staffList = await axios.get(BASE + '/api/staff', { headers: adminHeaders });
  const teacher = staffList.data.staff.find(s => s.username === 'testteacher');
  if (teacher) {
    await axios.delete(BASE + '/api/staff/' + teacher.id, { headers: adminHeaders });
    console.log('Cleaned up test teacher');
  }
}

main().catch(err => console.error('Error:', err.response ? err.response.data : err.message));
