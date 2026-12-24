import { Link } from 'react-router-dom';
import Downloads from '../components/Downloads';
import { FacultyLoginButton } from '../components/SiteChrome';
import { SUPPORT_EMAIL } from '../lib/site';

// Lab setup guide for the hybrid model: one-time lab install + layout, then
// the repeatable exam-day routine (pull package → seating → readiness →
// kiosk lobby → offline exam → results back).
export default function Setup() {
  return (
    <main className="container wide">
      <section className="page-hero">
        <p className="eyebrow">Lab setup guide</p>
        <h1>Set up Proctify in your lab</h1>
        <p className="muted lead">
          One-time setup takes about 30 minutes for the first lab. After that,
          exam day is a short routine: pull the published package, generate
          seating, pass readiness, start kiosks. Faculty preparation happens in
          the Faculty Portal — nothing to install for that.
        </p>
        <div className="hero-actions">
          <a className="btn" href="#download">Check installer availability</a>
          <FacultyLoginButton className="btn secondary" />
          <Link className="btn secondary" to="/guide">How the hybrid flow works</Link>
        </div>
      </section>

      <section className="card download-card" id="download">
        <h2>1. Download the installers</h2>
        <Downloads />
      </section>

      <section className="card stage-card">
        <h2>2. Teacher PC — install Proctify Teacher</h2>
        <ol className="steps">
          <li>Pick one wired PC in the lab as the teacher PC. Keep it on the same
            network as the student PCs; it is the only lab machine that ever
            needs internet, and only to pull packages and return results.</li>
          <li>Run the <strong>Proctify Teacher</strong> installer and finish
            first-run setup: college profile and lab details. Faculty never
            install databases or extra components by hand.</li>
          <li>Note the lab address shown on the dashboard (for example{' '}
            <code>http://192.168.1.10:3000</code>). Student PCs normally find the
            teacher PC automatically by LAN discovery; the address is the
            manual fallback.</li>
        </ol>
      </section>

      <section className="card stage-card">
        <h2>3. Student PCs — install the kiosk</h2>
        <ol className="steps">
          <li>Run the <strong>Student Kiosk</strong> installer on each lab PC.</li>
          <li>Open it once: it discovers the teacher PC automatically, or enter
            the lab address from step 2.</li>
          <li>On the teacher PC, approve each PC under <strong>Kiosks</strong> so
            only known lab systems can join an exam.</li>
          <li>Leave student PCs powered on with the kiosk agent running before
            exam time — kiosks can only open on PCs that are on.</li>
        </ol>
      </section>

      <section className="card stage-card">
        <h2>4. One-time lab layout</h2>
        <ol className="steps">
          <li>Record the lab layout once: rows/columns and the physical order of
            PCs. Automatic seating — Normal roll order and Toast shuffle —
            is generated from this layout, so get it right once and reuse it
            for every exam.</li>
          <li>Mark spare PCs. Readiness uses them to cover failures without
            rebuilding the seating plan.</li>
          <li>Back up the teacher PC data folder, and test restoring it once,
            before the first real exam.</li>
        </ol>
      </section>

      <section className="card stage-card">
        <h2>5. First practice exam (do not skip this)</h2>
        <ol className="steps">
          <li>In the <strong>Faculty Portal</strong>, create a small practice exam
            for one section and publish the package.</li>
          <li>On the teacher PC, pull the package, generate seating (try both
            Normal and Toast), and run the readiness check until it passes.</li>
          <li>Start the kiosk lobby on a few PCs, start the exam, submit as a
            test student, and end the exam to close the kiosks.</li>
          <li>Confirm results appear locally, export the PDF/Excel, and check
            the results package syncs back to the Faculty Portal.</li>
        </ol>
      </section>

      <section className="card stage-card">
        <h2>6. Exam day routine</h2>
        <ol className="steps">
          <li><strong>Before:</strong> faculty publish the package from the
            Faculty Portal; the teacher PC pulls it (ideally the day before).</li>
          <li><strong>Seating:</strong> generate Normal or Toast seating and
            publish it. For Toast, keep the faculty seating PDF at the door.</li>
          <li><strong>Readiness:</strong> run the check — package, seating
            coverage, PCs online, spares. Fix anything listed, then re-check.</li>
          <li><strong>Kiosk lobby:</strong> start kiosks; students sit at their
            assigned PCs and confirm their identity on screen.</li>
          <li><strong>Exam:</strong> start the exam. It runs fully offline;
            monitor live, warn or extend time with a reason when needed.</li>
          <li><strong>Close:</strong> end the exam to close all kiosks, generate
            results PDF/Excel and certificates, and let results sync back to
            the Faculty Portal.</li>
        </ol>
        <p className="muted">
          Stuck during setup? See <Link to="/support">Support</Link> or email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> with your lab
          size, operating system version and the exact error message.
        </p>
      </section>
    </main>
  );
}
