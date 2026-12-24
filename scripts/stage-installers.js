'use strict';
/* Stage everything the installers bundle so faculty/students install no
 * Node, Python or Docker manually:
 *  - frontend admin + student builds (must already exist / CI builds them)
 *  - backend production node_modules (npm ci in backend first)
 *  - kiosk-agent node_modules (npm ci in kiosk-agent first)
 *  - a bundled Node runtime copied from the build machine's Node 22
 *    (build-resources/node-bin) — backend native modules are built for it
 *  - detector sources + setup script; model included if already downloaded
 * Fails loudly with the exact fix instead of producing a broken installer. */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const checks = [
  ['apps/teacher/dist/index.html', 'cd apps/teacher && npm ci && npm run build'],
  ['apps/teacher/dist-student/index.html', 'cd apps/teacher && npm run build:student'],
  ['services/backend/node_modules/better-sqlite3', 'cd services/backend && npm ci --omit=dev'],
  ['services/kiosk-agent/node_modules/socket.io-client', 'cd services/kiosk-agent && npm ci --omit=dev'],
  ['services/detector/proctify_detector.py', 'detector sources missing from repo'],
];
let failed = false;
for (const [rel, fix] of checks) {
  if (!fs.existsSync(path.join(root, rel))) { console.error(`MISSING ${rel}\n  fix: ${fix}`); failed = true; }
}
if (failed) process.exit(1);
const major = Number(process.versions.node.split('.')[0]);
if (major !== 22) console.warn(`WARNING: staging with Node ${process.versions.node}; CI/release uses Node 22 so native modules match the bundled runtime.`);
const binDir = path.join(root, 'build-resources', 'node-bin');
fs.mkdirSync(binDir, { recursive: true });
const exe = process.platform === 'win32' ? 'node.exe' : 'node';
fs.copyFileSync(process.execPath, path.join(binDir, exe));
const model = path.join(root, 'services', 'detector', 'models', 'yolox_tiny.onnx');
console.log(`Staged bundled Node ${process.versions.node} -> build-resources/node-bin/${exe}`);
console.log(fs.existsSync(model)
  ? 'Detector model present: bundled into Teacher installer.'
  : 'Detector model not downloaded: installer bundles setup script; CCTV page guides the one-time model+venv setup (or run scripts/setup-native-detection before packaging to bundle it).');
console.log('Installer staging OK.');
