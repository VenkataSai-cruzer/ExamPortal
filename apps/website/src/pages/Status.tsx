import { Link } from 'react-router-dom';
import { RELEASE_MANIFEST } from '../lib/release-manifest';
import { SUPPORT_EMAIL } from '../lib/site';

// Static status page (free tier pattern): states what depends on what,
// so faculty know an internet outage never stops a lab exam. Live
// incident notes are edited here when needed — no paid status service.
const SERVICES: Array<[string, string, string]> = [
  ['Lab exam (Teacher + Student kiosk)', 'Runs fully offline in your lab', 'No internet needed during the exam.'],
  ['Faculty Portal (prepare & publish)', 'Online service', 'Needs internet to prepare and publish exam packages.'],
  ['Package delivery & results sync', 'Online service', 'Teacher PC pulls packages and sends results when internet is available; both wait safely offline.'],
  ['Downloads & auto-update', `v${RELEASE_MANIFEST.version}${RELEASE_MANIFEST.prerelease ? ' (beta)' : ''}`, 'Installers and updates are delivered from GitHub Releases.'],
  ['This website', 'Online', 'Guides, downloads and support information.'],
];

export default function Status() {
  return (
    <main className="container wide">
      <section className="page-hero">
        <p className="eyebrow">Status</p>
        <h1>Service status</h1>
        <p className="muted lead">
          No incidents reported. Remember: once an exam package is in the lab,
          the exam runs completely offline — online services are only for
          preparing, publishing and syncing results.
        </p>
      </section>
      <section className="section" aria-label="Services">
        {SERVICES.map(([name, state, note]) => (
          <article key={name} className="card" style={{ marginBottom: 12, padding: 16 }}>
            <h2>{name}</h2>
            <p><strong>{state}</strong></p>
            <p className="muted">{note}</p>
          </article>
        ))}
        <p className="muted">
          Something not working? Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>{' '}
          or see <Link to="/support">Support &amp; FAQ</Link>. In the Teacher app,
          System Updates → Download diagnostics attaches the details we need.
        </p>
      </section>
    </main>
  );
}
