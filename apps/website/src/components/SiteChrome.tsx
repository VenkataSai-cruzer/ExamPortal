import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { FACULTY_PORTAL_URL, LEGAL_UPDATED, LEGAL_VERSION, SUPPORT_EMAIL } from '../lib/site';
import { COOKIE_SETTINGS_EVENT } from './CookieConsent';

const NAV: Array<[string, string]> = [
  ['/guide', 'How it works'],
  ['/security', 'Security'],
  ['/downloads', 'Downloads'],
  ['/setup', 'Lab setup'],
  ['/support', 'Support'],
];

export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 32 32" width="30" height="30" focusable="false">
        <rect x="1" y="1" width="30" height="30" rx="6" fill="#1d4e89" />
        <path d="M10 23V9h6.2a5 5 0 0 1 0 10H13" fill="none" stroke="#fff"
          strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="22.5" cy="22.5" r="2.4" fill="#c9d8ea" />
      </svg>
    </span>
  );
}

/** Faculty Login is a separate application: plain anchor, full navigation. */
export function FacultyLoginButton({ className = 'btn btn-faculty' }: { className?: string }) {
  return <a className={className} href={FACULTY_PORTAL_URL}>Faculty Login</a>;
}

function currentTheme(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

/** Light/dark toggle. Choice is saved; first visit follows the system. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => currentTheme());
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('proctify-theme', next); } catch { /* private mode */ }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', next === 'dark' ? '#17181a' : '#ffffff');
    setTheme(next);
  };
  return (
    <button type="button" className="theme-toggle" onClick={toggle}
      aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      aria-pressed={theme === 'dark'} title={theme === 'dark' ? 'Light theme' : 'Dark theme'}>
      <span aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span>
    </button>
  );
}

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); toggleRef.current?.focus(); }
    };
    const onPointer = (e: PointerEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  return (
    <header className={scrolled ? 'site-header scrolled' : 'site-header'} ref={headerRef}>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <div className="header-inner">
        <Link className="brand" to="/" aria-label="Proctify home">
          <BrandMark />
          <span className="brand-text">Proctify<small>Secure Adaptive Digital Assessment</small></span>
        </Link>
        <div className="header-actions">
          <nav id="primary-nav" className={open ? 'primary-nav open' : 'primary-nav'}
            aria-label="Primary">
            {NAV.map(([to, label]) => (
              <NavLink key={to} to={to}
                className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')} onClick={() => setOpen(false)}>
                {label}
              </NavLink>
            ))}
            <FacultyLoginButton />
          </nav>
          <ThemeToggle />
          <button ref={toggleRef} type="button" className="nav-toggle" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open}
            aria-controls="primary-nav" onClick={() => setOpen((v) => !v)}>
            <span aria-hidden="true">{open ? '✕' : '☰'}</span>
          </button>
        </div>
      </div>
    </header>
  );
}

export function BackToTop() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const onScroll = () => setShow(window.scrollY > 900);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  return (
    <button type="button" className={show ? 'back-to-top show' : 'back-to-top'}
      aria-label="Back to top" tabIndex={show ? 0 : -1}
      onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>
      <span aria-hidden="true">↑</span>
    </button>
  );
}

const FOOTER_COLS: Array<[string, Array<[string, string]>]> = [
  ['Product', [
    ['/guide', 'How Proctify works'],
    ['/security', 'Security'],
    ['/downloads', 'Downloads'],
    ['/setup', 'Lab setup guide'],
  ]],
  ['Help', [
    ['/support', 'Support & FAQ'],
    ['/changelog', 'Changelog'],
    ['/status', 'Service status'],
    ['/contact', 'Contact'],
  ]],
  ['Legal', [
    ['/privacy', 'Privacy Policy'],
    ['/terms', 'Terms of Service'],
    ['/cookies', 'Cookie Policy'],
    ['/license', 'Licence'],
    ['/acceptable-use', 'Acceptable Use'],
    ['/data-retention', 'Data Retention'],
  ]],
];

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="footer-inner">
        <div className="footer-brand">
          <Link className="brand" to="/" aria-label="Proctify home">
            <BrandMark />
            <span className="brand-text">Proctify<small>Secure Adaptive Digital Assessment</small></span>
          </Link>
          <p className="muted">
            Faculty prepare exams from anywhere. Students write them offline,
            in locked kiosks, on the college lab network.
          </p>
          <p className="muted">
            Support: <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          </p>
          <FacultyLoginButton className="btn secondary" />
        </div>
        {FOOTER_COLS.map(([heading, links]) => (
          <nav className="footer-col" key={heading} aria-label={heading}>
            <h2>{heading}</h2>
            {links.map(([to, label]) => <Link key={to} to={to}>{label}</Link>)}
          </nav>
        ))}
      </div>
      <div className="footer-legal muted">
        <p>© {new Date().getFullYear()} Proctify. No licence fee for colleges for educational use.</p>
        <p>Legal documents version {LEGAL_VERSION} · Last updated {LEGAL_UPDATED} ·{' '}
          <button type="button" className="footer-settings" onClick={() => window.dispatchEvent(new Event(COOKIE_SETTINGS_EVENT))}>Cookie settings</button>
        </p>
      </div>
    </footer>
  );
}
