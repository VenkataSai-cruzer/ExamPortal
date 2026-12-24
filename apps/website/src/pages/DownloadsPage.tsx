import { Link } from 'react-router-dom';
import Downloads from '../components/Downloads';
import { FacultyLoginButton } from '../components/SiteChrome';

// Downloads: the two lab installers. Faculty preparation needs no install —
// it happens in the Faculty Portal.
export default function DownloadsPage() {
  return (
    <main className="container wide">
      <section className="page-hero">
        <p className="eyebrow">Downloads</p>
        <h1>Lab downloads</h1>
        <p className="muted lead">
          When the first release is published, two installers are installed once: Proctify Teacher on the lab teacher PC
          and Student Kiosk on every student PC. Faculty preparation needs no
          installation — sign in to the Faculty Portal from any browser.
        </p>
        <div className="hero-actions">
          <FacultyLoginButton />
          <Link className="btn secondary" to="/setup">Lab setup guide</Link>
        </div>
      </section>

      <section className="card download-card" id="download" aria-label="Installers">
        <h2>Installer availability</h2>
        <Downloads />
      </section>

      <section className="grid2" aria-label="What to install where">
        <article className="card">
          <h2>Proctify Teacher — teacher PC</h2>
          <ul className="check-list dark">
            <li>Runs the lab exam: pulled packages, seating, readiness, kiosk control, live monitoring and results.</li>
            <li>Pulls published packages and sends results back — the only lab machine that ever needs internet, and only to sync.</li>
            <li>Stores live exam data locally; keep this PC wired to the lab network and backed up.</li>
          </ul>
        </article>
        <article className="card">
          <h2>Student Kiosk — every lab PC</h2>
          <ul className="check-list dark">
            <li>Locked full-screen exam screen. Discovers the teacher PC on the lab network automatically.</li>
            <li>Each PC is approved once by faculty, so only known lab systems can join an exam.</li>
            <li>Holds no answer key and no exam data after the kiosk closes.</li>
          </ul>
        </article>
      </section>

      <section className="card" aria-label="Requirements and updates">
        <h2>Requirements &amp; updates</h2>
        <div className="table-wrap">
          <table className="legal-table">
            <thead><tr><th>Item</th><th>What you need</th></tr></thead>
            <tbody>
              <tr><td>Teacher PC</td><td>One wired PC in the lab on the same network as student PCs.</td></tr>
              <tr><td>Student PCs</td><td>Existing lab systems; install the kiosk once and approve each PC.</td></tr>
              <tr><td>Network</td><td>Your existing lab LAN. Internet only on the teacher PC, briefly, to pull packages and return results.</td></tr>
              <tr><td>Extra components</td><td>None for faculty to install by hand — no databases, containers or detection tooling.</td></tr>
              <tr><td>Updates</td><td>Automatic. Installed apps check for new versions and update themselves, never during an exam.</td></tr>
              <tr><td>Cost</td><td>No licence fee for colleges for educational use. The first public installer release is still pending.</td></tr>
            </tbody>
          </table>
        </div>
        <p className="muted">
          After installing, follow the <Link to="/setup">lab setup guide</Link> for the
          one-time layout setup and your first practice exam. How the hybrid flow
          works is explained in the <Link to="/guide">guide</Link>.
        </p>
      </section>
    </main>
  );
}
