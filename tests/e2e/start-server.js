// Starts the real backend for Playwright with an isolated, wiped
// database and test-only credentials. Never points at real lab data:
// CBT_DATA_DIR is forced to tests/e2e/.tmp-data inside this repo.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const repoRoot = path.join(__dirname, '..', '..');
const dataDir = path.join(__dirname, '.tmp-data');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });

const frontendIndex = path.join(repoRoot, 'apps', 'teacher', 'dist', 'index.html');
if (!fs.existsSync(frontendIndex)) {
  console.error('[e2e] Teacher frontend build missing. Run: cd apps/teacher && npm ci && npm run build');
  process.exit(1);
}

const child = spawn(process.execPath, [path.join(repoRoot, 'services', 'backend', 'src', 'server.js')], {
  cwd: repoRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    PORT: '3100',
    CBT_TLS: '0',
    CBT_DATA_DIR: dataDir,
    CBT_ADMIN_USERNAME: 'admin',
    CBT_ADMIN_PASSWORD: 'e2e-admin-password',
    JWT_SECRET: 'e2e-only-jwt-secret-at-least-32-characters-long',
  },
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code) => process.exit(code ?? 0));
