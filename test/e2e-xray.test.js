'use strict';
const c = require('./fixture');
const startXray = require('./xray-server');
const crypto = require('crypto'); const dgram = require('dgram');
const { test, assert, HIDDEN, curl, makeEngine, freePort, sleep, dir, path, fs } = c;
const { Core, XrayCore, freePorts } = require('../src/lib/core');
const { buildConfig, DEFAULTS } = require('../src/lib/config');
const { isXray } = require('../src/lib/xray');

let x; let url; let dns;
// Answers every A query with 127.0.0.1, so a server can be given by name.
async function fakeDns() {
  const s = dgram.createSocket('udp4');
  s.on('message', (q, from) => {
    const end = q.indexOf(0, 12) + 5; const a = q.readUInt16BE(end - 4) === 1;
    const head = Buffer.from(q.subarray(0, end)); head.writeUInt16BE(0x8180, 2); head.writeUInt16BE(a ? 1 : 0, 6); head.writeUInt32BE(0, 8);
    s.send(Buffer.concat([head, a ? Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 127, 0, 0, 1]) : Buffer.alloc(0)]), from.port, from.address);
  });
  await new Promise((r) => s.bind(0, '127.0.0.1', r));
  return s;
}
test.before(async () => { await c.setup(); [x, dns] = await Promise.all([startXray(), fakeDns()]); url = `http://${HIDDEN}:${c.webPort}/`; });
test.after(async () => { await x?.stop(); dns?.close(); await c.cleanup(); });

const engine = async (name, settings, extra) => {
  const e = makeEngine(name, { mixedPort: await freePort(), dnsDirect: 'custom', dnsDirectCustom: `udp://127.0.0.1:${dns.address().port}`, ...settings }, extra);
  e.test.servers = extra?.servers || x.servers;
  return e;
};
const tail = (e) => `${e.state.error || ''}\n${e.logs.slice(-3000)}\n--- server\n${x.log().slice(-2000)}`;

test('everything only Xray can do carries traffic', { concurrency: 4 }, async (t) => {
  assert.ok(x.servers.every(isXray));
  await Promise.all(x.servers.map((s) => t.test(s.name, async () => {
    const e = await engine(`x-${s.name}`, { selected: s.id });
    await e.connect();
    assert.equal(e.state.status, 'on', tail(e));
    assert.ok(e.state.delay > 0, tail(e));
    assert.equal(await curl(e.runtime.systemPort, url), 'through-the-tunnel');
    await e.disconnect();
    assert.equal(e.xray, null);
    assert.equal(await curl(e.runtime.systemPort, url), null);
  })));
});

test('VMess over TLS works against an Xray server, whatever cipher the link names', async () => {
  assert.equal(x.vmess.length, 5); assert.ok(!x.vmess.some(isXray));
  const e = await engine('vmtls', { selected: 'vm-auto' }, { servers: x.vmess }); const got = {};
  await e.testServers(x.vmess, (id, ms) => { got[id] = ms; });
  for (const s of x.vmess) assert.ok(got[s.id] > 0, `${s.id}: ${got[s.id]}`);
  await e.connect(); assert.equal(e.state.status, 'on', tail(e));
  assert.equal(await curl(e.runtime.systemPort, url), 'through-the-tunnel'); await e.disconnect();
});

test('ports are found although Windows keeps the ones it hands out from UDP', { skip: process.platform !== 'win32' }, async () => {
  const real = dgram.createSocket; let refused = 0;
  dgram.createSocket = (...a) => { const s = real(...a); const bind = s.bind.bind(s); s.bind = (port, ...b) => { if (port >= 49152) { refused++; setImmediate(() => s.emit('error', new Error('EACCES'))); } else bind(port, ...b); return s; }; return s; };
  try { const l = await freePorts(12); assert.equal(new Set(l).size, 12); assert.ok(l.every((p) => p < 49152)); assert.ok(refused); } finally { dgram.createSocket = real; }
});

test('latency test and auto group mix both cores and drop what either refuses', async () => {
  const bad = { id: 'badx', outbound: { ...structuredClone(x.servers[0].outbound) } };
  bad.outbound.xray.settings.id = 'not a uuid, and far too long to be a short id';
  const servers = [...x.servers, bad, ...c.servers.slice(0, 3)];
  const e = await engine('mix', { selected: 'auto' }, { servers });
  const got = {};
  await e.testServers(servers, (id, ms) => { got[id] = ms; });
  assert.equal(got.badx, -2);
  for (const s of servers) if (s !== bad) assert.ok(got[s.id] > 0, `${s.id}: ${got[s.id]}`);
  await e.connect();
  assert.equal(e.state.status, 'on', tail(e));
  assert.equal(await curl(e.runtime.systemPort, url), 'through-the-tunnel');
  await e.disconnect();
});

test('WARP before and after an Xray server, on TCP and on mKCP', async () => {
  // WARP "after" is WireGuard, so it also proves that UDP passes through the Xray server.
  const warp = { privateKey: c.wgClient.privateKey, peerKey: c.wgServer.publicKey, addresses: ['10.99.0.2/32'], reserved: [0, 0, 0], endpoint: `127.0.0.1:${c.ports.wg}` };
  for (const id of ['xhttp', 'kcp']) {
    for (const warpMode of ['before', 'after']) {
      const srv = structuredClone(x.servers.find((s) => s.id === id));
      if (warpMode === 'before') srv.outbound.server = srv.outbound.xray.settings.address = '10.99.0.1'; // only exists behind WARP
      const e = await engine(`xw-${id}-${warpMode}`, { selected: id, warpMode }, { warp, servers: [srv] });
      await e.connect();
      assert.equal(e.state.status, 'on', tail(e));
      assert.equal(await curl(e.runtime.systemPort, url), 'through-the-tunnel', `${id} ${warpMode}\n${tail(e)}`);
      await e.disconnect();
    }
  }
});

test('works with fragmentation, and with sing-box bound to the network card as in tunnel mode', async () => {
  // WARP on top makes the traffic between the two cores UDP; without it, it is TCP.
  const warp = { privateKey: c.wgClient.privateKey, peerKey: c.wgServer.publicKey, addresses: ['10.99.0.2/32'], reserved: [0, 0, 0], endpoint: `127.0.0.1:${c.ports.wg}` };
  for (const warpMode of ['off', 'after']) {
    const srv = x.servers.find((s) => s.id === 'xtls');
    const [clashPort, probePort, systemPort, dialPort, ...xrayPorts] = await freePorts(5);
    const core = new Core({ corePath: c.corePath, workDir: path.join(dir, 'bound') });
    const xr = new XrayCore({ corePath: c.xrayPath, workDir: path.join(dir, 'bound') });
    const built = buildConfig({ settings: { ...DEFAULTS, mode: 'proxy', bypassIran: false, fragment: 'tcp', warpMode }, warp, servers: [srv], runtime: { clashPort, clashSecret: core.secret, probePort, systemPort, dialPort, xrayPorts } });
    assert.equal(built.xray.outbounds[0].streamSettings.finalmask.tcp[0].type, 'fragment');
    built.config.route.auto_detect_interface = true;
    try {
      await xr.start(built.xray); await core.start(built.config, { clashPort });
      assert.equal(await curl(systemPort, url), 'through-the-tunnel', `warp ${warpMode}\n${core.tail}`);
    } finally { await core.stop(); await xr.stop(); }
  }
});

test('if Xray dies, both cores come back; the traffic counter does not count its link twice', async () => {
  const e = await engine('xcrash', { selected: 'xhttp' });
  await e.connect();
  assert.equal(e.state.status, 'on', tail(e));
  const big = await e.snapshot(); assert.ok(big);
  for (let i = 0; i < 20; i++) await curl(e.runtime.systemPort, url);
  const s = await e.snapshot();
  assert.ok(s.list.every((k) => !/xray/i.test(k.app)));
  const raw = await e.core.api('/connections');
  assert.ok(s.down < raw.downloadTotal, `${s.down} of ${raw.downloadTotal}`);
  const back = new Promise((r) => { let down = false; e.on('state', (st) => { if (st.status === 'connecting') down = true; if (down && st.status === 'on') r(); }); });
  process.kill(e.xray.child.pid);
  await Promise.race([back, sleep(12000).then(() => assert.fail('no reconnect'))]);
  assert.equal(await curl(e.runtime.systemPort, url), 'through-the-tunnel');
  await e.disconnect();
});

test('a leftover core is stopped, but never another program that got its number', async () => {
  const workDir = path.join(dir, 'stale'); const port = await freePort();
  const config = { inbounds: [{ listen: '127.0.0.1', port, protocol: 'socks' }], outbounds: [{ protocol: 'freedom' }] };
  const other = new XrayCore({ corePath: c.xrayPath, workDir: path.join(dir, 'other-app') });
  await other.start(config);
  const mine = new XrayCore({ corePath: c.xrayPath, workDir });
  mine.writeConfig(config);
  fs.writeFileSync(mine.pidFile, String(other.child.pid));
  await mine.killStale();
  assert.ok(other.running && !await c.portFree(port), 'someone else\'s Xray was stopped');
  await other.stop();
  await mine.start(config);
  await new XrayCore({ corePath: c.xrayPath, workDir }).killStale();
  await sleep(200);
  assert.ok(await c.portFree(port));
});

test('mKCP packets have the classic layout: header outside, seed encryption inside', async () => {
  const sock = dgram.createSocket('udp4');
  await new Promise((r) => sock.bind(0, '127.0.0.1', r));
  const first = new Promise((r) => sock.once('message', r));
  const srv = structuredClone(x.servers.find((s) => s.id === 'kcp'));
  srv.outbound.xray.settings.port = sock.address().port;
  const e = await engine('wire', { selected: 'kcp' }, { servers: [srv] });
  const going = e.connect();
  const p = await Promise.race([first, sleep(8000).then(() => assert.fail('no packet'))]);
  e.disconnect(); await going; sock.close();
  assert.deepEqual([...p.subarray(0, 2)], [0xa1, 0x08]); // WeChat video header, 13 bytes
  const key = crypto.createHash('sha256').update('my seed').digest().subarray(0, 16);
  const d = crypto.createDecipheriv('aes-128-gcm', key, p.subarray(13, 25));
  d.setAuthTag(p.subarray(-16));
  const plain = Buffer.concat([d.update(p.subarray(25, -16)), d.final()]); // throws if the layers were the other way round
  assert.ok(plain.length > 0);
});
