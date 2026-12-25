// Static per-component release manifest — single source of truth for
// Downloads. Teacher and Student Kiosk release independently
// (teacher-vX / student-vX), so each component carries its own latest
// version/assets; a kiosk-only fix updates only the student block.
// No client-side API fetch: the page renders instantly from this file.
// Regenerate one component per release:
//   node scripts/update-release-manifest.mjs teacher-v0.1.0-beta.6
//   node scripts/update-release-manifest.mjs student-v0.1.0-beta.6
// (run from apps/website; uses the GitHub API once, at build/dev time).

export interface ReleaseAsset {
  name: string;
  size: number;
  url: string;
}

export interface ComponentRelease {
  version: string;
  tag: string;
  prerelease: boolean;
  publishedAt: string;
  assets: ReleaseAsset[];
  sha256Url: string;
}

export const COMPONENT_MANIFESTS: Record<'teacher' | 'student', ComponentRelease> = {
  teacher: {
    version: '0.1.0-beta.5',
    tag: 'v0.1.0-beta.5',
    prerelease: true,
    publishedAt: '2026-12-25T12:53:57Z',
    sha256Url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.5/SHA256SUMS.txt',
    assets: [
      { name: 'Proctify-Teacher-0.1.0-beta.5-win-x64.exe', size: 164781628, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.5/Proctify-Teacher-0.1.0-beta.5-win-x64.exe' },
      { name: 'Proctify-Teacher-0.1.0-beta.5-linux-amd64.deb', size: 157256812, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.5/Proctify-Teacher-0.1.0-beta.5-linux-amd64.deb' },
      { name: 'Proctify-Teacher-0.1.0-beta.5-linux-x86_64.AppImage', size: 236627532, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.5/Proctify-Teacher-0.1.0-beta.5-linux-x86_64.AppImage' },
    ],
  },
  student: {
    version: '0.1.0-beta.5',
    tag: 'v0.1.0-beta.5',
    prerelease: true,
    publishedAt: '2026-12-25T12:53:57Z',
    sha256Url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.5/SHA256SUMS.txt',
    assets: [
      { name: 'Proctify-Student-Kiosk-0.1.0-beta.5-win-x64.exe', size: 79355114, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.5/Proctify-Student-Kiosk-0.1.0-beta.5-win-x64.exe' },
      { name: 'Proctify-Student-Kiosk-0.1.0-beta.5-linux-amd64.deb', size: 74753636, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.5/Proctify-Student-Kiosk-0.1.0-beta.5-linux-amd64.deb' },
      { name: 'Proctify-Student-Kiosk-0.1.0-beta.5-linux-x86_64.AppImage', size: 108314577, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.5/Proctify-Student-Kiosk-0.1.0-beta.5-linux-x86_64.AppImage' },
    ],
  },
};

// Back-compat for older imports: combined view of both components.
export interface ReleaseManifest extends ComponentRelease {}
export const RELEASE_MANIFEST: ReleaseManifest = {
  ...COMPONENT_MANIFESTS.teacher,
  assets: [...COMPONENT_MANIFESTS.teacher.assets, ...COMPONENT_MANIFESTS.student.assets],
};
