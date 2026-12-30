'use strict';
// The Android app's logic, without a phone: a stand-in answers in its place, and the real cores judge the configurations.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Logic } = require('../android/web/logic');
const shim = require('../android/web/node');
const { Buffer: PhoneBuffer } = shim;

const CORE = path.join(__dirname, '..', 'resources', 'core');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raha-android-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const UUID = 'bf000d23-0752-40b4-affe-68f7707a9661';
const KEY = Buffer.alloc(32, 7).toString('base64');
const LINKS = [
  `vless://${UUID}@a.example.com:443?security=tls&type=ws&path=%2F&sni=a.example.com#A`,
  `trojan://pass@b.example.com:443?sni=b.example.com#B`,
  `vless://${UUID}@c.example.com:443?security=reality&pbk=${Buffer.alloc(32, 9).toString('base64url')}&type=xhttp&path=%2Fx&sni=c.example.com#C`,
  `hysteria2://pw@d.example.com:443?sni=d.example.com#D`,
].join('\n');

let n = 0;
/** Lets sing-box or Xray read a configuration, with the blanks filled in as Runner.java does. */
function accepted(exe, config) {
  const f = path.join(dir, `${n++}.json`);
  fs.writeFileSync(f, config.replace(/"@p(\d+)"/g, (_, i) => 20000 + Number(i)).replace(/@secret/g, 'x'.repeat(32)));
  const args = exe === 'xray.exe' ? ['run', '-test', '-c', f] : ['check', '-c', f];
  try { execFileSync(path.join(CORE, process.platform === 'linux' ? exe.replace('.exe', '') : exe), args, { stdio: 'pipe', windowsHide: true }); return ''; } catch (e) { return `${e.stderr}${e.stdout}` || e.message; }
}

async function make(data, answers = {}) {
  const calls = []; const saved = {};
  const phone = async (name, ...args) => {
    calls.push([name, ...args]);
    if (answers[name]) return answers[name](...args);
    if (name === 'load') return { data: JSON.stringify(data || {}), state: { status: 'off' }, version: '1.0.0', core: '1', sdk: 34, pkg: 'app.raha.android', rules: {}, rulesDir: '/rules' };
    if (name === 'check') return accepted('sing-box.exe', args[0]);
    if (name === 'save' || name === 'saveRun') saved[name] = args[0];
    return null;
  };
  const logic = await new Logic(phone).load();
  return { logic, calls, saved, run: async () => { await logic.flush(); return saved.saveRun ? JSON.parse(saved.saveRun) : null; } };
}

test('what stands in for Node on the phone gives the same answers', () => {
  for (const s of ['', 'a', 'سلام 🇩🇪', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'y'.repeat(1000)]) {
    assert.equal(shim.crypto.createHash('sha1').update(s).digest('hex'), crypto.createHash('sha1').update(s).digest('hex'));
    const b64 = Buffer.from(s).toString('base64');
    for (const v of [b64, b64.replace(/=+$/, ''), Buffer.from(s).toString('base64url'), `${b64}x`]) assert.equal(PhoneBuffer.from(v, 'base64').toString('utf8'), Buffer.from(v, 'base64').toString('utf8'));
  }
  assert.equal(PhoneBuffer.from(KEY, 'base64').toString('base64'), KEY);
  for (const h of ['1.2.3.4', '1.2.3.256', '1.2.3', '::1', 'fe80::1', '2001:db8::1', 'a.com', '', '::ffff:1.2.3.4', ':::', '12345::']) assert.equal(shim.net.isIP(h), net.isIP(h), h);
});

test('one server, all kinds: the cores accept what the phone would start', async () => {
  const { logic, run } = await make();
  assert.equal((await logic.add(LINKS)).added, 4);
  assert.equal((await logic.add(LINKS)).duplicate, 4);
  for (const s of logic.data.servers) {
    await logic.select(s.id);
    const r = await run();
    assert.equal(accepted('sing-box.exe', r.config), '', s.name);
    if (s.name === 'C') { assert.equal(r.ports, 2); assert.equal(accepted('xray.exe', r.xray), ''); } else assert.equal(r.xray, '');
    const c = JSON.parse(r.config);
    assert.deepEqual(c.inbounds.map((i) => i.tag).filter((t) => t !== 'xray-dial'), ['tun-in']);
    assert.equal(c.route.auto_detect_interface, true);
    assert.equal(c.experimental, undefined); // no control port on the phone
  }
});

test('automatic choice leaves out a server the core refuses', async () => {
  const { logic, run } = await make();
  await logic.add(LINKS);
  const bad = logic.data.servers[1];
  bad.outbound = { ...bad.outbound, tls: { enabled: true, utls: { enabled: true, fingerprint: 'chrome' }, reality: { enabled: true, public_key: 'nonsense' } } };
  await logic.select('auto');
  const r = await run();
  assert.equal(accepted('sing-box.exe', r.config), '');
  const group = JSON.parse(r.config).outbounds.find((o) => o.tag === 'proxy');
  assert.equal(group.type, 'urltest');
  assert.equal(group.outbounds.length, 3);
});

test('apps are chosen by Android, and only when there are any', async () => {
  const { logic, run } = await make();
  await logic.add(LINKS);
  const tun = async () => JSON.parse((await run()).config).inbounds.find((i) => i.tag === 'tun-in');
  logic.set({ appMode: 'only' });
  assert.equal((await tun()).include_package, undefined);
  logic.set({ apps: [{ name: 'Clash', pkg: 'com.supercell.clashofclans' }] });
  assert.deepEqual((await tun()).include_package, ['com.supercell.clashofclans', 'app.raha.android']);
  logic.set({ appMode: 'except' });
  assert.deepEqual((await tun()).exclude_package, ['com.supercell.clashofclans']);
  assert.throws(() => logic.set({ apps: [{ name: 'x', pkg: 'a b' }] }));
});

test('DNS only, WARP and every setting give configurations the core accepts', async () => {
  const { logic, run } = await make();
  await logic.add(LINKS);
  logic.data.warp = { privateKey: KEY, peerKey: KEY, addresses: ['172.16.0.2/32'], reserved: [1, 2, 3], endpoint: '162.159.192.1:2408' };
  for (const p of [{ mode: 'dns' }, { mode: 'dns', dnsMode: 'custom', dnsModeCustom: 'tls://1.1.1.1' }, { mode: 'tun', warpMode: 'before' }, { warpMode: 'after' }, { warpMode: 'off', selected: 'warp' },
    { selected: 'auto', mux: true, fragment: 'record', ipv6: true, blockQuic: true, dnsDirect: 'shecan', dnsRemote: 'google' }]) {
    logic.set(p);
    const r = await run();
    assert.ok(r, JSON.stringify(p));
    assert.equal(accepted('sing-box.exe', r.config), '', JSON.stringify(p));
    assert.equal(r.probe, logic.data.settings.mode !== 'dns');
    assert.deepEqual(JSON.parse(r.config).inbounds[0].route_address, r.probe ? undefined : ['172.19.0.2/32']);
  }
});

test('without a usable server there is nothing to start, and it says why', async () => {
  const { logic, run, calls } = await make();
  assert.equal(await run(), null);
  await assert.rejects(logic.connect(), /سرور/);
  assert.ok(!calls.some(([c]) => c === 'connect'));
});

test('a subscription is read, refreshed and keeps its error', async () => {
  let status = 200;
  const { logic } = await make(null, { http: () => ({ status, headers: { 'profile-title': 'base64:2LHZh9in', 'subscription-userinfo': 'upload=1; download=2; total=100; expire=0' }, body: Buffer.from(LINKS).toString('base64') }) });
  await logic.add('https://sub.example.com/x');
  const [sub] = logic.data.subs;
  assert.equal(sub.name, 'رها'); assert.equal(logic.data.servers.length, 4); assert.equal(sub.info.total, 100);
  status = 500;
  assert.deepEqual(await logic.refreshAll(), { ok: 0, failed: 1 });
  assert.match(sub.error, /500/); assert.equal(logic.data.servers.length, 4);
  logic.removeSub(sub.id);
  assert.equal(logic.data.servers.length, 0); assert.equal(logic.data.settings.selected, '');
});

test('delays come back to the right servers, and refused ones are marked', async () => {
  let logic;
  ({ logic } = await make(null, { test: async (r, count) => { assert.equal(accepted('sing-box.exe', r.config), ''); for (let i = 0; i < count; i++) logic.heard('delay', { i, ms: 100 + i }); } }));
  await logic.add(LINKS);
  logic.data.servers[0].outbound = { type: 'vless', server: 'x', server_port: 1, uuid: UUID, nonsense: 1 };
  await logic.test();
  assert.deepEqual(logic.data.servers.map((s) => s.delay), [-2, 100, 101, 102]);
  assert.equal(logic.testing, null);
  assert.equal(logic.removeDead('manual'), 1);
});

test('speeds come back to the right servers, the fastest is named, and it can be stopped', async () => {
  let logic; let during; let asked;
  const stopped = [];
  ({ logic } = await make(null, { stopTest: () => { stopped.push(1); }, speed: async (r, count) => {
    asked = r;
    assert.equal(accepted('sing-box.exe', r.config), '');
    for (let i = 0; i < count; i++) logic.heard('delay', { i, ms: 100 + i });
    if (stopped.wanted) { await logic.stopTest(); return; }
    logic.heard('speeding', { i: 1, done: 0, total: 2 });
    during = { ...logic.speeding };
    logic.heard('speed', { i: 1, speed: 2e6 });
    logic.heard('speeding', { i: 0, done: 1, total: 2 });
    logic.heard('speed', { i: 0, speed: 0 });
  } }));
  await logic.add(LINKS);
  const [a, b, c] = logic.data.servers;
  assert.deepEqual(await logic.speed([a.id, b.id, c.id]), { best: { name: b.name, speed: 2e6 } });
  assert.deepEqual([during.id, during.done, during.total], [b.id, 0, 2]);
  assert.ok(asked.most > 0 && asked.files.every((f) => f.bytes <= 1 << 20 && /^https:/.test(f.url)), 'the core reads no more than a megabyte of an answer');
  assert.deepEqual([a.speed, b.speed, c.speed, c.delay], [0, 2e6, undefined, 102]);
  assert.ok(Date.now() - b.speedAt < 5000);
  assert.deepEqual([logic.testing, logic.speeding], [null, null]);
  stopped.wanted = true;
  assert.equal(await logic.speed([a.id]), null);
  assert.equal(stopped.length, 1);
});

test('the backup of Raha for Windows can be read', async () => {
  const windows = {
    raha: 1, proxySplit: true, settings: { mode: 'proxy', appMode: 'only', apps: [{ name: 'x', path: 'C:\\x.exe' }], selected: 'v', bypassIran: false, mixedPort: 808,
      rules: [{ id: 'r', type: 'domain_suffix', value: 'x.com', action: 'proxy' }, { id: 'p', type: 'process_name', value: 'a.exe', action: 'proxy' }] },
    subs: [{ id: 's1', url: 'https://a.b/1', name: 'one' }, { id: 'p1', url: 'https://a.b/1', name: 'one', proxy: true }, { id: 'p2', url: 'https://a.b/2', name: 'two', proxy: true }],
    servers: LINKS.split('\n').flatMap((raw, i) => [[{ id: 'v', groupId: 'manual' }, { id: 'w', groupId: 'proxy' }], [{ id: 'x', groupId: 's1' }, { id: 'y', groupId: 'p1' }], [{ id: 'z', groupId: 'proxy', off: true }], [{ id: 'q', groupId: 'p2' }]][i].map((o) => ({ ...o, raw, name: `n${i}` }))),
  };
  const { logic, run } = await make();
  await logic.restore(JSON.stringify(windows));
  assert.deepEqual(logic.data.servers.map((s) => [s.id, s.groupId]), [['v', 'manual'], ['x', 's1'], ['z', 'manual'], ['q', 'p2']]);
  assert.deepEqual(logic.data.subs.map((s) => [s.id, s.proxy]), [['s1', undefined], ['p2', undefined]]);
  assert.deepEqual([logic.data.settings.mode, logic.data.settings.apps.length, logic.data.settings.bypassIran, logic.data.settings.rules, logic.data.settings.selected], ['tun', 0, false, undefined, 'v']);
  assert.equal(logic.data.settings.mixedPort, 2080);
  assert.ok(await run());
  const own = logic.backup();
  await logic.restore(own);
  assert.equal(logic.backup(), own);
  await assert.rejects(logic.restore('{}'), /پشتیبان/);
});

test('a new version is offered only when it is newer and has a file for Android', async () => {
  let body = '';
  const { logic, calls } = await make(null, { http: () => ({ status: 200, headers: {}, body }) });
  const sum = 'a'.repeat(64);
  body = `${sum}  Raha-Setup-2.0.0.exe\n`; await logic.checkUpdate(); assert.equal(logic.update.state, 'none');
  body = `${sum}  Raha-Android-1.0.0.apk\n`; await logic.checkUpdate(); assert.equal(logic.update.state, 'none');
  body = `${'b'.repeat(64)}  Raha-Setup-1.0.10.exe\n${sum}  Raha-Android-1.0.10.apk\n`; await logic.checkUpdate();
  assert.deepEqual([logic.update.state, logic.update.version], ['ready', '1.0.10']);
  await logic.installUpdate();
  assert.deepEqual(calls.find(([c]) => c === 'install').slice(1), ['https://github.com/imimz/raha/releases/download/v1.0.10/Raha-Android-1.0.10.apk', 0, sum]);
});

test('the proxy alone: no tunnel, one open port on this phone, every way to a server', async () => {
  const { logic, run } = await make();
  await logic.add(LINKS);
  const get = async () => { const r = await run(); assert.equal(accepted('sing-box.exe', r.config), ''); return { r, c: JSON.parse(r.config) }; };
  const open = ({ inbounds }) => inbounds.filter((i) => !i.users && i.type !== 'tun');
  logic.set({ selected: logic.data.servers[0].id });
  assert.deepEqual([open((await get()).c), (await get()).r.proxyPort], [[], 0], 'no open port before it was asked for');
  logic.set({ mode: 'proxy', appMode: 'only', apps: [{ name: 'Clash', pkg: 'com.supercell.clashofclans' }] });
  const { r, c } = await get();
  assert.deepEqual(open(c), [{ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 2080 }]);
  assert.ok(!c.inbounds.some((i) => i.type === 'tun'));
  assert.deepEqual([r.mode, r.proxyPort, r.probe, c.route.final], ['proxy', 2080, true, 'proxy']);
  logic.data.warp = { privateKey: KEY, peerKey: KEY, addresses: ['172.16.0.2/32'], reserved: [1, 2, 3], endpoint: '162.159.192.1:2408' };
  for (const p of [{ selected: 'auto' }, { selected: 'warp' }, { selected: 'auto', warpMode: 'after' }, { warpMode: 'before', blockAds: true, blockQuic: true }]) { logic.set(p); assert.equal(open((await get()).c).length, 1, JSON.stringify(p)); }
  // Telegram, once told to use the port, finds it with the VPN as well, unless the user says otherwise.
  logic.set({ mode: 'tun', warpMode: 'off', mixedPort: 3000 });
  const vpn = await get();
  assert.deepEqual([open(vpn.c)[0].listen_port, vpn.r.proxyPort, vpn.c.inbounds.some((i) => i.type === 'tun')], [3000, 3000, true]);
  logic.set({ proxyToo: false });
  assert.equal(open((await get()).c).length, 0);
  logic.set({ proxyToo: true, mode: 'dns' });
  assert.equal(open((await get()).c).length, 0);
  for (const mixedPort of [80, 70000, 2080.5]) assert.throws(() => logic.set({ mixedPort }), /پورت/);
});

test('rules for sites made in an older version are gone, with the page that showed them', async () => {
  const { logic, run } = await make({ settings: { siteMode: 'only', rules: [{ id: '1', type: 'domain_suffix', value: 'x.com', action: 'proxy' }], mtu: 1300 } });
  await logic.add(LINKS);
  logic.set({ selected: logic.data.servers[0].id });
  const c = JSON.parse((await run()).config);
  assert.equal(c.route.final, 'proxy');
  assert.ok(!JSON.stringify(c).includes('x.com'));
  assert.deepEqual([logic.data.settings.rules, logic.data.settings.siteMode, logic.data.settings.mtu], [undefined, undefined, 1300]);
});

test('the lists of sites are put to use by themselves, other changes wait for the user', async () => {
  const { logic, calls } = await make();
  await logic.add(LINKS);
  const connects = () => calls.filter(([c]) => c === 'connect').length;
  const later = () => new Promise((r) => setTimeout(r, 1500));
  logic.set({ blockAds: true }); await later();
  assert.equal(connects(), 0, 'not while it is off');
  logic.heard('state', { status: 'on', delay: 5 });
  logic.set({ blockAds: false });
  logic.set({ bypassIran: false });
  assert.equal(logic.dirty, false);
  await later();
  assert.equal(connects(), 1, 'several taps, one new start');
  logic.set({ mtu: 1300 }); await later();
  assert.equal(logic.dirty, true); assert.equal(connects(), 1);
});

test('new servers are asked where they are, once; silence is no verdict', async () => {
  let logic; let answer = () => {}; const asked = [];
  const made = await make(null, { test: async (r, count) => { asked.push([count, r.where]); for (let i = 0; i < count; i++) await answer(i); } });
  ({ logic } = made);
  await logic.add(LINKS);
  assert.equal(asked.length, 0);
  // Offline: nobody answers, nothing is noted down.
  answer = (i) => logic.heard('delay', { i, ms: -1 });
  await logic.locate();
  assert.deepEqual(asked, [[4, [true, true, true, true]]]);
  assert.ok(logic.data.servers.every((s) => s.delay === undefined && s.asked === undefined));
  assert.equal(logic.locate(), null, 'not again and again');
  logic.tried.clear();
  answer = (i) => { logic.heard('delay', { i, ms: i ? 50 : -1 }); if (i) logic.heard('place', { i, country: i === 1 ? 'DE' : i === 2 ? 'FR' : '' }); };
  await logic.locate();
  assert.deepEqual(logic.data.servers.map((s) => s.country), [undefined, 'DE', 'FR', undefined]);
  assert.ok(logic.data.servers.every((s) => s.asked));
  // A test the user starts asks again only where it is unknown.
  await logic.test();
  assert.deepEqual(asked.at(-1), [4, [true, false, false, true]]);
  assert.equal(logic.data.servers[0].delay, -1);
});

// --- cores with versions of their own ---

const root = path.join(__dirname, '..');
const cores = require('../android/scripts/cores');
const offer = (name, version) => ({ name, version, size: 12e6 });

test('new cores are fetched one by one; only a new sing-box needs the app to start again', async () => {
  const both = { xray: '26.1.1', 'sing-box': '1.14.1', offers: [offer('xray', '26.1.2'), offer('sing-box', '1.14.2')] };
  let fail = '';
  const answers = {
    coresCheck: () => both, cores: () => ({ offers: [] }),
    coreInstall: (name) => { if (name === fail) throw new Error('روی این گوشی درست کار نکرد'); return { offers: [] }; },
  };
  const { logic, calls } = await make(null, answers);
  await logic.add(LINKS);
  const names = (what) => calls.filter(([c]) => c === what).map(([, ...a]) => a[0]);
  await logic.checkCores();
  assert.equal(logic.cores, both); assert.ok(logic.data.coresAsked > 0);
  await logic.installCores();
  assert.deepEqual(names('coreInstall'), ['xray', 'sing-box']);
  assert.deepEqual(names('restart'), [false]);
  assert.match(logic.data.news, /Xray 26\.1\.2 و sing-box 1\.14\.2/);

  // Xray alone: connect again, but only where Xray is in use.
  calls.length = 0; logic.state = { status: 'on' };
  await logic.select(logic.data.servers[0].id); calls.length = 0;
  logic.cores = { offers: [offer('xray', '26.1.2')] };
  await logic.installCores();
  assert.deepEqual([names('restart'), names('connect').length], [[], 0]);
  await logic.select(logic.data.servers[2].id); calls.length = 0;
  logic.cores = { offers: [offer('xray', '26.1.2')] };
  await logic.installCores();
  assert.equal(names('connect').length, 1);

  // One fails, the other is used all the same, and the user hears of both.
  calls.length = 0; fail = 'xray'; logic.cores = both;
  await assert.rejects(logic.installCores(), /درست کار نکرد/);
  assert.deepEqual(names('restart'), [true]); assert.match(logic.data.news, /sing-box 1\.14\.2 آماده.*درست کار نکرد/);
  assert.equal(logic.coreWork, null);
});

test('news that was not acted on is there again the next time', async () => {
  const sum = 'a'.repeat(64);
  const { logic, saved } = await make(null, { http: () => ({ status: 200, headers: {}, body: `${sum}  Raha-Android-1.0.10.apk\n` }) });
  await logic.checkUpdate(); await logic.flush();
  const again = await make(JSON.parse(saved.save));
  assert.deepEqual([again.logic.update.state, again.logic.update.version], ['ready', '1.0.10']);
  const later = await make({ ...JSON.parse(saved.save), found: { state: 'ready', version: '1.0.0' } });
  assert.equal(later.logic.update.state, ''); assert.equal(later.logic.data.found, undefined);
});

test('which cores GitHub builds, and what it puts in the branch', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const at = (n) => fs.mkdirSync(path.join(dir, n), { recursive: true }) || path.join(dir, n);
  const now = Date.parse('2027-01-10');
  const github = (box, xray, day = '2027-01-01') => async (url) => ({ ok: true, json: async () => ({ tag_name: `v${/sing-box/.test(url) ? box : xray}`, published_at: day }) });
  const { here } = cores;
  const none = path.join(dir, 'none');

  // First run: what the app has itself. Never older than that, and nothing on the day it comes out.
  assert.deepEqual(await cores.look(none, github('1.0.0', '1.0.0'), now, publicKey), { 'sing-box': here['sing-box'], 'build-sing-box': true, xray: here.xray, 'build-xray': true, any: true });
  assert.equal((await cores.look(none, github('99.0.0', '99.0.0', '2027-01-09T12:00:00Z'), now, publicKey)).xray, here.xray);
  await assert.rejects(cores.look(none, github('1.2.3-beta', '1.0.0'), now, publicKey), /strange/);

  const so = (n) => Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(11e6, n)]);
  const built = (n, name, version, fill) => { cores.pack(name, version, at(n), (abi) => { const f = path.join(dir, `${name}${fill}${abi}.so`); fs.writeFileSync(f, so(fill)); return f; }); return path.join(dir, n); };
  built('new1', 'sing-box', '90.0.0', 1); built('new1', 'xray', '90.0.0', 2);
  cores.publish(none, path.join(dir, 'new1'), at('b1'), privateKey, publicKey);
  assert.equal(cores.read(path.join(dir, 'b1', cores.LIST), publicKey).cores.xray.version, '90.0.0');
  assert.deepEqual(await cores.look(path.join(dir, 'b1'), github('90.0.0', '90.0.1'), now, publicKey), { 'sing-box': '90.0.0', 'build-sing-box': false, xray: '90.0.1', 'build-xray': true, any: true });
  assert.equal((await cores.look(path.join(dir, 'b1'), github('90.0.0', '89.0.0'), now, publicKey)).any, false);

  // The other core stays, and so do the files of the list before, but not those of the one before that.
  cores.publish(path.join(dir, 'b1'), built('new2', 'xray', '90.0.1', 3), at('b2'), privateKey, publicKey);
  cores.publish(path.join(dir, 'b2'), built('new3', 'xray', '90.0.2', 4), at('b3'), privateKey, publicKey);
  const xrays = fs.readdirSync(path.join(dir, 'b3')).filter((f) => /^xray.*arm64/.test(f));
  assert.deepEqual(xrays, ['xray-90.0.1-arm64-v8a.so.gz', 'xray-90.0.2-arm64-v8a.so.gz']);
  assert.ok(fs.existsSync(path.join(dir, 'b3', 'sing-box-90.0.0-armeabi-v7a.so.gz')));

  // Somebody else's key, a changed list, a changed file.
  const other = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  assert.throws(() => cores.publish(path.join(dir, 'b3'), at('nothing'), at('b4'), other.privateKey, publicKey), /signature/);
  const list = path.join(dir, 'b3', cores.LIST);
  fs.writeFileSync(list, fs.readFileSync(list, 'utf8').replace('90.0.2', '90.0.3'));
  assert.throws(() => cores.read(list, publicKey), /signature/);
  fs.writeFileSync(path.join(dir, 'new3', 'xray-90.0.2-arm64-v8a.so.gz'), require('zlib').gzipSync(so(9)));
  assert.throws(() => cores.publish(path.join(dir, 'b2'), path.join(dir, 'new3'), at('b5'), privateKey, publicKey), /not the file/);
});

test('a downloaded core fits the app: whoever changes what the two share has to raise "api"', () => {
  const go = ['core.go', 'platform.go', 'probe.go', 'wg.go'].map((f) => fs.readFileSync(path.join(root, 'android', 'core', f), 'utf8').replace(/\r/g, '')).join('\n');
  const shared = [...go.matchAll(/^func (?:\(\w+ \*?Box\) )?[A-Z]\w*\(.*$/gm)].map((m) => m[0]).sort().join('\n') + /type Host interface \{[\s\S]+?\n\}/.exec(go)[0].replace(/\s*\/\/.*/g, '');
  const print = crypto.createHash('sha256').update(shared).digest('hex').slice(0, 12);
  // Changed on purpose? Then raise "api" in android/core/cores.json, renew android/core/jni.txt, and put the new value here.
  assert.deepEqual([cores.here.api, print], [1, '73da69132206']);
  assert.equal(new RegExp(`sing-box v(\\S+)`).exec(fs.readFileSync(path.join(root, 'android', 'core', 'go.mod'), 'utf8'))[1], cores.here['sing-box']);
});

test('incognito: the service gets what it needs, but only with the full tunnel', async () => {
  const { logic, run } = await make();
  await logic.add(LINKS); await logic.select(logic.data.servers[0].id);
  assert.ok(!('disguise' in await run()));
  logic.set({ disguise: true });
  const { disguise } = await run();
  assert.deepEqual(disguise.countries.DE, ['Europe/Berlin', 52.5, 13.367]);
  assert.ok(disguise.sites.length === 2 && /^https:/.test(disguise.trace));
  assert.equal(logic.dirty, false); // no new connection needed
  logic.set({ mode: 'proxy' });
  assert.ok(!('disguise' in await run()));
  assert.throws(() => logic.set({ disguise: 'yes' }));
});
