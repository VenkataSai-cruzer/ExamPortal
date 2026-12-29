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
    version: '2.0.0-beta.11',
    tag: 'teacher-v2.0.0-beta.11',
    prerelease: true,
    publishedAt: '2026-12-29T07:03:47Z',
    sha256Url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/teacher-v2.0.0-beta.11/SHA256SUMS.txt',
    assets: [
      { name: 'Proctify-Teacher-2.0.0-beta.11-linux-amd64.deb', size: 186856532, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/teacher-v2.0.0-beta.11/Proctify-Teacher-2.0.0-beta.11-linux-amd64.deb' },
      { name: 'Proctify-Teacher-2.0.0-beta.11-linux-x86_64.AppImage', size: 205957981, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/teacher-v2.0.0-beta.11/Proctify-Teacher-2.0.0-beta.11-linux-x86_64.AppImage' },
      { name: 'Proctify-Teacher-2.0.0-beta.11-win-x64.exe', size: 164354584, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/teacher-v2.0.0-beta.11/Proctify-Teacher-2.0.0-beta.11-win-x64.exe' },
    ],
  },
  student: {
    version: '2.0.0-beta.10',
    tag: 'v2.0.0-beta.10',
    prerelease: true,
    publishedAt: '2026-12-29T04:50:08Z',
    sha256Url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v2.0.0-beta.10/SHA256SUMS.txt',
    assets: [
      { name: 'Proctify-Student-Kiosk-2.0.0-beta.10-linux-amd64.deb', size: 74749172, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v2.0.0-beta.10/Proctify-Student-Kiosk-2.0.0-beta.10-linux-amd64.deb' },
      { name: 'Proctify-Student-Kiosk-2.0.0-beta.10-linux-x86_64.AppImage', size: 108322824, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v2.0.0-beta.10/Proctify-Student-Kiosk-2.0.0-beta.10-linux-x86_64.AppImage' },
      { name: 'Proctify-Student-Kiosk-2.0.0-beta.10-win-x64.exe', size: 79368610, url: 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v2.0.0-beta.10/Proctify-Student-Kiosk-2.0.0-beta.10-win-x64.exe' },
    ],
  },
};

// Back-compat for older imports: combined view of both components.
export interface ReleaseManifest extends ComponentRelease {}
export const RELEASE_MANIFEST: ReleaseManifest = {
  ...COMPONENT_MANIFESTS.teacher,
  assets: [...COMPONENT_MANIFESTS.teacher.assets, ...COMPONENT_MANIFESTS.student.assets],
};
