'use strict';
const net = require('net');
const c = require('./fixture');

// A server that can be slow or die: a relay before the real one. Its counter sees what the pool really does.
const relays = [];
async function relay(id, wait = 0) {
  const srv = structuredClone(c.servers.find((s) => s.id === 'vmess-tcp'));
  const target = srv.outbound.server_port;
  const socks = new Set();
  const r = { id, wait, count: 0, server: null };
  const pipe = (a, b) => { a.on('data', (d) => r.wait < 1e5 && setTimeout(() => { if (!b.destroyed) b.write(d); }, r.wait)); a.on('close', () => setTimeout(() => b.destroy(), Math.min(r.wait, 1000))); a.on('error', () => {}); };
  const listen = (port) => new Promise((ok) => {
    r.server = net.createServer((a) => { r.count++; if (r.deaf && r.count % 2) { socks.add(a); a.on('error', () => {}).resume(); return; } const b = net.connect(target, '127.0.0.1'); for (const s of [a, b]) { socks.add(s); s.on('close', () => socks.delete(s)); } pipe(a, b); pipe(b, a); });
    r.server.listen(port, '127.0.0.1', () => ok(r.server.address().port));
  });
  r.port = await listen(0);
  r.revive = () => listen(r.port);
  r.kill = () => { r.server.close(); for (const s of socks) s.destroy(); };
  // Dead without a word: what is open stays open and nothing answers any more.
  r.mute = () => { r.server.close(); r.wait = 1e6; };
  srv.id = id; srv.name = id; srv.raw = id; srv.outbound.server_port = r.port;
  r.srv = srv; relays.push(r);
  return r;
}

module.exports = { relay, relays };
