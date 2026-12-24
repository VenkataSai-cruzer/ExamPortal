import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { LEGAL_UPDATED, LEGAL_VERSION, OWNER_NAME, SUPPORT_EMAIL } from '../lib/site';

export { LEGAL_UPDATED, LEGAL_VERSION, OWNER_NAME };
export const CONTACT_EMAIL = SUPPORT_EMAIL;
export { SiteFooter } from './SiteChrome';

export const LEGAL_LINKS: Array<[string, string]> = [
  ['/privacy', 'Privacy Policy'], ['/terms', 'Terms of Service'],
  ['/cookies', 'Cookie Policy'], ['/license', 'Licence'],
  ['/acceptable-use', 'Acceptable Use'], ['/data-retention', 'Data Retention'],
  ['/contact', 'Contact'],
];

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export default function LegalLayout({ title, children }: { title: string; children: ReactNode }) {
  const mainRef = useRef<HTMLElement>(null);
  const [toc, setToc] = useState<Array<[string, string]>>([]);
  const { pathname, hash } = useLocation();
  useEffect(() => {
    const headings = Array.from(mainRef.current?.querySelectorAll<HTMLElement>('.legal-content h2') || []);
    const seen = new Map<string, number>();
    setToc(headings.map((heading) => {
      const base = slug(heading.textContent || 'section') || 'section';
      const count = (seen.get(base) || 0) + 1;
      seen.set(base, count);
      heading.id = count === 1 ? base : `${base}-${count}`;
      return [heading.id, heading.textContent || 'Section'];
    }));
  }, [pathname, children]);
  useEffect(() => {
    if (!hash) return;
    const id = hash.slice(1);
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }));
  }, [hash, toc]);
  return (
    <main className="container legal" ref={mainRef} id="top">
      <p className="eyebrow">Legal</p>
      <h1>{title}</h1>
      <p className="muted">Version {LEGAL_VERSION} · Last updated {LEGAL_UPDATED} · Operator: {OWNER_NAME} · Contact: <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a></p>
      <nav className="legal-nav" aria-label="Legal documents">
        {LEGAL_LINKS.map(([to, label]) => (
          <NavLink key={to} to={to} className={({ isActive }) => isActive ? 'active' : undefined} aria-current={pathname === to ? 'page' : undefined}>{label}</NavLink>
        ))}
      </nav>
      {toc.length > 0 && (
        <nav className="legal-toc card" aria-label="On this page">
          <h2>On this page</h2>
          <ol>{toc.map(([id, label]) => <li key={id}><a href={`#${id}`}>{label}</a></li>)}</ol>
        </nav>
      )}
      <div className="legal-content">{children}</div>
      <p className="legal-backtop"><a href="#top">Back to top ↑</a></p>
    </main>
  );
}
