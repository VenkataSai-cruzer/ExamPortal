const test = require('node:test');
const assert = require('node:assert/strict');
const tracker = require('../src/utils/clientTracker');

test('online count dedupes sockets per student, prefers exam-aware socket', () => {
  tracker.addClient('s1', { studentId: 1, admissionNumber: 'A1' });
  tracker.addClient('s2', { studentId: 1, admissionNumber: 'A1', examTitle: 'DSA Test 1' });
  tracker.addClient('s3', { studentId: 2, admissionNumber: 'A2' });
  tracker.addClient('s4', { name: 'no-id' });
  try {
    assert.equal(tracker.getCount(), 2);
    const clients = tracker.getUniqueClients();
    assert.equal(clients.length, 2);
    assert.equal(clients.find((c) => c.studentId === 1).examTitle, 'DSA Test 1');
  } finally {
    ['s1', 's2', 's3', 's4'].forEach((id) => tracker.removeClient(id));
  }
  assert.equal(tracker.getCount(), 0);
});

test('online count dedupes numeric/string student ids', () => {
  tracker.addClient('t1', { studentId: 7 });
  tracker.addClient('t2', { studentId: '7', examTitle: 'Lobby' });
  try { assert.equal(tracker.getCount(), 1); } finally {
    ['t1', 't2'].forEach((id) => tracker.removeClient(id));
  }
});

test('lobby online window is the shared 20s everywhere', () => {
  const fs = require('fs'); const path = require('path');
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  assert.match(read('src/routes/kiosks.js'), /isDeviceOnline\(d\)/);
  // One definition: labReadiness imports the shared window from
  // labDevices (20s) instead of keeping its own copy.
  assert.match(read('src/utils/labDevices.js'), /ONLINE_WINDOW_MS = 20000/);
  assert.match(read('src/services/labReadiness.js'),
    /ONLINE_WINDOW_MS \} = require\('\.\.\/utils\/labDevices'\)/);
  const live = read('src/routes/live.js');
  assert.match(live, /online: new Set\(students\.filter/);
  assert.match(live, /'system_flagged'\]\.includes\(s\.presence_status\)\)\.length/);
});
