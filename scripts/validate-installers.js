'use strict';
/* Config validation for both installers (runs anywhere, no Electron build):
 * product names, bundled resources, shortcuts, data preservation, agent
 * autostart, release workflow and website download labels. */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const json = (p) => JSON.parse(read(p));
let failures = 0;
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) failures++; };

const teacher = json('apps/teacher-installer/package.json');
const student = json('apps/student-kiosk/package.json');
check('Teacher product name', teacher.build.productName === 'Proctify Teacher');
check('Student product name', student.build.productName === 'Proctify Student Kiosk');
check('Teacher artifact name', /Proctify-Teacher-/.test(teacher.build.artifactName));
check('Student artifact name', /Proctify-Student-Kiosk-/.test(student.build.artifactName));
const tRes = JSON.stringify(teacher.build.extraResources);
check('Teacher bundles backend+deps', tRes.includes('backend') && !tRes.includes('!node_modules'));
check('Teacher bundles frontend+student', tRes.includes('frontend/dist') && tRes.includes('dist-student'));
check('Teacher bundles detector+setup', tRes.includes('detector') && tRes.includes('setup-native-detection'));
check('Teacher bundles Node runtime', tRes.includes('node-bin'));
check('Teacher shortcuts + preserve data', teacher.build.nsis.createDesktopShortcut && teacher.build.nsis.deleteAppDataOnUninstall === false);
check('Student bundles agent+deps', JSON.stringify(student.build.extraResources).includes('kiosk-agent'));
check('Student shortcuts + preserve data', student.build.nsis.createDesktopShortcut && student.build.nsis.deleteAppDataOnUninstall === false);
check('Student NSIS autostart include', student.build.nsis.include === 'installer.nsh' && fs.existsSync(path.join(root, 'apps/student-kiosk/installer.nsh')));
check('Student hidden agent mode', read('apps/student-kiosk/main.js').includes("'--agent'") && read('apps/student-kiosk/main.js').includes('startBundledAgent'));
check('Agent hosted stop (no taskkill host)', read('services/kiosk-agent/agent.js').includes('CBT_KIOSK_HOSTED'));
check('Teacher first-run + login item', read('apps/teacher-installer/main.js').includes('showFirstRunWindow') && read('apps/teacher-installer/main.js').includes('setLoginItemSettings'));
check('Teacher is a real app window (not browser)', read('apps/teacher-installer/main.js').includes('new BrowserWindow({') && read('apps/teacher-installer/main.js').includes("loadURL(dashboardUrl())") && read('apps/teacher-installer/main.js').includes('Close = hide to tray') && teacher.build.files.includes('loading.html') && JSON.stringify(teacher.build.files).includes('icon.png'));
check('Teacher legacy data migration', read('apps/teacher-installer/main.js').includes('migrateLegacyUserData'));
// Window/loading icon is referenced by name in files+main+loading.html:
// it must actually exist in the package, not just be listed.
check('Teacher icon.png present', fs.existsSync(path.join(root, 'apps/website/public/icon-512.png'))
  && read('apps/teacher-installer/loading.html').includes('icon.png'));
// NSIS: firewall rules for the LAN server + uninstall cleanup of rules and
// the login-autostart Run entry, while app data is preserved.
const teacherNsh = fs.existsSync(path.join(root, 'apps/teacher-installer/installer.nsh'))
  ? read('apps/teacher-installer/installer.nsh') : '';
check('Teacher NSIS include + firewall + uninstall cleanup', teacher.build.nsis.include === 'installer.nsh'
  && teacherNsh.includes('advfirewall firewall add rule') && teacherNsh.includes('node-bin\\node.exe')
  && teacherNsh.includes('customUnInstall') && teacherNsh.includes('CurrentVersion\\Run'));
// NSIS regression (v2.0.0-beta.2 release failure): RequestExecutionLevel
// is a top-level directive; electron-builder expands customInit inside
// .onInit (a Function), where makensis aborts. It must live in
// customHeader (top level) and never in customInit.
const macroBody = (nsh, name) => {
  const m = nsh.match(new RegExp(`!macro ${name}\\n([\\s\\S]*?)!macroend`));
  return m ? m[1] : '';
};
for (const [label, file] of [['Teacher', 'apps/teacher-installer/installer.nsh'], ['Student', 'apps/student-kiosk/installer.nsh']]) {
  const nsh = read(file);
  check(`${label} NSIS RequestExecutionLevel in customHeader, not customInit`,
    macroBody(nsh, 'customHeader').includes('RequestExecutionLevel user')
    && !macroBody(nsh, 'customInit').includes('RequestExecutionLevel')
    && macroBody(nsh, 'customInit').includes('$isForceCurrentInstall "1"'));
}
// Legacy all-users copy: installers must auto-remove it (silent try,
// then one runas/UAC prompt, declined remembered in HKCU) and must
// never go back to the warning MessageBox that told users to uninstall
// it by hand in Settings > Apps on every update.
// electron-builder also compiles the script with BUILD_UNINSTALLER to
// make the uninstaller, where customInstall is excluded: the function
// must be guarded or makensis warning 6010 fails the build.
for (const [label, file] of [['Teacher', 'apps/teacher-installer/installer.nsh'], ['Student', 'apps/student-kiosk/installer.nsh']]) {
  const nsh = read(file);
  check(`${label} NSIS auto-removes legacy all-users copy, no warning dialog`,
    nsh.includes('Function ProctifyRemoveLegacy')
    && nsh.includes('ExecShell "runas"')
    && nsh.includes('LegacyRemovalDeclined')
    && nsh.includes('Call ProctifyRemoveLegacy')
    && /!ifndef BUILD_UNINSTALLER[\s\S]*Function ProctifyRemoveLegacy[\s\S]*FunctionEnd\s*!endif/.test(nsh)
    && !nsh.includes('MessageBox'));
}
check('Teacher deb pulls libasound (Electron audio dep)', teacher.build.deb.depends.some((d) => d.includes('libasound2')));
// Windows installs are per-user (perMachine=false, no elevation prompt):
// lab/faculty accounts are standard users, so a per-machine install or
// update would demand admin rights nobody in the lab can approve and
// silent auto-update would never land. Autostart must therefore be
// HKCU/login-item based, never HKLM.
check('Windows per-user install both (no admin for install/update)',
  teacher.build.nsis.perMachine === false && student.build.nsis.perMachine === false
  && teacher.build.nsis.allowElevation === false && student.build.nsis.allowElevation === false);
// Self-delete guard (beta.3: Teacher vanished after update + UAC Yes).
// customInstall runs after new files are written; if this install itself
// landed in Program Files, the legacy-removal target is the just-installed
// copy and running its uninstaller deletes the new app. The guard must
// compare legacy dir against $INSTDIR (and Program Files) BEFORE any
// uninstaller runs, and the directory page must not let users pick
// Program Files (force per-user default dir).
for (const [label, file] of [['Teacher', 'apps/teacher-installer/installer.nsh'], ['Student', 'apps/student-kiosk/installer.nsh']]) {
  const nsh = read(file);
  const guardAt = nsh.indexOf('StrCmp $ProctifyLegacyDir $INSTDIR proctify_legacy_done');
  const execAt = nsh.indexOf('ExecWait');
  check(`${label} NSIS legacy removal can never delete itself`,
    guardAt > 0 && execAt > guardAt
    && nsh.includes('StrCmp $ProctifyLegacyResult $PROGRAMFILES64 proctify_legacy_done')
    && nsh.includes('CreateShortCut "$DESKTOP\\$ProctifyLegacyApp.lnk"'));
}
check('Windows install dir forced per-user (no directory page)',
  teacher.build.nsis.allowToChangeInstallationDirectory === false
  && student.build.nsis.allowToChangeInstallationDirectory === false);
check('Student autostart per-user (HKCU + login item, no HKLM write)',
  read('apps/student-kiosk/installer.nsh').includes('WriteRegStr HKCU')
  && !read('apps/student-kiosk/installer.nsh').includes('WriteRegStr HKLM')
  && read('apps/student-kiosk/main.js').includes("process.platform === 'win32'")
  && read('apps/student-kiosk/main.js').includes('setLoginItemSettings'));
check('Teacher update installs silent + relaunches via gated restart',
  read('apps/teacher-installer/main.js').includes('quitAndInstall(true, true)')
  && read('apps/teacher-installer/main.js').includes('restartToInstallUpdate')
  && (read('apps/teacher-installer/main.js').match(/restartToInstallUpdate\('/g) || []).length >= 3);
check('Teacher update restart gated on live exam',
  read('apps/teacher-installer/main.js').includes('liveExam')
  && read('services/backend/src/routes/releases.js').includes('liveExamState')
  && read('services/backend/src/server.js').includes('liveExam'));
check('Student idle install fail-open only with no window',
  read('apps/student-kiosk/main.js').includes('anyWindowOpen()')
  && read('apps/student-kiosk/main.js').includes('fail OPEN only when no'));
check('Teacher first-run port probe + corrupt-env wizard', read('apps/teacher-installer/main.js').includes('checkPortAvailable')
  && read('apps/teacher-installer/main.js').includes("get('JWT_SECRET')"));
check('Linux targets both', teacher.build.linux.target.includes('AppImage') && student.build.linux.target.includes('AppImage'));
check('Linux deb primary both', teacher.build.linux.target[0] === 'deb' && student.build.linux.target[0] === 'deb');
check('Linux executable names', teacher.build.linux.executableName === 'proctify-teacher' && student.build.linux.executableName === 'proctify-student-kiosk');
check('Teacher deb pulls Python for CCTV', teacher.build.deb.depends.some((d) => d.startsWith('python3')) && teacher.build.deb.depends.includes('python3-venv'));
check('Linux autostart both apps', teacher.build.files.includes('linux-autostart.js') && student.build.files.includes('linux-autostart.js')
  && read('apps/teacher-installer/main.js').includes('ensureLinuxAutostart')
  && read('apps/student-kiosk/main.js').includes('ensureLinuxAutostart'));
check('Deb installs never start electron-updater', read('apps/teacher-installer/main.js').includes('CAN_AUTO_UPDATE')
  && read('apps/student-kiosk/main.js').includes('CAN_AUTO_UPDATE'));
check('Packaged teacher backend runtime', read('apps/teacher-installer/main.js').includes('process.versions.electron'));
check('Website Windows Lab / Linux Lab groups', read('apps/website/src/components/Downloads.tsx').includes('Windows Lab')
  && read('apps/website/src/components/Downloads.tsx').includes('Linux Lab'));
const wf = read('.github/workflows/release.yml');
check('Release workflow tag + windows + linux + checksums', (wf.includes('teacher-v*') && wf.includes('student-v*') || wf.includes("tags: ['v*']")) && wf.includes('windows-latest') && wf.includes('ubuntu-latest') && wf.includes('SHA256SUMS'));
// Auto-update feed is the generic provider on the public website, NOT
// the GitHub provider: electron-updater's GitHub provider matches the
// channel against the release tag's prerelease identifier, so channel
// teacher/student never matches -beta.N tags and every check failed
// with "No published versions on GitHub" (beta.6, 2026-12-26). The
// generic feed serves teacher.yml/student.yml from Cloudflare Pages;
// the yml file URLs point at the public GitHub release assets.
check('Teacher auto-update feed (generic, public)', teacher.build.publish[0].provider === 'generic'
  && teacher.build.publish[0].url === 'https://proctify.pages.dev/updates/teacher/'
  && teacher.build.publish[0].channel === 'teacher' && teacher.dependencies['electron-updater']);
check('Student auto-update feed (generic, public)', student.build.publish[0].provider === 'generic'
  && student.build.publish[0].url === 'https://proctify.pages.dev/updates/student/'
  && student.build.publish[0].channel === 'student' && student.dependencies?.['electron-updater']);
for (const comp of ['teacher', 'student']) {
  for (const suffix of ['', '-linux']) {
    const feedPath = `apps/website/public/updates/${comp}/${comp}${suffix}.yml`;
    const feed = fs.existsSync(path.join(root, feedPath)) ? read(feedPath) : '';
    check(`Update feed ${comp}${suffix}.yml published with absolute asset URLs`,
      /^version: \d+\.\d+\.\d+/m.test(feed)
      && feed.includes('url: https://github.com/VenkataSai-cruzer/ExamPortal/releases/download/')
      && !/^\s*- url: Proctify-/m.test(feed));
  }
}
check('Updater code idle-safe', read('apps/student-kiosk/main.js').includes("autoUpdater.channel = 'student'") && read('apps/student-kiosk/main.js').includes('examActive'));
check('Release publishes update metadata', wf.includes('*.yml') && wf.includes('*.blockmap'));
check('Detector model staged verified', read('scripts/stage-installers.js').includes('MODEL_SHA256'));
check('Automatic detector setup on Start', read('services/backend/src/routes/cctv.js').includes('/native/setup') && read('apps/teacher/src/pages/admin/CCTV.tsx').includes('Start detection'));
// Teacher and Student release independently: versions must match
// INSIDE each component group, never across groups. Bump only via
// scripts/bump-version.js <teacher|student> <version>.
const COMPONENT_PACKAGES = {
  teacher: ['apps/teacher/package.json', 'apps/teacher-installer/package.json', 'services/backend/package.json'],
  student: ['apps/student-kiosk/package.json', 'services/kiosk-agent/package.json'],
  // Shared group: legacy unified vX tag checks root package.json, so
  // root/faculty/website must never lag (beta.6 tag-build failure).
  shared: ['package.json', 'apps/faculty-portal/package.json', 'apps/website/package.json'],
};
for (const [name, pkgs] of Object.entries(COMPONENT_PACKAGES)) {
  const vs = pkgs.map((p) => json(p).version);
  check(`[${name}] package versions aligned (${vs[0]})`,
    vs.every((v) => v === vs[0]) && /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(vs[0]));
}
check('Bump script covers all version groups', read('scripts/bump-version.js').includes('COMPONENTS')
  && Object.values(COMPONENT_PACKAGES).flat().every((p) => read('scripts/bump-version.js').includes(p)));
// Pre-tag guard on main (CI runs this every push): a legacy vX tag must
// never be the first place a version mismatch is discovered.
const allVersions = Object.values(COMPONENT_PACKAGES).flat().map((p) => json(p).version);
check(`All package versions aligned for unified tag (${allVersions[0]})`,
  allVersions.every((v) => v === allVersions[0]));
check('Compatibility handshake wired', read('services/kiosk-agent/agent.js').includes('PROTOCOL_VERSION')
  && read('services/backend/src/routes/kioskDevice.js').includes('evaluateStudent')
  && read('services/backend/src/utils/compatibility.js').includes('MAX_STUDENT_PROTOCOL'));
// Website manifest is per component and points at PUBLISHED files: each
// component may lag its own latest release, but its assets must carry
// its own version or Downloads shows dead/mislabelled links.
const manifest = read('apps/website/src/lib/release-manifest.ts');
for (const name of ['teacher', 'student']) {
  const block = (manifest.match(new RegExp(name + ':\\s*\\{[\\s\\S]*?\\n  \\},')) || [''])[0];
  const v = (block.match(/version:\s*'([^']+)'/) || [])[1];
  check(`Website manifest [${name}] consistent (${v})`,
    !!v && block.includes('prerelease: ' + v.includes('-'))
    && [...block.matchAll(/Proctify-[A-Za-z-]+-([0-9][^'\/]*?)-(?:win|linux)-/g)].every((m) => m[1] === v));
}
check('Updater status visible in Teacher portal', read('apps/teacher-installer/main.js').includes('updater-status.json')
  && read('services/backend/src/routes/releases.js').includes('/updater-status')
  && read('apps/teacher/src/pages/admin/SystemUpdates.tsx').includes('updater-status'));
check('Student reports real version + update status', read('apps/student-kiosk/main.js').includes('CBT_AGENT_VERSION')
  && read('services/kiosk-agent/agent.js').includes('update_status'));
check('Website shows beta prereleases', read('apps/website/src/components/Downloads.tsx').includes('Beta release')
  && read('apps/website/src/lib/release-manifest.ts').includes('prerelease: true'));
check('Beta builds auto-update on prerelease channel', read('apps/teacher-installer/main.js').includes('allowPrerelease')
  && read('apps/student-kiosk/main.js').includes('allowPrerelease'));
check('Website labels Teacher/Kiosk', read('apps/website/src/components/Downloads.tsx').includes('Proctify Teacher'));
if (failures) { console.error(`${failures} installer check(s) failed`); process.exit(1); }
console.log('All installer checks passed.');
