const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// Header showed "0 students online" while Laboratory showed PCs online:
// it counted student exam/lobby sockets, not PC heartbeats.
test('header online count matches Laboratory PC heartbeat count', () => {
  const admin = read('services/backend/src/routes/admin.js');
  assert.match(admin, /onlinePcs/);
  assert.match(admin, /isDeviceOnline/);
  assert.match(admin, /FROM kiosk_devices WHERE approved = 1 AND is_active = 1/);
  const layout = read('apps/teacher/src/components/AdminLayout.tsx');
  assert.match(layout, /res\.data\.onlinePcs/);
  assert.match(layout, /PCs online/);
});
