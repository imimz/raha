'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseText, parseLink, parseUserInfo } = require('../src/lib/parser');

const UUID = 'bf000d23-0752-40b4-affe-68f7707a9661';
const b64 = (s) => Buffer.from(s).toString('base64');

test('vless reality vision', () => {
  const s = parseLink(`vless://${UUID}@1.2.3.4:443?security=reality&sni=www.example.com&fp=firefox&pbk=PBK&sid=ab12&type=tcp&flow=xtls-rprx-vision#%D8%A2%D9%84%D9%85%D8%A7%D9%86`);
  assert.equal(s.name, 'آلمان');
  assert.deepEqual(s.outbound.tls.reality, { enabled: true, public_key: 'PBK', short_id: 'ab12' });
  assert.equal(s.outbound.tls.utls.fingerprint, 'firefox');
  assert.equal(s.outbound.flow, 'xtls-rprx-vision');
});

test('vless ws with early data and IPv6 host', () => {
  const s = parseLink(`vless://${UUID}@[2001:db8::1]:8443?security=tls&sni=a.com&host=b.com&type=ws&path=%2Fray%3Fed%3D2048`);
  assert.equal(s.outbound.server, '2001:db8::1');
  assert.deepEqual(s.outbound.transport, { type: 'ws', path: '/ray', max_early_data: 2048, early_data_header_name: 'Sec-WebSocket-Protocol', headers: { Host: 'b.com' } });
});

test('vmess base64 JSON with unicode name and string port', () => {
  const s = parseLink(`vmess://${b64(JSON.stringify({ v: '2', ps: 'سرور ۱', add: 'h.com', port: '443', id: UUID, aid: '0', net: 'grpc', path: 'svc', tls: 'tls', sni: 's.com' }))}`);
  assert.equal(s.name, 'سرور ۱');
  assert.equal(s.outbound.server_port, 443);
  assert.deepEqual(s.outbound.transport, { type: 'grpc', service_name: 'svc' });
});

test('trojan defaults to TLS and decodes the password', () => {
  const s = parseLink('trojan://p%40ss@h.com:443?type=tcp#x');
  assert.equal(s.outbound.password, 'p@ss');
  assert.equal(s.outbound.tls.server_name, 'h.com');
});

test('shadowsocks: SIP002, plain 2022 key and legacy forms agree', () => {
  assert.equal(parseLink(`ss://${b64('aes-256-gcm:pw')}@h.com:8388#a`).outbound.password, 'pw');
  assert.equal(parseLink('ss://2022-blake3-aes-128-gcm:8JCsPssfgS8tiRwiMlhARg%3D%3D@h.com:8388').outbound.password, '8JCsPssfgS8tiRwiMlhARg==');
  const o = parseLink(`ss://${b64('chacha20-ietf-poly1305:a:b@c@1.1.1.1:80')}`).outbound;
  assert.deepEqual([o.password, o.server, o.server_port], ['a:b@c', '1.1.1.1', 80]);
});

test('hysteria2 port hopping, obfs', () => {
  const s = parseLink('hy2://pw@h.com:443,20000-30000/?obfs=salamander&obfs-password=x&insecure=1&sni=s.com#h');
  assert.deepEqual(s.outbound.server_ports, ['443:443', '20000:30000']);
  assert.equal(s.outbound.server_port, undefined);
  assert.equal(s.outbound.obfs.password, 'x');
  assert.equal(s.outbound.tls.insecure, true);
});

test('tuic splits uuid and password', () => {
  const o = parseLink(`tuic://${UUID}:pw@h.com:443?congestion_control=bbr&alpn=h3`).outbound;
  assert.deepEqual([o.uuid, o.password], [UUID, 'pw']);
});

test('wireguard link and .conf give the same endpoint', () => {
  const key = Buffer.alloc(32, 251).toString('base64'); // contains + and /
  const a = parseLink(`wireguard://${encodeURIComponent(key)}@1.1.1.1:51820?publickey=${encodeURIComponent(key)}&address=10.0.0.2/32&reserved=1,2,3&mtu=1300`).outbound;
  const b = parseText(`[Interface]\nPrivateKey = ${key}\nAddress = 10.0.0.2\nMTU = 1300\n[Peer]\nPublicKey = ${key}\nEndpoint = 1.1.1.1:51820\nAllowedIPs = 0.0.0.0/0\nAllowedIPs = ::/0\nReserved = 1,2,3\n`).servers[0].outbound;
  assert.deepEqual(a, b);
  assert.equal(a.private_key, key);
});

test('xhttp, mkcp and VLESS encryption go to Xray; the rest stays with sing-box', () => {
  const via = (q, scheme = 'vless') => parseLink(`${scheme}://${UUID}@h.com:443?${q}#x`).outbound;
  assert.equal(via('type=ws&security=tls').engine, undefined);
  assert.equal(via('type=tcp&encryption=none').engine, undefined);
  const x = via(`type=xhttp&security=tls&sni=a.b&host=c.d&path=%2Fp&mode=packet-up&extra=${encodeURIComponent('{"xPaddingBytes": "1-2", "headers": {"User-Agent": "a+b c"}}').replace(/%20/g, '+')}`);
  assert.deepEqual([x.engine, x.server, x.server_port, x.secure], ['xray', 'h.com', 443, true]);
  assert.deepEqual(x.xray.settings, { address: 'h.com', port: 443, id: UUID, encryption: 'none' });
  assert.deepEqual(x.xray.streamSettings.xhttpSettings, { path: '/p', mode: 'packet-up', host: 'c.d', extra: { xPaddingBytes: '1-2', headers: { 'User-Agent': 'a+b c' } } });
  assert.equal(x.xray.streamSettings.tlsSettings.serverName, 'a.b');
  // Xray rejects a file that still has allowInsecure, so it is dropped and only remembered.
  const insecure = via('type=xhttp&security=tls&allowInsecure=1');
  assert.equal(insecure.strictCert, true);
  assert.ok(!JSON.stringify(insecure.xray).includes('allowInsecure'));
  assert.equal(via('type=tcp&encryption=mlkem768x25519plus.native.0rtt.abc').engine, 'xray');
  // Xray itself refuses these two; VMess encrypts by itself, and private addresses are allowed.
  assert.match(parseLink(`vless://${UUID}@h.com:80?type=xhttp`).unsupported, /رمزنگاری/);
  assert.match(parseLink(`trojan://${UUID}@8.8.8.8:80?type=xhttp&security=none`).unsupported, /رمزنگاری/);
  assert.equal(parseLink(`vless://${UUID}@192.168.1.5:80?type=xhttp`).outbound.secure, false);
  assert.equal(parseLink(`vmess://${Buffer.from(JSON.stringify({ add: 'h.com', port: 80, id: UUID, net: 'kcp', type: 'none', path: 'seed' })).toString('base64')}`).outbound.secure, true);
  assert.throws(() => via('type=xhttp&security=reality'), /Reality/);
  assert.throws(() => via('type=xhttp&extra=%7Bbroken'), /extra/);
  assert.equal(via('type=xhttp', 'trojan').xray.streamSettings.security, 'tls');
});

test('what neither core can do is kept but marked as unsupported', () => {
  const s = parseLink(`vless://${UUID}@h.com:443?type=meek&security=tls#x`);
  assert.equal(s.outbound, undefined);
  assert.match(s.unsupported, /meek/);
});

test('base64 subscription; a bad line does not spoil the rest', () => {
  const body = `trojan://a@h.com:443#1\r\nvless://broken\nss://${b64('aes-256-gcm:pw')}@h.com:1#2\n`;
  const r = parseText(b64(body));
  assert.equal(r.servers.length, 2);
  assert.equal(r.errors.length, 1);
});

test('sing-box JSON, Clash refusal, empty input', () => {
  const r = parseText(JSON.stringify({ outbounds: [{ type: 'selector', tag: 's', outbounds: [] }, { type: 'trojan', tag: 't', server: 'h', server_port: 1, password: 'p', detour: 'z' }] }));
  assert.equal(r.servers.length, 1);
  assert.equal(r.servers[0].outbound.detour, undefined);
  assert.throws(() => parseText('port: 1\nproxies:\n  - name: a'), /Clash/);
  assert.equal(parseText('').servers.length, 0);
});

test('subscription-userinfo', () => {
  assert.deepEqual(parseUserInfo('upload=1; download=2; total=10; expire=99'), { used: 3, total: 10, expire: 99 });
  assert.equal(parseUserInfo('junk'), null);
});
