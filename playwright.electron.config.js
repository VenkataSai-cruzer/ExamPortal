// Playwright Electron smoke tests: launch the real Electron apps.
// Separate from playwright.config.js (browser e2e against the backend).
// Locally: cd apps/student-kiosk && npm ci, then from the repo root
//   npx playwright test -c playwright.electron.config.js
// On headless Linux wrap with: xvfb-run --auto-servernum <command>
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests/electron',
  timeout: 60 * 1000,
  expect: { timeout: 15 * 1000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
});
