import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { FACULTY_PORTAL_URL, SUPPORT_EMAIL } from '../lib/site';

// "/faculty" is a convenience address: send faculty straight to the
// separate Faculty Portal application.
export default function FacultyPlaceholder() {
  useEffect(() => {
    window.location.replace(FACULTY_PORTAL_URL);
  }, []);
  return (
    <main className="container">
      <section className="page-hero">
        <p className="eyebrow">Faculty Portal</p>
        <h1>Opening the Faculty Portal…</h1>
        <p className="muted lead">
          Faculty sign in to the Faculty Portal — a separate, secure workspace
          for preparing classes, question banks and exams from anywhere. There
          is no student login here, and no online student exam mode anywhere
          in Proctify.
        </p>
        <div className="hero-actions">
          <a className="btn" href={FACULTY_PORTAL_URL}>Continue to Faculty Login</a>
          <Link className="btn secondary" to="/guide">How Proctify works</Link>
          <Link className="btn secondary" to="/">Proctify home</Link>
        </div>
        <p className="muted">
          Trouble signing in? Email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
        </p>
      </section>
    </main>
  );
}
