const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('final audit: deployment paths use restructured folders', () => {
  assert.match(read('deployment/scripts/cbt-server-service.js'), /'services', 'backend', 'src', 'server\.js'/);
  assert.match(read('deployment/scripts/cbt-admin-launcher.js'), /'services', 'backend', 'node_modules', 'better-sqlite3'/);
  assert.match(read('deployment/scripts/kiosk-agent-install.js'), /'services', 'kiosk-agent', 'agent\.js'/);
  assert.match(read('services/kiosk-agent/agent.js'), /'apps', 'student-kiosk'/);
});

test('final audit: teacher internal links use router, not hash/full reload', () => {
  assert.doesNotMatch(read('apps/teacher/src/pages/admin/Sync.tsx'), /href="#\/admin/);
  assert.match(read('apps/teacher/src/pages/admin/Sync.tsx'), /to="\/admin\/kiosks"/);
  assert.match(read('apps/teacher/src/pages/admin/LiveMonitoring.tsx'), /to="\/admin\/cctv"/);
});

test('final audit: live UI behaviours present', () => {
  const chrome = read('apps/website/src/components/SiteChrome.tsx');
  assert.match(chrome, /Escape/); assert.match(chrome, /pointerdown/); assert.match(chrome, /overflow = 'hidden'/);
  assert.match(read('apps/website/src/components/CookieConsent.tsx'), /Discard changes/);
  assert.match(read('apps/website/src/components/CookieConsent.tsx'), /Choices saved/);
  assert.match(read('apps/website/src/components/Faq.tsx'), /Clear search/);
  assert.match(read('apps/website/src/components/Faq.tsx'), /questions/);
  assert.match(read('apps/website/src/pages/Contact.tsx'), /Email subject/);
  assert.match(read('apps/website/src/pages/Contact.tsx'), /scrollIntoView/);
  assert.match(read('apps/website/src/components/Downloads.tsx'), /Teacher \{teacher\.version\}/);
  assert.match(read('apps/faculty-portal/src/App.tsx'), /Need help signing in/);
  assert.match(read('apps/website/src/index.css'), /\.table-wrap \{ overflow-x: auto/);
  assert.match(read('apps/faculty-portal/src/index.css'), /prefers-reduced-motion/);
});
