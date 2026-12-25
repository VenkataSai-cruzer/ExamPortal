'use strict';
/* Single version bump for every Proctify package.
 *
 * Usage:
 *   node scripts/bump-version.js 0.1.0-beta.6   # bump everything
 *   node scripts/bump-version.js --check        # fail if anything mismatches
 *   node scripts/bump-version.js --check v0.1.0-beta.6  # also verify a tag
 *
 * Why this exists: beta.5's tag build failed because ONE package.json
 * (apps/teacher-installer) still said beta.4 while the rest said beta.5.
 * Version must never be edited by hand in individual files again.
 *
 * Updates: all 8 package.json files, their package-lock.json root versions,
 * and version mentions in docs/INSTALLERS.md. The website release manifest
 * is NOT bumped here on purpose: it points at published installer files, so
 * it is regenerated AFTER the release publishes
 * (apps/website/scripts/update-release-manifest.mjs <tag>). Bumping it early
 * would put dead download links on the live website.
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

const PACKAGES = [
  'package.json',
  'apps/teacher/package.json',
  'apps/teacher-installer/package.json',
  'apps/student-kiosk/package.json',
  'apps/faculty-portal/package.json',
  'apps/website/package.json',
  'services/backend/package.json',
  'services/kiosk-agent/package.json',
];
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

function readVersion(rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')).version;
}

function check(expected) {
  const versions = PACKAGES.map((p) => [p, readVersion(p)]);
  const target = expected || versions[0][1];
  let bad = 0;
  for (const [p, v] of versions) {
    const ok = v === target && SEMVER.test(v);
    if (!ok) bad++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${p} = ${v}${ok ? '' : ` (expected ${target})`}`);
  }
  // Manifest may lag (previous published release) but never lead.
  const manifest = fs.readFileSync(path.join(root, 'apps/website/src/lib/release-manifest.ts'), 'utf8');
  const m = manifest.match(/version:\s*'([^']+)'/);
  console.log(`INFO website manifest = ${m ? m[1] : 'unknown'} (regenerated after publish; may lag, never lead)`);
  if (bad) {
    console.error(`\n${bad} package(s) out of sync. Run: node scripts/bump-version.js ${target}`);
    process.exit(1);
  }
  console.log(`All ${PACKAGES.length} packages aligned at ${target}.`);
}

function bump(version) {
  if (!SEMVER.test(version)) {
    console.error(`Not a valid version: ${version} (expected e.g. 0.1.0-beta.6 or 0.1.0)`);
    process.exit(1);
  }
  for (const rel of PACKAGES) {
    const file = path.join(root, rel);
    const text = fs.readFileSync(file, 'utf8');
    // Replace only the top-level "version" (first occurrence), preserving
    // each file's existing formatting (faculty-portal is minified JSON).
    const next = text.replace(/"version"\s*:\s*"[^"]+"/, `"version": "${version}"`);
    if (next === text && readVersion(rel) !== version) throw new Error(`Could not bump ${rel}`);
    fs.writeFileSync(file, next);
    console.log(`bumped ${rel} -> ${version}`);
    const lock = path.join(path.dirname(file), 'package-lock.json');
    if (fs.existsSync(lock)) {
      let lt = fs.readFileSync(lock, 'utf8');
      // Root version + packages[""] version are the first two occurrences.
      let n = 0;
      lt = lt.replace(/"version":\s*"[^"]+"/g, (s) => (++n <= 2 ? `"version": "${version}"` : s));
      fs.writeFileSync(lock, lt);
    }
  }
  const docs = path.join(root, 'docs/INSTALLERS.md');
  if (fs.existsSync(docs)) {
    const text = fs.readFileSync(docs, 'utf8');
    fs.writeFileSync(docs, text.replace(/versions are aligned at `[^`]+`/, `versions are aligned at \`${version}\``)
      .replace(/push ONE tag `v[^`]+` \(tag must match/, `push ONE tag \`v${version}\` (tag must match`));
    console.log('updated docs/INSTALLERS.md');
  }
  console.log('\nNext: commit, wait for CI green on main, THEN create tag v' + version + '.');
  console.log('After the release publishes: node apps/website/scripts/update-release-manifest.mjs v' + version);
  check(version);
}

const arg = process.argv[2];
if (arg === '--check') {
  const tag = process.argv[3];
  check(tag ? tag.replace(/^v/, '') : null);
} else if (arg) {
  bump(arg.replace(/^v/, ''));
} else {
  console.error('Usage: node scripts/bump-version.js <version> | --check [tag]');
  process.exit(1);
}
