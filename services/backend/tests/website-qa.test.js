const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('website QA: downloads wording, canonical paths, cookie choices', () => {
  const downloads = read('apps/website/src/components/Downloads.tsx');
  assert.match(downloads, /Beta release/);
  assert.match(downloads, /COMPONENT_MANIFESTS/);
  assert.doesNotMatch(downloads, /early access/i);
  assert.match(read('apps/website/src/pages/Landing.tsx'), /Download for your lab/);
  assert.match(read('apps/website/src/pages/Landing.tsx'), /Windows Lab/);
  assert.match(read('apps/website/src/pages/Landing.tsx'), /Ubuntu Lab/);
  assert.match(read('apps/website/src/pages/Security.tsx'), /answer key never reaches student PCs/);
  assert.match(read('apps/website/src/App.tsx'), /path="\/security"/);
  const headers = read('apps/website/public/_headers');
  assert.match(headers, /Strict-Transport-Security/);
  assert.match(headers, /Content-Security-Policy/);
  assert.match(headers, /object-src 'none'/);
  assert.match(read('apps/website/public/theme-init.js'), /prefers-color-scheme/);
  assert.match(read('apps/website/src/index.css'), /data-theme="dark"/);
  const css = read('apps/website/src/index.css');
  assert.doesNotMatch(css, /gradient|backdrop-filter|win-dot/);
  assert.match(css, /--blue: #1d4e89/);
  assert.match(css, /--bg: #17181a/);
  assert.doesNotMatch(read('apps/website/src/pages/Landing.tsx'), /win-dot|hero-badge.*dot/);
  assert.doesNotMatch(read('apps/website/src/pages/Landing.tsx'), /seamless|cutting-edge|revolutionary|leverage|empower|delve|game-changing/i);
  assert.match(read('apps/website/src/App.tsx'), /CanonicalPath/);
  assert.match(read('apps/website/src/App.tsx'), /toLowerCase\(\)\.replace/);
  const cookie = read('apps/website/src/components/CookieConsent.tsx');
  assert.match(cookie, /Reject optional/);
  assert.match(cookie, /Customize/);
  assert.match(read('apps/website/src/components/Analytics.tsx'), /analytics/);
});

test('website QA: contact, legal, FAQ and footer', () => {
  const contact = read('apps/website/src/pages/Contact.tsx');
  assert.match(contact, /Your name \*/);
  assert.match(contact, /privacyAccepted/);
  const legal = read('apps/website/src/components/LegalLayout.tsx');
  assert.match(legal, /On this page/);
  assert.match(legal, /Back to top/);
  assert.match(legal, /NavLink/);
  const faq = read('apps/website/src/components/Faq.tsx');
  assert.match(faq, /Search FAQs/);
  assert.match(faq, /Collapse all/);
  assert.match(read('apps/website/src/index.css'), /scroll-margin-top/);
  assert.doesNotMatch(read('apps/website/src/pages/Legal.tsx'), /adopt it freely/);
});

test('portal QA: unknown route, consent links, logo and Google mark', () => {
  const app = read('apps/faculty-portal/src/App.tsx');
  assert.match(app, /PortalNotFound/);
  assert.match(app, /window\.location\.pathname !== '\/'/);
  assert.match(app, /Terms of Service/);
  assert.match(app, /Privacy Policy/);
  assert.match(app, /GoogleMark/);
  assert.doesNotMatch(app, /className="g-mark"/);
  assert.equal(read('apps/website/public/favicon.svg'), read('apps/faculty-portal/public/favicon.svg'));
});
