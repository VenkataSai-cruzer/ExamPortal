// Regenerate src/lib/release-manifest.ts for a published release.
// Usage (from apps/website): node scripts/update-release-manifest.mjs v0.1.0-beta.2
// Hits the GitHub API once here (dev time) — the website itself never does.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tag = process.argv[2];
if (!tag) { console.error('Usage: node scripts/update-release-manifest.mjs <tag>'); process.exit(1); }

const repo = 'VenkataSai-cruzer/ExamPortal';
const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`,
  { headers: { Accept: 'application/vnd.github+json' } });
if (!res.ok) { console.error(`GitHub API ${res.status} for tag ${tag}`); process.exit(1); }
const rel = await res.json();

const installers = rel.assets.filter((a) => /\.(exe|deb|appimage)$/i.test(a.name));
const sha = rel.assets.find((a) => /sha256/i.test(a.name));
if (!installers.length) { console.error('No installer assets on that release.'); process.exit(1); }

const lines = installers.map((a) =>
  `    { name: '${a.name}', size: ${a.size}, url: '${a.browser_download_url}' },`).join('\n');

const out = `// Static release manifest — the single source of truth for Downloads.
// No client-side API fetch: the page renders instantly from this file.
// Regenerate per release: node scripts/update-release-manifest.mjs <tag>
// (run from apps/website; uses the GitHub API once, at build/dev time).

export interface ReleaseAsset {
  name: string;
  size: number;
  url: string;
}

export interface ReleaseManifest {
  version: string;
  tag: string;
  prerelease: boolean;
  publishedAt: string;
  assets: ReleaseAsset[];
  sha256Url: string;
}

export const RELEASE_MANIFEST: ReleaseManifest = {
  version: '${tag.replace(/^v/, '')}',
  tag: '${tag}',
  prerelease: ${Boolean(rel.prerelease)},
  publishedAt: '${rel.published_at}',
  sha256Url: '${sha ? sha.browser_download_url : ''}',
  assets: [
${lines}
  ],
};
`;

const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib', 'release-manifest.ts');
writeFileSync(target, out);
console.log(`Wrote ${target} — ${tag}, ${installers.length} installers.`);
