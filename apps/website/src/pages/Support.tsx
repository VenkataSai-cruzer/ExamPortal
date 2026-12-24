import { Link } from 'react-router-dom';
import Faq from '../components/Faq';
import { SUPPORT_EMAIL } from '../lib/site';

// Support: self-serve answers first, then a clear route to a human.
const TROUBLE: Array<[string, string]> = [
  ['The lab cannot pull the published package',
    'Confirm the exam is published (not just saved as a draft) in the Faculty Portal, then check the teacher PC has internet for the pull. Pulling the day before the exam avoids exam-morning pressure. The exam itself never needs internet once the package is in the lab.'],
  ['A student PC does not appear in readiness',
    'Check the PC is powered on, connected to the lab network and running the Student Kiosk, and that faculty approved it under Kiosks. Re-run the readiness check — it lists exactly which assigned PCs are missing so you can swap in a spare.'],
  ['Seating looks wrong',
    'Verify the class list and lab layout first — seating is generated from both. Normal seating follows roll order across physical PCs; Toast is intentionally shuffled and the faculty PDF is the source of truth. Correct it before Start Kiosk; seating is prepared automatically.'],
  ['Internet dropped during or after the exam',
    'During: nothing to do — the exam is fully offline. After: results remain on the teacher PC and sync back when connectivity returns. Export results PDF/Excel locally if you need them immediately.'],
  ['A PC crashed mid-exam',
    'Restart the PC and reopen the kiosk; the student rejoins with answers and remaining time intact. If the hardware is dead, move the student to a spare PC using the seating plan.'],
  ['Results have not appeared in the Faculty Portal',
    'Check the teacher PC is online and the results sync completed. Results are never lost while waiting — they stay on the teacher PC until the sync succeeds.'],
];

export default function Support() {
  return (
    <main className="container wide">
      <section className="page-hero">
        <p className="eyebrow">Support</p>
        <h1>Help for faculty &amp; lab staff</h1>
        <p className="muted lead">
          Start with the guides — most exam-day questions are answered there.
          If you still need us, email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> with your college,
          lab size and the exact message on screen.
        </p>
        <div className="hero-actions">
          <Link className="btn" to="/guide">How it works</Link>
          <Link className="btn secondary" to="/setup">Lab setup guide</Link>
          <Link className="btn secondary" to="/contact">Contact us</Link>
        </div>
      </section>

      <section className="section" aria-label="Troubleshooting">
        <h2 className="section-title">Common problems, quick fixes</h2>
        <div className="grid2">
          {TROUBLE.map(([title, body]) => (
            <details className="card trouble-item" key={title}><summary>{title}</summary><p className="muted">{body}</p></details>
          ))}
        </div>
      </section>

      <section className="section" aria-label="Frequently asked questions">
        <p className="eyebrow">FAQ</p>
        <h2 className="section-title">Frequently asked questions</h2>
        <Faq />
      </section>

      <section className="card" aria-label="Contact support">
        <h2>Still need help?</h2>
        <p className="muted">
          Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> or use the{' '}
          <Link to="/contact">contact form</Link>. For setup help include your lab
          size, operating system version and the exact error message — a photo of
          the screen helps too. For anything about a specific student’s exam data,
          contact the faculty/institution that ran the exam; they control that data.
        </p>
      </section>
    </main>
  );
}
