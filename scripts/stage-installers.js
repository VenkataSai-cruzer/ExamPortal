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
const crypto = require('crypto');
const path = require('path');
const root = path.join(__dirname, '..');
const checks = [
  ['apps/teacher/dist/index.html', 'cd apps/teacher && npm ci && npm run build'],
  ['apps/teacher/dist-student/index.html', 'cd apps/teacher && npm run build:student'],
  ['services/backend/node_modules/better-sqlite3', 'cd services/backend && npm ci --omit=dev --ignore-scripts'],
  ['services/kiosk-agent/node_modules/socket.io-client', 'cd services/kiosk-agent && npm ci --omit=dev'],
  ['services/detector/proctify_detector.py', 'detector sources missing from repo'],
];
let failed = false;
for (const [rel, fix] of checks) {
  if (!fs.existsSync(path.join(root, rel))) { console.error(`MISSING ${rel}\n  fix: ${fix}`); failed = true; }
}
// electron-builder silently drops a symlinked node_modules from
// extraResources, producing an installer whose agent/backend cannot
// start. Refuse to stage instead of shipping that.
for (const rel of ['services/backend/node_modules', 'services/kiosk-agent/node_modules']) {
  try {
    if (fs.lstatSync(path.join(root, rel)).isSymbolicLink()) {
      console.error(`SYMLINKED ${rel} — installers would silently miss dependencies.\n  fix: rm ${rel} && cd ${path.dirname(rel)} && npm ci --omit=dev --ignore-scripts`);
      failed = true;
    }
  } catch (e) {}
}
if (failed) process.exit(1);
const major = Number(process.versions.node.split('.')[0]);
if (major !== 22) console.warn(`WARNING: staging with Node ${process.versions.node}; CI/release uses Node 22 so native modules match the bundled runtime.`);
const binDir = path.join(root, 'build-resources', 'node-bin');
fs.mkdirSync(binDir, { recursive: true });
const exe = process.platform === 'win32' ? 'node.exe' : 'node';
fs.copyFileSync(process.execPath, path.join(binDir, exe));
const model = path.join(root, 'services', 'detector', 'models', 'yolox_tiny.onnx');
const MODEL_URL = 'https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_tiny.onnx';
const MODEL_SHA256 = '427cc366d34e27ff7a03e2899b5e3671425c262ea2291f88bb942bc1cc70b0f7';
const MODEL_SIZE = 20219662;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
(async () => {
  let ok = fs.existsSync(model) && fs.statSync(model).size === MODEL_SIZE
    && sha256(fs.readFileSync(model)) === MODEL_SHA256;
  if (!ok) {
    console.log('Downloading verified detector model for Teacher installer...');
    const res = await fetch(MODEL_URL);
    if (!res.ok) throw new Error(`model download failed: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length !== MODEL_SIZE || sha256(buf) !== MODEL_SHA256) throw new Error('model checksum mismatch; refusing to bundle');
    fs.mkdirSync(path.dirname(model), { recursive: true });
    fs.writeFileSync(model + '.part', buf); fs.renameSync(model + '.part', model);
    ok = true;
  }
  console.log(`Staged bundled Node ${process.versions.node} -> build-resources/node-bin/${exe}`);
  console.log('Detector model verified and bundled into Teacher installer.');
  console.log('Installer staging OK.');
})().catch((e) => { console.error(e.message); process.exit(1); });
