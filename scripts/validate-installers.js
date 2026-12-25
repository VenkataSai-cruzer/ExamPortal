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
check('Teacher deb pulls libasound (Electron audio dep)', teacher.build.deb.depends.some((d) => d.includes('libasound2')));
check('Teacher update installs silent + relaunches', (read('apps/teacher-installer/main.js').match(/quitAndInstall\(true, true\)/g) || []).length >= 2);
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
check('Release workflow tag + windows + linux + checksums', wf.includes("tags: ['v*']") && wf.includes('windows-latest') && wf.includes('ubuntu-latest') && wf.includes('SHA256SUMS'));
check('Teacher auto-update channel', teacher.build.publish[0].channel === 'teacher' && teacher.dependencies['electron-updater']);
check('Student auto-update channel', student.build.publish[0].channel === 'student' && student.dependencies?.['electron-updater']);
check('Updater code idle-safe', read('apps/student-kiosk/main.js').includes("autoUpdater.channel = 'student'") && read('apps/student-kiosk/main.js').includes('examActive'));
check('Release publishes update metadata', wf.includes('*.yml') && wf.includes('*.blockmap'));
check('Detector model staged verified', read('scripts/stage-installers.js').includes('MODEL_SHA256'));
check('Automatic detector setup on Start', read('services/backend/src/routes/cctv.js').includes('/native/setup') && read('apps/teacher/src/pages/admin/CCTV.tsx').includes('Start detection'));
const alignedVersions = [teacher, student, json('package.json'), json('apps/website/package.json'), json('apps/faculty-portal/package.json')].map((x) => x.version);
check('Versions aligned (' + alignedVersions[0] + ')', alignedVersions.every((v) => v === alignedVersions[0]) && /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(alignedVersions[0]));
check('Website shows beta prereleases', read('apps/website/src/components/Downloads.tsx').includes('Beta release')
  && read('apps/website/src/lib/release-manifest.ts').includes('prerelease: true'));
check('Beta builds auto-update on prerelease channel', read('apps/teacher-installer/main.js').includes('allowPrerelease')
  && read('apps/student-kiosk/main.js').includes('allowPrerelease'));
check('Website labels Teacher/Kiosk', read('apps/website/src/components/Downloads.tsx').includes('Proctify Teacher'));
if (failures) { console.error(`${failures} installer check(s) failed`); process.exit(1); }
console.log('All installer checks passed.');
