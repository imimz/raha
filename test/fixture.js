'use strict';
// A real sing-box server on this machine, real share links, real traffic.
// 203.0.113.10 is a documentation address nobody can reach directly; only the test
// server knows to answer it, so a reply proves the request went through the tunnel.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http'); const https = require('https');
const { execFile, execFileSync } = require('child_process');
const { Engine } = require('../src/lib/engine');
const { Core, freePort, portFree, sleep, freePorts } = require('../src/lib/core');
const { Pool } = require('../src/lib/pool');
const { DEFAULTS } = require('../src/lib/config');
const { parseText } = require('../src/lib/parser');
const { generateKeys, wgPing, blake2s } = require('../src/lib/wg');
const warpLib = require('../src/lib/warp');

const LINUX = process.platform === 'linux';
const EXE = LINUX ? '' : '.exe';
const CURL = `curl${EXE}`;
const corePath = path.join(__dirname, '..', 'resources', 'core', `sing-box${EXE}`);
const xrayPath = path.join(path.dirname(corePath), `xray${EXE}`);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raha-e2e-'));
const UUID = 'bf000d23-0752-40b4-affe-68f7707a9661';
const HIDDEN = '203.0.113.10';
const b64 = (s) => Buffer.from(s).toString('base64');
const gen = (...a) => execFileSync(corePath, ['generate', ...a], { encoding: 'utf8' });

let web; let tls; let server; let servers; let webPort; let ports; let wgClient; let wgServer;
const fakeProxy = { set: async (port) => { fakeProxy.port = port; return { ours: port, before: 1 }; }, restore: async () => { fakeProxy.restored = (fakeProxy.restored || 0) + 1; } };

const curl = (proxyPort, url, exe = CURL, max = 4) => new Promise((resolve) => {
  execFile(exe, ['-s', '-f', '-m', String(max), '-x', `http://127.0.0.1:${proxyPort}`, url], { windowsHide: true }, (e, out) => resolve(e ? null : out));
});

const engines = [];
function makeEngine(name, settings, extra = {}) {
  const state = { settings: { ...DEFAULTS, mode: 'proxy', mixedPort: 60000, bypassIran: false, testUrl: `http://${HIDDEN}:${webPort}/generate_204`, ...settings }, servers, warp: extra.warp };
  const e = new Engine({ workDir: path.join(dir, name), corePath: () => corePath, xrayPath: () => xrayPath, getState: () => state, sysproxy: fakeProxy, isAdmin: () => false });
  e.test = state;
  e.logs = '';
  e.on('log', (l) => { e.logs += l; });
  engines.push(e);
  return e;
}

/** The proxy section, with short waiting times. */
function makePool(name, list, settings = {}) {
  const state = { settings: { ...DEFAULTS, bypassIran: false, testUrl: `http://${HIDDEN}:${webPort}/generate_204`, ...settings }, servers: list };
  const p = new Pool({ workDir: path.join(dir, name), corePath: () => corePath, xrayPath: () => xrayPath, getState: () => state });
  p.test = state;
  p.logs = '';
  p.on('log', (l) => { p.logs += l; });
  p.disconnect = () => p.stop();
  engines.push(p);
  return p;
}

async function setup() {
  web = http.createServer((q, r) => { if (q.url === '/file') { r.end(Buffer.alloc(6e6)); } else if (q.url === '/generate_204') { r.writeHead(204).end(); } else if (q.url === '/trace') r.end('fl=1\nh=x\nloc=DE\ntls=off\n'); else if (/^\/slow(er)?$/.test(q.url)) { r.write('x'); setTimeout(() => r.end(), q.url === '/slow' ? 5000 : 40000); } else r.end('through-the-tunnel'); });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  webPort = web.address().port;
  const pem = gen('tls-keypair', 'srv.test');
  const key = /-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----/.exec(pem)[0];
  const cert = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(pem)[0];
  tls = https.createServer({ key, cert, minVersion: 'TLSv1.3' }, (q, r) => r.end('decoy'));
  await new Promise((r) => tls.listen(0, '127.0.0.1', r));
  const rk = gen('reality-keypair');
  const [, rPriv] = /PrivateKey: (\S+)/.exec(rk); const [, rPub] = /PublicKey: (\S+)/.exec(rk);
  wgClient = generateKeys(); wgServer = generateKeys();

  ports = {};
  const names = ['vless', 'reality', 'vmess', 'trojan', 'ss', 'hy2', 'tuic', 'anytls', 'wg', 'grpc', 'hu', 'clash'];
  const free = await freePorts(names.length); // some of them are for UDP
  names.forEach((k, i) => { ports[k] = free[i]; });
  const T = { enabled: true, server_name: 'srv.test', key: key.split('\n'), certificate: cert.split('\n') };
  const at = (type, tag, extra) => ({ type, tag, listen: '127.0.0.1', listen_port: ports[tag], ...extra });
  server = new Core({ corePath, workDir: path.join(dir, 'server') });
  ctx.serverLog = '';
  server.on('log', (l) => { ctx.serverLog += l; });
  await server.start({
    log: { level: 'info' },
    inbounds: [
      at('vless', 'vless', { users: [{ uuid: UUID }], tls: T, transport: { type: 'ws', path: '/ray', early_data_header_name: 'Sec-WebSocket-Protocol', max_early_data: 2048 } }),
      at('vless', 'reality', { users: [{ uuid: UUID, flow: 'xtls-rprx-vision' }], tls: { enabled: true, server_name: 'srv.test', reality: { enabled: true, handshake: { server: '127.0.0.1', server_port: tls.address().port }, private_key: rPriv, short_id: ['ab12'] } } }),
      at('vmess', 'vmess', { users: [{ uuid: UUID }] }),
      at('trojan', 'trojan', { users: [{ password: 'p@ss' }], tls: T }),
      at('trojan', 'grpc', { users: [{ password: 'p@ss' }], tls: T, transport: { type: 'grpc', service_name: 'svc' } }),
      at('vless', 'hu', { users: [{ uuid: UUID }], transport: { type: 'httpupgrade', path: '/up' } }),
      at('shadowsocks', 'ss', { method: 'aes-256-gcm', password: 'pw' }),
      at('hysteria2', 'hy2', { users: [{ password: 'pw' }], obfs: { type: 'salamander', password: 'ob' }, tls: { ...T, alpn: ['h3'] } }),
      at('tuic', 'tuic', { users: [{ uuid: UUID, password: 'pw' }], congestion_control: 'bbr', tls: { ...T, alpn: ['h3'] } }),
      at('anytls', 'anytls', { users: [{ password: 'pw' }], tls: T }),
    ],
    endpoints: [{ type: 'wireguard', tag: 'wg', address: ['10.99.0.1/24'], private_key: wgServer.privateKey, listen_port: ports.wg, peers: [{ public_key: wgClient.publicKey, allowed_ips: ['10.99.0.2/32'] }] }],
    outbounds: [{ type: 'direct', tag: 'direct' }],
    route: { rules: [{ ip_cidr: `${HIDDEN}/32`, action: 'route-options', override_address: '127.0.0.1' }] },
    experimental: { clash_api: { external_controller: `127.0.0.1:${ports.clash}`, secret: server.secret } },
  }, { clashPort: ports.clash });

  const enc = encodeURIComponent;
  const sub = [
    `vless://${UUID}@127.0.0.1:${ports.vless}?security=tls&sni=srv.test&allowInsecure=1&fp=chrome&type=ws&path=${enc('/ray?ed=2048')}#vless-ws-tls`,
    `vless://${UUID}@127.0.0.1:${ports.reality}?security=reality&sni=srv.test&fp=chrome&pbk=${rPub}&sid=ab12&flow=xtls-rprx-vision&type=tcp#vless-reality`,
    `vmess://${b64(JSON.stringify({ v: 2, ps: 'vmess-tcp', add: '127.0.0.1', port: ports.vmess, id: UUID, aid: 0, net: 'tcp', type: 'none', tls: '' }))}`,
    `trojan://p%40ss@127.0.0.1:${ports.trojan}?sni=srv.test&allowInsecure=1#trojan-tls`,
    `trojan://p%40ss@127.0.0.1:${ports.grpc}?sni=srv.test&allowInsecure=1&type=grpc&serviceName=svc#trojan-grpc`,
    `vless://${UUID}@127.0.0.1:${ports.hu}?type=httpupgrade&path=%2Fup#vless-httpupgrade`,
    `ss://${b64('aes-256-gcm:pw')}@127.0.0.1:${ports.ss}#shadowsocks`,
    `hy2://pw@127.0.0.1:${ports.hy2}?sni=srv.test&insecure=1&obfs=salamander&obfs-password=ob#hysteria2`,
    `tuic://${UUID}:pw@127.0.0.1:${ports.tuic}?sni=srv.test&allow_insecure=1&congestion_control=bbr#tuic`,
    `anytls://pw@127.0.0.1:${ports.anytls}?sni=srv.test&insecure=1#anytls`,
    `wireguard://${enc(wgClient.privateKey)}@127.0.0.1:${ports.wg}?publickey=${enc(wgServer.publicKey)}&address=10.99.0.2/32#wireguard`,
  ].join('\n');
  servers = parseText(b64(sub)).servers.map((s) => ({ ...s, id: s.name }));
  assert.equal(servers.length, 11);
  Object.assign(ctx, { servers, webPort, ports, wgClient, wgServer });
}

async function cleanup() {
  await Promise.all(engines.map((e) => e.disconnect().catch(() => {}))); // also after a failed assertion
  await server?.stop(); web?.closeAllConnections(); web?.close(); tls?.close();
  await sleep(300);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
}
const ctx = { LINUX, EXE, CURL, test, assert, fs, os, path, http, execFile, dir, HIDDEN, corePath, xrayPath, curl, makeEngine, makePool, setup, cleanup, freePort, portFree, sleep, fakeProxy };
module.exports = ctx;
