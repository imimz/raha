'use strict';
// A real Xray server on this machine with one inbound per thing only Xray can do.
const { execFileSync } = require('child_process');
const crypto = require('crypto'); const https = require('https'); const path = require('path');
const c = require('./fixture');
const { XrayCore, freePorts } = require('../src/lib/core');
const { parseText } = require('../src/lib/parser');

const UUID = 'bf000d23-0752-40b4-affe-68f7707a9661';

module.exports = async function startXray() {
  const pem = execFileSync(c.corePath, ['generate', 'tls-keypair', 'srv.test'], { encoding: 'utf8' });
  const key = /-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----/.exec(pem)[0];
  const cert = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(pem)[0];
  const pin = new crypto.X509Certificate(cert).fingerprint256.replace(/:/g, '').toLowerCase();
  const decoy = https.createServer({ key, cert, minVersion: 'TLSv1.3' }, (q, r) => r.end('decoy'));
  await new Promise((r) => decoy.listen(0, '127.0.0.1', r));
  const rk = execFileSync(c.corePath, ['generate', 'reality-keypair'], { encoding: 'utf8' });
  const [, priv] = /PrivateKey: (\S+)/.exec(rk); const [, pub] = /PublicKey: (\S+)/.exec(rk);
  const encOut = execFileSync(c.xrayPath, ['vlessenc'], { encoding: 'utf8' }); // prints two pairs; the first is used
  const dec = /"decryption": "([^"]+)"/.exec(encOut)[1]; const enc = /"encryption": "([^"]+)"/.exec(encOut)[1];

  const names = ['xhttp', 'xtls', 'xh3', 'xreality', 'xsplit', 'xtrojan', 'xvmess', 'kcp', 'kcpvmess', 'kcpplain', 'enc', 'encvision', 'vmtls'];
  const list = await freePorts(names.length);
  const ports = Object.fromEntries(names.map((n, i) => [n, list[i]]));
  const vless = (tag, streamSettings, { flow, decryption: d = 'none' } = {}) => ({
    tag, listen: '127.0.0.1', port: ports[tag], protocol: 'vless', settings: { users: [{ id: UUID, ...(flow ? { flow } : {}) }], decryption: d }, streamSettings,
  });
  const tls = (alpn) => ({ alpn, certificates: [{ certificate: cert.split('\n'), key: key.split('\n') }] });
  const xh = (p) => ({ path: p });
  const mask = (...udp) => ({ udp: udp.map((settings) => ({ type: 'mkcp-legacy', settings })) });
  const server = new XrayCore({ corePath: c.xrayPath, workDir: path.join(c.dir, 'xray-server') });
  let log = '';
  server.on('log', (t) => { log += t; });
  const udpOnly = ['xh3', 'kcp', 'kcpvmess', 'kcpplain'];
  try {
    await server.start({
      log: { access: 'none', loglevel: 'info' },
      inbounds: [
        vless('xhttp', { network: 'xhttp', xhttpSettings: xh('/a') }),
        vless('xtls', { network: 'xhttp', security: 'tls', tlsSettings: tls(['h2', 'http/1.1']), xhttpSettings: xh('/b') }),
        { ...vless('xh3', { network: 'xhttp', security: 'tls', tlsSettings: tls(['h3']), xhttpSettings: xh('/c') }) },
        vless('xreality', { network: 'xhttp', security: 'reality', realitySettings: { target: `127.0.0.1:${decoy.address().port}`, serverNames: ['srv.test'], privateKey: priv, shortIds: ['ab12'] }, xhttpSettings: xh('/d') }),
        vless('xsplit', { network: 'xhttp', xhttpSettings: xh('/e') }),
        { ...vless('xtrojan', { network: 'xhttp', xhttpSettings: xh('/f') }), protocol: 'trojan', settings: { users: [{ password: 'p@ss' }] } },
        { ...vless('xvmess', { network: 'xhttp', xhttpSettings: xh('/g') }), protocol: 'vmess', settings: { users: [{ id: UUID }] } },
        vless('kcp', { network: 'mkcp', finalmask: mask({ value: 'my seed' }, { header: 'wechat' }) }),
        { ...vless('kcpvmess', { network: 'mkcp', finalmask: mask({ value: 's2' }, { header: 'srtp' }) }), protocol: 'vmess', settings: { users: [{ id: UUID }] } },
        vless('kcpplain', { network: 'mkcp', finalmask: mask({}) }),
        { ...vless('vmtls', { network: 'ws', security: 'tls', tlsSettings: tls(['http/1.1']), wsSettings: { path: '/ws[1]' } }), protocol: 'vmess', settings: { users: [{ id: UUID }] } },
        vless('enc', { network: 'raw' }, { decryption: dec }),
        vless('encvision', { network: 'raw' }, { decryption: dec, flow: 'xtls-rprx-vision' }),
      ],
      outbounds: [{ tag: 'web', protocol: 'freedom', settings: { redirect: `127.0.0.1:${c.webPort}`, finalRules: [{ action: 'allow' }] } }, { tag: 'direct', protocol: 'freedom', settings: { finalRules: [{ action: 'allow' }] } }],
      routing: { rules: [{ ip: [c.HIDDEN], outboundTag: 'web' }, { network: 'tcp,udp', outboundTag: 'direct' }] },
    }, { ports: names.filter((n) => !udpOnly.includes(n)).map((n) => ports[n]) });
  } catch (e) { decoy.close(); throw new Error(`${e.message}\n${log.slice(-2000)}`); }

  const e = encodeURIComponent;
  const extra = `{"xPaddingBytes": "100-1000", "scMaxEachPostBytes": 500000, "xmux": {"maxConcurrency": "8-16"}}`;
  const split = JSON.stringify({ downloadSettings: { address: '127.0.0.1', port: ports.xsplit, network: 'xhttp', security: 'none', xhttpSettings: { path: '/e' } } });
  const v = (tag, q, host = '127.0.0.1') => `vless://${UUID}@${host}:${ports[tag]}?${q}#${tag}`;
  const j = (tag, o) => `vmess://${Buffer.from(JSON.stringify({ v: 2, ps: tag, add: '127.0.0.1', port: String(ports[tag]), id: UUID, aid: '0', scy: 'auto', tls: '', ...o })).toString('base64')}`;
  const links = [
    v('xhttp', 'type=xhttp&path=%2Fa&mode=auto&encryption=none&security=none'),
    v('xtls', `type=xhttp&path=%2Fb&security=tls&sni=srv.test&fp=chrome&alpn=h2&pcs=${pin}&extra=${e(extra).replace(/%20/g, '+')}`),
    v('xh3', `type=xhttp&path=%2Fc&security=tls&sni=srv.test&alpn=h3&pcs=${pin}`),
    v('xreality', `type=xhttp&path=%2Fd&security=reality&sni=srv.test&fp=chrome&pbk=${pub}&sid=ab12&spx=%2F&mode=stream-one`),
    v('xsplit', `type=xhttp&path=%2Fe&mode=packet-up&extra=${e(split)}`, 'by-name.test'),
    `trojan://p%40ss@127.0.0.1:${ports.xtrojan}?type=xhttp&path=%2Ff&security=none#xtrojan`,
    j('xvmess', { net: 'xhttp', type: 'packet-up', path: '/g' }),
    v('kcp', 'type=kcp&headerType=wechat-video&seed=my%20seed'),
    j('kcpvmess', { net: 'kcp', type: 'srtp', path: 's2' }),
    v('kcpplain', 'type=kcp&headerType=none'),
    v('enc', `type=tcp&encryption=${enc}`),
    v('encvision', `type=tcp&encryption=${enc}&flow=xtls-rprx-vision`),
  ];
  const parsed = parseText(links.join('\n'));
  if (parsed.errors.length) throw new Error(JSON.stringify(parsed.errors));
  // What sing-box carries itself, but against a server that is Xray.
  const vmess = parseText(['auto', 'none', 'zero', 'aes-128-gcm', 'chacha20-poly1305'].map((scy) => j('vmtls', { ps: `vm-${scy}`, scy, net: 'ws', path: '/ws[1]', tls: 'tls', sni: 'srv.test', host: 'srv.test', fp: 'chrome', allowInsecure: true })).join('\n')).servers.map((s) => ({ ...s, id: s.name }));
  const servers = parsed.servers.map((s) => ({ ...s, id: s.name }));
  return { servers, vmess, links, ports, server, log: () => log, stop: async () => { await server.stop(); decoy.close(); } };
};
