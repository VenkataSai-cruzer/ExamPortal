import { Link } from 'react-router-dom';
import { RELEASE_MANIFEST } from '../lib/release-manifest';
import { SUPPORT_EMAIL } from '../lib/site';

// Honest status page: this static page does NOT monitor live services,
// so it must never claim health or "no incidents". It states what
// depends on the internet, so faculty know an outage never stops a lab
// exam, and how to check/report a real problem.
const SERVICES: Array<[string, string, string]> = [
  ['Lab exam (Teacher + Student kiosk)', 'Runs fully offline in your lab', 'No internet needed during the exam, and nothing on this page affects it.'],
  ['Faculty Portal (prepare & publish)', 'Needs internet — not monitored here', 'If the portal will not load, check your connection first, then email support with the exact message on screen.'],
  ['Package delivery & results sync', 'Needs internet briefly — not monitored here', 'Teacher PC pulls packages and sends results when internet is available; both wait safely offline and retry.'],
  ['Downloads & auto-update', `Latest published: v${RELEASE_MANIFEST.version}${RELEASE_MANIFEST.prerelease ? ' (beta)' : ''}`, 'Installers and updates are delivered from GitHub Releases; the Downloads page shows the same version.'],
  ['This website', 'You are reading it now', 'Guides, downloads and support information. This proves only that this page loaded — not that any other service is up.'],
];

export default function Status() {
  return (
    <main className="container wide">
      <section className="page-hero">
        <p className="eyebrow">Status</p>
        <h1>What needs internet — and what never does</h1>
        <p className="muted lead">
          This page does not monitor live services, so it cannot tell you
          whether the Faculty Portal or sync is up right now. What it can
          tell you: once an exam package is in the lab, the exam runs
          completely offline — online services are only for preparing,
          publishing and syncing results.
        </p>
      </section>
      <section className="section" aria-label="Internet requirements by service">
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
