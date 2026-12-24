import { Link, useLocation } from 'react-router-dom';

// Sticky bottom CTA on mobile, landing page only.
export default function StickyMobileCta() {
  const { pathname } = useLocation();
  if (pathname !== '/') return null;
  return (
    <nav className="sticky-mobile-cta" aria-label="Quick actions">
      <a className="btn" href="#download">Download for lab</a>
      <Link className="btn secondary" to="/setup">Setup guide</Link>
    </nav>
  );
}
