import { Link } from 'react-router-dom';
import Downloads from '../components/Downloads';
import { FacultyLoginButton } from '../components/SiteChrome';
import { SUPPORT_EMAIL } from '../lib/site';

// Simple lab setup: install two apps once, pair once, then exam day is
// Receive -> Start Kiosk -> Start Exam -> End -> Send results.
export default function Setup() {
  return (
    <main className="container wide">
      <section className="page-hero">
        <p className="eyebrow">Lab setup</p>
        <h1>Set up Proctify in your lab</h1>
        <p className="muted lead">
          One-time setup, then every exam is the same simple flow.
          Faculty prepare anywhere in the Faculty Portal — nothing to
          install for that. Students write only on lab PCs, offline.
        </p>
        <div className="hero-actions">
          <a className="btn" href="#download">Download installers</a>
          <FacultyLoginButton className="btn secondary" />
        </div>
      </section>

      <section className="card download-card" id="download">
        <h2>1. Install (one time)</h2>
        <Downloads />
        <p className="muted">Pick your lab type above — the steps are the same, only the files differ. The same exam package works in either lab.</p>
        <ol className="steps">
          <li><strong>Windows Lab:</strong> download the two <strong>Windows (.exe)</strong> installers. <strong>Linux Lab</strong> (Ubuntu/Debian/Mint): download the two <strong>Linux (.deb)</strong> installers and double-click each one — no terminal needed.</li>
          <li><strong>Teacher PC:</strong> install <strong>Proctify Teacher</strong> on one wired lab PC and finish first-run setup — it then opens as the Teacher app window (no browser needed); closing it keeps the lab server running in the tray. Everything it needs is included — no database, terminal or extra components to install by hand. It starts automatically at login.</li>
          <li><strong>Student PCs:</strong> install <strong>Student Kiosk</strong> on each lab PC. It starts hidden at login and finds the teacher PC automatically — students do nothing until the teacher starts the kiosk.</li>
          <li>In Teacher → <strong>Laboratory</strong>, approve each PC and set its permanent number (PC-001) and row/seat once. Mark spare PCs. Seating uses this layout automatically for every exam.</li>
        </ol>
      </section>

      <section className="card stage-card">
        <h2>2. Pair the lab (one time)</h2>
        <ol className="steps">
          <li>Faculty Portal → <strong>Labs</strong> → Create pairing code.</li>
          <li>Teacher → <strong>Receive Exam</strong> → enter the 6-digit code. Done — nothing else to copy or configure.</li>
          <li>Optional CCTV: Teacher → Laboratory → CCTV → save Camera 1/2 → <strong>Start detection</strong>. First start sets itself up automatically.</li>
        </ol>
      </section>

      <section className="card stage-card">
        <h2>3. Every exam (simple flow)</h2>
        <ol className="steps">
          <li><strong>Faculty:</strong> create exam in the Faculty Portal → <strong>Publish to lab</strong>.</li>
          <li><strong>Lab:</strong> Teacher → <strong>Receive Exam</strong> → Receive exam &amp; do seating → check preview (Normal roll order or Toast random).</li>
          <li><strong>Start Kiosk</strong> — students sit at assigned PCs and verify identity.</li>
          <li><strong>Start Exam</strong> — fully offline, locked full-screen, answers autosave. Monitor live; warn, add time or move a student to a spare PC if needed.</li>
          <li><strong>End Exam</strong> → results PDF/Excel and certificates → <strong>Send results to faculty</strong>.</li>
        </ol>
        <p className="muted">
          Do one small practice exam first. Stuck? See <Link to="/support">Support</Link> or
          email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> with the exact error message.
        </p>
      </section>
    </main>
  );
}
