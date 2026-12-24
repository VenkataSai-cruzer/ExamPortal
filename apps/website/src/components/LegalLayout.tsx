import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { LEGAL_UPDATED, LEGAL_VERSION, OWNER_NAME, SUPPORT_EMAIL } from '../lib/site';

// Re-exported for existing imports; canonical values live in lib/site.ts.
export { LEGAL_UPDATED, LEGAL_VERSION, OWNER_NAME };
export const CONTACT_EMAIL = SUPPORT_EMAIL;
export { SiteFooter } from './SiteChrome';

export const LEGAL_LINKS: Array<[string, string]> = [
  ['/privacy', 'Privacy Policy'],
  ['/terms', 'Terms of Service'],
  ['/cookies', 'Cookie Policy'],
  ['/license', 'Licence'],
  ['/acceptable-use', 'Acceptable Use'],
  ['/data-retention', 'Data Retention'],
  ['/contact', 'Contact'],
];

export default function LegalLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="container legal">
      <p className="eyebrow">Legal</p>
      <h1>{title}</h1>
      <p className="muted">Version {LEGAL_VERSION} · Last updated {LEGAL_UPDATED} ·
        Operator: {OWNER_NAME} · Contact:{' '}
        <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a></p>
      <nav className="legal-nav" aria-label="Legal documents">
        {LEGAL_LINKS.map(([to, label]) => <Link key={to} to={to}>{label}</Link>)}
      </nav>
      {children}
    </main>
  );
}
