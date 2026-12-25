'use strict';
// The proxy section: always open, independent of the VPN, and balanced over its servers.
const fs = require('fs'); const net = require('net'); const os = require('os'); const { execFileSync } = require('child_process');
const c = require('./fixture');
const startXray = require('./xray-server');
const { relay, relays } = require('./relay');
const { test, assert, HIDDEN, curl, makeEngine, makePool, freePort, sleep } = c;

let url; let slowUrl; let xr;
test.before(async () => { await c.setup(); xr = await startXray(); url = `http://${HIDDEN}:${c.webPort}/`; slowUrl = `${url}slow`; });
test.after(async () => { for (const r of relays) r.kill(); await xr.stop(); await c.cleanup(); });

const YES = 'through-the-tunnel';
const until = async (fn, ms = 12000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(50); } return false; };
const many = (port, n, u = url) => Promise.all(Array.from({ length: n }, () => curl(port, u)));

const ready = (p) => until(() => p.state.status === 'on' && p.members.every((m) => m.alive !== null || !p.enabled(m)));

test('every kind of server works in the pool, and a broken one does not spoil it', async () => {
  const list = [...c.servers, ...xr.servers].map((s) => ({ ...s }));
  const bad = { id: 'bad', raw: 'x', outbound: { type: 'shadowsocks', server: '127.0.0.1', server_port: 9, method: 'nonsense', password: 'x' } };
  const p = makePool('kinds', [bad, ...list], { mixedPort: await freePort(), poolMode: 'main', dnsDirect: 'custom', dnsDirectCustom: 'udp://127.0.0.1:9' });
  await p.sync(); assert.ok(await until(() => p.members.length && p.members.every((m) => m.alive !== null), 25000), JSON.stringify(p.stats()));
  assert.ok(!p.members.some((m) => m.id === 'bad'));
  // Servers given by name need the test's own name server, which this test does without.
  const dead = p.members.filter((m) => !m.alive).map((m) => list.find((s) => s.id === m.id)).filter((s) => !/[a-z]\.test/.test(JSON.stringify(s.outbound.xray?.settings || s.outbound.server)));
  assert.deepEqual(dead.map((s) => s.id), []);
  for (const id of ['wireguard', 'hysteria2', 'xhttp']) {
    p.test.settings.poolMain = id; p.sync();
    assert.ok(await until(() => p.slots.every((m) => m.id === id)), id);
    assert.equal(await curl(p.test.settings.mixedPort, url), YES, id);
  }
});

test('site rules: "tunnel" is balanced too, "block" blocks', async () => {
  const rs = await Promise.all(['r1', 'r2'].map((id) => relay(id)));
  const p = makePool('rules', rs.map((r) => r.srv), { mixedPort: await freePort(), poolMode: 'spread', rules: [{ type: 'ip_cidr', value: `${HIDDEN}/32`, action: 'proxy' }, { type: 'ip_cidr', value: '203.0.113.99/32', action: 'block' }] });
  await p.sync(); assert.ok(await ready(p)); await until(() => new Set(p.slots).size === 2);
  const from = rs.map((r) => r.count);
  assert.ok((await many(p.test.settings.mixedPort, 24)).every((x) => x === YES));
  assert.ok(rs.every((r, i) => r.count - from[i] >= 4), rs.map((r, i) => r.count - from[i]).join());
  assert.equal(await curl(p.test.settings.mixedPort, `http://203.0.113.99:${c.webPort}/`), null);
});

test('a server that answers the ping but swallows requests is avoided; one site that is down proves nothing', async () => {
  const [a, b] = await Promise.all([relay('half', 0), relay('sound', 60)]);
  const p = makePool('stall', [a.srv, b.srv], { mixedPort: await freePort() });
  p.times.stall = 700;
  await p.sync(); assert.ok(await ready(p)); assert.ok(await until(() => p.slots.every((m) => m.id === 'half')));
  a.deaf = true; const port = p.test.settings.mixedPort;
  await many(port, 6);
  assert.ok(p.slots.every((m) => m.id === 'half' && m.alive), 'left because of a single site');
  const asked = Promise.all([20, 21, 22, 23, 24, 25].map((n) => curl(port, `http://203.0.113.${n}/`)));
  assert.ok(await until(() => p.slots.every((m) => m.id === 'sound'), 5000), JSON.stringify(p.stats()));
  await asked;
  assert.ok((await many(port, 8)).every((x) => x === YES));
  p.times.avoid = 1; await p.check({ all: true });
  assert.equal(p.stats().find((x) => x.id === 'half').shaky, false, 'it gets another chance later');
});

test('comes back after a crash; waits for a busy port; quiet without servers', async () => {
  const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const p = makePool('life', [c.servers.find((x) => x.id === 'vmess-tcp')].map((x) => ({ ...x })), { mixedPort: s.address().port });
  await p.sync(); assert.equal(p.state.status, 'error'); assert.match(p.state.note, /پورت/);
  await new Promise((r) => s.close(r));
  assert.ok(await until(() => p.state.status === 'on'), JSON.stringify(p.state));
  process.kill(p.core.child.pid);
  assert.ok(await until(() => p.state.status === 'error')); assert.ok(await until(() => p.state.status === 'on'), JSON.stringify(p.state));
  assert.equal(await curl(p.test.settings.mixedPort, url), YES);
  assert.equal(fs.existsSync(c.path.join(p.workDir, 'core.json')), false, 'passwords left on the disk');
  p.test.servers[0].off = true; await p.sync(); assert.equal(p.state.status, 'off'); assert.equal(p.core, null);
  p.test.servers[0].off = false; p.sync(); p.stop(); p.sync(); await p.sync();
  assert.equal(p.state.status, 'on', 'the last wish counts');
  p.test.settings.keepAlive = false; await p.sync(); assert.equal(p.state.status, 'off');
});

const via = (proxy, u = url) => new Promise((r) => { c.execFile('curl.exe', ['-s', '-f', '-m', '4', '--noproxy', 'none.invalid', '-x', proxy, u], { windowsHide: true }, (e, out) => r(e ? null : out)); });

test('the network needs the password, this computer does not', async (t) => {
  const p = makePool('lan', [(await relay('lan')).srv], { mixedPort: await freePort(), allowLan: true, lanPassword: 'secret-123' });
  await p.sync(); assert.ok(await ready(p), JSON.stringify(p.state));
  const { mixedPort } = p.test.settings;
  assert.equal(await via(`http://127.0.0.1:${mixedPort}`), YES);
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && /^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(i.address))?.address;
  if (!lan) { t.diagnostic('no local network, the rest is skipped'); return; }
  assert.equal(await via(`http://${lan}:${mixedPort}`), null);
  assert.equal(await via(`http://raha:secret-123@${lan}:${mixedPort}`), YES);
  assert.equal(await via(`socks5h://raha:secret-123@${lan}:${mixedPort}`), YES);
  assert.equal(await via(`http://raha:secret-123@${lan}:${mixedPort}`, `http://127.0.0.1:${c.webPort}/`), null, 'another device reached a service of this computer only');
});

test('the VPN notices a server that answers later or stops answering, and its inner ports are shut', async () => {
  const e = makeEngine('watch', { selected: 'vmess-tcp', testUrl: `http://${HIDDEN}:1/` });
  e.watchFast = 300; e.watchSlow = 300;
  await e.connect();
  for (const q of [e.runtime.probePort, e.runtime.directProbePort]) assert.equal(await via(`http://127.0.0.1:${q}`), null);
  assert.match(e.state.warning, /جواب نمی‌دهد/);
  const { since } = e.state;
  e.test.settings.testUrl = `${url}generate_204`;
  assert.ok(await until(() => e.state.warning === null && e.state.delay > 0), JSON.stringify(e.state));
  e.test.settings.testUrl = `http://${HIDDEN}:1/`;
  assert.ok(await until(() => e.state.warning), JSON.stringify(e.state));
  assert.equal(e.state.since, since); assert.equal(e.state.status, 'on');
});

test('the kill switch stays shut after a crash until "off"', async () => {
  const e = makeEngine('kill', { selected: 'vmess-tcp', autoReconnect: false, killSwitch: true });
  await e.connect();
  const { systemPort } = e.runtime; const n = c.fakeProxy.restored || 0;
  process.kill(e.core.child.pid);
  assert.ok(await until(() => e.state.status === 'error')); assert.equal(e.state.blocked, true);
  assert.equal(await curl(systemPort, url), null); assert.equal((c.fakeProxy.restored || 0) - n, 0);
  await e.disconnect(); assert.equal((c.fakeProxy.restored || 0) - n, 1);
});

test('waking up closes dead connections', async () => {
  const e = makeEngine('wake', { selected: 'vmess-tcp' }); await e.connect();
  const p = makePool('wakep', [(await relay('wake')).srv], { mixedPort: await freePort() }); await p.sync(); await ready(p);
  const slow = [curl(e.runtime.systemPort, slowUrl), curl(p.test.settings.mixedPort, slowUrl)];
  assert.ok(await until(async () => (await e.snapshot()).list.length > 0 && p.last?.list.length > 0));
  await Promise.all([e.wake(), p.wake()]);
  assert.deepEqual(await Promise.all(slow), [null, null]);
  assert.equal(await curl(p.test.settings.mixedPort, url), YES); assert.equal(await curl(e.runtime.systemPort, url), YES);
});

test('no service of a well-known program slips out beside the server, even if a list calls it Iranian', async () => {
  const { SERVICES } = require('../src/lib/services');
  const src = c.path.join(c.dir, 'ir.json'); const srs = c.path.join(c.dir, 'ir.srs');
  const hosts = Object.values(SERVICES).flatMap((s) => [s.own[0], s.own.at(-1), s.also[0]]).filter(Boolean).map((d) => `x-raha-test.${d}`); // names that do not exist
  fs.writeFileSync(src, JSON.stringify({ version: 1, rules: [{ domain_suffix: ['iranian.invalid', ...hosts] }] }));
  execFileSync(c.corePath, ['rule-set', 'compile', src, '-o', srs]);
  const r = await relay('leak');
  const p = makePool('leak', [r.srv], { mixedPort: await freePort(), bypassIran: true, logLevel: 'info' });
  p.ruleFiles = () => ({ 'geosite-ir': srs });
  await p.sync(); assert.ok(await ready(p));
  await Promise.all([...hosts, 'iranian.invalid'].map((h) => curl(p.test.settings.mixedPort, `http://${h}:9/`)));
  const direct = (h) => new RegExp(`outbound/direct\\[direct\\]: outbound connection to ${h.replaceAll('.', '\\.')}:9`).test(p.logs);
  const viaServer = (h) => new RegExp(`outbound/(?!direct)[^\\n]*outbound connection to ${h.replaceAll('.', '\\.')}:9`).test(p.logs);
  assert.ok(await until(() => direct('iranian.invalid')), 'the list itself works');
  for (const h of hosts) { assert.ok(!direct(h), `${h} went out directly`); assert.ok(viaServer(h), `${h} did not reach the server`); }
});
