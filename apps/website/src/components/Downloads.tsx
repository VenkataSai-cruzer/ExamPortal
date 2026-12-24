import { useCallback, useEffect, useState } from 'react';
import { SkeletonRows } from './Loading';
import { SUPPORT_EMAIL } from '../lib/site';

// Installer downloads are served from the project's release hosting and
// listed automatically from its latest published release (public API, no
// token). The hosting provider is an implementation detail: nothing on
// the page links to or brands it — visitors only see Proctify installers.
const RELEASE_API = 'https://api.github.com/repos/VenkataSai-cruzer/ExamPortal/releases/latest';

interface Asset { name: string; size: number; browser_download_url: string }
interface Release { tag_name: string; name: string; published_at: string; assets: Asset[] }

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
  const n = name.toLowerCase();
  if (kind(name) === 0) return 'Proctify Teacher';
  if (kind(name) === 1) return 'Student Kiosk';
  if (n.endsWith('.exe')) return 'Windows installer';
  if (n.endsWith('.dmg')) return 'macOS installer';
  if (n.endsWith('.appimage') || n.endsWith('.deb')) return 'Linux installer';
  return 'Proctify installer';
}

function detail(name: string) {
  const n = name.toLowerCase();
  const where = kind(name) === 0 ? 'Install on the lab teacher PC'
    : kind(name) === 1 ? 'Install on every student lab PC' : 'Installer';
  const platform = n.endsWith('.exe') || n.includes('win') ? 'Windows'
    : n.endsWith('.dmg') || n.includes('mac') ? 'macOS'
    : n.endsWith('.appimage') || n.endsWith('.deb') || n.includes('linux') ? 'Linux' : '';
  const arch = n.includes('arm64') ? 'ARM64' : n.includes('x64') || n.includes('amd64') ? '64-bit' : '';
  return [where, platform, arch].filter(Boolean).join(' · ');
}

export default function Downloads() {
  const [release, setRelease] = useState<Release | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'none' | 'error'>('loading');
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState('');

  const load = useCallback((force = false) => { if (!force) { try{const c=sessionStorage.getItem('proctify-release'); if(c){setRelease(JSON.parse(c));setState('ready');return;}}catch{} } setChecking(true); if (!release) setState('loading');
    fetch(RELEASE_API, { headers: { Accept: 'application/vnd.github+json' } })
      .then((r) => {
        // No release yet, or the release host rate-limited us: show the
        // graceful release-pending note, never a scary error.
        if (r.status === 404) {
          setState('none'); return null;
        }
        if (!r.ok) throw new Error(String(r.status));
        return r.json() as Promise<Release>;
      })
      .then((data) => { if (data) { try{sessionStorage.setItem('proctify-release',JSON.stringify(data));}catch{} setRelease(data); setState('ready'); } })
      .catch(() => setState('error'))
      .finally(() => { setChecking(false); setCheckedAt(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })); });
  }, [release]);

  useEffect(() => { load(); }, [load]);

  if (state === 'loading') return <div aria-busy="true"><SkeletonRows rows={3} label="Checking installer availability…" /></div>;

  if (state === 'none') {
    return (
      <div className="download-empty">
        <p><strong>First installer release pending.</strong></p>
        <p className="muted">The Proctify Teacher and Student Kiosk installers will
          appear here automatically as soon as the first release is published.
          Faculty can already prepare exams in the Faculty Portal. There is no
          installer to download yet; email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> to ask about
          first-release availability — no fee or invitation is required.</p>
        <button type="button" className="btn secondary" disabled={checking} onClick={() => load(true)}>{checking ? 'Checking…' : 'Check again'}</button>{checkedAt && <p className="muted" role="status">Last checked {checkedAt} — still no installer release.</p>}
      </div>
    );
  }

  if (state === 'error' || !release) {
    return (
      <div className="download-empty">
        <p><strong>Downloads could not be loaded just now.</strong></p>
        <p className="muted">Check your connection and try again, or email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> and we will send the
          installers directly.</p>
        <button type="button" className="btn secondary" disabled={checking} onClick={() => load(true)}>{checking ? 'Checking…' : 'Try again'}</button>{checkedAt && <p className="muted" role="status">Last checked {checkedAt}.</p>}
      </div>
    );
  }

  const installers = release.assets
    .filter((a) => /\.(exe|dmg|appimage|deb)$/i.test(a.name))
    .sort((a, b) => kind(a.name) - kind(b.name) || a.name.localeCompare(b.name));
  const version = (release.tag_name || release.name || '').replace(/^v/i, '');

  return (
    <div>
      <p className="download-version">
        <span className="badge badge-live">Latest release</span>{' '}
        <strong>{version ? `Proctify ${version}` : 'Proctify'}</strong>{' '}
        <span className="muted">
          · {new Date(release.published_at).toLocaleDateString(undefined,
            { day: 'numeric', month: 'long', year: 'numeric' })}
        </span>
      </p>
      {installers.length === 0
        ? <p className="muted"><strong>Installer files are not attached yet</strong> for this
            version — Teacher and Student Kiosk downloads will appear here as soon
            as they are published. Email{' '}
            <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> to ask about first-release availability.</p>
        : (
          <ul className="download-list">
            {installers.map((a) => (
              <li key={a.name}>
                <div>
                  <strong>{label(a.name)}</strong>
                  <span className="muted download-detail">{detail(a.name)} · {fmtSize(a.size)}</span>
                </div>
                <a className="btn" href={a.browser_download_url}
                  aria-label={`Download ${label(a.name)} (${fmtSize(a.size)})`}>
                  Download {label(a.name)}
                </a>
              </li>
            ))}
          </ul>
        )}
      {release.assets.find((a)=>/sha256/i.test(a.name)) && <details><summary className="muted">Advanced — verify download</summary><p className="muted"><a href={release.assets.find((a)=>/sha256/i.test(a.name))!.browser_download_url}>SHA256 checksums</a>. Windows may show a warning for a new installer: More info → Run anyway.</p></details>}
    </div>
  );
}
