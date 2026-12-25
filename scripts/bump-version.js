'use strict';
/* Per-component version bump: Teacher and Student Kiosk release
 * independently, like real desktop products with separate installers.
 * A kiosk-only fix must never force a Teacher release (or vice versa);
 * compatibility between them is the protocol handshake
 * (services/backend/src/utils/compatibility.js), not equal numbers.
 *
 * Usage:
 *   node scripts/bump-version.js teacher 0.1.0-beta.6
 *   node scripts/bump-version.js student 0.1.0-beta.6
 *   node scripts/bump-version.js --check                 # both components
 *   node scripts/bump-version.js --check teacher-v0.1.0-beta.6
 *   node scripts/bump-version.js --check student-v0.1.0-beta.6
 *   node scripts/bump-version.js 0.1.0-beta.6            # legacy: both
 *
 * Component package groups (version must match INSIDE a group only):
 *   teacher: apps/teacher, apps/teacher-installer, services/backend
 *   student: apps/student-kiosk, services/kiosk-agent
 * Root/faculty-portal/website form the shared group: the legacy unified
 * vX tag checks root package.json, so shared MUST move with every bump
 * or the tag build fails after the tag exists (beta.6 lesson). Website
 * downloads still come from the release manifest, regenerated after
 * publish; manifest may lag, package versions may not.
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

const COMPONENTS = {
  teacher: [
    'apps/teacher/package.json',
    'apps/teacher-installer/package.json',
    'services/backend/package.json',
  ],
  student: [
    'apps/student-kiosk/package.json',
    'services/kiosk-agent/package.json',
  ],
  shared: [
    'package.json',
    'apps/faculty-portal/package.json',
    'apps/website/package.json',
  ],
};
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

function readVersion(rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')).version;
}

function checkComponent(name, expected) {
  const versions = COMPONENTS[name].map((p) => [p, readVersion(p)]);
  const target = expected || versions[0][1];
  let bad = 0;
  for (const [p, v] of versions) {
    const ok = v === target && SEMVER.test(v);
    if (!ok) bad++;
    console.log(`${ok ? 'PASS' : 'FAIL'} [${name}] ${p} = ${v}${ok ? '' : ` (expected ${target})`}`);
  }
  if (bad) console.error(`Fix: node scripts/bump-version.js ${name} ${target}`);
  return bad;
}

function check(tag) {
  let bad = 0;
  const m = tag && tag.match(/^(teacher|student)-v(.+)$/);
  if (m) {
    bad += checkComponent(m[1], m[2]);
  } else if (tag) { // legacy unified tag vX: ALL groups incl. root must match
    const v = tag.replace(/^v/, '');
    bad += checkComponent('teacher', v) + checkComponent('student', v) + checkComponent('shared', v);
  } else { // pre-tag on main: everything aligned to one version
    const v = readVersion(COMPONENTS.teacher[0]);
    bad += checkComponent('teacher', v) + checkComponent('student', v) + checkComponent('shared', v);
  }
  // Manifest may lag (previous published release) but never lead.
  const manifest = fs.readFileSync(path.join(root, 'apps/website/src/lib/release-manifest.ts'), 'utf8');
  for (const name of ['teacher', 'student']) {
    const mm = manifest.match(new RegExp(`${name}:\\s*\\{[^}]*?version:\\s*'([^']+)'`, 's'));
    console.log(`INFO website manifest [${name}] = ${mm ? mm[1] : 'unknown'} (regenerated after publish; may lag, never lead)`);
  }
  if (bad) process.exit(1);
  console.log('Component versions aligned.');
}

function bumpComponent(name, version) {
  if (!SEMVER.test(version)) {
    console.error(`Not a valid version: ${version} (expected e.g. 0.1.0-beta.6 or 0.1.0)`);
    process.exit(1);
  }
  for (const rel of COMPONENTS[name]) {
    const file = path.join(root, rel);
    const text = fs.readFileSync(file, 'utf8');
    const next = text.replace(/"version"\s*:\s*"[^"]+"/, `"version": "${version}"`);
    if (next === text && readVersion(rel) !== version) throw new Error(`Could not bump ${rel}`);
    fs.writeFileSync(file, next);
    console.log(`bumped [${name}] ${rel} -> ${version}`);
    const lock = path.join(path.dirname(file), 'package-lock.json');
    if (fs.existsSync(lock)) {
      let lt = fs.readFileSync(lock, 'utf8');
      let n = 0;
      lt = lt.replace(/"version":\s*"[^"]+"/g, (s) => (++n <= 2 ? `"version": "${version}"` : s));
      fs.writeFileSync(lock, lt);
    }
  }
  if (name !== 'shared') {
    console.log(`\nNext: commit, wait for CI green on main, THEN create tag ${name}-v${version} (or legacy v${version} for both).`);
    console.log(`After it publishes: node apps/website/scripts/update-release-manifest.mjs ${name}-v${version}`);
  }
  checkComponent(name, version);
}

const [a, b] = process.argv.slice(2);
if (a === '--check') check(b || null);
else if (a && COMPONENTS[a] && b) { const v = b.replace(/^(teacher|student)-v/, '').replace(/^v/, ''); bumpComponent(a, v); if (a !== 'shared') bumpComponent('shared', v); }
else if (a && SEMVER.test(a.replace(/^v/, ''))) { // legacy unified bump
  const v = a.replace(/^v/, '');
  bumpComponent('teacher', v); bumpComponent('student', v); bumpComponent('shared', v);
} else {
  console.error('Usage: node scripts/bump-version.js <teacher|student> <version> | --check [teacher-vX|student-vX]');
  process.exit(1);
}
