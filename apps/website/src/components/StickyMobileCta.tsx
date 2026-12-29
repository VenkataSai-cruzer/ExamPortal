import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { FACULTY_PORTAL_URL } from '../lib/site';

// Sticky bottom CTA on mobile, landing page only — and only after the
// hero (which already shows these two actions) has scrolled away, so
// the same CTAs are never duplicated on screen at once.
export default function StickyMobileCta() {
  const { pathname } = useLocation();
  const [pastHero, setPastHero] = useState(false);
  useEffect(() => {
    if (pathname !== '/') { setPastHero(false); return; }
    const onScroll = () => setPastHero(window.scrollY > 560);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [pathname]);
  const visible = pathname === '/' && pastHero;
  useEffect(() => {
    document.body.classList.toggle('has-sticky-cta', visible);
    return () => document.body.classList.remove('has-sticky-cta');
  }, [visible]);
  if (!visible) return null;
  return (
    <nav className="sticky-mobile-cta" aria-label="Quick actions">
      <a className="btn" href={FACULTY_PORTAL_URL}>Faculty Login</a>
      <Link className="btn secondary" to="/downloads">Downloads</Link>
    </nav>
  );
}
