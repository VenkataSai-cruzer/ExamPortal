const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('teacher sidebar is one simple flow, advanced features kept via links/palette', () => {
  const layout = read('apps/teacher/src/components/AdminLayout.tsx');
  for (const label of ['Home', 'Receive Exam', 'Exams', 'Live Monitor', 'Results',
    'Students', 'Questions', 'Laboratory', 'Settings']) {
    assert.match(layout, new RegExp(`label: '${label}'`), label);
  }
  for (const clutter of ['Lab Companion', 'Seating Plans', 'Hybrid Sync', 'Certificates']) {
    assert.doesNotMatch(layout, new RegExp(`label: '${clutter}'`), clutter);
  }
  // Every nav group must actually render: a group/filter name mismatch
  // once hid Students/Questions/Laboratory/Settings under an empty
  // "Prepare & lab" heading (caught by Linux visual screenshot check).
  const groups = [...layout.matchAll(/group: '(\w+)'/g)].map((m) => m[1]);
  for (const g of new Set(groups)) {
    assert.match(layout, new RegExp(`n\\.group === '${g}'`), `nav group ${g} is filtered/rendered`);
  }
  // Features kept: routes + context links + command palette.
  const app = read('apps/teacher/src/App.tsx');
  for (const route of ['certificates', 'seating', 'cctv', 'lab-companion', 'reports', 'retention', 'system-updates']) {
    assert.match(app, new RegExp(`path="${route}"`), route);
  }
  assert.match(read('apps/teacher/src/pages/admin/Results.tsx'), /\/admin\/certificates/);
  assert.match(read('apps/teacher/src/pages/admin/Kiosks.tsx'), /\/admin\/cctv/);
  assert.match(read('apps/teacher/src/components/CommandPalette.tsx'), /Receive Exam/);
});

test('receive exam page: re-pair and exam file are Advanced, not daily steps', () => {
  const sync = read('apps/teacher/src/pages/admin/Sync.tsx');
  assert.match(sync, /1\. Receive exam/);
  assert.match(sync, /2\. Check preview/);
  assert.match(sync, /3\. Conduct exam/);
  const advanced = sync.slice(sync.indexOf('Advanced — re-pair'));
  assert.match(advanced, /Re-pair \/ replace pairing/);
  assert.match(advanced, /Import exam file instead/);
  assert.doesNotMatch(sync, /Pairing code: •/);
  assert.doesNotMatch(sync, /No env paste/);
});

test('cctv one button: Start sets up automatically then starts', () => {
  const cctv = read('apps/teacher/src/pages/admin/CCTV.tsx');
  assert.match(cctv, /startAfterSetup/);
  assert.match(cctv, /'Start detection'/);
  assert.doesNotMatch(cctv, /Set up detection \(one click\)/);
  assert.doesNotMatch(cctv, /Start detection \(no Docker\)/);
  // Necessary information only: one status line, cameras, alerts.
  // Checklist/explanation boxes removed; technical detail under Advanced.
  assert.match(cctv, /Detection ON — frames flowing/);
  assert.match(cctv, /Camera offline — retrying automatically/);
  assert.doesNotMatch(cctv, /Setup checklist/);
  assert.doesNotMatch(cctv, /Accuracy honesty/);
  assert.doesNotMatch(cctv, /Two lab cameras, person\/phone tracking/);
  assert.match(cctv, />Advanced</);
  assert.match(cctv, /Test alerts \(no camera needed\)/);
  assert.match(cctv, /Frigate \/ Docker detection \(optional\)/);
  assert.match(cctv, /Detector log/);
});

test('exports root cause: index never cached, hashed assets immutable, health shows build', () => {
  const server = read('services/backend/src/server.js');
  assert.match(server, /endsWith\('index\.html'\)\) \{[^}]*no-store, must-revalidate/);
  assert.match(server, /max-age=31536000, immutable/);
  assert.match(server, /frontendBuild: frontendBuildId\(\)/);
  assert.match(server, /setHeaders: staticCacheHeaders/);
});

test('cctv root cause: backend hands setup the exact python it found; venv first', () => {
  const detector = read('services/backend/src/utils/nativeDetector.js');
  assert.match(detector, /async function startSetup\(\)/);
  assert.match(detector, /probed\.executable/);
  assert.match(detector, /CBT_PYTHON: discovered/);
  const ps1 = read('scripts/setup-native-detection.ps1');
  assert.ok(ps1.indexOf('Test-PythonCandidate -Exe $venvPython') < ps1.indexOf('$py = Find-Python'),
    'venv tried before system search');
  assert.match(ps1, /winget install --id Python\.Python\.3\.12 -e --scope user/);
  const sh = read('scripts/setup-native-detection.sh');
  assert.match(sh, /for candidate in "\$VENV_PY"/);
  const route = read('services/backend/src/routes/cctv.js');
  assert.match(route, /await nativeDetector\.startSetup\(\)/);
});

test('faculty publish is one click; technical file flow is Advanced', () => {
  const portal = read('apps/faculty-portal/src/App.tsx');
  assert.match(portal, /publishToLab/);
  assert.match(portal, /'Publish to lab'|Publish to lab/);
  assert.match(portal, /Advanced — exam file/);
  assert.doesNotMatch(portal, /HMAC-SHA256 signed, answer key/);
  assert.doesNotMatch(portal, /token_prefix/);
  assert.match(portal, /\['publish', 'Publish'\]/);
});

test('website setup/guide are three simple steps, no manual faculty process', () => {
  const setup = read('apps/website/src/pages/Setup.tsx');
  assert.match(setup, /1\. Install \(one time\)/);
  assert.match(setup, /2\. Pair the lab \(one time\)/);
  assert.match(setup, /3\. Every exam \(simple flow\)/);
  assert.doesNotMatch(setup, /PowerShell|final-batch|\.env|Docker/);
  const guide = read('apps/website/src/pages/Guide.tsx');
  assert.match(guide, /1\. Prepare anywhere/);
  assert.match(guide, /2\. Run offline in the lab/);
  assert.match(guide, /3\. Results back automatically/);
  assert.doesNotMatch(guide, /Stage [4-7]/);
  const flow = read('docs/SIMPLE-FLOW.md');
  assert.match(flow, /Faculty never edit env/);
});

test('simple-all: draft Start Kiosk auto-prepares seating; plain language everywhere', () => {
  const exams = read('services/backend/src/routes/exams.js');
  assert.match(exams, /function publishSeating\(exam, adminId, ip\)/);
  assert.match(exams, /Draft -> Start Kiosk\. Seating/);
  assert.match(exams, /const prepared = publishSeating\(exam, req\.admin\.id, req\.ip\)/);
  const ui = read('apps/teacher/src/pages/admin/Exams.tsx');
  assert.match(ui, /draft: \{ label: 'Start Kiosk', endpoint: 'start-kiosk'/);
  assert.doesNotMatch(ui, /Publish Seating/);
  const dash = read('apps/teacher/src/pages/admin/Dashboard.tsx');
  assert.match(dash, /4\. End Exam/);
  assert.doesNotMatch(dash, /Publish Seating|6\. End/);
  const portal = read('apps/faculty-portal/src/App.tsx');
  assert.doesNotMatch(portal, /Supabase connected|Refresh from Supabase|checksum and HMAC/);
  assert.match(portal, /Advanced — import results file/);
  assert.match(read('apps/website/src/components/Downloads.tsx'), /Advanced — verify download/);
  assert.match(read('apps/teacher/src/pages/admin/SystemUpdates.tsx'), /Updates install automatically when idle/);
  assert.match(read('apps/teacher/src/pages/admin/Students.tsx'), /Import students/);
  assert.match(read('docs/SIMPLE-FLOW.md'), /Every feature, one simple flow/);
});

test('portals use the approved professional palette, no AI indigo/gradients', () => {
  // Same standard as website PR #52: flat white/charcoal, one deep
  // blue #1d4e89, no gradients/glow/saturated indigo.
  const tw = read('apps/teacher/tailwind.config.js');
  assert.match(tw, /600: '#1d4e89'/);
  assert.doesNotMatch(tw, /indigo|4F46E5|6366F1|gradient/i);
  const teacherCss = read('apps/teacher/src/index.css');
  assert.doesNotMatch(teacherCss, /indigo|backdrop-blur/);
  const facultyCss = read('apps/faculty-portal/src/index.css');
  assert.match(facultyCss, /--blue: #1d4e89/);
  assert.doesNotMatch(facultyCss, /1d4ed8|gradient|999px/);
});


test('teacher professional app shell: account in header, independent scroll', () => {
  const layout = read('apps/teacher/src/components/AdminLayout.tsx');
  const css = read('apps/teacher/src/index.css');
  // Account + sign out live in the top header dropdown, not sidebar bottom.
  assert.match(layout, /aria-haspopup="menu"/);
  assert.match(layout, /role="menu" aria-label="Account"/);
  assert.doesNotMatch(layout, /User \+ logout/);
  const sidebar = layout.slice(layout.indexOf('data-shell="sidebar"'), layout.indexOf('data-shell="topbar"'));
  assert.doesNotMatch(sidebar, /Sign out/);
  assert.doesNotMatch(sidebar, /admin\?\.full_name/);
  // Independent scroll regions: sidebar nav + main only; document locked.
  assert.match(layout, /data-shell="sidebar-nav"[^>]*overflow-y-auto/);
  assert.match(layout, /data-shell="main-scroll"[^>]*overflow-y-auto/);
  assert.match(css, /html\.admin-shell[\s\S]*overflow: hidden/);
  assert.match(css, /\.admin-sidebar-nav/);
  // Collapse persists and is accessible.
  assert.match(layout, /proctify-sidebar-collapsed/);
  assert.match(layout, /aria-pressed=\{sidebarCollapsed\}/);
  // Account menu closes on outside click and Escape.
  assert.match(layout, /accountMenuRef/);
  assert.match(layout, /e\.key === 'Escape'/);
});


test('faculty professional app shell + alive dashboard, no stat wall', () => {
  const app = read('apps/faculty-portal/src/App.tsx');
  const css = read('apps/faculty-portal/src/index.css');
  assert.match(app, /data-shell="sidebar"/);
  assert.match(app, /data-shell="sidebar-nav"/);
  assert.match(app, /data-shell="main-scroll"/);
  assert.match(app, /aria-haspopup="menu"/);
  assert.match(app, /proctify-faculty-sidebar-collapsed/);
  assert.doesNotMatch(app, /className="tabs"/);
  const overview = app.slice(app.indexOf('function Overview'), app.indexOf('/* Import saving'));
  assert.doesNotMatch(overview, /className="stats"/);
  assert.match(app, /Next action/);
  assert.match(app, /Recent exams/);
  assert.match(app, /summary-strip/);
  assert.match(css, /\.app-shell \{[^}]*overflow: hidden/);
  assert.match(css, /\.sidebar-nav \{[^}]*overflow-y: auto/);
  assert.match(css, /\.main \{[^}]*overflow-y: auto/);
});

test('student lobby: no present button, presence automatic, one clean card', () => {
  const lobby = read('apps/teacher/src/pages/student/StudentDashboard.tsx');
  assert.doesNotMatch(lobby, /I am present/);
  assert.doesNotMatch(lobby, /confirm-presence/);
  assert.match(lobby, /Waiting for your teacher to start the exam/);
  assert.match(lobby, /Roll number/);
  assert.match(lobby, /System/);
  // Backend derives presence from the assigned-PC lobby load and
  // never auto-overrides a faculty absent mark.
  const session = read('services/backend/src/routes/examSession.js');
  assert.match(session, /Presence is automatic/);
  assert.match(session, /never auto-overridden|never overrides/);
});
