import { useEffect, useState } from 'react';
import { SkeletonRows } from './Loading';

// LAN downloads come straight from GitHub Releases of the LAN repo.
// Public API, no token: GET /repos/{owner}/{repo}/releases/latest
const REPO = 'VenkataSai-cruzer/ExamPortal';

interface Asset { name: string; size: number; browser_download_url: string; download_count: number }
interface Release { tag_name: string; name: string; html_url: string; published_at: string; assets: Asset[] }

function fmtSize(bytes: number) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}
function label(name: string) {
  const n = name.toLowerCase();
  if (n.includes('teacher') || n.includes('server')) return 'Proctify Teacher (teacher PC)';
  if (n.includes('kiosk') || n.includes('student')) return 'Student Kiosk (lab PCs)';
  if (n.endsWith('.exe')) return 'Windows installer';
  if (n.endsWith('.dmg')) return 'macOS installer';
  if (n.endsWith('.appimage') || n.endsWith('.deb')) return 'Linux installer';
  return name;
}

export default function Downloads() {
  const [release, setRelease] = useState<Release | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'none'>('loading');

  useEffect(() => {
    let alive = true;
    fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: Release) => { if (alive) { setRelease(data); setState('ready'); } })
      .catch(() => { if (alive) setState('none'); }); // 404 = no release yet
    return () => { alive = false; };
  }, []);

  if (state === 'loading') return <SkeletonRows rows={3} label="Checking for the latest release…" />;

  if (state === 'none' || !release) {
    return (
      <div>
        <p><strong>First release coming soon.</strong></p>
        <p className="muted">Installers will appear here automatically as soon as the
          first version is published on GitHub Releases. Meanwhile the source is at{' '}
          <a href={`https://github.com/${REPO}`} target="_blank" rel="noreferrer">github.com/{REPO}</a>.</p>
      </div>
    );
  }

  const installers = release.assets.filter((a) => !/\.ya?ml$|\.blockmap$/.test(a.name));
  return (
    <div>
      <p><strong>Latest: {release.name || release.tag_name}</strong>{' '}
        <span className="muted">({new Date(release.published_at).toLocaleDateString()})</span>{' '}
        · <a href={release.html_url} target="_blank" rel="noreferrer">Release notes</a></p>
      {installers.length === 0
        ? <p className="muted">No installer files in this release yet — see release notes.</p>
        : (
          <ul className="download-list">
            {installers.map((a) => (
              <li key={a.name}>
                <div><strong>{label(a.name)}</strong><br />
                  <span className="muted">{a.name} · {fmtSize(a.size)}</span></div>
                <a className="btn" href={a.browser_download_url}>Download</a>
              </li>
            ))}
          </ul>
        )}
      <p className="muted">Already installed? You don't need to come back here — the
        LAN apps check GitHub Releases and update themselves automatically.</p>
    </div>
  );
}
