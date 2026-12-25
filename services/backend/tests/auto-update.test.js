const test=require('node:test');const assert=require('node:assert');const fs=require('fs');const path=require('path');
const read=p=>fs.readFileSync(path.join(__dirname,'../../..',p),'utf8');
test('teacher visible update status/check/feedback',()=>{const s=read('apps/teacher-installer/main.js');
 assert.match(s,/channel = 'teacher'/);assert.match(s,/allowPrerelease = app\.getVersion\(\)\.includes\('-'\)/);
 assert.match(s,/Version \$\{app\.getVersion\(\)\} — \$\{updateStatus\}/);assert.match(s,/update-not-available/);
 assert.match(s,/download-progress/);assert.match(s,/Restart now/);assert.match(s,/updater\.log/);
 assert.match(s,/30 \* 60 \* 1000/);});
test('kiosk visible check, install only idle',()=>{const s=read('apps/student-kiosk/main.js');const h=read('apps/student-kiosk/setup.html');
 assert.match(s,/channel = 'student'/);assert.match(s,/check-update/);assert.match(h,/Check for updates/);
 assert.doesNotMatch(s,/CAN_AUTO_UPDATE \|\| mainWindow \|\| await examActive\(\)\) return;\n  await autoUpdater\.checkForUpdates/);
 assert.match(s,/Update v\$\{info\.version\} ready/);});
test('updater status visible in portal + laboratory',()=>{
 assert.match(read('apps/teacher-installer/main.js'),/updater-status\.json/);
 assert.match(read('services/backend/src/routes/releases.js'),/\/updater-status/);
 assert.match(read('apps/teacher/src/pages/admin/SystemUpdates.tsx'),/Teacher auto-update/);
 assert.match(read('apps/student-kiosk/main.js'),/CBT_AGENT_VERSION/);
 assert.match(read('services/kiosk-agent/agent.js'),/update_status: readUpdaterStatus\(\)/);
 assert.doesNotMatch(read('services/kiosk-agent/agent.js'),/agent-1\.0\.0/);});
test('single bump script covers all 8 packages, validator aligns all',()=>{
 const bump=read('scripts/bump-version.js');
 for(const p of ['package.json','apps/teacher/package.json','apps/teacher-installer/package.json','apps/student-kiosk/package.json','apps/faculty-portal/package.json','apps/website/package.json','services/backend/package.json','services/kiosk-agent/package.json'])
   assert.ok(bump.includes(p),p);
 assert.match(read('scripts/validate-installers.js'),/All 8 package versions aligned/);});
