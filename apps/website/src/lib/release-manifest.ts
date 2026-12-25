// Static release manifest — the single source of truth for Downloads.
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

const DL = 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.1/';

export const RELEASE_MANIFEST: ReleaseManifest = {
  version: '0.1.0-beta.1',
  tag: 'v0.1.0-beta.1',
  prerelease: true,
  publishedAt: '2026-12-25T06:36:56Z',
  sha256Url: `${DL}SHA256SUMS.txt`,
  assets: [
    { name: 'Proctify-Teacher-0.1.0-beta.1-win-x64.exe', size: 164775076, url: `${DL}Proctify-Teacher-0.1.0-beta.1-win-x64.exe` },
    { name: 'Proctify-Student-Kiosk-0.1.0-beta.1-win-x64.exe', size: 79346695, url: `${DL}Proctify-Student-Kiosk-0.1.0-beta.1-win-x64.exe` },
    { name: 'Proctify-Teacher-0.1.0-beta.1-linux-amd64.deb', size: 155524362, url: `${DL}Proctify-Teacher-0.1.0-beta.1-linux-amd64.deb` },
    { name: 'Proctify-Student-Kiosk-0.1.0-beta.1-linux-amd64.deb', size: 74928750, url: `${DL}Proctify-Student-Kiosk-0.1.0-beta.1-linux-amd64.deb` },
    { name: 'Proctify-Teacher-0.1.0-beta.1-linux-x86_64.AppImage', size: 236619415, url: `${DL}Proctify-Teacher-0.1.0-beta.1-linux-x86_64.AppImage` },
    { name: 'Proctify-Student-Kiosk-0.1.0-beta.1-linux-x86_64.AppImage', size: 108306371, url: `${DL}Proctify-Student-Kiosk-0.1.0-beta.1-linux-x86_64.AppImage` },
  ],
};
