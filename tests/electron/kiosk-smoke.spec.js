// Student Kiosk Electron smoke test.
//
// Launches the real Electron main process (apps/student-kiosk/main.js)
// with a throwaway agent home and no Teacher server, then asserts the
// first window shows real content (setup / loading / unavailable screen)
// instead of the white screen students saw in the beta.2 second-Start bug.
//
// This proves the window lifecycle layer only. It does not prove
// fullscreen lockdown, Alt+Tab behaviour, or connecting to a real
// Teacher on a lab LAN.
const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');

const kioskDir = path.join(__dirname, '..', '..', 'apps', 'student-kiosk');

test('student kiosk opens a visible non-blank window', async () => {
  const electronBinary = path.join(
    kioskDir, 'node_modules', '.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron',
  );
  test.skip(!fs.existsSync(electronBinary),
    'Electron not installed; run npm ci in apps/student-kiosk first');

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-kiosk-smoke-'));
  const app = await electron.launch({
    args: [kioskDir, `--user-data-dir=${path.join(tmpHome, 'user-data')}`],
    env: {
      ...process.env,
      CBT_KIOSK_WINDOWED: '1',
      CBT_AGENT_HOME: path.join(tmpHome, 'agent'),
    },
  });
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    // A white screen has no visible text; setup/loading/unavailable do.
    await expect
      .poll(async () => (await window.locator('body').innerText()).trim().length)
      .toBeGreaterThan(0);
    const title = await window.title();
    expect(title.length).toBeGreaterThan(0);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
