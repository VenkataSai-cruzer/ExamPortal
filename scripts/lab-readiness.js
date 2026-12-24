#!/usr/bin/env node
// Lab readiness check — run this FIRST in the lab, before any exam.
// It verifies every layer the exam depends on and prints PASS/FAIL
// with the exact fix for each failure, so a single lab visit is enough.
//
//   EXAMPORTAL_URL=http://127.0.0.1:3000 ADMIN_PASS=... node scripts/lab-readiness.js
//
// Exit code 0 = ready for exam. 1 = fix the FAIL lines first.

const dgram = require('dgram');
const os = require('os');

const BASE = (process.env.EXAMPORTAL_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || process.env.CBT_ADMIN_PASSWORD || '';

let failures = 0;
function report(ok, label, fix) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `\n      Fix: ${fix}`}`);
  if (!ok) failures++;
}

async function api(method, path, body, token) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function checkDiscovery() {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const timer = setTimeout(() => { socket.close(); resolve(false); }, 3000);
    socket.on('message', (msg) => {
      try {
        const reply = JSON.parse(msg.toString());
        if (reply.service === 'examportal') {
          clearTimeout(timer); socket.close(); resolve(true);
        }
      } catch (e) {}
    });
    socket.on('error', () => { clearTimeout(timer); resolve(false); });
    socket.bind(() => {
      socket.setBroadcast(true);
      const probe = Buffer.from('EXAMPORTAL_DISCOVER_V1');
      socket.send(probe, 41234, '255.255.255.255');
      socket.send(probe, 41234, '127.0.0.1');
    });
  });
}

async function main() {
  console.log(`ExamPortal lab readiness — ${BASE}\n`);

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  report(nodeMajor >= 22, `Node ${process.versions.node} (>= 22 required)`, 'Install Node 22 LTS from nodejs.org.');

  const ifaces = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal);
  report(ifaces.length > 0, `LAN address: ${ifaces.map((i) => i.address).join(', ') || 'none'}`,
    'Connect the server PC to the lab LAN (wired preferred). Students reach it at this address.');

  let health;
  try { health = await api('GET', '/api/health'); } catch (e) { health = { status: 0, data: {} }; }
  report(health.status === 200, `Server responding (version ${health.data.version || '?'}, TLS ${health.data.tls ? 'on' : 'off'})`,
    'Start the server: cd services/backend && npm start. Check PORT and backend/.env.');
  if (health.status !== 200) { console.log('\nServer is down — fix that first, then re-run.'); process.exit(1); }

  report(await checkDiscovery(), 'Auto-discovery responder (UDP 41234)',
    'Check CBT_DISCOVERY is not 0 and Windows Firewall allows UDP 41234 inbound. Fallback: type the server IP in kiosk setup manually.');

  if (!ADMIN_PASS) {
    report(false, 'Admin login (skipped)', 'Re-run with ADMIN_PASS=your-admin-password for the full check.');
  } else {
    const login = await api('POST', '/api/auth/admin/login', { username: ADMIN_USER, password: ADMIN_PASS });
    report(login.status === 200 && !!login.data.token, 'Admin login',
      'Check username/password. First run needs CBT_ADMIN_PASSWORD in services/backend/.env.');
    if (login.data.token) {
      const token = login.data.token;
      const devices = (await api('GET', '/api/admin/kiosks/devices', null, token)).data.devices || [];
      const online = devices.filter((d) => d.online && d.approved);
      report(devices.length > 0, `Student PCs registered: ${devices.length}`,
        'Install/start the kiosk agent on student PCs; they auto-discover and register.');
      report(online.length > 0, `Student PCs approved + online: ${online.length}`,
        'Approve PCs in Kiosks page; check agents are running and on the same LAN.');
      const subjects = (await api('GET', '/api/meta/subjects', null, token)).data.subjects || [];
      report(subjects.length > 0, `Subjects configured: ${subjects.map((s) => s.name).slice(0, 6).join(', ')}`,
        'Add subjects in Settings -> Sections & Subjects.');
      const chain = await api('GET', '/api/admin/activity-log/verify', null, token);
      report(chain.data.valid === true, `Audit hash chain valid (${chain.data.checked || 0} entries)`,
        'Investigate before the exam — audit log may have been tampered with.');
      const cctv = await api('GET', '/api/cctv/events?limit=1', null, token);
      report(cctv.status === 200, `CCTV events endpoint (Frigate ${cctv.data.frigateConfigured ? 'configured' : 'NOT configured'})`,
        'Optional: set CBT_FRIGATE_URL and start deployment/cctv docker compose for AI camera alerts.');
    }
  }

  console.log(failures === 0
    ? '\nREADY — publish the exam; kiosk mode will open on student systems.'
    : `\n${failures} check(s) failed — fix the lines above, re-run, then publish.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => { console.error('Readiness check error:', err.message); process.exit(1); });
