'use strict';
// The proxy section: always open, independent of the VPN, and balanced over its servers.
const c = require('./fixture');
const { relay, relays } = require('./relay');
const { byLoad, best, steadiness, ping } = require('../src/lib/pool');
const { test, assert, HIDDEN, curl, makeEngine, makePool, freePort, sleep } = c;

let url; let slowUrl;
test.before(async () => { await c.setup(); url = `http://${HIDDEN}:${c.webPort}/`; slowUrl = `${url}slow`; });
test.after(async () => { for (const r of relays) r.kill(); await c.cleanup(); });

const YES = 'through-the-tunnel';
const until = async (fn, ms = 12000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(50); } return false; };
const many = (port, n, u = url) => Promise.all(Array.from({ length: n }, () => curl(port, u)));

const ready = (p) => until(() => p.state.status === 'on' && p.members.every((m) => m.alive !== null || !p.enabled(m)));

test('the arithmetic of the choices', () => {
  const m = (...h) => ({ history: h, conns: 0, speed: 0 });
  const quick = m(50, 60, 900); const calm = m(100, 100, 100);
  assert.equal(ping(quick), 60); assert.equal(ping(m(null)), Infinity);
  assert.equal(best([quick, calm], ping), quick); assert.equal(best([quick, calm], steadiness), calm);
  assert.ok(steadiness(m(50, null, 50, 50)) > steadiness(calm), 'silence must cost more than a slower answer');
  const a = m(100); const b = m(80);
  assert.equal(best([a, b], ping, a), a, 'a small gain is not worth a change'); assert.equal(best([a, m(20)], ping, a).history[0], 20);
  const idle = [m(1), m(1), m(1), m(1)];
  assert.deepEqual(idle.map((x) => byLoad(idle, 16).filter((y) => y === x).length), [4, 4, 4, 4]);
  idle[0].conns = 10; idle[0].speed = 1e6;
  const n = idle.map((x) => byLoad(idle, 16).filter((y) => y === x).length);
  assert.equal(n[0], 0); assert.ok(Math.min(...n.slice(1)) >= 5);
});

test('nothing the VPN does interrupts the proxy, and each uses its own servers', async () => {
  const r = await relay('own');
  const p = makePool('indep', [r.srv], { mixedPort: await freePort() });
  await p.sync(); assert.ok(await ready(p), JSON.stringify(p.state));
  const e = makeEngine('beside', { selected: 'trojan-tls', mixedPort: p.test.settings.mixedPort });
  const slow = curl(p.test.settings.mixedPort, `${slowUrl}er`, 'curl.exe', 40); // open for longer than all of this takes, even on a busy computer
  assert.ok(await until(() => p.last?.list.some((x) => x.server === 'own')));
  const open = p.last.list[0].id;
  await e.connect(); assert.equal(e.state.status, 'on', e.state.error);
  const n = r.count;
  assert.equal(await curl(e.runtime.systemPort, url), YES); assert.equal(r.count, n, 'the VPN used a server of the proxy');
  e.test.settings.selected = 'shadowsocks'; await e.connect(); await e.disconnect();
  await p.tick(); assert.ok(p.last.list.some((x) => x.id === open), 'the open connection was cut');
  assert.equal(await curl(p.test.settings.mixedPort, url), YES); assert.ok(r.count > n);
  await p.stop(); await slow;
  assert.equal(p.state.status, 'off'); assert.equal(await curl(p.test.settings.mixedPort, url), null);
});

test('lowest ping: takes the quickest, leaves a dead one at once, and changes nothing while running', async () => {
  const [a, b, d] = await Promise.all([relay('slow', 150), relay('quick', 0), relay('middle', 60)]);
  const p = makePool('fast', [a, b, d].map((r) => r.srv), { mixedPort: await freePort() });
  p.times.active = 400;
  await p.sync(); assert.ok(await ready(p));
  const { pid } = p.core.child; const port = p.test.settings.mixedPort;
  assert.ok(await until(() => p.slots.every((m) => m.id === 'quick')), JSON.stringify(p.stats()));
  let n = [a.count, d.count];
  assert.deepEqual(await many(port, 6), Array(6).fill(YES)); assert.deepEqual([a.count, d.count], n);
  const hang = curl(port, slowUrl); await until(() => p.last?.list.some((x) => x.server === 'quick'));
  b.mute();
  assert.ok(await until(() => p.slots.every((m) => m.id === 'middle'), 20000), JSON.stringify(p.stats()));
  assert.equal(await hang, null);
  assert.deepEqual(await many(port, 6), Array(6).fill(YES));
  // Switching a server off, and another way of choosing, take effect without a restart.
  d.srv.off = true; p.sync();
  assert.ok(await until(() => p.slots.every((m) => m.id === 'slow'))); n = d.count;
  assert.equal(await curl(port, url), YES); assert.equal(d.count, n);
  d.srv.off = false; p.test.settings.poolMode = 'spread'; p.sync();
  assert.ok(await until(() => new Set(p.slots.map((m) => m.id)).size === 2), JSON.stringify(p.stats()));
  assert.equal(p.core.child.pid, pid);
});

test('even spread and lowest load', async () => {
  const rs = await Promise.all(['s1', 's2', 's3'].map((id) => relay(id)));
  const p = makePool('spread', rs.map((r) => r.srv), { mixedPort: await freePort(), poolMode: 'spread' });
  await p.sync(); assert.ok(await ready(p));
  const port = p.test.settings.mixedPort;
  await until(() => new Set(p.slots).size === 3);
  const from = rs.map((r) => r.count);
  assert.ok((await many(port, 45)).every((x) => x === YES));
  const got = rs.map((r, i) => r.count - from[i]);
  assert.ok(Math.min(...got) >= 6, `shares: ${got}`);

  // One server is kept busy by hand; new connections must go to the others.
  p.test.settings.poolMode = 'main'; p.test.settings.poolMain = 's1'; p.sync();
  assert.ok(await until(() => p.slots.every((m) => m.id === 's1')));
  const busy = many(port, 8, slowUrl);
  assert.ok(await until(() => p.members[0].conns >= 8), JSON.stringify(p.stats()));
  p.test.settings.poolMode = 'load'; p.sync();
  assert.ok(await until(() => !p.slots.some((m) => m.id === 's1'), 3000), JSON.stringify(p.stats()));
  const at = rs[0].count;
  assert.ok((await many(port, 6)).every((x) => x === YES)); assert.equal(rs[0].count, at);
  await busy;
  assert.ok(await until(() => p.slots.some((m) => m.id === 's1')), 'an idle server gets work again');
});

test('one fixed server: another only stands in while it is down', async () => {
  const [a, b] = await Promise.all([relay('main', 80), relay('other', 0)]);
  const p = makePool('main', [b.srv, a.srv], { mixedPort: await freePort(), poolMode: 'main', poolMain: 'main' });
  p.times.active = 300;
  await p.sync(); assert.ok(await until(() => p.slots.every((m) => m.id === 'main')));
  a.kill();
  assert.ok(await until(() => p.slots.every((m) => m.id === 'other')), JSON.stringify(p.stats()));
  assert.equal(await curl(p.test.settings.mixedPort, url), YES);
  await a.revive();
  assert.ok(await until(() => p.slots.every((m) => m.id === 'main')), JSON.stringify(p.stats()));
});

test('all servers down is said, and noticed when it is over', async () => {
  const [a, b] = await Promise.all([relay('d1'), relay('d2')]);
  a.kill(); b.kill();
  const p = makePool('down', [a.srv, b.srv], { mixedPort: await freePort() });
  p.times.dead = 300;
  await p.sync(); assert.ok(await until(() => p.state.note), JSON.stringify(p.state)); assert.equal(p.state.status, 'on');
  await b.revive();
  assert.ok(await until(() => p.state.note === null), JSON.stringify(p.state));
  assert.equal(await curl(p.test.settings.mixedPort, url), YES);
});

