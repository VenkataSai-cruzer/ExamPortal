import { Link } from 'react-router-dom';
import Downloads from '../components/Downloads';
import { SiteFooter } from '../components/LegalLayout';

// Download-only front door: what Proctify is, who built it, LAN installer
// downloads and the lab setup guide. No online exam mode.
export default function Landing() {
  return (
    <main className="container wide">
      <header className="hero">
        <p className="eyebrow">Proctify · Secure Adaptive Digital Assessment</p>
        <h1>Offline exams for your college lab.</h1>
        <p className="muted lead">
          Proctify runs computer-based tests on your own lab network — no
          internet needed. Install the server on the teacher PC and the kiosk
          on student PCs; publish an exam and kiosk mode opens full-screen on
          every system. Exam data never leaves the college.
        </p>
        <div className="hero-actions">
          <a className="btn" href="#download">Download for your lab</a>
          <Link className="btn secondary" to="/setup">Lab setup guide</Link>
        </div>
      </header>

      <section className="card" id="download" aria-label="Downloads">
        <p className="eyebrow">For college labs · LAN</p>
        <h2>Download Proctify</h2>
        <p className="muted">
          Server installer for the teacher PC, student kiosk for lab PCs.
          Installed apps check for new releases and update themselves.
        </p>
        <Downloads />
      </section>

      <section aria-label="Features">
        <h2>Built like a real exam system</h2>
        <div className="grid3">
          {[
            ['Locked student screen', 'Fullscreen kiosk on every lab PC. No tab switching, no copy, no other apps during the exam.'],
            ['Publish opens kiosks', 'One teacher action: publish the exam and kiosk mode opens directly on all student systems.'],
            ['Live monitoring', 'Faculty watch every student live — progress, time left, flags — with warn, extra-time and force-submit controls.'],
            ['Adaptive difficulty', 'Questions step up or down with each answer, with difficulty-weighted scoring and live level visibility.'],
            ['Answer key stays secret', 'Questions served one by one; scoring on the server. The key never reaches a student device.'],
            ['Results & certificates', 'Publish results when ready, item analysis per question, signed certificates anyone can verify by QR.'],
          ].map(([title, body]) => (
            <article className="card" key={title}><h3>{title}</h3><p className="muted">{body}</p></article>
          ))}
        </div>
      </section>

      <section className="grid2" aria-label="How it works">
        <article className="card">
          <h2>Faculty — how it works</h2>
          <ol className="steps">
            <li>Install the Proctify server on the teacher PC in the lab.</li>
            <li>Add sections, subjects, students and questions — or import them.</li>
            <li>Create the exam and publish. Student kiosks open automatically.</li>
            <li>Watch live, then publish results and certificates.</li>
          </ol>
          <Link className="btn secondary" to="/setup">Read the setup guide</Link>
        </article>
        <article className="card">
          <h2>Students — how it works</h2>
          <ol className="steps">
            <li>Sit at your lab PC — the exam opens full-screen when faculty publish.</li>
            <li>Log in with your registration number and password.</li>
            <li>Write the exam locked-in; answers save automatically as you go.</li>
            <li>Submit and remain seated until faculty close the kiosks.</li>
          </ol>
        </article>
      </section>

      <section className="card" aria-label="Project details">
        <p className="eyebrow">About the project</p>
        <h2>Proctify — Secure Adaptive Digital Assessment</h2>
        <p className="muted">
          B.Tech final-year project, Batch 16A, Department of Computer Science
          &amp; Engineering, MVGR College of Engineering (Autonomous),
          2023–2027 batch.
        </p>
        <p><strong>Team:</strong> G. Sai Srujana · Abdul Hai · B. Sushma Sri ·
          Ch. Venkata Sai Durga Prasad</p>
        <p><strong>Project guide:</strong> Dr. Aruna Srinivas, HoD, Dept. of CSE</p>
        <p className="muted">
          Questions about using Proctify in your college?{' '}
          <Link to="/contact">Contact us</Link> or email{' '}
          <a href="mailto:proctify.support@gmail.com">proctify.support@gmail.com</a>.
        </p>
      </section>

      <SiteFooter />
    </main>
  );
}
