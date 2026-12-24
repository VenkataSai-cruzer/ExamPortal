// Same-PC testing + stale exe path: agent must fall back to dev Electron
// (not ENOENT-fail) and pass CBT_KIOSK_WINDOWED through; Electron must
// honour windowed mode while production stays fullscreen kiosk.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const agent = fs.readFileSync(path.join(__dirname, '..', '..', 'kiosk-agent', 'agent.js'), 'utf8');
const electron = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'apps', 'student-kiosk', 'main.js'), 'utf8');

test('agent: stale configured exe falls back to dev Electron with clear log', () => {
  assert.match(agent, /Configured kiosk exe not found/);
  assert.match(agent, /falling back to dev Electron kiosk/);
  assert.match(agent, /err\.code === 'ENOENT'/);
  assert.match(agent, /launchKiosk\(payload, true\)/, 'ENOENT spawn retries with fallback');
});

test('agent: passes CBT_KIOSK_WINDOWED to kiosk process', () => {
  assert.match(agent, /launchEnv\.CBT_KIOSK_WINDOWED = '1'/);
});

test('electron: windowed dev mode, production fullscreen unchanged', () => {
  assert.match(electron, /CBT_KIOSK_WINDOWED === '1'/);
  assert.match(electron, /kiosk: !WINDOWED/);
  assert.match(electron, /fullscreen: !WINDOWED/);
  assert.match(electron, /alwaysOnTop: !WINDOWED/);
  assert.match(electron, /if \(WINDOWED\) return false/, 'shortcuts unblocked in dev windowed');
});
