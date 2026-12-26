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
  // Auto-retry window first; need-attention only after retries, and a
  // sent command never rewrites the sent count to 0.
  assert.match(exams, /Kiosk did not open after automatic retries/);
  assert.match(exams, /status: 'attention', sentOnce: true/);
  const live = read('services/backend/src/routes/live.js');
  assert.match(live, /Kiosk did not open within 20s — Teacher is retrying automatically/);
});

test('kiosk lobby shows only bound exam/device assignment', () => {
  const s = read('services/backend/src/routes/examSession.js');
  assert.match(s, /const binding = getDeviceBinding\(req\);/);
  assert.match(s, /filter\(\(e\) => !binding \|\| e\.id === binding\.examId\)/);
  assert.match(s, /sa\.device_id = \?/);
});

test('options relabel A-D display, answer mapping preserved, legend simple', () => {
  const t = read('apps/teacher/src/pages/student/ExamTaking.tsx');
  assert.match(t, /String\.fromCharCode\(65 \+ optIdx\)/);
  assert.match(t, /value=\{opt\.key\}/);
  assert.match(t, /onChange=\{\(\) => selectOption\(q\.id, opt\.key\)\}/);
  assert.match(t, /Green answered · ⚑ flagged · Outline current/);
  assert.doesNotMatch(t, /Current question \(underlined\)/);
});

test('exam lockdown: shortcut capture attempt, blur reclaim + tab_switch report', () => {
  const m = read('apps/student-kiosk/main.js');
  assert.match(m, /globalShortcut\.register\(accel/);
  assert.match(m, /'Alt\+Tab'/);
  assert.match(m, /mainWindow\.on\('blur', reclaim\)/);
  assert.match(m, /setKiosk\(true\)/);
  const t = read('apps/teacher/src/pages/student/ExamTaking.tsx');
  assert.match(t, /window\.addEventListener\('blur', handleLeave\)/);
  assert.match(t, /tabSwitch: true/);
});
