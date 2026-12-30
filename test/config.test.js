'use strict';
// Every combination of modes is validated by the real core with `sing-box check`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');
const { buildConfig, appRegex } = require('../src/lib/config');
const { Core, XrayCore } = require('../src/lib/core');
const { parseLink } = require('../src/lib/parser');
const { generateKeys } = require('../src/lib/wg');

const corePath = path.join(__dirname, '..', 'resources', 'core', process.platform === 'linux' ? 'sing-box' : 'sing-box.exe');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raha-cfg-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const rs = {};
for (const [tag, rule] of Object.entries({ 'geosite-ir': { domain_suffix: ['digikala.com'] }, 'geoip-ir': { ip_cidr: ['5.160.0.0/16'] }, ads: { domain_suffix: ['ads.example'] } })) {
  fs.writeFileSync(path.join(dir, `${tag}.json`), JSON.stringify({ version: 3, rules: [rule] }));
  rs[tag] = path.join(dir, `${tag}.srs`);
  execFileSync(corePath, ['rule-set', 'compile', path.join(dir, `${tag}.json`), '-o', rs[tag]]);
}

const keys = generateKeys(); const peer = generateKeys();
const warp = { privateKey: keys.privateKey, peerKey: peer.publicKey, addresses: ['172.16.0.2/32', '2606:4700::2/128'], reserved: [1, 2, 3], endpoint: 'engage.cloudflareclient.com:2408' };
const vless = { id: 'a', ...parseLink('vless://bf000d23-0752-40b4-affe-68f7707a9661@srv.example.com:443?security=tls&type=ws&path=/&fp=chrome') };
const hy = { id: 'b', ...parseLink('hy2://pw@1.2.3.4:443?sni=x.com') };
const wg = { id: 'c', ...parseLink(`wg://${encodeURIComponent(keys.privateKey)}@5.6.7.8:51820?publickey=${encodeURIComponent(peer.publicKey)}&address=10.0.0.2/32`) };
const xh = { id: 'x', ...parseLink(`vless://bf000d23-0752-40b4-affe-68f7707a9661@up.example.com:443?security=tls&type=xhttp&extra=${encodeURIComponent('{"downloadSettings":{"address":"down.example.com","port":443,"network":"xhttp","security":"tls","tlsSettings":{"allowInsecure":true}}}')}`) };
const kcp = { id: 'k', ...parseLink('vless://bf000d23-0752-40b4-affe-68f7707a9661@10.9.8.7:443?type=kcp&seed=a&headerType=utp') };
const LINUX = process.platform === 'linux';
const apps = LINUX ? [{ path: '/home/u/.local/share/Steam', folder: true }, { path: '/usr/bin/a' }] : [{ path: 'C:\\Program Files (x86)\\Steam\\steam.exe', folder: true }, { path: 'C:\\x\\a.exe' }];
const runtime = { clashPort: 19090, clashSecret: 's', probePort: 19091, directProbePort: 19092, ruleFiles: rs, corePath, xrayPath: path.join(path.dirname(corePath), process.platform === 'linux' ? 'xray' : 'xray.exe'), dialPort: 19093, xrayPorts: [19094, 19095], lan: ['127.0.0.2', '127.0.0.3'] };
const build = (settings, servers = [vless], w = warp) => buildConfig({ settings, servers, warp: w, runtime });

const cases = [];
for (const mode of ['tun', 'proxy']) {
  for (const appMode of ['all', 'only', 'except']) {
    for (const warpMode of ['off', 'before', 'after']) cases.push([`${mode}/${appMode}/warp-${warpMode}`, { mode, appMode, warpMode, apps }]);
  }
}
const rules = [
  { type: 'domain_suffix', value: '*.a.com, b.com', action: 'direct' }, { type: 'ip_cidr', value: '8.8.8.0/24', action: 'proxy' },
  { type: 'port', value: '25', action: 'block' }, { type: 'process_name', value: 'x.exe', action: 'direct' }, { type: 'domain', value: 'z.com', action: 'proxy' },
];
cases.push(
  ['dns only', { mode: 'dns', dnsMode: 'shecan' }, []], ['dns only DoH domain', { mode: 'dns', dnsMode: 'custom', dnsModeCustom: 'https://dns.example/q' }, []],
  ['everything on', { mode: 'tun', appMode: 'only', apps, rules, blockAds: true, blockQuic: true, fragment: 'record', mux: true, ipv6: true, allowLan: true, lanPassword: 'secret-123' }],
  ['tcp fragment, custom DNS', { mode: 'tun', fragment: 'tcp', dnsRemote: 'custom', dnsRemoteCustom: 'tls://dns.example', dnsDirect: 'custom', dnsDirectCustom: 'https://dns2.example/dns-query', fakeIp: true }],
  ['pool', { mode: 'pool', rules, blockAds: true, blockQuic: true, mux: true, allowLan: true, lanPassword: 'secret-123' }, [vless, hy, wg, xh, kcp].slice(0, 5)], ['pool of one', { mode: 'pool', rules }, [hy]], ['pool over warp', { mode: 'pool', warpMode: 'before' }, [vless, xh]],
  ['auto group', { mode: 'tun', selected: 'auto' }, [vless, hy, wg]], ['auto group over warp', { mode: 'tun', selected: 'auto', warpMode: 'before' }, [vless, hy, wg]],
  ['auto group, both cores', { mode: 'tun', selected: 'auto', fragment: 'tcp' }, [vless, xh, kcp]], ['Xray over warp', { mode: 'tun', warpMode: 'before', apps, appMode: 'only' }, [xh]], ['warp over Xray', { warpMode: 'after' }, [kcp]],
  ['warp alone', { mode: 'tun', selected: 'warp', appMode: 'only', apps }, []], ['wireguard server, only apps', { mode: 'tun', appMode: 'only', apps }, [wg]],
);

// The core is started once per case, so run them side by side.
test('the core accepts every generated configuration', { concurrency: 6 }, async (t) => {
  await Promise.all(cases.map(([name, settings, servers], i) => t.test(name, async () => {
    const core = new Core({ corePath, workDir: dir, name: `k${i}` });
    const { config, xray } = build(settings, servers);
    assert.equal(!!xray, (servers || []).some((s) => s.outbound.engine === 'xray'));
    if (xray) assert.equal(await new XrayCore({ corePath: runtime.xrayPath, workDir: dir, name: `x${i}` }).check(xray), null);
    assert.equal(await core.check(config), null);
  })));
});

test('Steam scenario: only the chosen app is tunnelled, all else stays direct', () => {
  const { config } = build({ mode: 'tun', appMode: 'only', apps });
  assert.equal(config.route.final, 'direct');
  const r = config.route.rules.find((x) => x.outbound === 'proxy' && x.process_path_regex);
  const re = (p) => r.process_path_regex.some((x) => new RegExp(x.replace('(?i)', ''), 'i').test(p));
  if (LINUX) {
    assert.ok(re('/home/u/.local/share/Steam/ubuntu12_32/steam') && re('/usr/bin/a'));
    assert.ok(!re('/home/u/.local/share/Steam2/x') && !re('/usr/bin/ab') && !re('/x/usr/bin/a'));
    return;
  }
  assert.ok(re('c:\\program files (x86)\\steam\\steamapps\\common\\Dota 2\\dota2.exe'));
  assert.ok(re('C:\\Program Files (x86)\\Steam\\bin\\cef\\steamwebhelper.exe'));
  assert.ok(!re('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'));
  assert.ok(!re('C:\\x\\a.exe.bak'));
  assert.ok(config.dns.servers.some((d) => d.type === 'fakeip'));
});

test('"except" mode sends the chosen app direct and the rest through', () => {
  const { config } = build({ mode: 'tun', appMode: 'except', apps });
  assert.equal(config.route.final, 'proxy');
  assert.ok(config.route.rules.some((x) => x.process_path_regex?.length === 2 && x.outbound === 'direct'));
});

test('WARP chaining direction', () => {
  const before = build({ warpMode: 'before' });
  assert.equal(before.config.outbounds.find((o) => o.tag === 'proxy').detour, 'warp');
  assert.equal(before.exit, 'proxy');
  const after = build({ warpMode: 'after' });
  assert.equal(after.config.endpoints[0].detour, 'proxy');
  assert.equal(after.exit, 'warp');
  assert.throws(() => build({ warpMode: 'after' }, [vless], null), /WARP/);
});

test('Xray reaches its server past the tunnel, or over WARP, and never through itself', () => {
  for (const [warpMode, way] of [['off', 'direct'], ['before', 'warp'], ['after', 'direct']]) {
    const { config, xray } = build({ mode: 'tun', warpMode }, [xh]);
    assert.deepEqual(config.route.rules[0], { inbound: 'xray-dial', outbound: way });
    assert.ok(config.route.rules.find((r) => r.outbound === 'direct' && r.process_path_regex?.some((x) => /xray/.test(x))));
    // Both halves of the split link must dial through sing-box, and be resolved outside the tunnel.
    const st = xray.outbounds[0].streamSettings;
    assert.equal(st.sockopt.dialerProxy, 'dial');
    assert.equal(st.xhttpSettings.extra.downloadSettings.sockopt.dialerProxy, 'dial');
    const direct = config.dns.rules[0];
    assert.equal(direct.server, 'dns-direct');
    assert.ok(['up.example.com', 'down.example.com'].every((h) => direct.domain.includes(h)));
    assert.equal(config.outbounds.find((o) => o.tag === 'proxy').detour, undefined);
  }
});

test('mux is never combined with vision flow', () => {
  const v = { id: 'v', ...parseLink('vless://bf000d23-0752-40b4-affe-68f7707a9661@h.com:443?security=tls&flow=xtls-rprx-vision') };
  assert.equal(build({ mux: true }, [v]).config.outbounds.find((o) => o.tag === 'proxy').multiplex, undefined);
});

test('nothing in a subscription reaches files, network cards or other outbounds of this computer', () => {
  const { parseText } = require('../src/lib/parser');
  const evil = parseText(JSON.stringify({ outbounds: [
    { type: 'ssh', tag: 'a', server: '1.2.3.4', server_port: 22, private_key_path: 'C:/x', bind_interface: 'eth', routing_mark: 1 },
    { type: 'trojan', tag: 'b', server: '1.2.3.4', server_port: 443, password: 'p', engine: 'xray', xray: { protocol: 'freedom' }, detour: 'direct', tls: { enabled: true, certificate_path: 'C:/x', ech: { enabled: true, config_path: 'C:/x' } }, transport: { type: 'ws', path: '/keep' } },
    { type: 'tor', tag: 'c', executable_path: 'C:/x.exe' }, { type: 'direct', tag: 'd' },
  ], endpoints: [{ type: 'tailscale', tag: 't', auth_key: 'k' }, { type: 'wireguard', tag: 'w', system: true, name: 'x', private_key: keys.privateKey, address: ['10.0.0.2/32'], peers: [{ address: '5.6.7.8', port: 1, public_key: peer.publicKey, allowed_ips: ['0.0.0.0/0'] }] }] })).servers;
  assert.deepEqual(evil.map((s) => s.type), ['ssh', 'trojan', 'wireguard']);
  // Also for entries stored earlier or read from a backup file, which skip the parser.
  evil[1].outbound.tls.certificate_path = 'C:/x';
  for (const s of evil) {
    const { config, xray } = build({}, [s]);
    const text = JSON.stringify([...config.outbounds, ...config.endpoints]);
    assert.ok(!xray && !/C:\/x|bind_interface|routing_mark|detour|"system"|freedom/.test(text), text);
  }
  assert.match(JSON.stringify(build({}, [evil[1]]).config.outbounds), /\/keep/);
  assert.throws(() => build({}, [{ id: 'f', outbound: { engine: 'xray', server: '1.2.3.4', xray: { protocol: 'freedom', streamSettings: {} } } }]), /پشتیبانی/);

  const extra = { xPaddingBytes: '1-2', downloadSettings: { address: 'd.com', port: 443, network: 'xhttp', security: 'tls', sockopt: { interface: 'eth' }, tlsSettings: { serverName: 'd.com', masterKeyLog: 'C:/x', certificates: [{ certificateFile: 'C:/x' }] }, xhttpSettings: { path: '/keep' } } };
  const { xray } = build({}, [{ id: 'm', ...parseLink(`vless://bf000d23-0752-40b4-affe-68f7707a9661@h.com:443?security=tls&type=xhttp&extra=${encodeURIComponent(JSON.stringify(extra))}`) }]);
  const text = JSON.stringify(xray);
  assert.ok(!/masterKeyLog|C:\/x|"interface"/.test(text), text);
  assert.ok(/\/keep/.test(text) && /xPaddingBytes/.test(text) && /dialerProxy/.test(text));
});

test('fingerprints and ciphers sing-box does not know are replaced; pinned certificates go through Xray', () => {
  const l = (x) => ({ id: 'q', ...parseLink(x) });
  const fp = build({}, [l('vless://bf000d23-0752-40b4-affe-68f7707a9661@h.com:443?security=tls&fp=randomizednoalpn')]).config;
  assert.equal(fp.outbounds.find((o) => o.tag === 'proxy').tls.utls.fingerprint, 'chrome');
  const vm = l(`vmess://${Buffer.from(JSON.stringify({ add: 'h.com', port: 443, id: 'bf000d23-0752-40b4-affe-68f7707a9661', scy: 'chacha20-ietf-poly1305' })).toString('base64')}`);
  assert.equal(build({}, [vm]).config.outbounds.find((o) => o.tag === 'proxy').security, 'chacha20-poly1305');
  const pin = l(`trojan://p@h.com:443?allowInsecure=1&pcs=${'ab'.repeat(32)}`);
  assert.equal(pin.outbound.engine, 'xray'); assert.equal(pin.outbound.strictCert, false);
});

test('sharing on the network needs a password; the app\'s own ports always do', () => {
  for (const mode of ['tun', 'proxy']) assert.ok(!build({ mode, allowLan: true, lanPassword: 'secret-123' }).config.inbounds.some((i) => /mixed-in|lan-in/.test(i.tag)), 'the proxy port belongs to the proxy section');
  assert.ok(!build({ mode: 'pool', allowLan: true }).config.inbounds.some((i) => i.listen !== '127.0.0.1'));
  const { config, xray } = build({ mode: 'pool', allowLan: true, lanPassword: 'secret-123' }, [xh]);
  assert.deepEqual(config.inbounds.filter((i) => !i.users).map((i) => i.tag), ['mixed-in']);
  assert.equal(config.inbounds.find((i) => i.tag === 'lan-in').users[0].password, 'secret-123');
  assert.ok(xray.inbounds.every((i) => i.settings.auth === 'password'));
});

test('exact app regex escapes special characters', () => {
  const re = new RegExp(appRegex({ path: 'C:\\a (1)\\b+c.exe' }, false).replace('(?i)', ''), 'i');
  assert.ok(re.test('c:\\A (1)\\B+C.exe'));
  assert.ok(!re.test('C:\\a (1)\\bbc.exe'));
});

test('in the pool every way into the tunnel is spread over the slots, and WARP stays with the VPN as an exit', () => {
  const { config } = build({ mode: 'pool', warpMode: 'after', selected: 'warp', apps, appMode: 'only', rules }, [vless, hy]);
  const slots = config.outbounds.filter((o) => o.type === 'selector' && /^slot/.test(o.tag));
  assert.equal(slots.length, 16); assert.ok(slots.every((o) => o.outbounds.join() === 'server-0,server-1'));
  const ports = config.route.rule_set.filter((r) => /^slot-/.test(r.tag)).flatMap((r) => r.rules[0].source_port);
  assert.equal(new Set(ports).size, 65535); assert.equal(ports.length, 65535);
  assert.ok(!config.endpoints.some((e) => e.tag === 'warp'));
  assert.ok(!JSON.stringify(config.route.rules).includes('steam'), 'the app list is a matter of the VPN');
  assert.equal(config.route.rules.filter((r) => r.type === 'logical' && r.rules[0].domain?.[0] === 'z.com').length, 16);
  assert.equal(config.dns.servers.find((d) => d.tag === 'dns-remote').detour, 'pool-dns');
});

test('a pasted link works as a site rule, with the domains the site needs', () => {
  const { config } = build({ mode: 'tun', rules: [{ type: 'domain_suffix', value: 'https://www.instagram.com/', action: 'proxy', enabled: true }] }, [vless]);
  const r = config.route.rules.find((x) => x.domain_suffix?.includes('instagram.com'));
  assert.equal(r.outbound, 'proxy');
  assert.ok(r.domain_suffix.includes('cdninstagram.com'));
});

test('the services of well-known programs go through a server before any list of Iranian sites is asked', () => {
  const order = (settings) => { const { config } = build({ ...settings, bypassIran: true }, [vless]); const r = config.route.rules; const has = (x, tag) => x.rule_set === tag || x.rules?.some((y) => y.rule_set === tag);
    return { set: config.route.rule_set.find((x) => x.tag === 'services')?.rules[0].domain_suffix, ours: r.find((x) => has(x, 'services')), before: r.findIndex((x) => has(x, 'services')) < r.findIndex((x) => has(x, 'geosite-ir')) }; };
  // The proxy section knows all of them, whichever are switched on, so a switch never restarts it.
  const pool = order({ mode: 'pool' }); assert.ok(pool.before); assert.notEqual(pool.ours.outbound, 'direct');
  for (const d of ['instagram.com', 'fbsbx.com', 'ipification.com', 'scdn.co', 't.me']) assert.ok(pool.set.includes(d), d);
  assert.deepEqual(order({ mode: 'pool', proxyApps: ['spotify'] }).set, pool.set);
  // In "system proxy" mode the VPN carries them, and only those switched on; even with "only these apps".
  const vpn = order({ mode: 'proxy', proxyApps: ['spotify'], appMode: 'only', apps }); assert.equal(vpn.ours.outbound, 'proxy');
  assert.ok(vpn.set.includes('spotifycdn.com') && !vpn.set.includes('instagram.com'));
  assert.equal(order({ mode: 'proxy' }).set, undefined); assert.equal(order({ mode: 'tun', proxyApps: ['spotify'] }).set, undefined);
});
