const dgram = require('dgram');

// LAN auto-discovery: student PCs broadcast "EXAMPORTAL_DISCOVER_V1" over
// UDP and the server replies with where to connect, so nobody types an IP
// address on exam day. The reply contains no secrets — device registration
// and approval still gate everything that matters.
// Disable with CBT_DISCOVERY=0; change port with CBT_DISCOVERY_PORT.
const DISCOVERY_MESSAGE = 'EXAMPORTAL_DISCOVER_V1';
const DEFAULT_DISCOVERY_PORT = 41234;

function buildDiscoveryReply({ protocol, port, name }) {
  return JSON.stringify({
    service: 'examportal',
    version: 1,
    protocol,
    port: Number(port),
    name: name || 'ExamPortal Server',
  });
}

function startDiscoveryResponder({ protocol, port, name, discoveryPort, log = console.log }) {
  if (process.env.CBT_DISCOVERY === '0') return null;
  const udpPort = Number(discoveryPort || process.env.CBT_DISCOVERY_PORT || DEFAULT_DISCOVERY_PORT);
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  socket.on('error', (err) => {
    // Discovery is a convenience; never take the exam server down for it.
    log(`Discovery responder unavailable: ${err.message}`);
    try { socket.close(); } catch (e) {}
  });
  socket.on('message', (msg, rinfo) => {
    if (msg.toString().trim() !== DISCOVERY_MESSAGE) return;
    const reply = Buffer.from(buildDiscoveryReply({ protocol, port, name }));
    socket.send(reply, rinfo.port, rinfo.address, () => {});
  });
  socket.bind(udpPort, () => {
    try { socket.setBroadcast(true); } catch (e) {}
    log(`Discovery responder listening on UDP ${udpPort} (student PCs can find this server automatically)`);
  });
  if (socket.unref) socket.unref();
  return socket;
}

module.exports = { DISCOVERY_MESSAGE, DEFAULT_DISCOVERY_PORT, buildDiscoveryReply, startDiscoveryResponder };
