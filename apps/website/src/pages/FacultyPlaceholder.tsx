import { Link } from 'react-router-dom';
import { SUPPORT_EMAIL } from '../lib/site';

// Placeholder for the default "/faculty" Faculty Login target. The Faculty
// Portal is a separate application; set VITE_FACULTY_PORTAL_URL to its
// deployed URL and Faculty Login will go straight there instead.
export default function FacultyPlaceholder() {
  return (
    <main className="container">
      <section className="page-hero">
        <p className="eyebrow">Faculty Portal</p>
        <h1>The Faculty Portal lives separately</h1>
        <p className="muted lead">
          Faculty sign in to the Faculty Portal — a separate, secure workspace
          for preparing classes, question banks and exams from anywhere. This
          website is the public front door: product information, downloads,
          setup and support. There is no student login here, and no online
          student exam mode anywhere in Proctify.
        </p>
        <p className="muted">
          If you are faculty and expected a sign-in screen, your college’s
          Faculty Portal address has not been linked from this site yet —
          contact your Proctify administrator, or email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
        </p>
        <div className="hero-actions">
          <Link className="btn" to="/guide">How Proctify works</Link>
          <Link className="btn secondary" to="/">Proctify home</Link>
        </div>
      </section>
    </main>
  );
}
