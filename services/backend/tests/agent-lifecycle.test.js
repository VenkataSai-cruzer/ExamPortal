const test=require('node:test'); const assert=require('node:assert');
const fs=require('fs'); const path=require('path'); const os=require('os');
const {spawn}=require('child_process');
const main=fs.readFileSync(path.join(__dirname,'..','..','..','apps/student-kiosk/main.js'),'utf8');
const nsh=fs.readFileSync(path.join(__dirname,'..','..','..','apps/student-kiosk/installer.nsh'),'utf8');
test('agent is detached independent process, survives host quit',()=>{
  assert.match(main,/detached: true,\n  \}\);\n  agentProc\.unref\(\)/);
  assert.match(main,/if \(installingUpdate && agentProc\)/,'agent killed only for update install');
  assert.doesNotMatch(main,/window-all-closed[\s\S]{0,300}app\.quit\(\)/,'window close never quits host');
});
test('transient stop/check-update launches open no status window',()=>{
  assert.match(main,/process\.argv\.includes\('--stop-kiosk'\)[\s\S]{0,200}app\.quit/);
  assert.match(main,/process\.argv\.includes\('--check-update'\)[\s\S]{0,200}checkReleaseUpdate/);
});
test('watchdog + autostart registered',()=>{ assert.match(nsh,/Watchdog.*MINUTE \/MO 5/); assert.match(nsh,/ONLOGON/); });
test('presence window matches 5s heartbeat (20s, not stale 90s)',()=>{
  const {isDeviceOnline}=require('../src/utils/labDevices');
  const fmt=(ms)=>new Date(Date.now()-ms).toISOString().slice(0,19).replace('T',' ');
  assert.equal(isDeviceOnline({last_heartbeat:fmt(10000)}),true);
  assert.equal(isDeviceOnline({last_heartbeat:fmt(30000)}),false);
});
test('simulation: detached agent survives parent (host) exit',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agent-')); const out=path.join(dir,'alive.txt');
  const parent=`const{spawn}=require('child_process');const c=spawn(process.execPath,['-e',"setTimeout(()=>require('fs').writeFileSync(process.argv[1],'alive'),800)",${JSON.stringify(out)}],{detached:true,stdio:'ignore'});c.unref();`;
  await new Promise((res,rej)=>{const p=spawn(process.execPath,['-e',parent]);p.on('exit',res);p.on('error',rej);});
  await new Promise(r=>setTimeout(r,1500));
  assert.equal(fs.readFileSync(out,'utf8'),'alive');
});
