'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto'); const fs = require('fs'); const http = require('http'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');
const lib = require('../src/lib/library');
const { sampleConfig } = require('../src/lib/xray');
const up = require('../src/lib/updates');
const { Store } = require('../src/lib/store');

const LINUX = process.platform === 'linux';
const EXE = LINUX ? '' : '.exe';
const core = path.join(__dirname, '..', 'resources', 'core', `sing-box${EXE}`);
/** An archive as the projects publish them: for Windows both are zip files. */
function pack(file, cwd, name) {
  if (!LINUX) execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', file, '-C', cwd, name]);
  else if (name === 'xray') execFileSync('zip', ['-q', file, name], { cwd });
  else execFileSync('tar', ['-czf', file, '-C', cwd, name]);
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raha-lib-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const fresh = () => ({ settings: { selected: '' }, servers: [], subs: [] });
const link = (n, host = 'h.com') => `trojan://pw@${host}:443#${n}`;

test('adding: picks the first server, skips duplicates', () => {
  const d = fresh();
  assert.deepEqual([lib.addManual(d, `${link('a')}\n${link('b', 'b.com')}`).added, d.servers.length], [2, 2]);
  assert.equal(d.settings.selected, d.servers[0].id);
  assert.deepEqual([lib.addManual(d, link('a')).duplicate, d.servers.length], [1, 2]);
});

test('subscription refresh keeps selection, position and custom name', () => {
  const d = fresh();
  const s1 = lib.newSub(d, 'https://one.example/x', 'اسم من'); d.subs.push(s1);
  const s2 = lib.newSub(d, 'https://two.example/x'); d.subs.push(s2);
  lib.applySub(d, s1, `${link('a')}\n${link('b', 'old.com')}`, { 'profile-title': 'theirs', 'subscription-userinfo': 'upload=1; download=1; total=5' });
  lib.applySub(d, s2, link('z', 'z.com'));
  d.settings.selected = d.servers.find((s) => s.name === 'b').id;
  lib.applySub(d, s1, `${link('new', 'n.com')}\n${link('b', 'moved.com')}`);
  assert.equal(d.servers.find((s) => s.id === d.settings.selected).server, 'moved.com');
  assert.deepEqual(d.servers.map((s) => s.name), ['new', 'b', 'z']);
  assert.equal(s1.name, 'اسم من'); assert.equal(s2.name, 'two.example'); assert.equal(s1.info.used, 2);
  assert.throws(() => lib.newSub(d, 'https://one.example/x'), /قبلاً/);
});

test('a broken refresh keeps the old servers', () => {
  const d = fresh(); const s = lib.newSub(d, 'https://one.example/x'); d.subs.push(s);
  lib.applySub(d, s, link('a'));
  assert.throws(() => lib.applySub(d, s, '<html>blocked</html>'), /صفحه/);
  assert.equal(d.servers.length, 1);
});

test('servers an older version marked as unsupported become usable', () => {
  const raw = 'vless://bf000d23-0752-40b4-affe-68f7707a9661@h.com:443?type=xhttp&security=tls#x';
  const d = { servers: [{ id: 'a', name: 'my name', raw, unsupported: 'old', delay: -2 }, { id: 'b', raw: 'junk', unsupported: 'old' }] };
  lib.revive(d);
  assert.equal(d.servers[0].outbound.engine, 'xray');
  assert.deepEqual([d.servers[0].name, d.servers[0].unsupported, d.servers[0].delay], ['my name', undefined, undefined]);
  assert.equal(d.servers[1].unsupported, 'old');
});

test('Xray update: flat archive, checked with everything this app can generate', async () => {
  const xray = path.join(path.dirname(core), `xray${EXE}`); const zip = path.join(dir, 'xr.zip');
  pack(zip, path.dirname(core), `xray${EXE}`);
  const body = fs.readFileSync(zip);
  const version = await up.coreVersion(xray);
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const api = { tag_name: `v${version}`, assets: [{ name: `Xray-${LINUX ? 'linux' : 'windows'}-64.zip`, size: body.length, browser_download_url: 'x', digest: `sha256:${crypto.createHash('sha256').update(body).digest('hex')}` }] };
  const get = async (u) => ({ ok: true, body: [u === 'x' ? body : Buffer.from(JSON.stringify(api))] });
  const rel = await up.latestCore(get, 'xray');
  const at = { targetDir: path.join(dir, 'newx'), workDir: dir };
  await assert.rejects(up.installCore(get, rel, { ...at, sampleConfig: { outbounds: [{ protocol: 'nonsense' }] } }), /سازگار/);
  await up.installCore(get, rel, { ...at, sampleConfig: sampleConfig() });
  assert.deepEqual(fs.readdirSync(at.targetDir), [`xray${EXE}`]);
});

test('store survives a damaged file', () => {
  const f = path.join(dir, 's.json'); const s = new Store(f, { a: 1 });
  s.data.a = 2; s.save(); s.data.a = 3; s.save();
  fs.writeFileSync(f, '{"a":');
  assert.equal(new Store(f, { a: 1 }).data.a, 2);
});

test('rule files and core update are verified before use', async () => {
  fs.writeFileSync(path.join(dir, 'r.json'), JSON.stringify({ version: 3, rules: [{ domain_suffix: ['x.ir'] }] }));
  execFileSync(core, ['rule-set', 'compile', path.join(dir, 'r.json'), '-o', path.join(dir, 'r.srs')]);
  const box = path.join(dir, 'sing-box-test'); fs.mkdirSync(box); fs.copyFileSync(core, path.join(box, `sing-box${EXE}`));
  pack(path.join(dir, 'c.zip'), dir, 'sing-box-test');
  const files = { '/r.srs': fs.readFileSync(path.join(dir, 'r.srs')), '/bad': Buffer.from('<html>'), '/c.zip': fs.readFileSync(path.join(dir, 'c.zip')) };
  const web = http.createServer((q, r) => { r.end(files[q.url]); });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${web.address().port}`;
  const rules = path.join(dir, 'rules');
  await up.updateRules(fetch, rules, { rules: { ads: `${base}/r.srs` } });
  assert.deepEqual(Object.keys(up.ruleFiles(rules)), ['ads']);
  await assert.rejects(up.updateRules(fetch, rules, { rules: { ads: `${base}/bad` } }), /سالم/);
  await assert.rejects(up.updateRules(fetch, rules, { rules: { ads: `${base}/r.srs` }, check: async (f) => (fs.existsSync(f.ads) ? 'unsupported version' : null) }), /قبلی/);
  assert.deepEqual(fs.readdirSync(rules), ['ads.srs']);
  assert.ok(up.rulesAge(rules) < 1);
  await assert.rejects(up.readBody(await fetch(`${base}/r.srs`), 3), /بزرگ/);

  const version = await up.coreVersion(core);
  const rel = { version, url: `${base}/c.zip`, digest: `sha256:${crypto.createHash('sha256').update(files['/c.zip']).digest('hex')}` };
  const at = { targetDir: path.join(dir, 'new'), workDir: dir };
  await assert.rejects(up.installCore(fetch, { ...rel, digest: `sha256:${'0'.repeat(64)}` }, at), /امضا/);
  await assert.rejects(up.installCore(fetch, rel, { ...at, sampleConfig: { nonsense: 1 } }), /سازگار/);
  assert.equal(fs.existsSync(at.targetDir), false);
  await up.installCore(fetch, rel, { ...at, sampleConfig: { outbounds: [{ type: 'direct' }] } });
  assert.equal(await up.coreVersion(path.join(at.targetDir, `sing-box${EXE}`)), version);
  web.close(); web.closeAllConnections();
  assert.ok(up.newer('1.15.0', '1.14.11') && !up.newer('1.14.9', '1.14.11') && !up.newer('1.14.11', '1.14.11'));
});

test('store: a damaged file is kept aside, the backup is used, unchanged data is not rewritten', () => {
  const { Store } = require('../src/lib/store');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'raha-store-'));
  try {
    const f = path.join(d, 'data.json');
    const a = new Store(f, { n: 0 }); a.data.n = 1; a.save(); a.data.n = 2; a.save();
    const { mtimeMs } = fs.statSync(f); a.save(); assert.equal(fs.statSync(f).mtimeMs, mtimeMs);
    fs.writeFileSync(f, '');
    const b = new Store(f, { n: 0 });
    assert.equal(b.data.n, 1); assert.ok(fs.existsSync(`${f}.damaged`));
    b.data.n = 3; b.save();
    assert.equal(new Store(f, {}).data.n, 3);
    assert.equal(JSON.parse(fs.readFileSync(`${f}.bak`)).n, 1, 'the damaged file must not replace the backup');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('servers are read again from their original text, and a backup\'s ready-made part is not trusted', () => {
  const { revive } = require('../src/lib/library');
  const raw = 'trojan://p@h.com:443?sni=a.com#x';
  const data = { servers: [{ id: '1', name: 'mine', raw, delay: 5, outbound: { type: 'direct' } }, { id: '2', name: 'j', raw: JSON.stringify({ type: 'trojan', server: 'z.com', server_port: 1, password: 'p' }), outbound: { type: 'x' } }] };
  revive(data);
  assert.equal(data.servers[0].outbound.type, 'direct');
  revive(data, { all: true });
  assert.deepEqual(data.servers.map((s) => [s.name, s.outbound.type, s.outbound.server, s.delay]), [['mine', 'trojan', 'h.com', 5], ['j', 'trojan', 'z.com', undefined]]);
});

test('the proxy section and the VPN keep separate servers', () => {
  const lib = require('../src/lib/library');
  const t = (h, n) => `trojan://p@${h}:443?sni=a.com#${n}`;
  const data = { settings: { selected: '', poolMain: '' }, servers: [], subs: [] };
  lib.addManual(data, t('px.com', 'px'), 'proxy');
  assert.equal(data.settings.selected, '', 'a server of the proxy must not become the VPN\'s');
  const url = 'https://panel.example/s';
  const v = lib.newSub(data, url); data.subs.push(v); lib.applySub(data, v, [t('a.com', 'A'), t('b.com', 'B')].join('\n'));
  const p = lib.newSub(data, url, '', true); data.subs.push(p); lib.applySub(data, p, [t('a.com', 'A'), t('b.com', 'B')].join('\n'));
  assert.notEqual(v.id, p.id);
  assert.deepEqual(lib.vpnServers(data).map((s) => s.name), ['A', 'B']);
  assert.deepEqual(lib.proxyServers(data).map((s) => s.name), ['px', 'A', 'B']);
  // The panel renews its links: what the user set per server stays, found by name.
  const [, a, b] = lib.proxyServers(data); a.off = true; data.settings.poolMain = b.id;
  const { selected } = data.settings;
  lib.applySub(data, p, [t('a2.com', 'A'), t('b2.com', 'B')].join('\n'));
  const now = lib.proxyServers(data);
  assert.equal(now.find((s) => s.name === 'A').off, true);
  assert.equal(data.settings.poolMain, now.find((s) => s.name === 'B').id); assert.equal(data.settings.selected, selected);
  lib.removeServers(data, (s) => s.name === 'B' && s.groupId === p.id);
  assert.equal(data.settings.poolMain, ''); assert.equal(data.settings.selected, selected);
});

test('after the update the port keeps working: it starts with the servers it used before', () => {
  const lib = require('../src/lib/library');
  const t = (h) => `trojan://p@${h}.com:443?sni=a.com#${h}`;
  const old = () => {
    const data = { settings: { selected: '', poolMain: '', mode: 'local', autoConnect: true }, servers: [], subs: [] };
    for (const n of ['one', 'two']) { const s = lib.newSub(data, `https://${n}.example/`, n); data.subs.push(s); lib.applySub(data, s, [t(`${n}a`), t(`${n}b`)].join('\n')); }
    lib.addManual(data, [t('m1'), t('m2')].join('\n'));
    return data;
  };
  const go = (pick) => { const d = old(); d.settings.selected = pick(d); lib.splitProxy(d); lib.splitProxy(d); return d; };
  let d = go((x) => x.servers[2].id);
  assert.deepEqual(lib.proxyServers(d).map((s) => s.name), ['twoa', 'twob']); assert.equal(lib.vpnServers(d).length, 6);
  assert.equal(d.subs.filter((s) => s.proxy).length, 1); assert.equal(new Set(d.servers.map((s) => s.id)).size, d.servers.length);
  assert.equal(d.settings.mode, 'proxy'); assert.equal(d.settings.autoConnect, false);
  d = go((x) => x.servers.at(-1).id); assert.deepEqual(lib.proxyServers(d).map((s) => s.name), ['m2']);
  d = go(() => 'auto'); assert.equal(lib.proxyServers(d).length, 6);
  assert.equal(lib.copyToProxy(d), 0);
  d = go(() => 'warp'); assert.equal(lib.proxyServers(d).length, 0);
});

test('Google Play Games counts as one program, emulator included', { skip: LINUX }, () => {
  const apps = require('../src/lib/apps'); const { appRegex } = require('../src/lib/config');
  const root = 'D:\\Google\\Play Games';
  const picked = apps.wholeProgram({ name: 'Google Play Games', path: root + '\\current\\client\\client.exe', window: true });
  assert.deepEqual([picked.path, picked.folder, picked.window], [root, true, true]);
  const rule = new RegExp(appRegex(picked, false).replace('(?i)', ''), 'i');
  assert.ok(rule.test(root + '\\current\\emulator\\crosvm.exe'));
  assert.ok(!rule.test('D:\\Google\\Chrome\\chrome.exe') && !rule.test(root + ' Other\\x.exe'));
  assert.equal(apps.wholeProgram(picked).path, root);
  const other = { name: 'x', path: 'D:\\Google\\Play Games Other\\x.exe' };
  assert.equal(apps.wholeProgram(other), other);
  assert.equal(apps.playGames([dir]), '');
  const emu = path.join(dir, 'Google', 'Play Games', 'current', 'emulator');
  fs.mkdirSync(emu, { recursive: true }); fs.writeFileSync(path.join(emu, 'crosvm.exe'), '');
  assert.equal(apps.playGames([dir]), path.join(dir, 'Google', 'Play Games'));
});

test('a measured speed stays with its server through a refresh, but not on a copy', () => {
  const link = 'trojan://p@h.com:443#mine';
  const data = { settings: {}, subs: [{ id: 's', url: 'https://a.b/c', name: 'x' }], servers: [] };
  lib.applySub(data, data.subs[0], link);
  Object.assign(data.servers[0], { speed: 5, speedAt: 7, delay: 9 });
  lib.applySub(data, data.subs[0], link);
  assert.deepEqual([data.servers[0].speed, data.servers[0].speedAt], [5, 7]);
  lib.copyToProxy(data);
  assert.deepEqual([data.servers.length, data.servers[1].speed, data.servers[1].speedAt, data.servers[1].delay], [2, undefined, undefined, undefined]);
});
