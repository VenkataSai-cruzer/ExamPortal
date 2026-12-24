// Central site configuration.
//
// The Faculty Portal is a separate application from this marketing site.
// Point VITE_FACULTY_PORTAL_URL at its deployed URL (for example
// "https://faculty.proctify.example" or a same-domain path such as
// "/faculty-app"). When it is not set, Faculty Login links to "/faculty",
// which renders a placeholder explaining that the portal is separate —
// set the environment variable before launch so faculty reach the real
// portal. The link is always a plain anchor (full navigation), never a
// client-side route, so the portal can live on any origin.
const configured = (import.meta.env.VITE_FACULTY_PORTAL_URL as string | undefined)?.trim();

export const FACULTY_PORTAL_URL = configured || '/faculty';
export const FACULTY_PORTAL_CONFIGURED = Boolean(configured);

export const SUPPORT_EMAIL = 'proctify.support@gmail.com';
export const OWNER_NAME = 'Proctify';
export const LEGAL_VERSION = '2.0';
export const LEGAL_UPDATED = '24 December 2026';
