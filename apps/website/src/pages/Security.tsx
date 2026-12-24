import { Link } from 'react-router-dom';
import Reveal from '../components/Reveal';
import { SUPPORT_EMAIL } from '../lib/site';

// Security, stated plainly: five layers, each one something the product
// actually does today. No claim on this page goes beyond the software.
const LAYERS: Array<[string, string]> = [
  ['The exam stays in the lab',
    'Students write on approved lab PCs, in a locked full-screen kiosk, on your own lab network. There is no student login on the internet and no exam link to share, so there is nothing to sit from a hostel room or forward to a friend. The exam runs with the internet disconnected.'],
  ['The answer key never reaches student PCs',
    'Exams travel to the lab as a signed package with the answer key encrypted. Questions are served one at a time and scored on the lab teacher PC. A student PC holds no key to extract, and keeps no exam data after faculty close the kiosk.'],
  ['Only your lab and your faculty get in',
    'A lab is paired once with a 6-digit code, so only that lab can receive its packages. In the Faculty Portal every teacher has an individual account and sees only their own classes, questions and results. Lab PCs are approved one by one before they can join an exam.'],
  ['Faculty watch, faculty decide',
    'Live monitoring shows progress, time left and integrity flags for every student, with warn, extra-time, pause and move-to-spare-PC controls. Optional CCTV detection raises phone, standing, leaving and count-mismatch alerts with snapshots. Every alert is for teacher review — Proctify never punishes a student automatically.'],
  ['Records you can check afterwards',
    'An audit log records who did what, results export to PDF and Excel, certificates can be verified, and the lab database can be backed up and restored from Settings. Installer downloads are published with SHA256 checksums so your lab team can verify the files before installing.'],
];

export default function Security() {
  return (
    <main className="container wide">
      <section className="page-hero">
        <p className="eyebrow">Security</p>
        <h1>Five layers between the paper and the student</h1>
        <p className="muted lead">
          Exam security is not one feature. Proctify layers the physical lab,
          the package, the accounts, live supervision and the record — so a
          failure in one place does not open the exam.
        </p>
      </section>

      <Reveal>
        <div className="layer-list">
          {LAYERS.map(([title, body], i) => (
            <article className="layer" key={title}>
              <span className="layer-num" aria-hidden="true">{i + 1}</span>
              <div>
                <h2>{title}</h2>
                <p className="muted">{body}</p>
              </div>
            </article>
          ))}
        </div>
      </Reveal>

      <Reveal>
        <section className="grid2" aria-label="Where data lives">
          <article className="card">
            <h2>Where data lives</h2>
            <ul className="check-list dark">
              <li><strong>Faculty Portal:</strong> classes, question banks, exam drafts, published packages, returned results.</li>
              <li><strong>Lab teacher PC:</strong> live answers, flags and timings during the exam, then the results package.</li>
              <li><strong>Student PCs:</strong> the locked exam screen only. No answer key, no data left behind.</li>
            </ul>
            <p className="muted">
              Full detail: <Link to="/privacy">Privacy Policy</Link> ·{' '}
              <Link to="/data-retention">Data Retention</Link>
            </p>
          </article>
          <article className="card">
            <h2>What we will not claim</h2>
            <p className="muted">
              No software can stop a student memorising a question, and a
              camera cannot see everything. Proctify is built to make
              cheating hard, visible and reviewable — assigned seating,
              locked screens, flags and snapshots a teacher can act on —
              not to promise the impossible.
            </p>
            <p className="muted">
              Questions about security in your lab? Email{' '}
              <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
            </p>
          </article>
        </section>
      </Reveal>
    </main>
  );
}
