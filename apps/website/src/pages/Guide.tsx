import { Link } from 'react-router-dom';
import Faq from '../components/Faq';
import { FacultyLoginButton } from '../components/SiteChrome';
import { SUPPORT_EMAIL } from '../lib/site';

// The hybrid guide: faculty prepare anywhere in the Faculty Portal, publish
// a package, the lab pulls it (internet only for sync), automatic seating,
// readiness, fully offline exam, results sync back. No online student mode.
const STAGES: Array<[string, string, string[]]> = [
  ['Stage 1 — Prepare anywhere (Faculty Portal)',
    'Faculty work in the Faculty Portal from any browser — staff room, home, or between classes. Nothing to install, and no need to sit in the lab to build an exam.',
    [
      'Sign in with your own faculty account; you see only your subjects, classes, questions and results.',
      'Maintain classes/sections and student lists once, then reuse them every exam.',
      'Build question banks per subject, import questions from files, and preview exactly what students will see.',
      'Create the exam as a draft: subject, sections, duration, question mix and difficulty behaviour. Drafts can be edited freely until you publish.',
    ]],
  ['Stage 2 — Publish the exam package',
    'Publishing freezes the exam into one versioned package: exam settings, selected questions, the student list and the seating rules. What you publish is exactly what the lab will run — no last-minute drift between systems.',
    [
      'Review the summary before publishing: students, questions, duration and seating mode.',
      'Need a change after publishing? Edit and publish a new package version; the lab always pulls the latest published version.',
      'Unpublished drafts never reach the lab, and students never see questions before the exam.',
    ]],
  ['Stage 3 — The lab pulls the package (internet only for sync)',
    'On the lab teacher PC, pull the published package. This is one of only two moments that need internet, and only the teacher PC needs it — student PCs never touch the internet.',
    [
      'Pull ahead of time: the day before is ideal, so exam morning has no dependency on connectivity.',
      'The package is verified as complete on arrival; an incomplete pull is flagged, never silently used.',
      'No internet in the lab at all? Prepare and publish where you have connectivity, then pull during any brief connection window — the exam itself needs none.',
    ]],
  ['Stage 4 — Automatic seating: Normal or Toast',
    'Seating is generated from the class list and your one-time lab layout. Faculty choose the mode per exam; Proctify assigns every student to a specific PC.',
    [
      'Normal — roll-number order across PCs in physical order. Predictable, easy to verify at the door, ideal for regular class tests.',
      'Toast — shuffled assignment that separates neighbours, with a faculty seating PDF showing exactly who sits where. Ideal when copying is a concern.',
      'Publish seating to lock the plan. Kiosks do not open yet — students simply find their assigned PC.',
      'Spare PCs stay in reserve; if a system fails, a student can be moved without rebuilding the plan.',
    ]],
  ['Stage 5 — Readiness check',
    'Before any kiosk opens, Proctify runs a readiness check so problems surface while they are still easy to fix.',
    [
      'Package: complete, current version, question count matches the exam.',
      'People: every student in the list has an assigned seat; no duplicates, no one missing.',
      'Machines: assigned PCs are online, approved and running the kiosk; spares are available.',
      'Anything failing is listed in plain language with what to do — fix it, re-check, then proceed.',
    ]],
  ['Stage 6 — Kiosk lobby, then the offline exam',
    'Start Kiosk opens the lobby on assigned PCs: each screen shows the assigned student identity and waits. When the room is settled, Start Exam begins — fully offline, on the lab network.',
    [
      'Students confirm their identity on their assigned PC and write in a locked full-screen kiosk: no tabs, no other apps, no copy-paste.',
      'Questions are served one at a time from the teacher PC; the answer key never reaches a student device, and scoring happens on the teacher PC.',
      'Answers autosave continuously. A crashed or restarted PC rejoins with answers and remaining time intact.',
      'Faculty monitor live — progress, time left, integrity flags — and can warn, grant extra time with a reason, or force-submit.',
      'End Exam closes every kiosk. Students remain seated until faculty release the room.',
    ]],
  ['Stage 7 — Results back to the Faculty Portal',
    'When the exam ends, results are already computed on the teacher PC. The results package then syncs back to the Faculty Portal — the second and final internet moment.',
    [
      'Faculty review results, item analysis and flags in the portal from anywhere, and publish results when ready.',
      'Results PDF/Excel and QR-verifiable certificates can be generated locally in the lab immediately, even before sync.',
      'If the lab is offline after the exam, nothing is lost: the results package waits on the teacher PC and syncs when connectivity returns.',
    ]],
];

export default function Guide() {
  return (
    <main className="container wide">
      <section className="page-hero">
        <p className="eyebrow">Hybrid guide</p>
        <h1>How Proctify works, end to end</h1>
        <p className="muted lead">
          Faculty prepare anywhere. The lab pulls one published package. Seating
          and readiness are automatic. The exam runs offline in locked kiosks,
          and results come back to the Faculty Portal. There is no online
          student mode — by design.
        </p>
        <div className="hero-actions">
          <FacultyLoginButton />
          <Link className="btn secondary" to="/setup">Lab setup guide</Link>
          <Link className="btn secondary" to="/downloads">Downloads</Link>
        </div>
      </section>

      <section className="card sync-card" aria-label="What needs internet">
        <h2>What needs internet — and what never does</h2>
        <p className="table-scroll-hint">Scroll sideways to see the Internet column →</p>
        <div className="table-wrap guide-table-wrap" tabIndex={0} aria-label="Internet requirements table, scrollable">
          <table className="legal-table">
            <thead><tr><th>Step</th><th>Where</th><th>Internet?</th></tr></thead>
            <tbody>
              <tr><td>Prepare classes, questions, exams</td><td>Faculty Portal, anywhere</td><td>Yes — faculty only</td></tr>
              <tr><td>Publish exam package</td><td>Faculty Portal</td><td>Yes — faculty only</td></tr>
              <tr><td>Pull package to the lab</td><td>Lab teacher PC</td><td>Brief sync only</td></tr>
              <tr><td>Seating, readiness, kiosk lobby</td><td>Lab network</td><td>No</td></tr>
              <tr><td>Exam, monitoring, autosave, submission</td><td>Lab network</td><td>No — fully offline</td></tr>
              <tr><td>Results PDF/Excel, certificates</td><td>Lab teacher PC</td><td>No</td></tr>
              <tr><td>Results back to Faculty Portal</td><td>Lab teacher PC</td><td>Brief sync only</td></tr>
              <tr><td>Students writing from home / online</td><td>—</td><td>Not possible. No online student mode.</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      {STAGES.map(([title, intro, bullets]) => (
        <section className="card stage-card" key={title}>
          <h2>{title}</h2>
          <p className="muted">{intro}</p>
          <ul className="check-list dark">
            {bullets.map((b) => <li key={b}>{b}</li>)}
          </ul>
        </section>
      ))}

      <section className="card stage-card" aria-label="Security and storage">
        <h2>Security &amp; storage, plainly</h2>
        <div className="grid3">
          <article>
            <h3>Faculty Portal</h3>
            <p className="muted">Individual faculty accounts with subject-level
              access. Stores classes, question banks, drafts, published packages
              and returned results. Students have no access of any kind.</p>
          </article>
          <article>
            <h3>Lab teacher PC</h3>
            <p className="muted">Holds the pulled package and everything the exam
              creates: answers, timings, flags. Scoring happens here. Results
              sync back as one package; until then they stay local and safe.</p>
          </article>
          <article>
            <h3>Student kiosks</h3>
            <p className="muted">Approved lab PCs only, locked full-screen during
              the exam. No answer key on the device, no exam data left behind
              after faculty close the kiosks.</p>
          </article>
        </div>
        <p className="muted">
          Integrity flags are evidence for faculty judgement — Proctify never
          auto-punishes a student. Read the{' '}
          <Link to="/privacy">Privacy Policy</Link>,{' '}
          <Link to="/data-retention">Data Retention</Link> and{' '}
          <Link to="/acceptable-use">Acceptable Use</Link> pages for the formal version.
        </p>
      </section>

      <section className="section" aria-label="Frequently asked questions">
        <p className="eyebrow">FAQ</p>
        <h2 className="section-title">Frequently asked questions</h2>
        <Faq />
        <p className="muted">
          Still stuck? <Link to="/support">Visit Support</Link> or email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
        </p>
      </section>
    </main>
  );
}
