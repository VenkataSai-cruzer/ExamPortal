const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', '..', '..', p), 'utf8');

test('agent launch env strips ELECTRON_RUN_AS_NODE (Windows kiosk never opened)', () => {
  const agent = read('services/kiosk-agent/agent.js');
  assert.match(agent, /delete env\.ELECTRON_RUN_AS_NODE/);
  assert.match(agent, /const launchEnv = kioskLaunchEnv\(\)/);
  assert.match(agent, /spawn\(KIOSK_EXE, \['--stop-kiosk'\][^)]*env: kioskLaunchEnv\(\)/);
  assert.match(agent, /Kiosk launcher exited with code/);
});

test('teacher launch result times out to need-attention, live flags unopened kiosk', () => {
  const exams = read('apps/teacher/src/pages/admin/Exams.tsx');
  assert.match(exams, /Kiosk did not open within 20s/);
  assert.match(exams, /status: 'attention'/);
  const live = read('services/backend/src/routes/live.js');
  assert.match(live, /Kiosk did not open within 20s/);
});

test('kiosk lobby shows only bound exam/device assignment', () => {
  const s = read('services/backend/src/routes/examSession.js');
  assert.match(s, /const binding = getDeviceBinding\(req\);/);
  assert.match(s, /filter\(\(e\) => !binding \|\| e\.id === binding\.examId\)/);
  assert.match(s, /sa\.device_id = \?/);
});
