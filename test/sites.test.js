'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const http = require('node:http');
const net = require('node:net');
const { APPS, SiteProxy, appRules, cleanRule, related, wanted, pacScript } = require('../src/lib/sites');
const { SERVICES, EVERY, serviceOf } = require('../src/lib/services');
const { SystemProxy, ps } = require('../src/lib/sysproxy');

const rule = (value, type = 'domain_suffix', action = 'proxy') => ({ type, value, action, enabled: true });
const clean = (value, type) => cleanRule(rule(value, type)).value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('pasted links become domains', () => {
  for (const [typed, want] of [['https://www.instagram.com/', 'instagram.com'], ['HTTP://Example.com:8080/a?b=c#d', 'example.com'], ['*.example.com', 'example.com'], ['.ir', 'ir'],
    ['www.com', 'www.com'], ['https://user:pw@a.example.org/x', 'a.example.org'], ['a.com، https://b.com/x', 'a.com, b.com'], ['a.com www.a.com', 'a.com'], ['https://', ''], ['???', '']]) assert.equal(clean(typed), want, typed);
  assert.equal(clean('https://www.instagram.com/', 'domain'), 'www.instagram.com');
  assert.equal(clean('insta', 'domain_keyword'), 'insta');
  assert.match(clean('https://مثال.com/'), /^xn--[a-z0-9]+\.com$/);
  for (const [type, value] of [['ip_cidr', '10.0.0.0/8'], ['port', '443'], ['process_name', 'My App.exe']]) assert.equal(clean(value, type), value);
});

test('a site brings the domains of its pictures along, only when it goes through a server', () => {
  assert.ok(related(rule('instagram.com')).includes('cdninstagram.com'));
  assert.ok(related(rule('m.youtube.com')).includes('googlevideo.com'));
  assert.deepEqual(related(rule('pornhub.com')), ['phncdn.com']);
  assert.deepEqual(related(rule('notinstagram.com')), []);
  assert.deepEqual(related(rule('instagram.com', 'domain_suffix', 'direct')), []);
  assert.ok(!related(rule('instagram.com, fbcdn.net')).includes('fbcdn.net'));
  assert.deepEqual(related(rule('hcaptcha.com')), [], 'a helper of a service does not bring the service along');
});

test('the script sends only the chosen sites to the proxy', () => {
  const w = wanted([rule('https://www.instagram.com/'), rule('only.example.org', 'domain'), rule('tube', 'domain_keyword'), rule('off.com'), rule('direct.com', 'domain_suffix', 'direct'), rule('1.2.3.4/32', 'ip_cidr')]
    .map((r) => (r.value === 'off.com' ? { ...r, enabled: false } : r)));
  const ctx = vm.createContext({});
  vm.runInContext(pacScript(w, 2080), ctx);
  const ask = (host) => vm.runInContext(`FindProxyForURL('https://${host}/', '${host}')`, ctx);
  for (const h of ['instagram.com', 'www.instagram.com', 'WWW.Instagram.com', 'scontent.cdninstagram.com', 'only.example.org', 'mytube.net']) assert.equal(ask(h), 'PROXY 127.0.0.1:2080', h);
  for (const h of ['google.com', 'notinstagram.com', 'instagram.com.evil.net', 'www.only.example.org', 'off.com', 'direct.com', '1.2.3.4', 'localhost']) assert.equal(ask(h), 'DIRECT', h);
});

test('Windows setting: set, follows changes, steps aside for others, and is removed', { skip: process.platform !== 'win32' }, async () => {
  const key = `HKCU:\\Software\\RahaTest-sites-${process.pid}`; // never the real key
  await ps(`New-Item -Path '${key}' -Force|Out-Null;Set-ItemProperty '${key}' ProxyEnable 0 -Type DWord`);
  const sysproxy = new SystemProxy({ key });
  const st = { on: true, port: 2080, rules: [rule('instagram.com')] };
  const s = new SiteProxy({ sysproxy, getState: () => st, every: 1e6 });
  const pac = async () => (await sysproxy.read()).pac;
  const other = { enable: 1, server: 'other:1', override: '', pac: '' };
  try {
    await s.sync();
    const first = await pac();
    assert.equal(s.state, 'on');
    assert.match(await (await fetch(first)).text(), /cdninstagram/);
    assert.equal((await fetch(new URL('/', first))).status, 404, 'a web page cannot read the list without knowing the address');
    st.rules = [rule('x.com')]; await s.sync();
    assert.notEqual(await pac(), first);
    // Raha's own "system proxy" mode takes over and gives back; the script is not restored as "the user's".
    const saved = await sysproxy.set(2081); await s.sync();
    assert.equal(s.state, 'busy'); assert.equal(saved.before.pac, '');
    await sysproxy.restore(saved); assert.equal(await pac(), '');
    await s.sync(); assert.equal(s.state, 'on');
    // Another program sets a proxy, with ours still in place: ours would win, so it has to go.
    await ps(`Set-ItemProperty '${key}' ProxyEnable 1 -Type DWord;Set-ItemProperty '${key}' ProxyServer 'other:1'`); await s.sync();
    assert.equal(s.state, 'busy'); assert.equal(await pac(), ''); assert.equal((await sysproxy.read()).server, 'other:1');
    await sysproxy.setPac(first); assert.equal(await pac(), '', 'checked again while writing');
    await sysproxy.write({ ...other, enable: 0, server: '', pac: 'http://company/proxy.pac' }); await s.sync();
    assert.equal(s.state, 'busy'); await s.stop();
    assert.equal(await pac(), 'http://company/proxy.pac'); sysproxy.clearPacSync(); assert.equal(await pac(), 'http://company/proxy.pac');
    // Left behind by a crash: gone at the next start even if the feature is off by then.
    await sysproxy.write({ ...other, enable: 0, server: '', pac: first });
    await new SiteProxy({ sysproxy, getState: () => ({ ...st, on: false }) }).sync(); assert.equal(await pac(), '');
    await sysproxy.setPac(first); sysproxy.clearPacSync(); assert.equal(await pac(), '');
  } finally { await ps(`Remove-Item -Path '${key}' -Recurse -Force`); }
});

test('it notices by itself when another program lets go of the proxy', async () => {
  let now = { enable: 1, pac: '' };
  const s = new SiteProxy({ sysproxy: { peek: async () => now, setPac: async (url) => { now = { enable: 0, pac: url }; }, clearPac: async () => { now.pac = ''; } }, getState: () => ({ on: true, port: 1, rules: [rule('a.com')] }), every: 20 });
  s.server = null; await s.sync(); assert.equal(s.state, 'busy');
  now = { enable: 0, pac: '' };
  for (let i = 0; i < 50 && s.state !== 'on'; i++) await sleep(20);
  assert.equal(s.state, 'on');
  await s.stop(); assert.equal(now.pac, ''); assert.equal(s.state, 'off');
});

test('well-known programs: all have a site, and what needs it gets the plain setting as well', { skip: process.platform !== 'win32' }, async () => {
  for (const a of Object.values(APPS)) assert.equal(clean(a.site), a.site);
  const key = `HKCU:\\Software\\RahaTest-apps-${process.pid}`;
  await ps(`New-Item -Path '${key}' -Force|Out-Null;Set-ItemProperty '${key}' ProxyEnable 0 -Type DWord;Set-ItemProperty '${key}' ProxyServer 'mine:1';Set-ItemProperty '${key}' ProxyOverride 'x.y'`);
  const sysproxy = new SystemProxy({ key });
  const st = { on: true, port: 2080, rules: [], apps: ['spotify'] };
  const s = new SiteProxy({ sysproxy, getState: () => st, saveBefore: (b) => { st.before = b; }, every: 1e6 });
  try {
    await s.sync();
    let now = await sysproxy.read();
    assert.match(await (await fetch(now.pac)).text(), /spotify\.com.*scdn\.co|scdn\.co.*spotify\.com/);
    assert.equal(now.enable, 0); assert.equal(now.server, 'mine:1', 'untouched as long as nobody needs it');
    st.apps = ['spotify', 'discord']; await s.sync();
    now = await sysproxy.read();
    assert.equal(now.enable, 1); assert.match(now.server, /^127\.20\.80\.1:\d+$/); assert.match(now.pac, /raha-/); assert.equal(s.state, 'on');
    await s.sync(); assert.deepEqual(await sysproxy.read(), now, 'nothing to do the second time');
    // The VPN's "system proxy" takes the setting and gives it back empty, not pointing at us.
    const saved = await sysproxy.set(2081); assert.deepEqual([saved.before.enable, saved.before.server, saved.before.pac], [0, '', '']);
    await s.sync(); assert.equal(s.state, 'busy'); assert.equal((await sysproxy.read()).server, '127.0.0.1:2081');
    await sysproxy.restore(saved); await s.sync(); assert.equal((await sysproxy.read()).server, now.server);
    // Another program takes it.
    await sysproxy.write({ enable: 1, server: 'other:1', override: '', pac: '' }); await s.sync();
    assert.equal(s.state, 'busy'); await sysproxy.setPlain('127.20.80.1:9'); assert.equal((await sysproxy.read()).server, 'other:1', 'checked again while writing');
    await sysproxy.write({ enable: 0, server: 'mine:1', override: 'x.y', pac: '' }); await s.sync();
    st.apps = []; await s.sync();
    assert.deepEqual(await sysproxy.read(), { enable: 0, server: 'mine:1', override: 'x.y', pac: '' });
    // After a crash, and at Windows shutdown.
    st.apps = ['discord']; await s.sync(); sysproxy.clearPacSync();
    now = await sysproxy.read(); assert.equal(now.enable, 0); assert.equal(now.pac, '');
    await sysproxy.setPlain('127.20.80.1:9');
    await new SiteProxy({ sysproxy, getState: () => ({ ...st, on: false }) }).sync(); now = await sysproxy.read(); assert.equal(now.enable, 0); assert.equal(now.server, 'mine:1');
    await s.stop();
  } finally { await ps(`Remove-Item -Path '${key}' -Recurse -Force`); }
});

test('the plain proxy sends chosen sites on and everything else straight out', async () => {
  const asked = [];
  const listen = (srv, host = '127.0.0.1') => new Promise((r) => srv.listen(0, host, () => r(srv.address().port)));
  const web = http.createServer((q, r) => { let n = 0; q.on('data', (d) => { n += d.length; }).on('end', () => r.end(`direct ${q.method} ${q.url} ${n}`)); });
  const pool = http.createServer((q, r) => { asked.push(q.url); r.end('by the pool'); });
  pool.on('connect', (q, c) => { asked.push(q.url); c.end('HTTP/1.1 200 OK\r\n\r\nby the pool'); });
  const webPort = await listen(web);
  const s = new SiteProxy({ sysproxy: {}, getState: () => ({}) });
  s.wanted = wanted([rule('discord.com')]); s.port = await listen(pool);
  await s.listenPlain();
  const { port, address } = s.plain.address();
  const get = (url, method = 'GET', body) => new Promise((resolve, reject) => { http.request({ host: address, port, path: url, method, headers: { host: new URL(url).host } }, (r) => { let t = ''; r.on('data', (d) => { t += d; }).on('end', () => resolve(`${r.statusCode} ${t}`)); }).on('error', reject).end(body); });
  const tunnel = (to, send = '') => new Promise((resolve) => { let t = ''; const c = net.connect(port, address, () => c.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`)); let sent = false; c.on('data', (d) => { t += d; if (!sent) { sent = true; c.write(send); } }).on('close', () => resolve(t)).on('error', () => {}); });
  try {
    assert.equal(await get(`http://127.0.0.1:${webPort}/a?b=1`, 'POST', 'x'.repeat(200000)), '200 direct POST /a?b=1 200000');
    assert.equal(await get('http://updates.discord.com/x'), '200 by the pool');
    assert.match(await tunnel('updates.discord.com:443'), /by the pool$/);
    assert.match(await tunnel(`127.0.0.1:${webPort}`, 'GET /t HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n'), /^HTTP\/1\.1 200 OK\r\n\r\nHTTP\/1\.1 200 OK[^]*direct GET \/t 0/);
    assert.deepEqual(asked, ['http://updates.discord.com/x', 'updates.discord.com:443']);
    assert.equal(await tunnel('127.0.0.1:1'), '', 'a dead address closes instead of hanging');
    assert.match(await get('http://127.0.0.1:1/'), /^502/);
  } finally { s.plain.close(); web.close(); pool.close(); }
});

test('a program that is switched on leaves no part of its service outside', () => {
  // Hosts the services' own pages name (content-security-policy, page source), December 2026.
  const seen = {
    instagram: 'www.instagram.com i.instagram.com graph.instagram.com edge-chat.instagram.com static.cdninstagram.com www.facebook.com connect.facebook.net edge-chat.facebook.com scontent.xx.fbcdn.net lookaside.fbsbx.com accounts.meta.com www.meta.ai muse.ai i.threads.com od.threads.net pps.whatsapp.net ipification.com oculuscdn.com',
    whatsapp: 'web.whatsapp.com static.whatsapp.net crashlogs.whatsapp.net graph.facebook.com media.cdninstagram.com hatch.metaaivm.com whatsapp-api.arkoselabs.com meta-ohttp-relay-prod.fastly-edge.com meta.privacy-gateway.cloudflare.com',
    spotify: 'open.spotify.com accounts.spotify.com apresolve.spotify.com spclient.wg.spotify.com gew1-dealer.g2.spotify.com i.scdn.co open.spotifycdn.com local.spotify.net',
    discord: 'discord.com gateway.discord.gg cdn.discordapp.com media.discordapp.net router.discordapp.net latency.discord.media remote-auth-gateway.discord.gg family.k-id.com newassets.hcaptcha.com challenges.cloudflare.com',
    tiktok: 'www.tiktok.com m.tiktok.com mon-i18n.tiktokv.com im-ws.tiktok.com libraweb16-normal-useastred.tiktokw.eu sf-tcc-config.tiktokcdn-eu.com p16.ibyteimg.com lf16.byteoversea.com',
    chatgpt: 'chatgpt.com ws.chatgpt.com auth.openai.com cdn.oaistatic.com files.oaiusercontent.com api.oaistatsig.com challenges.cloudflare.com featuregates.org js.stripe.com',
    claude: 'claude.ai api.anthropic.com platform.claude.com bridge.claudeusercontent.com challenges.cloudflare.com newassets.hcaptcha.com',
    notion: 'www.notion.so app.notion.com img.notionusercontent.com desktop-release.notion-static.com embed.notion.co prod-files-secure.s3.us-west-2.amazonaws.com',
    slack: 'app.slack.com wss-primary.slack.com a.slack-edge.com files.slack-files.com slackb.com',
    figma: 'www.figma.com api.figma.com static.figma.com x.figma.site',
    twitch: 'www.twitch.tv gql.twitch.tv usher.ttvnw.net static-cdn.jtvnw.net irc-ws.chat.twitch.tv x.live-video.net',
    telegram: 'web.telegram.org t.me cdn1.telesco.pe telegram.me telegra.ph',
  };
  assert.deepEqual(Object.keys(seen).sort(), Object.keys(APPS).sort());
  for (const [id, hosts] of Object.entries(seen)) {
    const ctx = vm.createContext({}); vm.runInContext(pacScript(wanted(appRules([id])), 2080), ctx);
    const ask = (h) => vm.runInContext(`FindProxyForURL('https://${h}/', '${h}')`, ctx);
    for (const h of hosts.split(' ')) assert.equal(ask(h), 'PROXY 127.0.0.1:2080', `${id}: ${h}`);
    for (const h of ['www.google.com', 'digikala.com', 'bmi.ir', 'example.com']) assert.equal(ask(h), 'DIRECT', `${id}: ${h}`);
  }
  for (const d of EVERY) { assert.equal(clean(d), d); assert.ok(d.split('.').length > 1 && !/^(google|amazonaws|cloudfront|akamaized|cloudflare|paypal)\.(com|net)$/.test(d), d); }
  assert.equal(serviceOf('m.facebook.com'), 'meta'); assert.equal(serviceOf('notfacebook.com'), undefined); assert.ok(SERVICES.meta.own.length > 50);
});
