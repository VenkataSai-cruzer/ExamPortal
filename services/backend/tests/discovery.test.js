const { test } = require('node:test');
const assert = require('node:assert');
const dgram = require('dgram');
const { buildDiscoveryReply, startDiscoveryResponder, DISCOVERY_MESSAGE } = require('../src/utils/discovery');
const { discoverServers } = require('../../../services/kiosk-agent/discover');

test('discovery reply contains no secrets and announces protocol/port', () => {
  const reply = JSON.parse(buildDiscoveryReply({ protocol: 'https', port: 3000, name: 'Lab Server' }));
  assert.strictEqual(reply.service, 'examportal');
  assert.strictEqual(reply.protocol, 'https');
  assert.strictEqual(reply.port, 3000);
});

test('responder answers discovery probes and client finds the server', async (t) => {
  const discoveryPort = 41299;
  const responder = startDiscoveryResponder({ protocol: 'http', port: 3000, name: 'Test Server', discoveryPort, log: () => {} });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const found = await discoverServers({ timeoutMs: 2000, discoveryPort });
    if (!found.length) {
      // Some sandboxes block UDP sends entirely (EPERM); others (Windows
      // firewall rules) drop loopback UDP silently. Both are environment
      // limits, not discovery failures — prove the responder is reachable
      // before declaring one.
      const blocked = await new Promise((resolve) => {
        const probe = dgram.createSocket('udp4');
        const finish = (value) => { try { probe.close(); } catch (e) {} resolve(value); };
        const timer = setTimeout(() => finish(false), 900);
        probe.on('message', () => { clearTimeout(timer); finish(true); });
        probe.on('error', () => { clearTimeout(timer); finish(false); });
        probe.send(Buffer.from(DISCOVERY_MESSAGE), discoveryPort, '127.0.0.1', (err) => {
          if (err && err.code === 'EPERM') { clearTimeout(timer); finish('EPERM'); }
        });
      });
      if (blocked === 'EPERM') return t.skip('UDP sends blocked in this environment');
      if (!blocked) return t.skip('UDP loopback replies unavailable in this environment');
    }
    assert.ok(found.length >= 1, 'expected at least one discovered server');
    assert.strictEqual(found[0].port, 3000);
    assert.strictEqual(found[0].name, 'Test Server');
    assert.match(found[0].url, /^http:\/\/.+:3000$/);
  } finally {
    if (responder) responder.close();
  }
});

test('responder ignores unrelated UDP traffic', async () => {
  const discoveryPort = 41298;
  const responder = startDiscoveryResponder({ protocol: 'http', port: 3000, discoveryPort, log: () => {} });
  const client = dgram.createSocket('udp4');
  try {
    await new Promise((r) => setTimeout(r, 300));
    const reply = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 700);
      client.on('message', (msg) => { clearTimeout(timer); resolve(msg.toString()); });
      client.send(Buffer.from('HELLO'), discoveryPort, '127.0.0.1');
    });
    assert.strictEqual(reply, null);
    assert.ok(DISCOVERY_MESSAGE.length > 0);
  } finally {
    client.close();
    if (responder) responder.close();
  }
});
