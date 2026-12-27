'use strict';
// Servers that only Xray can speak to (XHTTP, mKCP, VLESS encryption). Xray runs beside
// sing-box and offers each such server as a local SOCKS port; routing stays in sing-box.
// The format is that of Xray 26.12: flat "settings", masks in "finalmask", no "allowInsecure".

const net = require('net');
const { tr } = require('./lang');

/** The link is fine, but no core here can use it. */
class Unsupported extends Error {}

// Xray refuses to send VLESS or Trojan in the clear to anything but a private address.
function isPrivate(host) {
  if (net.isIPv4(host)) return /^(10|127)\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (net.isIPv6(host)) return /^(::1$|f[cd]|fe[89ab])/i.test(host);
  return /(^|\.)(localhost|local|lan|internal|test|home\.arpa)\.?$/i.test(host);
}

const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
const truthy = (v) => v === true || v === 1 || v === '1' || v === 'true';
const NETWORK = { splithttp: 'xhttp', xhttp: 'xhttp', kcp: 'mkcp', mkcp: 'mkcp', tcp: 'raw', raw: 'raw', ws: 'ws', grpc: 'grpc', gun: 'grpc', httpupgrade: 'httpupgrade' };

/** @param {*} [tlsExtras] a pinned certificate, checked name or ECH config; sing-box would silently ignore them */
const needsXray = (net, encryption, finalmask, tlsExtras) => !!finalmask || !!tlsExtras || ['xhttp', 'splithttp', 'kcp', 'mkcp'].includes(String(net || '').toLowerCase()) || (!!encryption && encryption !== 'none');

function json(text, what) {
  if (!text) return undefined;
  if (typeof text === 'object') return text;
  try { return JSON.parse(text); } catch { throw new Error(tr`بخش ${what} در لینک خراب است`); }
}

// What a link or subscription must never decide: "masterKeyLog" makes Xray write a file anywhere on
// the disk, certificate entries read files, and "sockopt" picks network cards and other outbounds.
const LOCAL = /^(masterKeyLog|certificates|sockopt|echSockopt|\w+File)$/;
function withoutLocal(v) {
  if (Array.isArray(v)) return v.map(withoutLocal);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !LOCAL.test(k)).map(([k, x]) => [k, withoutLocal(x)]));
}

/** Visits every stream configuration nested in an XHTTP "extra". */
function eachDownload(extra, fn) {
  if (extra?.downloadSettings) {
    fn(extra.downloadSettings);
    eachDownload(extra.downloadSettings.xhttpSettings?.extra || extra.downloadSettings.xhttpSettings, fn);
  }
}

function streamSettings(p, server) {
  const network = NETWORK[String(p.type || 'tcp').toLowerCase()];
  if (!network) throw new Unsupported(tr`ترابرد ${p.type} پشتیبانی نمی‌شود`);
  const s = { network, security: p.security || 'none' };
  const sni = p.sni || p.peer || p.host || server;
  if (s.security === 'reality') {
    if (!p.pbk) throw new Error(tr('کلید عمومی Reality در لینک نیست'));
    s.realitySettings = { serverName: sni, fingerprint: p.fp || 'chrome', password: p.pbk, shortId: p.sid || '', spiderX: p.spx || '/' };
    if (p.pqv) s.realitySettings.mldsa65Verify = p.pqv;
  } else if (s.security === 'tls') {
    s.tlsSettings = { serverName: sni, fingerprint: p.fp || 'chrome' };
    if (list(p.alpn).length) s.tlsSettings.alpn = list(p.alpn);
    if (p.ech) s.tlsSettings.echConfigList = p.ech;
    if (p.pcs) s.tlsSettings.pinnedPeerCertSha256 = p.pcs;
    if (p.vcn) s.tlsSettings.verifyPeerCertByName = p.vcn;
  } else if (s.security !== 'none') throw new Error(tr`امنیت ${s.security} پشتیبانی نمی‌شود`);

  if (p.fm) s.finalmask = json(p.fm, 'finalmask');
  const path = p.path || '/';
  if (network === 'xhttp') {
    s.xhttpSettings = { path, mode: p.mode || 'auto' };
    if (p.host) s.xhttpSettings.host = p.host;
    const extra = json(p.extra, 'extra');
    if (extra) {
      eachDownload({ downloadSettings: extra.downloadSettings }, (d) => { delete d.tlsSettings?.allowInsecure; });
      s.xhttpSettings.extra = extra;
    }
  } else if (network === 'mkcp') {
    s.kcpSettings = {};
    if (p.mtu) s.kcpSettings.mtu = Number(p.mtu);
    if (p.tti) s.kcpSettings.tti = Number(p.tti);
    if (!s.finalmask) {
      // On the wire: disguise header, then the packet encrypted with the seed. The last mask is the outermost.
      const udp = [{ type: 'mkcp-legacy', settings: p.seed ? { value: p.seed } : {} }];
      const header = p.headerType && p.headerType !== 'none' ? p.headerType.replace(/-video$/, '') : '';
      if (header) udp.push({ type: 'mkcp-legacy', settings: { header, ...(header === 'dns' && p.host ? { value: p.host } : {}) } });
      s.finalmask = { udp };
    }
  } else if (network === 'ws') s.wsSettings = { path, ...(p.host ? { host: p.host } : {}) };
  else if (network === 'httpupgrade') s.httpupgradeSettings = { path, ...(p.host ? { host: p.host } : {}) };
  else if (network === 'grpc') s.grpcSettings = { serviceName: p.serviceName || p.path || '', multiMode: p.mode === 'multi' };
  else if (p.headerType === 'http') s.rawSettings = { header: { type: 'http', request: { path: list(path), headers: { Host: list(p.host) } } } };
  return s;
}

/** The server entry's `outbound`. `engine: 'xray'` tells the config builder to go through Xray. */
function buildXray(protocol, { server, port, cred, params: p }) {
  const settings = { address: server, port };
  if (protocol === 'trojan') settings.password = cred;
  else settings.id = cred;
  if (protocol === 'vless') { settings.encryption = p.encryption || 'none'; if (p.flow) settings.flow = p.flow; }
  if (protocol === 'vmess') settings.security = !p.scy || /^(none|zero)$/.test(p.scy) ? 'auto' : p.scy; // new servers refuse the other two
  const stream = streamSettings(p, server);
  const open = stream.security === 'none' && (protocol === 'trojan' || (protocol === 'vless' && settings.encryption === 'none'));
  if (open && !isPrivate(server)) throw new Unsupported(tr('این کانفیگ رمزنگاری ندارد و Xray به چنین سروری وصل نمی‌شود؛ TLS یا Reality لازم است'));
  return {
    engine: 'xray', type: protocol, server, server_port: port, network: stream.network,
    secure: stream.security !== 'none' || protocol === 'vmess' || (protocol === 'vless' && settings.encryption !== 'none'),
    // Xray removed "allowInsecure"; without a pinned certificate it always verifies.
    strictCert: truthy(p.allowInsecure ?? p.insecure) && stream.security === 'tls' && !p.pcs,
    xray: { protocol, settings, streamSettings: stream },
  };
}

const PROTOCOLS = ['vless', 'vmess', 'trojan'];
const USER = 'raha';
const FRAGMENT = { type: 'fragment', settings: { packets: 'tlshello', length: '100-200', delay: '10-20' } };

/**
 * @param {object[]} servers  entries with engine "xray"
 * @param {number[]} ports    local SOCKS port of each
 * @param {number} [dialPort] when set, Xray reaches its servers through this sing-box port
 *                            instead of the system's route (needed under TUN and for WARP)
 * @param {string} [secret]   password of all these local ports, so that no other program can use them
 */
function buildXrayConfig({ servers, ports, dialPort, secret, fragment = 'off', logLevel = 'warn' }) {
  const outbounds = servers.map((s, i) => {
    if (!PROTOCOLS.includes(s.outbound.xray?.protocol)) throw new Error(tr('این سرور پشتیبانی نمی‌شود'));
    const o = withoutLocal(s.outbound.xray);
    const st = o.streamSettings;
    if (fragment !== 'off' && st.security !== 'none' && st.network !== 'mkcp') {
      st.finalmask = { ...st.finalmask, tcp: [...(st.finalmask?.tcp || []), structuredClone(FRAGMENT)] };
    }
    if (dialPort) {
      st.sockopt = { ...st.sockopt, dialerProxy: 'dial' };
      eachDownload(st.xhttpSettings?.extra, (d) => { d.sockopt = { ...d.sockopt, dialerProxy: 'dial' }; });
    }
    return { tag: `out-${i}`, ...o };
  });
  if (dialPort) outbounds.push({ tag: 'dial', protocol: 'socks', settings: { address: '127.0.0.1', port: dialPort, ...(secret ? { user: USER, pass: secret } : {}) } });
  return {
    // Xray's "info" reports every connection; the app's normal level needs only its warnings.
    log: { access: 'none', loglevel: { error: 'error', debug: 'debug' }[logLevel] || 'warning' },
    inbounds: servers.map((_, i) => ({ tag: `in-${i}`, listen: '127.0.0.1', port: ports[i], protocol: 'socks', settings: secret ? { auth: 'password', accounts: [{ user: USER, pass: secret }], udp: true } : { auth: 'noauth', udp: true } })),
    outbounds,
    routing: { rules: servers.map((_, i) => ({ inboundTag: [`in-${i}`], outboundTag: `out-${i}` })) },
  };
}

/** One of everything this app generates; a new Xray must accept it before it replaces the old one. */
function sampleConfig() {
  const id = 'bf000d23-0752-40b4-affe-68f7707a9661';
  const key = 'A'.repeat(43);
  const mk = (proto, params) => ({ outbound: buildXray(proto, { server: 'example.com', port: 443, cred: id, params }) });
  const servers = [
    mk('vless', { type: 'xhttp', security: 'reality', pbk: key, sid: 'ab', path: '/x', extra: '{"xPaddingBytes":"100-1000","downloadSettings":{"address":"b.com","port":443,"network":"xhttp","security":"tls","tlsSettings":{"serverName":"b.com"},"xhttpSettings":{"path":"/x"}}}' }),
    mk('vless', { type: 'tcp', encryption: `mlkem768x25519plus.native.0rtt.${key}` }),
    mk('vmess', { type: 'kcp', seed: 's', headerType: 'wechat-video' }), mk('trojan', { type: 'xhttp', security: 'tls', alpn: 'h3' }),
    mk('vless', { type: 'grpc', encryption: `mlkem768x25519plus.native.0rtt.${key}` }), mk('vless', { type: 'ws', encryption: `mlkem768x25519plus.native.0rtt.${key}` }),
  ];
  return buildXrayConfig({ servers, ports: servers.map((_, i) => 20001 + i), dialPort: 20000, fragment: 'tcp' });
}

const isXray = (s) => s.outbound?.engine === 'xray';

/** Every host name Xray will dial for this server. */
function xrayHosts(o) {
  const hosts = [o.server];
  eachDownload(o.xray.streamSettings.xhttpSettings?.extra, (d) => { if (d.address) hosts.push(d.address); });
  return hosts;
}

module.exports = { needsXray, buildXray, buildXrayConfig, sampleConfig, isXray, xrayHosts, Unsupported, USER };
