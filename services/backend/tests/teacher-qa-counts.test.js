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
