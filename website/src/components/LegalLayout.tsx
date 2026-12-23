import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

export const LEGAL_VERSION = '1.0';
export const LEGAL_UPDATED = '[EFFECTIVE DATE — owner to set]';
export const CONTACT_EMAIL = 'proctify.support@gmail.com';
export const OWNER_NAME = 'Proctify';

export const LEGAL_LINKS: Array<[string, string]> = [
  ['/privacy', 'Privacy Policy'],
  ['/terms', 'Terms of Service'],
  ['/cookies', 'Cookie Policy'],
  ['/license', 'Licence'],
  ['/acceptable-use', 'Acceptable Use'],
  ['/data-retention', 'Data Retention'],
  ['/contact', 'Contact'],
];

export function SiteFooter() {
  return (
    <footer className="footer muted">
      <nav className="legal-nav" aria-label="Legal">
        {LEGAL_LINKS.map(([to, label]) => (
          <Link key={to} to={to}>{label}</Link>
        ))}
      </nav>
      <p>Proctify — Secure Adaptive Digital Assessment. Offline LAN exams for college labs.
        Free for colleges; source on{' '}
        <a href="https://github.com/VenkataSai-cruzer/ExamPortal" target="_blank" rel="noreferrer">GitHub</a>.</p>
      <p>Legal documents version {LEGAL_VERSION} · Last updated: {LEGAL_UPDATED}</p>
    </footer>
  );
}

export default function LegalLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="container legal">
      <p><Link to="/">← Proctify home</Link></p>
      <h1>{title}</h1>
      <p className="muted">Version {LEGAL_VERSION} · Last updated: {LEGAL_UPDATED} ·
        Operator: {OWNER_NAME} · Contact: {CONTACT_EMAIL}</p>
      <div className="card legal-note">
        <strong>Template notice:</strong> this document is a starting template prepared for
        Proctify. It is not legal advice. The owner must fill in every bracketed
        placeholder and have the documents reviewed for their institution and jurisdiction
        before public launch.
      </div>
      {children}
      <SiteFooter />
    </main>
  );
}
