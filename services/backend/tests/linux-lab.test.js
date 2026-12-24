// Linux lab: autostart entries, updater honesty, installer config.
// Labs are homogeneous (Windows lab / Linux lab); these tests pin the
// Linux-specific behaviour that setLoginItemSettings cannot provide.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..', '..', '..');
const studentAuto = require(path.join(root, 'apps/student-kiosk/linux-autostart.js'));
const teacherAuto = require(path.join(root, 'apps/teacher-installer/linux-autostart.js'));

test('linux autostart entry: hidden agent, TryExec, quoting', () => {
  const entry = studentAuto.desktopEntry({
    name: 'Proctify Student Kiosk Agent',
    comment: 'hidden agent',
    execPath: '/opt/Proctify Student Kiosk/proctify-student-kiosk',
    args: ['--agent'],
  });
  assert.match(entry, /\[Desktop Entry\]/);
  assert.match(entry, /Exec="\/opt\/Proctify Student Kiosk\/proctify-student-kiosk" "--agent"/);
  assert.match(entry, /TryExec=\/opt\/Proctify Student Kiosk\/proctify-student-kiosk/);
  assert.match(entry, /X-GNOME-Autostart-enabled=true/);
  assert.match(entry, /Terminal=false/);
});

test('linux autostart writes ~/.config/autostart and is idempotent', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-autostart-'));
  try {
    const opts = {
      fileName: 'proctify-teacher.desktop', name: 'Proctify Teacher',
      comment: 'server', args: ['--hidden'], env: {}, homeDir: home,
      execPath: '/opt/Proctify Teacher/proctify-teacher',
    };
    const file = teacherAuto.ensureLinuxAutostart(opts);
    assert.strictEqual(file, path.join(home, '.config', 'autostart', 'proctify-teacher.desktop'));
    const first = fs.readFileSync(file, 'utf8');
    assert.match(first, /"--hidden"/);
    // Second launch: same content, no error, path refreshed after a move.
    teacherAuto.ensureLinuxAutostart(opts);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), first);
    teacherAuto.ensureLinuxAutostart({ ...opts, execPath: '/home/lab/Proctify Teacher.AppImage' });
    assert.match(fs.readFileSync(file, 'utf8'), /Proctify Teacher\.AppImage/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('AppImage launch path uses $APPIMAGE, not the temp mount', () => {
  assert.strictEqual(
    studentAuto.launchPath({ APPIMAGE: '/home/lab/Kiosk.AppImage' }, '/tmp/.mount123/kiosk'),
    '/home/lab/Kiosk.AppImage');
  assert.strictEqual(
    studentAuto.launchPath({}, '/opt/Proctify Student Kiosk/proctify-student-kiosk'),
    '/opt/Proctify Student Kiosk/proctify-student-kiosk');
});

test('deb installs never start electron-updater; LAN update is Windows-only', () => {
  const student = fs.readFileSync(path.join(root, 'apps/student-kiosk/main.js'), 'utf8');
  const teacher = fs.readFileSync(path.join(root, 'apps/teacher-installer/main.js'), 'utf8');
  for (const src of [student, teacher]) {
    assert.match(src, /CAN_AUTO_UPDATE = process\.platform !== 'linux' \|\| !!process\.env\.APPIMAGE/);
    assert.match(src, /ensureLinuxAutostart/);
  }
  assert.match(student, /checkForUpdates\(\) \{\n  \/\/ Teacher-hosted[\s\S]*?process\.platform !== 'win32'\) return;/);
});

test('packaged teacher runs backend with bundled node, not by relaunching itself', () => {
  const teacher = fs.readFileSync(path.join(root, 'apps/teacher-installer/main.js'), 'utf8');
  assert.match(teacher, /process\.versions\.electron/);
  assert.match(teacher, /node-bin/);
});

test('linux installer config: deb primary, executable names, python deps', () => {
  const teacher = JSON.parse(fs.readFileSync(path.join(root, 'apps/teacher-installer/package.json'), 'utf8'));
  const student = JSON.parse(fs.readFileSync(path.join(root, 'apps/student-kiosk/package.json'), 'utf8'));
  assert.strictEqual(teacher.build.linux.target[0], 'deb');
  assert.strictEqual(student.build.linux.target[0], 'deb');
  assert.strictEqual(teacher.build.linux.executableName, 'proctify-teacher');
  assert.strictEqual(student.build.linux.executableName, 'proctify-student-kiosk');
  assert.ok(teacher.build.deb.depends.includes('python3-venv'));
  assert.ok(teacher.build.files.includes('linux-autostart.js'));
  assert.ok(student.build.files.includes('linux-autostart.js'));
  // One repo, one artifact naming scheme for the single release.
  assert.match(teacher.build.artifactName, /Proctify-Teacher-\$\{version\}-\$\{os\}-\$\{arch\}/);
  assert.match(student.build.artifactName, /Proctify-Student-Kiosk-\$\{version\}-\$\{os\}-\$\{arch\}/);
});

test('agent uses XDG config home and Linux kiosk path by default', () => {
  const agent = fs.readFileSync(path.join(root, 'services/kiosk-agent/agent.js'), 'utf8');
  assert.match(agent, /XDG_CONFIG_HOME/);
  assert.match(agent, /\/opt\/Proctify Student Kiosk\/proctify-student-kiosk/);
  assert.match(agent, /process\.platform === 'win32'\) \{\n    exec\('taskkill/);
});

test('website groups downloads as Windows Lab / Linux Lab', () => {
  const dl = fs.readFileSync(path.join(root, 'apps/website/src/components/Downloads.tsx'), 'utf8');
  assert.match(dl, /Windows Lab/);
  assert.match(dl, /Linux Lab/);
  assert.match(dl, /linux-deb/);
  assert.match(dl, /Advanced — Linux AppImage/);
});

test('packaged teacher serves dashboard + student app from resources/frontend', () => {
  const server = fs.readFileSync(path.join(root, 'services/backend/src/server.js'), 'utf8');
  assert.match(server, /resolveDist\(process\.env\.CBT_FRONTEND_DIST/);
  assert.match(server, /'frontend', 'dist-student'/);
  const teacher = fs.readFileSync(path.join(root, 'apps/teacher-installer/main.js'), 'utf8');
  assert.match(teacher, /CBT_FRONTEND_DIST: path\.join\(RESOURCES_PATH, 'frontend', 'dist'\)/);
  assert.match(teacher, /CBT_STUDENT_DIST: path\.join\(RESOURCES_PATH, 'frontend', 'dist-student'\)/);
});
