import { Link } from 'react-router-dom';
import Downloads from '../components/Downloads';
import { SiteFooter } from '../components/LegalLayout';

// LAN lab setup guide: server PC + student kiosk PCs, first exam.
export default function Setup() {
  return (
    <main className="container">
      <p><Link to="/">← Proctify home</Link></p>
      <p className="eyebrow">Lab setup guide</p>
      <h1>Set up Proctify in your lab</h1>
      <p className="muted lead">
        One teacher PC runs the server; every student PC runs the locked kiosk.
        Everything works on your lab network with zero internet. Budget about
        30 minutes for the first lab.
      </p>

      <section className="card" id="download">
        <h2>1. Download the installers</h2>
        <Downloads />
      </section>

      <section className="card">
        <h2>2. Teacher PC — install the server</h2>
        <ol className="steps">
          <li>Pick one wired PC in the lab as the exam server. Keep it on the
            same network as the student PCs.</li>
          <li>Run the <strong>Proctify Server</strong> installer and finish the
            first-run setup: college name, admin account, sections and subjects.</li>
          <li>Note the server address shown on the dashboard
            (for example <code>http://192.168.1.10:3000</code>). Student PCs
            normally find the server automatically by LAN discovery; the
            address is the manual fallback.</li>
          <li>Create faculty logins and assign each faculty their subjects, so
            every teacher sees only their own questions, exams and results.</li>
        </ol>
      </section>

      <section className="card">
        <h2>3. Student PCs — install the kiosk</h2>
        <ol className="steps">
          <li>Run the <strong>Student Kiosk</strong> installer on each lab PC.</li>
          <li>Open it once: it discovers the server automatically, or enter the
            server address from step 2.</li>
          <li>On the teacher PC, approve each PC under <strong>Kiosks</strong> so
            only known lab systems can join an exam.</li>
          <li>Leave student PCs powered on with the kiosk agent running before
            exam time — publishing can only open kiosks on PCs that are on.</li>
        </ol>
      </section>

      <section className="card">
        <h2>4. Before the first exam</h2>
        <ol className="steps">
          <li>Add or import students (name, registration number, section) and
            your question bank, or import questions from a file.</li>
          <li>Run one short practice exam with a few PCs: publish, watch kiosk
            mode open full-screen, submit, and check results.</li>
          <li>Check Live Monitoring and projector mode from the teacher PC.</li>
          <li>Back up the server data folder, and test restoring it once.</li>
        </ol>
      </section>

      <section className="card">
        <h2>5. Exam day</h2>
        <ol className="steps">
          <li>Create the exam, check the preflight counts (students, PCs online,
            questions), then <strong>Publish</strong> — kiosk mode opens directly
            on all student systems.</li>
          <li>Students log in on their assigned PC and write locked-in; answers
            autosave, and a crashed PC rejoins with answers and time intact.</li>
          <li>Monitor live, warn or extend time with a reason when needed.</li>
          <li>When everyone has submitted, end the exam to close all kiosks,
            then publish results and generate certificates.</li>
        </ol>
        <p className="muted">
          Stuck during setup? Email{' '}
          <a href="mailto:proctify.support@gmail.com">proctify.support@gmail.com</a>{' '}
          with your lab size, Windows version and the exact error message.
        </p>
      </section>

      <SiteFooter />
    </main>
  );
}
