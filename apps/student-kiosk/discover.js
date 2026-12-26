// LAN auto-discovery client. Broadcasts a probe and collects ExamPortal
// server replies. The server URL is built from the reply's source address
// plus its announced protocol/port — never from a URL inside the payload.
// NOTE: electron-student/discover.js is an identical copy (separate package).
const dgram = require('dgram');
const os = require('os');
const http = require('http');
const https = require('https');

const DISCOVERY_MESSAGE = 'EXAMPORTAL_DISCOVER_V1';
const DEFAULT_DISCOVERY_PORT = 41234;

function broadcastAddresses() {
  const addresses = new Set(['255.255.255.255', '127.0.0.1']);
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const iface of ifaces || []) {
      if (iface.family !== 'IPv4' || iface.internal || !iface.netmask) continue;
      const ip = iface.address.split('.').map(Number);
      const mask = iface.netmask.split('.').map(Number);
      if (ip.length !== 4 || mask.length !== 4) continue;
      addresses.add(ip.map((part, i) => (part & mask[i]) | (~mask[i] & 255)).join('.'));
    }
  }
  return [...addresses];
}

// Same-PC Teacher (Teacher + Student Kiosk installed on one laptop for
// testing, or the teacher PC itself): UDP broadcast can be blocked by
// Windows Firewall even on loopback, so probe the Teacher health
// endpoint directly on 127.0.0.1 first. The Teacher serves a self-signed
// lab certificate, hence rejectUnauthorized:false for this one probe;
// the reply must still identify itself as a Proctify Teacher.
function probeServerUrl(url, { timeoutMs = 1500 } = {}) {
  return new Promise((resolve) => {
    let target;
    try { target = new URL('/api/health', url); } catch (e) { resolve(null); return; }
    const lib = target.protocol === 'https:' ? https : http;
    let settled = false;
    const settle = (value) => { if (!settled) { settled = true; resolve(value); } };
    const req = lib.get(target, { rejectUnauthorized: false, timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (c) => {
        body += c;
        // Oversized reply is not a Teacher health check. Destroying the
        // request alone never settles this promise (no 'end'/'error'/
        // 'timeout' follows), which hung discovery/registration forever.
        if (body.length > 65536) { settle(null); req.destroy(); }
      });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          const isTeacher = data.service === 'proctify-teacher' ||
            (data.status === 'ok' && data.frontendBuild !== undefined && data.version);
          if (res.statusCode === 200 && isTeacher) {
            settle({ url: target.origin, name: 'Proctify Teacher', address: target.hostname,
              protocol: target.protocol.replace(':', ''), port: Number(target.port) || (target.protocol === 'https:' ? 443 : 80),
              local: target.hostname === '127.0.0.1' || target.hostname === 'localhost' });
            return;
          }
        } catch (e) {}
        settle(null);
      });
    });
    req.on('timeout', () => { req.destroy(); settle(null); });
    req.on('error', () => settle(null));
  });
}

async function probeLocalTeacher({ ports = [3000], timeoutMs = 1500 } = {}) {
  for (const port of ports) {
    for (const protocol of ['https', 'http']) {
      const found = await probeServerUrl(`${protocol}://127.0.0.1:${port}`, { timeoutMs });
      if (found) return { ...found, name: 'Proctify Teacher (this PC)' };
    }
  }
  return null;
}


async function scanSubnetTeachers({ ports=[3000], timeoutMs=700 }={}) {
  const bases=new Set();
  for (const ifaces of Object.values(os.networkInterfaces())) for (const i of ifaces||[]) {
    if(i.family!=='IPv4'||i.internal) continue;
    const p=i.address.split('.'); if(p.length===4) bases.add(p.slice(0,3).join('.'));
  }
  const urls=[];
  for(const b of bases) for(let n=1;n<255;n++) for(const port of ports) urls.push(`https://${b}.${n}:${port}`);
  const found=[]; let idx=0;
  async function worker(){ while(idx<urls.length && !found.length){ const u=urls[idx++]; const f=await probeServerUrl(u,{timeoutMs}); if(f) found.push(f);} }
  await Promise.all(Array.from({length:32},worker));
  return found;
}

async function discoverServers({ timeoutMs = 2500, discoveryPort = DEFAULT_DISCOVERY_PORT, localPorts, skipLocal = false, verify = false } = {}) {
  const local = skipLocal ? null : await probeLocalTeacher({ ports: localPorts });
  let udpFound = await discoverServersUdp({ timeoutMs, discoveryPort });
  if (verify) {
    // A UDP reply alone proves nothing: any LAN device (or a stale
    // Teacher in another lab) can announce itself. Only accept a
    // candidate whose /api/health actually identifies as a Teacher
    // before registering this PC (and its identity) with it.
    const checked = await Promise.all(udpFound.map(async (f) =>
      (await probeServerUrl(f.url, { timeoutMs: 2000 })) ? f : null));
    udpFound = checked.filter(Boolean);
  }
  if (!local && !udpFound.length) udpFound = await scanSubnetTeachers({});
  const byUrl = new Map();
  if (local) byUrl.set(local.url, local);
  for (const f of udpFound) if (!byUrl.has(f.url)) byUrl.set(f.url, f);
  return [...byUrl.values()];
}

function discoverServersUdp({ timeoutMs = 2500, discoveryPort = DEFAULT_DISCOVERY_PORT } = {}) {
  return new Promise((resolve) => {
    const found = new Map();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try { socket.close(); } catch (e) {}
      resolve([...found.values()]);
    };
    socket.on('error', finish);
    socket.on('message', (msg, rinfo) => {
      try {
        const data = JSON.parse(msg.toString());
        if (data.service !== 'examportal') return;
        const protocol = data.protocol === 'https' ? 'https' : 'http';
        const port = Number(data.port);
        if (!port || port < 1 || port > 65535) return;
        const url = `${protocol}://${rinfo.address}:${port}`;
        found.set(url, { url, name: data.name || 'ExamPortal Server', address: rinfo.address, protocol, port });
      } catch (e) { /* ignore non-ExamPortal replies */ }
    });
    socket.bind(() => {
      try { socket.setBroadcast(true); } catch (e) {}
      const probe = Buffer.from(DISCOVERY_MESSAGE);
      for (const address of broadcastAddresses()) {
        socket.send(probe, discoveryPort, address, () => {});
      }
      // One retry in case the first probe was lost.
      setTimeout(() => {
        if (done) return;
        for (const address of broadcastAddresses()) {
          try { socket.send(probe, discoveryPort, address, () => {}); } catch (e) {}
        }
      }, Math.min(800, timeoutMs / 2));
    });
    setTimeout(finish, timeoutMs);
  });
}

module.exports = { discoverServers, scanSubnetTeachers, probeLocalTeacher, probeServerUrl, DISCOVERY_MESSAGE, DEFAULT_DISCOVERY_PORT };
