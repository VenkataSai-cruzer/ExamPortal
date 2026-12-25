import { useCallback, useEffect, useRef, useState } from 'react';
import { SUPPORT_EMAIL } from '../lib/site';

// Installer downloads come from the project's release hosting. The public
// API is rate-limited per visitor IP, so it must never be a dead end:
// the page renders instantly from the last known release manifest below
// (direct asset URLs, no API needed), then refreshes from the API in the
// background and swaps in a newer release when one exists. Update
// FALLBACK_RELEASE whenever a new release is published.
const RELEASE_API = 'https://api.github.com/repos/VenkataSai-cruzer/ExamPortal/releases?per_page=10';
const DL = 'https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/v0.1.0-beta.1/';

interface Asset { name: string; size: number; browser_download_url: string }
interface Release { tag_name: string; name: string; published_at: string; prerelease?: boolean; draft?: boolean; assets: Asset[] }

const FALLBACK_RELEASE: Release = {
  tag_name: 'v0.1.0-beta.1',
  name: 'Proctify v0.1.0-beta.1',
  published_at: '2026-12-25T06:36:56Z',
  prerelease: true,
  assets: [
    { name: 'Proctify-Teacher-0.1.0-beta.1-win-x64.exe', size: 164775076, browser_download_url: `${DL}Proctify-Teacher-0.1.0-beta.1-win-x64.exe` },
    { name: 'Proctify-Student-Kiosk-0.1.0-beta.1-win-x64.exe', size: 79346695, browser_download_url: `${DL}Proctify-Student-Kiosk-0.1.0-beta.1-win-x64.exe` },
    { name: 'Proctify-Teacher-0.1.0-beta.1-linux-amd64.deb', size: 155524362, browser_download_url: `${DL}Proctify-Teacher-0.1.0-beta.1-linux-amd64.deb` },
    { name: 'Proctify-Student-Kiosk-0.1.0-beta.1-linux-amd64.deb', size: 74928750, browser_download_url: `${DL}Proctify-Student-Kiosk-0.1.0-beta.1-linux-amd64.deb` },
    { name: 'Proctify-Teacher-0.1.0-beta.1-linux-x86_64.AppImage', size: 236619415, browser_download_url: `${DL}Proctify-Teacher-0.1.0-beta.1-linux-x86_64.AppImage` },
    { name: 'Proctify-Student-Kiosk-0.1.0-beta.1-linux-x86_64.AppImage', size: 108306371, browser_download_url: `${DL}Proctify-Student-Kiosk-0.1.0-beta.1-linux-x86_64.AppImage` },
    { name: 'SHA256SUMS.txt', size: 1342, browser_download_url: `${DL}SHA256SUMS.txt` },
  ],
};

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
  const arch = n.includes('arm64') ? 'ARM64' : n.includes('x64') || n.includes('amd64') || n.includes('x86_64') ? '64-bit' : '';
  return [where, platform, arch].filter(Boolean).join(' · ');
}

function cachedRelease(): Release | null {
  try {
    const c = localStorage.getItem('proctify-release-v3');
    if (!c) return null;
    const r = JSON.parse(c) as Release;
    return r?.assets?.some((a) => /\.(exe|appimage|deb)$/i.test(a.name)) ? r : null;
  } catch { return null; }
}

export default function Downloads() {
  // Never a dead end: start from cache or the built-in manifest, refresh
  // from the API in the background (rate limits only delay freshness).
  const [release, setRelease] = useState<Release>(() => cachedRelease() || FALLBACK_RELEASE);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState('');
  const [stale, setStale] = useState(false);
  const busy = useRef(false);

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setChecking(true);
    try {
      // One retry after a short pause covers transient failures; a 403
      // rate limit simply keeps the manifest already on screen.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await fetch(RELEASE_API, { headers: { Accept: 'application/vnd.github+json' } });
          if (!r.ok) throw new Error(String(r.status));
          const list = (await r.json()) as Release[];
          const published = (Array.isArray(list) ? list : []).filter((x) => !x.draft);
          const data = published.find((x) => x.assets?.some((a) => /\.(exe|appimage|deb)$/i.test(a.name)));
          if (data) {
            try { localStorage.setItem('proctify-release-v3', JSON.stringify(data)); } catch { /* ignore */ }
            setRelease(data);
            setStale(false);
            return;
          }
          throw new Error('no-installers');
        } catch (e) {
          if (attempt === 0) await new Promise((res) => setTimeout(res, 1500));
          else throw e;
        }
      }
    } catch {
      setStale(true);
    } finally {
      busy.current = false;
      setChecking(false);
      setCheckedAt(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const installers = release.assets
    .filter((a) => /\.(exe|appimage|deb)$/i.test(a.name))
    .sort((a, b) => kind(a.name) - kind(b.name) || a.name.localeCompare(b.name));
  const groups = [
    { title: 'Windows Lab', note: 'Teacher PC and student PCs are Windows: install these two.',
      assets: installers.filter((a) => platformOf(a.name) === 'windows') },
    { title: 'Linux Lab', note: 'Teacher PC and student PCs are Linux (Ubuntu/Debian/Mint): install these two .deb files — double-click each one, no terminal needed.',
      assets: installers.filter((a) => platformOf(a.name) === 'linux-deb') },
  ].filter((g) => g.assets.length > 0);
  const appImages = installers.filter((a) => platformOf(a.name) === 'linux-appimage');
  const version = (release.tag_name || release.name || '').replace(/^v/i, '');
  const sha = release.assets.find((a) => /sha256/i.test(a.name));

  return (
    <div>
      <p className="download-version">
        <span className="badge badge-live">{release.prerelease ? 'Beta release' : 'Latest release'}</span>{' '}
        <strong>{version ? `Proctify ${version}` : 'Proctify'}</strong>{' '}
        <span className="muted">
          · {new Date(release.published_at).toLocaleDateString(undefined,
            { day: 'numeric', month: 'long', year: 'numeric' })}
        </span>
      </p>
      {groups.map((g) => (
        <div key={g.title} className="download-group">
          <h3>{g.title}</h3>
          <p className="muted">{g.note}</p>
          <ul className="download-list">
            {g.assets.map((a) => (
              <li key={a.name}>
                <div>
                  <strong>{label(a.name)}</strong>
                  <span className="muted download-detail">{detail(a.name)} · {fmtSize(a.size)}</span>
                </div>
                <a className="btn" href={a.browser_download_url} rel="noopener noreferrer"
                  aria-label={`Download ${label(a.name)} for ${g.title} (${fmtSize(a.size)})`}>
                  Download {label(a.name)}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {appImages.length > 0 && (
        <details>
          <summary className="muted">Advanced — Linux AppImage (only if your Linux is not Ubuntu/Debian/Mint)</summary>
          <p className="muted">Same apps as a single file. After downloading, allow it to run as a program (right-click → Properties → Permissions → Allow executing), then double-click. The .deb above is simpler for most college Linux labs.</p>
          <ul className="download-list">
            {appImages.map((a) => (
              <li key={a.name}>
                <div>
                  <strong>{label(a.name)}</strong>
                  <span className="muted download-detail">{detail(a.name)} · {fmtSize(a.size)}</span>
                </div>
                <a className="btn secondary" href={a.browser_download_url} rel="noopener noreferrer"
                  aria-label={`Download ${label(a.name)} AppImage (${fmtSize(a.size)})`}>
                  Download {label(a.name)}
                </a>
              </li>
            ))}
          </ul>
        </details>
      )}
      {sha && (
        <details>
          <summary className="muted">Advanced — verify download</summary>
          <p className="muted"><a href={sha.browser_download_url} rel="noopener noreferrer">SHA256 checksums</a>. Windows may show a warning for a new installer: More info → Run anyway.</p>
        </details>
      )}
      <p className="muted" role="status">
        {checking ? 'Checking for a newer release…' : stale
          ? `Showing the latest known release${checkedAt ? ` (checked ${checkedAt})` : ''}. `
          : checkedAt ? `Up to date — checked ${checkedAt}. ` : ''}
        {!checking && (
          <button type="button" className="btn secondary" onClick={load}>Check for newer release</button>
        )}
      </p>
      <p className="muted">Trouble downloading? Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.</p>
    </div>
  );
}
