// LAN auto-discovery client. Broadcasts a probe and collects ExamPortal
// server replies. The server URL is built from the reply's source address
// plus its announced protocol/port — never from a URL inside the payload.
// NOTE: electron-student/discover.js is an identical copy (separate package).
const dgram = require('dgram');
const os = require('os');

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

function discoverServers({ timeoutMs = 2500, discoveryPort = DEFAULT_DISCOVERY_PORT } = {}) {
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

module.exports = { discoverServers, DISCOVERY_MESSAGE, DEFAULT_DISCOVERY_PORT };
