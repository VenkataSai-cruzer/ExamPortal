const test=require('node:test');const assert=require('node:assert');const fs=require('fs');const path=require('path');
const read=p=>fs.readFileSync(path.join(__dirname,'../../..',p),'utf8');
test('teacher visible update status/check/feedback',()=>{const s=read('apps/teacher-installer/main.js');
 assert.match(s,/channel = 'teacher'/);assert.match(s,/allowPrerelease = app\.getVersion\(\)\.includes\('-'\)/);
 assert.match(s,/Version \$\{app\.getVersion\(\)\} — \$\{updateStatus\}/);assert.match(s,/update-not-available/);
 assert.match(s,/download-progress/);assert.match(s,/Restart now/);assert.match(s,/updater\.log/);
 assert.match(s,/15 \* 60 \* 1000/);});
test('kiosk visible check, install only idle',()=>{const s=read('apps/student-kiosk/main.js');const h=read('apps/student-kiosk/setup.html');
 assert.match(s,/channel = 'student'/);assert.match(s,/check-update/);assert.match(h,/Check for updates/);
 assert.doesNotMatch(s,/CAN_AUTO_UPDATE \|\| mainWindow \|\| await examActive\(\)\) return;\n  await autoUpdater\.checkForUpdates/);
 assert.match(s,/Update v\$\{info\.version\} ready/);assert.match(s,/installDownloadedUpdateIfIdle/);assert.match(s,/15 \* 60 \* 1000/);assert.doesNotMatch(s,/4 \* 60 \* 60 \* 1000/);});
test('updater status visible in portal + laboratory',()=>{
 assert.match(read('apps/teacher-installer/main.js'),/updater-status\.json/);
 assert.match(read('services/backend/src/routes/releases.js'),/\/updater-status/);
 assert.match(read('apps/teacher/src/pages/admin/SystemUpdates.tsx'),/Teacher auto-update/);
 assert.match(read('apps/student-kiosk/main.js'),/CBT_AGENT_VERSION/);
 assert.match(read('services/kiosk-agent/agent.js'),/update_status: readUpdaterStatus\(\)/);
 assert.doesNotMatch(read('services/kiosk-agent/agent.js'),/agent-1\.0\.0/);});
test('per-component bump script, validator aligns inside each group',()=>{
 const bump=read('scripts/bump-version.js');
 for(const p of ['apps/teacher/package.json','apps/teacher-installer/package.json','services/backend/package.json','apps/student-kiosk/package.json','services/kiosk-agent/package.json'])
   assert.ok(bump.includes(p),p);
 assert.match(bump,/teacher-v/);assert.match(bump,/student-v/);
 assert.match(read('scripts/validate-installers.js'),/package versions aligned/);});
test('in-app update controls + update all student PCs',()=>{
 assert.match(read('services/backend/src/routes/releases.js'),/updater-command/);
 assert.match(read('services/backend/src/routes/releases.js'),/student-update/);
 assert.match(read('services/backend/src/routes/releases.js'),/kiosk:update-check/);
 assert.match(read('services/kiosk-agent/agent.js'),/--check-update/);
 assert.match(read('apps/teacher/src/components/AdminLayout.tsx'),/Update now/);
 assert.match(read('apps/teacher/src/pages/admin/SystemUpdates.tsx'),/Restart &amp; install/);
 assert.match(read('apps/teacher/src/pages/admin/Kiosks.tsx'),/Update all student PCs/);});
test('update feed is generic public Pages feed, not GitHub channel match',()=>{
 // Regression (beta.6): GitHub provider + channel teacher/student never
 // matches -beta.N tags -> "No published versions on GitHub" on every
 // check, even though the repo and teacher.yml are public.
 for(const [comp,pkg] of [['teacher','apps/teacher-installer/package.json'],['student','apps/student-kiosk/package.json']]){
  const pub=JSON.parse(read(pkg)).build.publish[0];
  assert.equal(pub.provider,'generic',comp);
  assert.equal(pub.url,`https://proctify.pages.dev/updates/${comp}/`,comp);
  assert.equal(pub.channel,comp,comp);
  for(const suffix of ['','-linux']){
   const feed=read(`apps/website/public/updates/${comp}/${comp}${suffix}.yml`);
   assert.match(feed,/^version: \d+\.\d+\.\d+/m);
   assert.match(feed,/url: https:\/\/github\.com\/VenkataSai-cruzer\/ExamPortal\/releases\/download\//);
   assert.doesNotMatch(feed,/^\s*- url: Proctify-/m);
  }
 }
 assert.match(read('apps/website/scripts/update-release-manifest.mjs'),/updates/);
});
test('windows installers are per-user, teacher restart gated, student fail-open idle',()=>{
 // Per-user both: silent update must not need admin elevation in the lab.
 for(const pkg of ['apps/teacher-installer/package.json','apps/student-kiosk/package.json']){
  const nsis=JSON.parse(read(pkg)).build.nsis;
  assert.strictEqual(nsis.perMachine,false,pkg);
  assert.strictEqual(nsis.allowElevation,false,pkg);
 }
 assert.match(read('scripts/validate-installers.js'),/Windows per-user install both/);
 // Teacher: every restart-to-install path (tray, dialog, portal
 // command) goes through the live-exam gate; exactly one
 // quitAndInstall call site, inside the gate.
 const t=read('apps/teacher-installer/main.js');
 assert.strictEqual((t.match(/quitAndInstall\(true, true\)/g)||[]).length,1);
 for(const src of ['tray','dialog','portal'])
  assert.ok(t.includes(`restartToInstallUpdate('${src}')`),src);
 assert.match(t,/restart postponed: an exam is live/);
 assert.match(read('services/backend/src/routes/releases.js'),/liveExamState\(db\)[\s\S]{0,300}status\(409\)/);
 assert.match(read('services/backend/src/server.js'),/liveExam/);
 // Student: teacher unreachable fails open only with no window open;
 // a visible window still blocks on unknown state.
 const s=read('apps/student-kiosk/main.js');
 assert.match(s,/function anyWindowOpen\(\)/);
 assert.match(s,/if \(!r\.ok\) return anyWindowOpen\(\);/);
 assert.match(s,/catch \(_\) \{ return anyWindowOpen\(\); \}/);
 assert.doesNotMatch(s,/fail closed: never update on unknown state/);
 assert.match(s,/if \(!updateDownloaded \|\| anyWindowOpen\(\) \|\| await examActive\(\)\) return false;/);
});
