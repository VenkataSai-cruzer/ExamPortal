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

export const RELEASE_MANIFEST: ReleaseManifest = {
  version: '0.1.0-beta.4',
  tag: 'v0.1.0-beta.4',
  prerelease: true,
  publishedAt: '2026-12-25T11:44:25Z',
  sha256Url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.4/SHA256SUMS.txt',
  assets: [
    { name: 'Proctify-Student-Kiosk-0.1.0-beta.4-win-x64.exe', size: 79351290, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.4/Proctify-Student-Kiosk-0.1.0-beta.4-win-x64.exe' },
    { name: 'Proctify-Teacher-0.1.0-beta.4-win-x64.exe', size: 164779012, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.4/Proctify-Teacher-0.1.0-beta.4-win-x64.exe' },
    { name: 'Proctify-Teacher-0.1.0-beta.4-linux-x86_64.AppImage', size: 236623458, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.4/Proctify-Teacher-0.1.0-beta.4-linux-x86_64.AppImage' },
    { name: 'Proctify-Teacher-0.1.0-beta.4-linux-amd64.deb', size: 157171720, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.4/Proctify-Teacher-0.1.0-beta.4-linux-amd64.deb' },
    { name: 'Proctify-Student-Kiosk-0.1.0-beta.4-linux-amd64.deb', size: 74737452, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.4/Proctify-Student-Kiosk-0.1.0-beta.4-linux-amd64.deb' },
  ],
};
