import { Link } from 'react-router-dom';
import Downloads from '../components/Downloads';
import Faq from '../components/Faq';
import { FacultyLoginButton } from '../components/SiteChrome';
import { SUPPORT_EMAIL } from '../lib/site';

// Marketing front door for the hybrid model: faculty prepare anywhere in
// the Faculty Portal, publish a package, the lab pulls it (internet only
// for that sync), and the exam itself runs fully offline in the lab.
// There is deliberately no online student mode.
const FLOW = [
  ['1 · Prepare anywhere', 'Faculty build classes, question banks and exams in the Faculty Portal — from the staff room, home, anywhere with a browser.'],
  ['2 · Publish the package', 'One publish action packages the exam, questions, student list and seating rules into a single versioned bundle.'],
  ['3 · Lab pulls it down', 'The lab teacher PC pulls the package when internet is available. That sync is the only moment the lab needs a connection.'],
  ['4 · Seating, automatically', 'Normal roll-order or shuffled Toast seating is generated from the class list and lab layout — faculty PDF included for Toast.'],
  ['5 · Readiness, then kiosks', 'Preflight checks PCs, seating and package completeness. Start the kiosk lobby, then the exam — every student screen locked full-screen.'],
  ['6 · Offline exam, results back', 'The exam runs entirely on the lab network. Afterwards the results package syncs back to the Faculty Portal; PDF/Excel and certificates are ready locally too.'],
];

const FEATURES = [
  ['Locked student screen', 'Fullscreen kiosk on every lab PC. No tab switching, no copy-paste, no other apps — students see only their exam.'],
  ['Seating without spreadsheets', 'Normal (roll order) or Toast (shuffled, neighbours separated) seating generated automatically, with a faculty seating PDF.'],
  ['Readiness before students sit', 'Package, PCs online, seating coverage and question counts are verified up front, with plain-language fixes for anything missing.'],
  ['Live monitoring', 'Watch every student live — progress, time left, integrity flags — with warn, extra-time and force-submit controls.'],
  ['Adaptive difficulty', 'Questions step up or down with each answer, with difficulty-weighted scoring and live level visibility for faculty.'],
  ['Answer key stays secret', 'Questions are served one by one and scored on the lab teacher PC. The key never reaches a student device.'],
  ['Results & certificates', 'Item analysis per question, results PDF/Excel, and certificates with QR verification — synced back to the Faculty Portal.'],
  ['Survives lab reality', 'Answers autosave as students write. A crashed PC rejoins with answers and time intact; a dropped internet connection changes nothing.'],
  ['Nothing heavy to install', 'Two installers, once. Faculty never install databases, containers or detection components by hand — updates are automatic.'],
];

export default function Landing() {
  return (
    <main>
      <section className="hero-band">
        <div className="container wide hero-grid">
          <div>
            <p className="eyebrow eyebrow-light">For college labs · Hybrid by design</p>
            <h1>Prepare exams anywhere.<br />Run them offline in your lab.</h1>
            <p className="lead lead-light">
              Proctify is the examination system built for how colleges actually
              work: faculty prepare in the Faculty Portal from anywhere, publish
              one package, and the lab pulls it down. Students then write in
              locked kiosks on your own lab network — no internet, no exam
              links, no online student mode.
            </p>
            <div className="hero-actions">
              <FacultyLoginButton className="btn btn-hero" />
              <Link className="btn btn-ghost-light" to="/downloads">Check lab downloads</Link>
            </div>
            <ul className="hero-points">
              <li>Free for colleges</li>
              <li>Exam runs fully offline</li>
              <li>Results sync back automatically</li>
            </ul>
          </div>
          <div className="product-mock" role="img"
            aria-label="Proctify exam day view: package pulled to the lab, readiness checks passed, seating generated, kiosks locked and results ready to sync back.">
            <div className="mock-bar"><span /><span /><span /><strong>Proctify — Exam day</strong></div>
            <div className="mock-body">
              <div className="mock-row"><span>Exam package</span><span className="mock-pill ok">Pulled to lab</span></div>
              <div className="mock-row"><span>Seating · Toast</span><span className="mock-pill ok">60 students assigned</span></div>
              <div className="mock-row"><span>Readiness</span><span className="mock-pill ok">All checks passed</span></div>
              <div className="mock-row"><span>Student kiosks</span><span className="mock-pill live">Locked · exam live</span></div>
              <div className="mock-row"><span>Internet</span><span className="mock-pill neutral">Not needed</span></div>
              <div className="mock-row"><span>Results</span><span className="mock-pill neutral">Sync back after exam</span></div>
              <div className="mock-progress" aria-hidden="true"><i style={{ width: '72%' }} /></div>
              <p className="mock-caption">Live monitoring · autosave on · answer key on teacher PC only</p>
            </div>
          </div>
        </div>
      </section>

      <section className="container wide section" aria-label="How Proctify works">
        <p className="eyebrow">The hybrid flow</p>
        <h2 className="section-title">Online preparation. Offline examination.</h2>
        <p className="muted lead">
          The internet is used only where it helps — faculty preparation and two
          short syncs. The exam itself never depends on it.
        </p>
        <div className="grid3">
          {FLOW.map(([title, body]) => (
            <article className="card flow-card" key={title}>
              <h3>{title}</h3><p className="muted">{body}</p>
            </article>
          ))}
        </div>
        <p><Link className="btn secondary" to="/guide">Read the full hybrid guide</Link></p>
      </section>

      <section className="band" aria-label="Why no online student mode">
        <div className="container wide band-grid">
          <div>
            <p className="eyebrow eyebrow-light">A deliberate choice</p>
            <h2>No online student mode. Ever.</h2>
            <p className="lead-light">
              There is no student login on the internet, no shareable exam link
              and no way to sit a Proctify exam from a hostel room. Identity is
              verified at the lab door, seating is assigned to a physical PC,
              and the screen stays locked until faculty end the exam. That is
              what makes results defensible.
            </p>
          </div>
          <ul className="check-list">
            <li>Students write only on approved lab PCs</li>
            <li>Assigned seating — Normal or Toast</li>
            <li>Questions served one at a time, key stays on the teacher PC</li>
            <li>Integrity flags reviewed by faculty, not auto-punished</li>
          </ul>
        </div>
      </section>

      <section className="container wide section" aria-label="Features">
        <p className="eyebrow">Built like a real exam system</p>
        <h2 className="section-title">Everything exam day needs, nothing it doesn’t</h2>
        <div className="grid3">
          {FEATURES.map(([title, body]) => (
            <article className="card" key={title}><h3>{title}</h3><p className="muted">{body}</p></article>
          ))}
        </div>
      </section>

      <section className="container wide section" id="download" aria-label="Downloads">
        <div className="card download-card">
          <p className="eyebrow">Downloads</p>
          <h2>Lab installers</h2>
          <p className="muted">
            Proctify Teacher on the teacher PC, Student Kiosk on every lab PC —
            installer availability is shown below; after the first release, setup is one-time with automatic updates. Faculty preparation needs
            no installation at all: it happens in the Faculty Portal.
          </p>
          <Downloads />
          <p className="muted">
            First time? Follow the <Link to="/setup">lab setup guide</Link> — most
            labs are ready in about 30 minutes.
          </p>
        </div>
      </section>

      <section className="container wide section" aria-label="Security and storage">
        <p className="eyebrow">Security &amp; storage</p>
        <h2 className="section-title">Your exam data, under your control</h2>
        <div className="grid3">
          <article className="card">
            <h3>Faculty Portal</h3>
            <p className="muted">Classes, question banks, exam drafts, published
              packages and returned results — behind individual faculty accounts
              with subject-level access.</p>
          </article>
          <article className="card">
            <h3>Lab teacher PC</h3>
            <p className="muted">Live answers, flags and timings are created and
              stored locally during the exam, then sent back as a results
              package. If sync has to wait, data waits safely with it.</p>
          </article>
          <article className="card">
            <h3>Student PCs</h3>
            <p className="muted">Locked kiosks that hold no answer key and keep no
              exam data once faculty close them. Nothing to extract, nothing
              left behind.</p>
          </article>
        </div>
        <p className="muted">
          Details: <Link to="/privacy">Privacy Policy</Link> ·{' '}
          <Link to="/data-retention">Data Retention</Link> ·{' '}
          <Link to="/acceptable-use">Acceptable Use</Link>
        </p>
      </section>

      <section className="container wide section" aria-label="Frequently asked questions">
        <p className="eyebrow">FAQ</p>
        <h2 className="section-title">Questions colleges ask first</h2>
        <Faq limit={4} />
      </section>

      <section className="container wide section" aria-label="About Proctify">
        <div className="card">
          <p className="eyebrow">About the project</p>
          <h2>Proctify — Secure Adaptive Digital Assessment</h2>
          <p className="muted">
            Built at MVGR College of Engineering (Autonomous), Department of
            Computer Science &amp; Engineering — B.Tech Batch 16A, 2023–2027 —
            to run real lab examinations end to end, and designed so other
            colleges can adopt it for educational use.
          </p>
          <p><strong>Team:</strong> G. Sai Srujana · Abdul Hai · B. Sushma Sri ·
            Ch. Venkata Sai Durga Prasad</p>
          <p><strong>Project guide:</strong> Dr. Aruna Srinivas, HoD, Dept. of CSE</p>
          <p className="muted">
            Want Proctify in your college? <Link to="/contact">Contact us</Link> or
            email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
          </p>
        </div>
      </section>

      <section className="cta-band" aria-label="Get started">
        <div className="container wide cta-inner">
          <div>
            <h2>Your next lab exam, without the chaos.</h2>
            <p className="lead-light">Prepare from anywhere. Pull the package. Check
              readiness. Start the kiosks.</p>
          </div>
          <div className="hero-actions">
            <FacultyLoginButton className="btn btn-hero" />
            <Link className="btn btn-ghost-light" to="/setup">Set up your lab</Link>
          </div>
        </div>
      </section>
    </main>
  );
}
