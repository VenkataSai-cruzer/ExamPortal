import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { FACULTY_PORTAL_URL } from '../lib/site';

// Sticky bottom CTA on mobile, landing page only: the two things visitors
// come for — faculty sign-in (separate portal) and lab downloads.
export default function StickyMobileCta() {
  const { pathname } = useLocation();
  useEffect(() => {
    document.body.classList.toggle('has-sticky-cta', pathname === '/');
    return () => document.body.classList.remove('has-sticky-cta');
  }, [pathname]);
  if (pathname !== '/') return null;
  return (
    <nav className="sticky-mobile-cta" aria-label="Quick actions">
      <a className="btn" href={FACULTY_PORTAL_URL}>Faculty Login</a>
      <Link className="btn secondary" to="/downloads">Downloads</Link>
    </nav>
  );
}
