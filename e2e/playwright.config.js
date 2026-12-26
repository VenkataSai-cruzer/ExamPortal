import { defineConfig, devices } from '@playwright/test';

// Playwright smoke tests for the three browser surfaces that can run
// anywhere (CI included), with no lab hardware involved:
//
//   website         http://127.0.0.1:4173  (apps/website)
//   faculty portal  http://127.0.0.1:4174  (apps/faculty-portal)
//   teacher admin   http://127.0.0.1:4175  (apps/teacher)
//
// Each surface is built for production and served with `vite preview`,
// the same bundle shape that ships — not the dev server. The Faculty
// Portal is built with placeholder Supabase env values so its login page
// renders in the production shape (Continue with Google); no real
// account or network call is needed to render it, and the tests never
// click through to Google.
//
// What this deliberately does NOT prove: the Windows/Ubuntu installers,
// UAC prompts, background auto-update, the student kiosk lockdown, or
// anything on a real lab LAN. Those still need the physical laptops/lab.

const WEBSITE = 'http://127.0.0.1:4173';
const FACULTY = 'http://127.0.0.1:4174';
const TEACHER = 'http://127.0.0.1:4175';


function previewServer(appDir, url, env = {}) {
  const port = new URL(url).port;
  return {
    command: `npm run build && npx vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: appDir,
    url,
    env,
    // Builds take a while on a cold CI runner; give them room.
    timeout: 180_000,
    reuseExistingServer: !process.env.CI,
    stdout: 'pipe',
    stderr: 'pipe',
  };
}

export default defineConfig({
  testDir: './tests',
  // One retry in CI absorbs a cold-start flake; a real breakage still fails.
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    previewServer('../apps/website', WEBSITE),
    previewServer('../apps/faculty-portal', FACULTY, {
      VITE_SUPABASE_URL: 'https://e2e-placeholder.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'e2e-placeholder-anon-key',
    }),
    previewServer('../apps/teacher', TEACHER),
  ],
});
