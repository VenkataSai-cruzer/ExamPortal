import { Link } from 'react-router-dom';
import { CHANGELOG } from '../lib/changelog';
import { RELEASE_MANIFEST } from '../lib/release-manifest';

export default function Changelog() {
  return (
    <main className="container wide">
      <section className="page-hero">
        <p className="eyebrow">Changelog</p>
        <h1>What's new in Proctify</h1>
        <p className="muted lead">
          Current download: v{RELEASE_MANIFEST.version}
          {RELEASE_MANIFEST.prerelease ? ' (beta)' : ''}. Installed apps update
          automatically when idle — beta builds follow beta releases.
        </p>
        <div className="hero-actions">
          <Link className="btn" to="/downloads">Download latest</Link>
          <Link className="btn secondary" to="/status">Service status</Link>
        </div>
      </section>
      <section className="section" aria-label="Release history">
        {CHANGELOG.map((entry) => (
          <article key={entry.version} className="card" style={{ marginBottom: 16, padding: 20 }}>
            <h2>v{entry.version} <span className="muted">· {entry.channel} · {entry.date}</span></h2>
            <ul>
              {entry.highlights.map((h) => <li key={h}>{h}</li>)}
            </ul>
          </article>
        ))}
      </section>
    </main>
  );
}
