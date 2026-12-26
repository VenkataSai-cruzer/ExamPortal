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
    version: '0.1.0-beta.13',
    tag: 'v0.1.0-beta.13',
    prerelease: true,
    publishedAt: '2026-12-26T13:22:04Z',
    sha256Url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.13/SHA256SUMS.txt',
    assets: [
      { name: 'Proctify-Teacher-0.1.0-beta.13-linux-amd64.deb', size: 157196650, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.13/Proctify-Teacher-0.1.0-beta.13-linux-amd64.deb' },
      { name: 'Proctify-Teacher-0.1.0-beta.13-linux-x86_64.AppImage', size: 236652135, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.13/Proctify-Teacher-0.1.0-beta.13-linux-x86_64.AppImage' },
      { name: 'Proctify-Teacher-0.1.0-beta.13-win-x64.exe', size: 164820906, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.13/Proctify-Teacher-0.1.0-beta.13-win-x64.exe' },
    ],
  },
  student: {
    version: '0.1.0-beta.13',
    tag: 'v0.1.0-beta.13',
    prerelease: true,
    publishedAt: '2026-12-26T13:22:04Z',
    sha256Url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.13/SHA256SUMS.txt',
    assets: [
      { name: 'Proctify-Student-Kiosk-0.1.0-beta.13-linux-amd64.deb', size: 74808682, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.13/Proctify-Student-Kiosk-0.1.0-beta.13-linux-amd64.deb' },
      { name: 'Proctify-Student-Kiosk-0.1.0-beta.13-linux-x86_64.AppImage', size: 108318755, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.13/Proctify-Student-Kiosk-0.1.0-beta.13-linux-x86_64.AppImage' },
      { name: 'Proctify-Student-Kiosk-0.1.0-beta.13-win-x64.exe', size: 79371057, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.13/Proctify-Student-Kiosk-0.1.0-beta.13-win-x64.exe' },
    ],
  },
};

// Back-compat for older imports: combined view of both components.
export interface ReleaseManifest extends ComponentRelease {}
export const RELEASE_MANIFEST: ReleaseManifest = {
  ...COMPONENT_MANIFESTS.teacher,
  assets: [...COMPONENT_MANIFESTS.teacher.assets, ...COMPONENT_MANIFESTS.student.assets],
};
