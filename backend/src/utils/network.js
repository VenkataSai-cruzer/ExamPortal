const os = require('os');

/**
 * Returns the most likely LAN-facing IPv4 address of this machine.
 * Filters out internal/loopback and virtual adapters where possible.
 */
function getLocalIPs() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        candidates.push({ name, address: addr.address });
      }
    }
  }

  // Prefer common physical adapter naming patterns over virtual ones
  const preferred = candidates.filter(
    (c) => !/vmware|virtualbox|vethernet|docker|loopback/i.test(c.name)
  );

  return (preferred.length ? preferred : candidates).map((c) => c.address);
}

function getPrimaryLocalIP() {
  const ips = getLocalIPs();
  return ips.length ? ips[0] : '127.0.0.1';
}

module.exports = { getLocalIPs, getPrimaryLocalIP };
