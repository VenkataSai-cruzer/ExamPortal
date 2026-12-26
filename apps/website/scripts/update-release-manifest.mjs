// Regenerate ONE component block of src/lib/release-manifest.ts AND the
// public auto-update feed for that component
// (public/updates/<component>/<component>.yml + <component>-linux.yml,
// served by Cloudflare Pages at proctify.pages.dev/updates/<component>/).
// Teacher and Student release independently; updating one must never
// touch the other's published links or feed. A legacy unified tag
// (v0.1.0-beta.N) updates both components from the one release.
// Usage (from apps/website):
//   node scripts/update-release-manifest.mjs teacher-v0.1.0-beta.6
//   node scripts/update-release-manifest.mjs student-v0.1.0-beta.6
//   node scripts/update-release-manifest.mjs v0.1.0-beta.6
// Hits the GitHub API once here (dev time) — the website itself never does.
// The feed yml is the release's own channel file with installer URLs
// rewritten to absolute public GitHub asset URLs, so electron-updater's
// generic provider downloads installers/blockmaps from GitHub while the
// small channel file is served free by Pages. No secrets anywhere.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tag = process.argv[2];
const m = tag && tag.match(/^(?:(teacher|student)-)?v(.+)$/);
if (!m) {
  console.error('Usage: node scripts/update-release-manifest.mjs <teacher-vX|student-vX|vX>');
  process.exit(1);
}
const [, onlyComponent, version] = m;
const components = onlyComponent ? [onlyComponent] : ['teacher', 'student'];
const repo = 'VenkataSai-cruzer/ExamPortal';
const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`,
  { headers: { Accept: 'application/vnd.github+json' } });
if (!res.ok) { console.error(`GitHub API ${res.status} for tag ${tag}`); process.exit(1); }
const rel = await res.json();

const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib', 'release-manifest.ts');
let current = readFileSync(target, 'utf8');

for (const component of components) {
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
  const re = new RegExp(`  ${component}: \\{[\\s\\S]*?\\n  \\},`);
  if (!re.test(current)) { console.error(`No ${component} block in manifest.`); process.exit(1); }
  current = current.replace(re, block);

  // Public update feed: copy the release channel files, rewriting the
  // relative installer names to absolute public asset URLs.
  const feedDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'updates', component);
  mkdirSync(feedDir, { recursive: true });
  for (const suffix of ['', '-linux']) {
    const name = `${component}${suffix}.yml`;
    const asset = rel.assets.find((a) => a.name === name);
    if (!asset) { console.error(`Release ${tag} has no ${name}; feed would go stale. Aborting.`); process.exit(1); }
    const ymlRes = await fetch(asset.browser_download_url);
    if (!ymlRes.ok) { console.error(`Download ${name}: HTTP ${ymlRes.status}`); process.exit(1); }
    const base = `https://github.com/${repo}/releases/download/${tag}/`;
    const feed = (await ymlRes.text()).replace(
      /^(\s*- url: |path: )(Proctify-[^\s]+)$/gm, `$1${base}$2`);
    if (/^\s*- url: Proctify-/m.test(feed)) { console.error(`${name}: relative URL left after rewrite.`); process.exit(1); }
    writeFileSync(join(feedDir, name), feed);
  }
  console.log(`Updated ${component} manifest block + update feed — ${tag}, ${installers.length} installers.`);
}
writeFileSync(target, current);
