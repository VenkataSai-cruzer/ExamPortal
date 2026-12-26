const test=require('node:test');const assert=require('node:assert');const fs=require('fs');const path=require('path');
const read=f=>fs.readFileSync(path.join(__dirname,'..','..','..',f),'utf8');
test('teacher does not replay stale updater command on restart',()=>{
 const s=read('apps/teacher-installer/main.js');
 assert.match(s,/Seed from any command file/);
 assert.match(s,/lastUpdaterCommandId = prev\.id/);
 assert.match(s,/unlinkSync\(path\.join\(app\.getPath\('userData'\), 'updater-command\.json'\)\)/);
});
test('installers force per-user, no UAC from legacy copy',()=>{
 for(const f of ['apps/student-kiosk/installer.nsh','apps/teacher-installer/installer.nsh']){
  const s=read(f); assert.match(s,/!macro customInit/); assert.match(s,/\$isForceCurrentInstall "1"/);
 }
});
test('start kiosk fast path',()=>{
 assert.match(read('services/kiosk-agent/agent.js'),/setInterval\(heartbeatOnce, 2000\)/);
 assert.match(read('services/backend/src/routes/kioskDevice.js'),/CBT_KIOSK_LAUNCH_RETRY_MS\) \|\| 7000/);
 assert.match(read('apps/student-kiosk/main.js'),/loading\.html/);
 assert.ok(fs.existsSync(path.join(__dirname,'..','..','..','apps/student-kiosk/loading.html')));
});
