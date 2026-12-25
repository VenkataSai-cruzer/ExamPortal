// Regenerate ONE component block of src/lib/release-manifest.ts.
// Teacher and Student release independently; updating one must never
// touch the other's published links.
// Usage (from apps/website):
//   node scripts/update-release-manifest.mjs teacher-v0.1.0-beta.6
//   node scripts/update-release-manifest.mjs student-v0.1.0-beta.6
// Hits the GitHub API once here (dev time) — the website itself never does.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tag = process.argv[2];
const m = tag && tag.match(/^(teacher|student)-v(.+)$/);
if (!m) {
  console.error('Usage: node scripts/update-release-manifest.mjs <teacher-vX|student-vX>');
  process.exit(1);
}
const [, component, version] = m;
const repo = 'VenkataSai-cruzer/ExamPortal';
const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`,
  { headers: { Accept: 'application/vnd.github+json' } });
if (!res.ok) { console.error(`GitHub API ${res.status} for tag ${tag}`); process.exit(1); }
const rel = await res.json();

const wanted = component === 'teacher' ? /Proctify-Teacher-/ : /Proctify-Student-Kiosk-/;
const installers = rel.assets.filter((a) => wanted.test(a.name) && /\.(exe|deb|appimage)$/i.test(a.name));
const sha = rel.assets.find((a) => /sha256/i.test(a.name));
if (!installers.length) { console.error(`No ${component} installer assets on that release.`); process.exit(1); }

const lines = installers.map((a) =>
  `      { name: '${a.name}', size: ${a.size}, url: '${a.browser_download_url}' },`).join('\n');
const block = `  ${component}: {
    version: '${version}',
    tag: '${tag}',
    prerelease: ${Boolean(rel.prerelease)},
    publishedAt: '${rel.published_at}',
    sha256Url: '${sha ? sha.browser_download_url : ''}',
    assets: [
${lines}
    ],
  },`;

const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib', 'release-manifest.ts');
const current = readFileSync(target, 'utf8');
const re = new RegExp(`  ${component}: \\{[\\s\\S]*?\\n  \\},`);
if (!re.test(current)) { console.error(`No ${component} block in manifest.`); process.exit(1); }
writeFileSync(target, current.replace(re, block));
console.log(`Updated ${component} manifest block — ${tag}, ${installers.length} installers. Other component untouched.`);
