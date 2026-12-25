import { SUPPORT_EMAIL } from '../lib/site';
import { COMPONENT_MANIFESTS, type ReleaseAsset } from '../lib/release-manifest';

// Downloads render instantly from the static release manifest — no
// client-side API fetch, no loading state, no rate-limit dead end.
// Update src/lib/release-manifest.ts per release (see its header).

function fmtSize(bytes: number) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

function kind(name: string): 0 | 1 | 2 {
  const n = name.toLowerCase();
  if (n.includes('teacher') || n.includes('server')) return 0;
  if (n.includes('kiosk') || n.includes('student')) return 1;
  return 2;
}

function label(name: string) {
  if (kind(name) === 0) return 'Proctify Teacher';
  if (kind(name) === 1) return 'Student Kiosk';
  return 'Proctify installer';
}

function platformOf(name: string): 'windows' | 'linux-deb' | 'linux-appimage' | 'other' {
  const n = name.toLowerCase();
  if (n.endsWith('.exe')) return 'windows';
  if (n.endsWith('.deb')) return 'linux-deb';
  if (n.endsWith('.appimage')) return 'linux-appimage';
  return 'other';
}

function detail(name: string) {
  const n = name.toLowerCase();
  const where = kind(name) === 0 ? 'Install on the lab teacher PC'
    : kind(name) === 1 ? 'Install on every student lab PC' : 'Installer';
  const platform = platformOf(name) === 'windows' ? 'Windows (.exe)'
    : platformOf(name) === 'linux-deb' ? 'Linux — Ubuntu/Debian/Mint (.deb)'
    : platformOf(name) === 'linux-appimage' ? 'Linux — other systems (.AppImage)' : '';
  const arch = n.includes('arm64') ? 'ARM64'
    : n.includes('x64') || n.includes('amd64') || n.includes('x86_64') ? '64-bit' : '';
  return [where, platform, arch].filter(Boolean).join(' · ');
}

function AssetList({ assets, groupTitle, secondary }: {
  assets: ReleaseAsset[]; groupTitle: string; secondary?: boolean;
}) {
  return (
    <ul className="download-list">
      {assets.map((a) => (
        <li key={a.name}>
          <div>
            <strong>{label(a.name)}</strong>
            <span className="muted download-detail">{detail(a.name)} · {fmtSize(a.size)}</span>
          </div>
          <a className={secondary ? 'btn secondary' : 'btn'} href={a.url} rel="noopener noreferrer"
            aria-label={`Download ${label(a.name)} for ${groupTitle} (${fmtSize(a.size)})`}>
            Download {label(a.name)}
          </a>
        </li>
      ))}
    </ul>
  );
}

export default function Downloads() {
  const teacher = COMPONENT_MANIFESTS.teacher;
  const student = COMPONENT_MANIFESTS.student;
  const release = { ...teacher, assets: [...teacher.assets, ...student.assets] };
  if (release.assets.length === 0) {
    return (
      <div className="download-empty">
        <p><strong>Installer release pending.</strong></p>
        <p className="muted">Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> to
          ask about first-release availability — no fee or invitation is required.</p>
      </div>
    );
  }

  const installers = [...release.assets]
    .sort((a, b) => kind(a.name) - kind(b.name) || a.name.localeCompare(b.name));
  const groups = [
    { title: 'Windows Lab', note: 'Teacher PC and student PCs are Windows: install these two.',
      assets: installers.filter((a) => platformOf(a.name) === 'windows') },
    { title: 'Linux Lab', note: 'Teacher PC and student PCs are Linux (Ubuntu/Debian/Mint): install these two .deb files — double-click each one, no terminal needed.',
      assets: installers.filter((a) => platformOf(a.name) === 'linux-deb') },
  ].filter((g) => g.assets.length > 0);
  const appImages = installers.filter((a) => platformOf(a.name) === 'linux-appimage');

  return (
    <div>
      <p className="download-version">
        <span className="badge badge-live">{teacher.prerelease || student.prerelease ? 'Beta release' : 'Latest release'}</span>{' '}
        <strong>Teacher {teacher.version} · Student Kiosk {student.version}</strong>{' '}
        <span className="muted">
          · {new Date(release.publishedAt).toLocaleDateString(undefined,
            { day: 'numeric', month: 'long', year: 'numeric' })}
        </span>
      </p>
      {groups.map((g) => (
        <div key={g.title} className="download-group">
          <h3>{g.title}</h3>
          <p className="muted">{g.note}</p>
          <AssetList assets={g.assets} groupTitle={g.title} />
        </div>
      ))}
      {appImages.length > 0 && (
        <details>
          <summary className="muted">Advanced — Linux AppImage (only if your Linux is not Ubuntu/Debian/Mint)</summary>
          <p className="muted">Same apps as a single file. After downloading, allow it to run as a program (right-click → Properties → Permissions → Allow executing), then double-click. The .deb above is simpler for most college Linux labs.</p>
          <AssetList assets={appImages} groupTitle="Linux AppImage" secondary />
        </details>
      )}
      {release.sha256Url && (
        <details>
          <summary className="muted">Advanced — verify download</summary>
          <p className="muted"><a href={teacher.sha256Url} rel="noopener noreferrer">Teacher SHA256 checksums</a>{' · '}<a href={student.sha256Url} rel="noopener noreferrer">Student SHA256 checksums</a>. Windows may show a warning for a new installer: More info → Run anyway.</p>
        </details>
      )}
      <p className="muted">Trouble downloading? Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.</p>
    </div>
  );
}
