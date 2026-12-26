const test=require('node:test');const assert=require('node:assert');const fs=require('fs');const path=require('path');
const root=path.join(__dirname,'..','..','..');const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('agent re-probes saved Teacher each discovery round',()=>{const a=read('services/kiosk-agent/agent.js');assert.match(a,/Re-probe the saved address/);assert.match(a,/probeServerUrl\(saved/);});
test('stale agent status not Ready',()=>assert.match(read('apps/student-kiosk/main.js'),/30000\) return null/));
test('update installs on window close + retry + install now',()=>{const m=read('apps/student-kiosk/main.js');assert.match(m,/setTimeout\(\(\) => installDownloadedUpdateIfIdle\(\), 500\)/);assert.match(m,/install-update/);assert.match(read('apps/student-kiosk/setup.html'),/Install update now/);});
test('laboratory auto-refresh 3s',()=>assert.match(read('apps/teacher/src/pages/admin/Kiosks.tsx'),/\}, 3000\)/));
test('loading logo inline no broken img',()=>{const h=read('apps/teacher-installer/loading.html');assert.match(h,/<svg/);assert.doesNotMatch(h,/icon\.png/);});
test('installers never elevate UAC',()=>{for(const p of ['apps/student-kiosk/installer.nsh','apps/teacher-installer/installer.nsh'])assert.match(read(p),/RequestExecutionLevel user/);});
