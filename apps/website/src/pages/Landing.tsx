import { Link } from 'react-router-dom';
import Downloads from '../components/Downloads';
import Faq from '../components/Faq';
import Reveal from '../components/Reveal';
import { FacultyLoginButton } from '../components/SiteChrome';
import { SUPPORT_EMAIL } from '../lib/site';

// Front door. One story, in order: prepare in the Faculty Portal, publish
// to the lab, students write offline in locked kiosks, results come back.
// The fully offline local route is stated just as plainly. No invented
// numbers, no testimonials, no buzzwords.
const FLOW: Array<[string, string]> = [
  ['Prepare', 'Faculty build classes, question banks and exams in the Faculty Portal, from the staff room or home. Import students and questions from Excel or PDF and check the preview before saving.'],
  ['Publish to the lab', 'One click sends the exam to your lab as a signed package — questions, class list and seating choice included, answer key encrypted.'],
  ['Run it offline', 'The lab teacher receives the exam, seating is done automatically, and students write in locked kiosks on the lab network. No internet needed from this point.'],
  ['Results back', 'End the exam and the results PDF, Excel and certificates are ready in the lab. Send them back to the Faculty Portal with one click.'],
];

const FEATURES: Array<[string, string]> = [
  ['Seating done for you', 'Normal roll order, or Toast random seating that separates neighbours, with a seating PDF for faculty. Students sit at the PC assigned to them.'],
  ['Locked student screen', 'Full-screen kiosk on every lab PC. Students see their exam and nothing else — no other apps, no browser, no copy-paste.'],
  ['Live monitoring', 'See every student live: progress, time left, flags. Warn a student, add time, pause the exam, or move someone to a spare PC without losing answers.'],
  ['CCTV alerts, teacher decides', 'Optional camera detection flags phones, standing, leaving and wrong head-counts, with snapshots. Faculty review every alert — nothing is punished automatically.'],
  ['Answers that survive the lab', 'Answers save as students write. A crashed PC rejoins with answers and time intact, and a dropped internet connection changes nothing.'],
  ['Two installers, once', 'Proctify Teacher on the teacher PC, Student Kiosk on each student PC. Nothing else for faculty to install by hand — no databases, no containers.'],
];

export default function Landing() {
  return (
    <main>
      <section className="hero-band">
        <div className="container wide hero-grid">
          <div>
            <p className="hero-badge"><span className="dot" aria-hidden="true" />For college computer labs</p>
            <h1>Prepare exams anywhere. Run them offline in your lab.</h1>
            <p className="lead-light">
              Faculty prepare exams in the Faculty Portal and publish them to
              the lab. Students write in locked kiosks on your own lab
              network — Windows or Ubuntu PCs, no internet during the exam,
              no exam links, no online student mode.
            </p>
            <div className="hero-actions">
              <Link className="btn btn-hero" to="/downloads">Download for your lab</Link>
              <FacultyLoginButton className="btn btn-ghost-light" />
            </div>
            <ul className="hero-points">
              <li>No licence fee for colleges</li>
              <li>Exam runs fully offline</li>
              <li>Results and certificates included</li>
            </ul>
          </div>
          <div className="product-mock" role="img"
            aria-label="Proctify Teacher on exam day: exam received in the lab, seating ready, kiosks locked, results ready to send back.">
            <div className="mock-bar">
              <span className="win-dot" /><span className="win-dot" /><span className="win-dot" />
              <strong>Proctify Teacher — Exam day</strong>
            </div>
            <div className="mock-shell">
              <div className="mock-side" aria-hidden="true">
                <p>EXAM DAY</p>
                <span className="mock-nav">Home</span>
                <span className="mock-nav">Receive Exam</span>
                <span className="mock-nav active">Exams</span>
                <span className="mock-nav">Live Monitor</span>
                <span className="mock-nav">Results</span>
                <p>PREPARE &amp; LAB</p>
                <span className="mock-nav">Students</span>
                <span className="mock-nav">Questions</span>
                <span className="mock-nav">Laboratory</span>
                <span className="mock-nav">Settings</span>
              </div>
              <div className="mock-body">
                <h3>Data Structures — Unit Test</h3>
                <p className="mock-sub">III CSE-A · Toast seating · lab network only</p>
                <div className="mock-row"><span>Exam received in lab</span><span className="mock-pill ok">Ready</span></div>
                <div className="mock-row"><span>Seating</span><span className="mock-pill ok">Assigned</span></div>
                <div className="mock-row"><span>Student kiosks</span><span className="mock-pill live">Locked · exam live</span></div>
                <div className="mock-row"><span>Internet</span><span className="mock-pill neutral">Not needed</span></div>
                <div className="mock-row"><span>Results</span><span className="mock-pill neutral">Send back after exam</span></div>
                <div className="mock-progress" aria-hidden="true"><i style={{ width: '72%' }} /></div>
                <p className="mock-caption">Answers save as students write · answer key stays on the teacher PC</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="container wide section" aria-label="How Proctify works">
        <Reveal>
          <p className="eyebrow">How it works</p>
          <h2 className="section-title">From preparation to results, in four steps</h2>
          <p className="muted section-lead">
            The internet is used only where it helps: faculty preparation and
            two short syncs. The exam itself never depends on it.
          </p>
          <div className="flow-steps">
            {FLOW.map(([title, body], i) => (
              <article className="card flow-step" key={title}>
                <span className="step-num" aria-hidden="true">{i + 1}</span>
                <h3>{title}</h3>
                <p className="muted">{body}</p>
              </article>
            ))}
          </div>
          <div className="card">
            <h3>No internet in the lab at all?</h3>
            <p className="muted">
              Create the exam directly in the lab Teacher app and run the
              same flow — seating, kiosk lobby, exam, results PDF/Excel and
              certificates — entirely on the lab network. Online preparation
              is an option, never a requirement.
            </p>
            <p><Link className="btn secondary" to="/guide">Read how it works in detail</Link></p>
          </div>
        </Reveal>
      </section>

      <section className="container wide section" aria-label="Windows and Ubuntu labs">
        <Reveal>
          <p className="eyebrow">Your lab, as it is</p>
          <h2 className="section-title">Windows lab or Ubuntu lab — same Proctify</h2>
          <p className="muted section-lead">
            Install the pair that matches your lab. The screens, flow and
            features are identical, and the same exam package works in
            either lab.
          </p>
          <div className="lab-grid">
            <article className="card lab-card">
              <div className="lab-os"><h3>Windows Lab</h3><span className="badge">.exe installers</span></div>
              <ul className="check-list dark">
                <li>Proctify Teacher on the teacher PC</li>
                <li>Student Kiosk on every student PC</li>
                <li>Starts automatically at login, updates itself between exams</li>
              </ul>
              <p><Link to="/downloads">Get the Windows installers →</Link></p>
            </article>
            <article className="card lab-card">
              <div className="lab-os"><h3>Ubuntu Lab</h3><span className="badge">.deb installers</span></div>
              <ul className="check-list dark">
                <li>Proctify Teacher on the teacher PC</li>
                <li>Student Kiosk on every student PC</li>
                <li>Double-click to install — no terminal for faculty</li>
              </ul>
              <p><Link to="/downloads">Get the Ubuntu installers →</Link></p>
            </article>
          </div>
        </Reveal>
      </section>

      <section className="band" aria-label="Why there is no online student mode">
        <div className="container wide band-grid">
          <div>
            <p className="eyebrow eyebrow-light">A deliberate choice</p>
            <h2>Students never write exams online.</h2>
            <p className="lead-light">
              There is no student login on the internet and no exam link to
              share. Identity is checked at the lab door, each student sits
              at an assigned PC, and the screen stays locked until faculty
              end the exam. That is what makes the results worth trusting.
            </p>
            <p><Link className="btn btn-ghost-light" to="/security">See the five security layers</Link></p>
          </div>
          <ul className="check-list">
            <li>Only approved lab PCs can join an exam</li>
            <li>Assigned seating — Normal or Toast</li>
            <li>Answer key never reaches student PCs</li>
            <li>Flags and CCTV alerts reviewed by faculty</li>
          </ul>
        </div>
      </section>

      <section className="container wide section" aria-label="Features">
        <Reveal>
          <p className="eyebrow">Features</p>
          <h2 className="section-title">What exam day actually needs</h2>
          <div className="grid3">
            {FEATURES.map(([title, body]) => (
              <article className="card feature-card" key={title}>
                <h3>{title}</h3>
                <p className="muted">{body}</p>
              </article>
            ))}
          </div>
        </Reveal>
      </section>

      <section className="container wide section" id="download" aria-label="Downloads">
        <Reveal>
          <div className="card download-card">
            <p className="eyebrow">Downloads</p>
            <h2>Install once per lab</h2>
            <p className="muted">
              Proctify Teacher on the teacher PC, Student Kiosk on every
              student PC. Faculty preparation needs no installation — it
              happens in the Faculty Portal from any browser.
            </p>
            <Downloads />
            <p className="muted">
              First time? Follow the <Link to="/setup">lab setup guide</Link> —
              install, pair the lab once, run a practice exam.
            </p>
          </div>
        </Reveal>
      </section>

      <section className="container wide section" aria-label="Frequently asked questions">
        <Reveal>
          <p className="eyebrow">FAQ</p>
          <h2 className="section-title">Questions colleges ask first</h2>
          <Faq limit={4} />
        </Reveal>
      </section>

      <section className="container wide section" aria-label="About Proctify">
        <Reveal>
          <div className="card">
            <p className="eyebrow">About the project</p>
            <h2>Proctify — Secure Adaptive Digital Assessment</h2>
            <p className="muted">
              Built at MVGR College of Engineering (Autonomous), Department
              of Computer Science &amp; Engineering — B.Tech Batch 16A,
              2023–2027 — to run real lab examinations end to end, and made
              so other colleges can use it for their own labs.
            </p>
            <p><strong>Team:</strong> G. Sai Srujana · Abdul Hai · B. Sushma Sri ·
              Ch. Venkata Sai Durga Prasad</p>
            <p><strong>Project guide:</strong> Dr. Aruna Srinivas, HoD, Dept. of CSE</p>
            <p className="muted">
              Want Proctify in your college? <Link to="/contact">Contact us</Link> or
              email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
            </p>
          </div>
        </Reveal>
      </section>

      <section className="cta-band" aria-label="Get started">
        <div className="container wide cta-inner">
          <div>
            <h2>Set up your lab once. Every exam after that is routine.</h2>
            <p className="lead-light">Install, pair, practice exam — then exam day is four clicks.</p>
          </div>
          <div className="hero-actions">
            <Link className="btn btn-hero" to="/downloads">Download for your lab</Link>
            <FacultyLoginButton className="btn btn-ghost-light" />
          </div>
        </div>
      </section>
    </main>
  );
}
