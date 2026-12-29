import { Link } from 'react-router-dom';
import { FacultyLoginButton } from '../components/SiteChrome';
import { SUPPORT_EMAIL } from '../lib/site';

// The hybrid guide: faculty prepare anywhere in the Faculty Portal, publish
// a package, the lab pulls it (internet only for sync), automatic seating,
// readiness, fully offline exam, results sync back. No online student mode.
const STAGES: Array<[string, string, string[]]> = [
  ['1. Prepare anywhere (Faculty Portal)',
    'Faculty work from any browser — staff room or home. Nothing to install, no need to sit in the lab.',
    [
      'Add classes, subjects, students and questions once (type, or import CSV/Excel/PDF and review before saving).',
      'Create the exam: class, subject, duration, questions per student, seating Normal (roll-number order) or Toast (random, with faculty seating PDF).',
      'Publish to lab — one click. One-time only: pair the lab with a 6-digit code from Labs.',
    ]],
  ['2. Run offline in the lab',
    'The teacher PC receives the exam (brief internet sync, or an exam file if the lab is offline). Everything after that is on the lab network — student PCs never touch the internet.',
    [
      'Receive Exam → seating is done automatically on this lab\'s PCs → check the preview: students, questions, systems ready.',
      'Start Kiosk: each assigned PC shows the student identity in the lobby. Start Exam: locked full-screen, answers autosave, a crashed PC rejoins with answers and time intact.',
      'Monitor live — progress, flags, CCTV alerts — warn, add time with a reason, or move a student to a spare PC. Flags are evidence for faculty judgement, never automatic punishment.',
    ]],
  ['3. Results back automatically',
    'End Exam closes every kiosk. Results are computed on the teacher PC and sent back to the Faculty Portal.',
    [
      'Results PDF/Excel and QR-verifiable certificates are ready in the lab immediately, even before sync.',
      'Send results to faculty — one click. If the lab is offline afterwards, nothing is lost; results wait safely and sync when connectivity returns.',
      'There is no online student mode — by design. The answer key never reaches a student device.',
    ]],
];

export default function Guide() {
  return (
    <main className="container wide">
      <section className="page-hero">
        <p className="eyebrow">How it works</p>
        <h1>How Proctify works, end to end</h1>
        <p className="muted lead">
          Prepare anywhere. Publish to lab. Receive, Start Kiosk, Start Exam,
          End, Send results. The exam runs offline in locked kiosks —
          there is no online student mode, by design.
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

      <section className="card stage-card" aria-label="Frequently asked questions">
        <h2>Questions?</h2>
        <p className="muted">
          Seating, offline exams, data storage, Ubuntu labs and cost are
          answered in the <Link to="/support">Support &amp; FAQ</Link> — one
          searchable list, kept in one place. Still stuck? Email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
        </p>
        <p><Link className="btn secondary" to="/support">Read the FAQ</Link></p>
      </section>
    </main>
  );
}
