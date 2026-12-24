import { Link, useLocation } from 'react-router-dom';
import { FACULTY_PORTAL_URL } from '../lib/site';

// Sticky bottom CTA on mobile, landing page only: the two things visitors
// come for — faculty sign-in (separate portal) and lab downloads.
export default function StickyMobileCta() {
  const { pathname } = useLocation();
  if (pathname !== '/') return null;
  return (
    <nav className="sticky-mobile-cta" aria-label="Quick actions">
      <a className="btn" href={FACULTY_PORTAL_URL}>Faculty Login</a>
      <Link className="btn secondary" to="/downloads">Download for lab</Link>
    </nav>
  );
}
