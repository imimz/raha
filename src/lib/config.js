'use strict';
// Builds a complete sing-box 1.14 configuration from the app's settings.
const net = require('net');
const path = require('path');
const { appRules, cleanRule, related, relatedIps, split, wanted } = require('./sites');
const { EVERY } = require('./services');
const { isXray, xrayHosts, buildXrayConfig, USER } = require('./xray');

const DNS_REMOTE = {
  cloudflare: { label: 'Cloudflare', url: 'https://1.1.1.1/dns-query' },
  google: { label: 'Google', url: 'https://8.8.8.8/dns-query' },
  quad9: { label: 'Quad9 (ضد بدافزار)', url: 'https://9.9.9.9/dns-query' },
  adguard: { label: 'AdGuard (ضد تبلیغ)', url: 'https://94.140.14.14/dns-query' },
};
const DNS_DIRECT = {
  system: { label: 'DNS خود سیستم', url: 'local' },
  shecan: { label: 'شکن', url: 'udp://178.22.122.100' },
  electro: { label: 'الکترو', url: 'udp://78.157.42.100' },
  radar: { label: 'رادار گیم', url: 'udp://10.202.10.10' },
  d403: { label: '۴۰۳ آنلاین', url: 'udp://10.202.10.202' },
  cloudflare: { label: 'Cloudflare', url: 'udp://1.1.1.1' },
  google: { label: 'Google', url: 'udp://8.8.8.8' },
};

// Choices of the DNS-only mode: the public encrypted ones plus the Iranian ones.
const DNS_ALL = Object.fromEntries([
  ...['shecan', 'electro', 'radar', 'd403'].map((k) => [k, DNS_DIRECT[k]]), ...Object.entries(DNS_REMOTE),
]);

const DEFAULTS = {
  mode: 'proxy',            // tun | proxy | dns
  appMode: 'all',           // all | only | except
  apps: [],                 // { id, name, path, folder }
  selected: '',             // server id, 'auto' or 'warp'
  // The proxy section: a port of its own, with servers of its own, whatever the VPN is doing.
  mixedPort: 2080,
  keepAlive: true,
  poolMode: 'fastest',      // fastest | load | stable | spread | main
  poolMain: '',             // server id for 'main'
  allowLan: false,
  lanPassword: '',          // other devices sign in with it; without one the port is not opened to them
  tunStack: 'mixed',
  mtu: 1500,
  strictRoute: true,
  ipv6: false,
  dnsRemote: 'cloudflare', dnsRemoteCustom: '',
  dnsDirect: 'system', dnsDirectCustom: '',
  dnsMode: 'shecan', dnsModeCustom: '',   // resolver of the DNS-only mode
  fakeIp: false,
  bypassIran: true,
  blockAds: false,
  blockQuic: false,
  fragment: 'off',          // off | record | tcp
  mux: false,
  rules: [],                // { id, type, value, action, enabled }
  sitesViaProxy: true,      // browsers open "through a server" sites by the proxy section while the VPN is off
  proxyApps: [],            // well-known programs that use the proxy section without the VPN; ids in lib/sites.js
  warpMode: 'off',          // off | before | after
  warpEndpoint: '',
  testUrl: 'https://www.gstatic.com/generate_204',
  autoReconnect: true,
  killSwitch: false,
  autoConnect: false,
  launchAtLogin: false,
  startHidden: false,
  closeToTray: true,
  subInterval: 12, updateCheck: true,          // hours, 0 = off
  theme: 'dark',
  logLevel: 'info',
};

const RULE_TYPES = ['domain', 'domain_suffix', 'domain_keyword', 'ip_cidr', 'port', 'process_name'];

// sing-box has no load balancer. But it can pick a group by the port a connection comes from, and
// what a group points at can be changed while it runs. So connections are dealt over this many
// groups ("slots"), and lib/pool.js decides which server each slot uses.
const SLOTS = 16;
const slotCount = (servers) => (servers.length > 1 ? SLOTS : 1);
// Programs get their ports in sequence or in even numbers; the multiplication mixes them.
const slotPorts = (count) => {
  const out = Array.from({ length: count }, () => []);
  for (let p = 1; p < 65536; p++) out[((p * 40503) >>> 4) % count].push(p);
  return out;
};

const isIp = (h) => net.isIP(h) !== 0;

function parseDns(url, tag) {
  if (url === 'local') return { type: 'local', tag };
  const text = /:\/\//.test(url) ? url : `udp://${url}`;
  let u;
  try { u = new URL(text.replace(/^[a-z0-9]+:/i, 'http:')); } catch { throw new Error(`نشانی DNS نامعتبر است: ${url}`); }
  const scheme = text.split('://')[0].toLowerCase();
  const type = { udp: 'udp', tcp: 'tcp', tls: 'tls', https: 'https', h3: 'h3', quic: 'quic' }[scheme];
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!type || !host) throw new Error(`نشانی DNS نامعتبر است: ${url}`);
  const s = { type, tag, server: host };
  if (u.port) s.server_port = Number(u.port);
  if ((type === 'https' || type === 'h3') && u.pathname && u.pathname !== '/') s.path = u.pathname;
  return s;
}

const dnsUrl = (table, key, custom) => (key === 'custom' ? (custom || '').trim() : table[key]?.url) || Object.values(table)[0].url;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Windows paths are case-insensitive, so apps are matched by regex, not by exact path. */
function appRegex(app) {
  const p = path.win32.normalize(app.path);
  if (!app.folder) return `(?i)^${escapeRe(p)}$`;
  const dir = /\.exe$/i.test(p) ? path.win32.dirname(p) : p.replace(/\\+$/, '');
  return `(?i)^${escapeRe(dir)}\\\\`;
}

function userRule(raw) {
  const r = cleanRule(raw);
  const values = [...split(r.value), ...related(r)];
  if (!values.length || !RULE_TYPES.includes(r.type)) return null;
  const rule = {};
  if (r.type === 'port') {
    const ports = values.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 65536);
    if (!ports.length) return null;
    rule.port = ports;
  } else if (r.type === 'process_name') {
    rule.process_path_regex = values.map((v) => `(?i)\\\\${escapeRe(v)}$`);
  } else {
    rule[r.type] = values;
    const ips = relatedIps(r);
    if (ips.length) rule.ip_cidr = ips; // the core takes a name or an address as a match
  }
  return rule;
}

// The app's own ports are not for other programs: through them one could look around the app list
// or find out the server's address.
const login = (password) => [{ username: USER, password }];

/**
 * Connects sing-box to an Xray process: each Xray-only server becomes a local SOCKS outbound,
 * and Xray dials out through "xray-dial", so sing-box alone decides the way to the server
 * (past the tunnel, or over WARP) and resolves its name.
 */
function bridge(servers, runtime, s) {
  const list = servers.filter(isXray);
  const secret = runtime.clashSecret;
  return {
    outbound: (srv) => (isXray(srv)
      ? { type: 'socks', server: '127.0.0.1', server_port: runtime.xrayPorts[list.indexOf(srv)], version: '5', username: USER, password: secret }
      : tuneOutbound(srv.outbound, s)),
    inbound: list.length ? [{ type: 'mixed', tag: 'xray-dial', listen: '127.0.0.1', listen_port: runtime.dialPort, users: login(secret) }] : [],
    rule: (outbound) => (list.length ? [{ inbound: 'xray-dial', outbound }] : []),
    xray: list.length ? buildXrayConfig({ servers: list, ports: runtime.xrayPorts, dialPort: runtime.dialPort, secret, fragment: s.fragment, logLevel: s.logLevel }) : null,
  };
}

// Fields of a server that act on this computer: files, network cards, other outbounds. A subscription
// may contain whole sing-box outbounds, so its author would otherwise get to choose them.
const LOCAL = /_(path|directory|file)$|^(bind_\w+|inet[46]_bind_address|routing_mark|netns|detour|domain_resolver|domain_strategy|(fallback_)?network_(strategy|type)|engine|xray)$/;
function withoutLocal(v) {
  if (Array.isArray(v)) return v.map(withoutLocal);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !LOCAL.test(k)).map(([k, x]) => [k, withoutLocal(x)]));
}

// Browser fingerprints sing-box knows. Links made for Xray use others too, and the core would refuse to start.
const FINGERPRINTS = ['chrome', 'firefox', 'edge', 'safari', '360', 'qq', 'ios', 'android', 'random', 'randomized'];
// Over TLS sing-box reads "auto" as "zero", no encryption inside, and new Xray servers hang up on that.
// The client chooses and every server knows these two, so nothing is left to "auto".
const VMESS_CIPHERS = { 'chacha20-poly1305': 'chacha20-poly1305', 'chacha20-ietf-poly1305': 'chacha20-poly1305' };

/** Apply global TLS and mux options to a cleaned copy of the server's outbound. */
function tuneOutbound(src, settings) {
  const o = withoutLocal(src);
  if (o.type === 'wireguard') { delete o.system; delete o.name; delete o.listen_port; }
  if (o.tls?.utls && !FINGERPRINTS.includes(o.tls.utls.fingerprint)) o.tls.utls.fingerprint = 'chrome';
  if (o.type === 'vmess') o.security = VMESS_CIPHERS[o.security] || 'aes-128-gcm';
  const quic = ['hysteria', 'hysteria2', 'tuic', 'wireguard', 'naive'].includes(o.type);
  if (o.tls?.enabled && !quic) {
    if (settings.fragment === 'record') o.tls.record_fragment = true;
    if (settings.fragment === 'tcp') o.tls.fragment = true;
  }
  // Mux cannot be combined with XTLS Vision and brings nothing to gRPC/H2.
  if (settings.mux && ['vless', 'vmess', 'trojan', 'shadowsocks'].includes(o.type) && !o.flow
    && !['grpc', 'http', 'quic'].includes(o.transport?.type) && !o.plugin) {
    o.multiplex = { enabled: true, protocol: 'h2mux', max_connections: 4, min_streams: 4, padding: true };
  }
  return o;
}

function warpEndpoint(account, endpoint, tag, detour) {
  const m = /^\[?(.+?)\]?:(\d+)$/.exec(endpoint || account.endpoint || 'engage.cloudflareclient.com:2408');
  if (!m) throw new Error('نشانی Endpoint وارپ نامعتبر است');
  const ep = {
    type: 'wireguard', tag, mtu: 1280, address: account.addresses, private_key: account.privateKey,
    peers: [{
      address: m[1], port: Number(m[2]), public_key: account.peerKey,
      allowed_ips: ['0.0.0.0/0', '::/0'], persistent_keepalive_interval: 25,
      reserved: account.reserved || [0, 0, 0],
    }],
  };
  if (detour) ep.detour = detour;
  return ep;
}

/**
 * @param {object} o
 * @param {object} o.settings   merged with DEFAULTS; the mode "pool" builds the proxy section
 * @param {object[]} o.servers  servers to use; more than one builds a url-test group, or the slots of the pool
 * @param {object} [o.warp]     WARP account
 * @param {object} o.runtime    { clashPort, clashSecret, probePort, directProbePort, cachePath, ruleFiles, corePath,
 *                                xrayPath, xrayPorts, dialPort } — the last three only matter for Xray servers
 * @returns {{config: object, xray: object|null, exit: string, final: string}}
 */
function buildConfig({ settings, servers = [], warp, runtime }) {
  const s = { ...DEFAULTS, ...settings };
  const dnsOnly = s.mode === 'dns';
  const pool = s.mode === 'pool';
  const tun = s.mode === 'tun' || dnsOnly;
  const outbounds = [{ type: 'direct', tag: 'direct' }];
  const endpoints = [];
  const resolveDirect = new Set();
  let exit = 'direct';
  let link = bridge([], runtime, s);

  const useWarpAlone = !dnsOnly && !pool && s.selected === 'warp';
  // One WARP account cannot be the exit of two cores at once, so as an exit it belongs to the VPN.
  const warpMode = dnsOnly || useWarpAlone || (pool && s.warpMode === 'after') ? 'off' : s.warpMode;
  if ((useWarpAlone || warpMode !== 'off') && !warp) throw new Error('اول باید حساب WARP ساخته شود');

  if (!dnsOnly) {
    if (useWarpAlone) {
      endpoints.push(warpEndpoint(warp, s.warpEndpoint, 'proxy'));
    } else {
      if (!servers.length) throw new Error('هنوز سروری انتخاب نشده است');
      if (warpMode === 'before') endpoints.push(warpEndpoint(warp, s.warpEndpoint, 'warp'));
      link = bridge(servers, runtime, s);
      const tags = servers.map((_, i) => (servers.length === 1 && !pool ? 'proxy' : `server-${i}`));
      servers.forEach((srv, i) => {
        const out = { ...link.outbound(srv), tag: tags[i] };
        if (warpMode === 'before' && !isXray(srv)) out.detour = 'warp';
        for (const h of isXray(srv) ? xrayHosts(srv.outbound) : out.type === 'wireguard' ? out.peers.map((x) => x.address) : [out.server]) {
          if (h && !isIp(h)) resolveDirect.add(h);
        }
        (out.type === 'wireguard' ? endpoints : outbounds).push(out);
      });
      if (pool) {
        for (let i = 0; i < slotCount(servers); i++) outbounds.push({ type: 'selector', tag: `slot-${i}`, outbounds: tags, interrupt_exist_connections: false });
        outbounds.push({ type: 'selector', tag: 'pool-dns', outbounds: tags, interrupt_exist_connections: true });
      } else if (servers.length > 1) {
        outbounds.push({ type: 'urltest', tag: 'proxy', outbounds: tags, url: s.testUrl, interval: '3m', tolerance: 80 });
      }
    }
    exit = pool ? 'slot-0' : 'proxy';
    if (warpMode === 'after') {
      endpoints.push(warpEndpoint(warp, s.warpEndpoint, 'warp', 'proxy'));
      exit = 'warp';
    }
    for (const e of endpoints) for (const p of e.peers) if (!isIp(p.address)) resolveDirect.add(p.address);
  }

  // Which way does unmatched traffic go?
  const appMode = dnsOnly || pool || !s.apps.length ? 'all' : s.appMode;
  // On the phone the tunnel can be for the user's own sites only (siteMode). Without any there would be nothing left to it.
  const sitesOnly = !dnsOnly && !pool && s.siteMode === 'only' && s.rules.some((r) => r.enabled !== false && r.action === 'proxy' && userRule(r));
  const final = dnsOnly || appMode === 'only' || sitesOnly ? 'direct' : exit;
  const appRule = appMode === 'all' ? null : { process_path_regex: s.apps.map(appRegex) };

  // --- rule files -----------------------------------------------------------
  const ruleSets = [];
  const have = (tag) => {
    const file = runtime.ruleFiles?.[tag];
    if (!file) return false;
    if (!ruleSets.some((r) => r.tag === tag)) ruleSets.push({ type: 'local', tag, format: 'binary', path: file });
    return true;
  };
  const slots = pool ? slotPorts(slotCount(servers)) : [];
  if (slots.length > 1) slots.forEach((source_port, i) => ruleSets.push({ type: 'inline', tag: `slot-${i}`, rules: [{ source_port }] }));
  /** Rules that send what matches out through the tunnel. */
  const toExit = (match) => (slots.length > 1
    ? slots.map((_, i) => ({ type: 'logical', mode: 'and', rules: [match, { rule_set: `slot-${i}` }], outbound: `slot-${i}` }))
    : [{ ...match, outbound: exit }]);
  // What the well-known programs bring must leave through a server whatever the lists of Iranian sites say.
  // The proxy section always knows all of them, so that switching a program on or off does not restart it.
  const viaServer = pool ? EVERY : !tun && !dnsOnly ? wanted(appRules(s.proxyApps)).suffix : [];
  if (viaServer.length) ruleSets.push({ type: 'inline', tag: 'services', rules: [{ domain_suffix: viaServer }] });
  const iranSets = !dnsOnly && s.bypassIran ? ['geosite-ir', 'geoip-ir'].filter(have) : [];
  const ads = s.blockAds && have('ads');

  // --- DNS --------------------------------------------------------------------
  const dnsDirect = parseDns(dnsUrl(DNS_DIRECT, s.dnsDirect, s.dnsDirectCustom), 'dns-direct');
  const dnsRemote = parseDns(dnsOnly
    ? dnsUrl(DNS_ALL, s.dnsMode, s.dnsModeCustom)
    : dnsUrl(DNS_REMOTE, s.dnsRemote, s.dnsRemoteCustom), 'dns-remote');
  if (exit !== 'direct') dnsRemote.detour = pool ? 'pool-dns' : exit;
  const dnsServers = [dnsRemote, dnsDirect];
  for (const d of dnsServers) {
    if (d.server && !isIp(d.server)) { d.domain_resolver = 'dns-boot'; resolveDirect.add(d.server); }
  }
  if (resolveDirect.size && dnsDirect.server && !isIp(dnsDirect.server)) {
    dnsServers.push({ type: 'local', tag: 'dns-boot' });
  } else {
    for (const d of dnsServers) if (d.domain_resolver) d.domain_resolver = 'dns-direct';
  }
  const dnsRules = [];
  if (resolveDirect.size) dnsRules.push({ domain: [...resolveDirect], server: 'dns-direct' });
  if (ads) dnsRules.push({ rule_set: 'ads', action: 'reject' });
  dnsRules.push({ domain_suffix: ['lan', 'local', 'localdomain', 'home.arpa'], server: 'dns-direct' });

  // In "only these apps" mode Windows resolves names for every app in one shared
  // service, so DNS cannot be split by app. Fake IPs keep the real domain attached
  // to each connection, and each path then resolves it on its own side.
  const fake = tun && !dnsOnly && (s.fakeIp || appMode !== 'all');

  // WireGuard needs an IP, and would otherwise look names up on the direct side.
  const exitIsWg = endpoints.some((e) => e.tag === exit)
    || (exit === 'proxy' && servers.some((x) => x.outbound?.type === 'wireguard'));
  const viaRemoteDns = (match) => (exitIsWg && final === 'direct' ? [{ ...match, action: 'resolve', server: 'dns-remote' }] : []);

  const customDns = { direct: [], proxy: [] };
  const custom = [];
  for (const r of s.rules) {
    if (r.enabled === false) continue;
    const m = userRule(r);
    if (!m) continue;
    if (r.action === 'block') custom.push({ ...m, action: 'reject' });
    else {
      if (sitesOnly && r.action === 'proxy') custom.push(...viaRemoteDns(m));
      custom.push(...(r.action === 'proxy' ? toExit(m) : [{ ...m, outbound: 'direct' }]));
      const { ip_cidr, ...names } = m;
      if (/^domain/.test(r.type)) customDns[r.action === 'proxy' ? 'proxy' : 'direct'].push(names);
    }
  }
  if (!dnsOnly) {
    if (fake) {
      // Connectivity checks and STUN-like names must see real addresses.
      dnsRules.push({ domain_suffix: ['msftconnecttest.com', 'msftncsi.com'], server: 'dns-direct' });
      dnsServers.push({ type: 'fakeip', tag: 'dns-fake', inet4_range: '198.18.0.0/15', inet6_range: 'fc00::/18' });
      dnsRules.push({ query_type: ['A', 'AAAA'], server: 'dns-fake' });
    } else if (sitesOnly && customDns.proxy.length) {
      // The chosen sites get made-up addresses, so that a connection to one is known even if it does not say its name.
      // No HTTPS records for them: with those a browser may hide the name (ECH) and go to a real address.
      dnsServers.push({ type: 'fakeip', tag: 'dns-fake', inet4_range: '198.18.0.0/15', inet6_range: 'fc00::/18' });
      for (const m of customDns.proxy) dnsRules.push({ ...m, query_type: ['A', 'AAAA'], server: 'dns-fake' }, { ...m, query_type: ['HTTPS'], action: 'predefined', rcode: 'NOERROR' });
    }
    for (const m of customDns.direct) dnsRules.push({ ...m, server: 'dns-direct' });
    for (const m of customDns.proxy) dnsRules.push({ ...m, server: 'dns-remote' });
    if (viaServer.length) dnsRules.push({ rule_set: 'services', server: 'dns-remote' });
    if (s.bypassIran) {
      dnsRules.push({ domain_suffix: ['ir'], server: 'dns-direct' });
      if (iranSets.includes('geosite-ir')) dnsRules.push({ rule_set: 'geosite-ir', server: 'dns-direct' });
    }
  }

  // --- routing -----------------------------------------------------------------
  const lan = pool && s.allowLan && !!s.lanPassword;
  const rules = link.rule(warpMode === 'before' ? 'warp' : 'direct');
  if (runtime.probePort) rules.push(...viaRemoteDns({ inbound: 'probe-in' }));
  if (runtime.probePort) {
    // In the pool the user name of the probe picks the server to measure.
    if (pool) servers.forEach((_, i) => rules.push({ inbound: 'probe-in', auth_user: [`t${i}`], outbound: `server-${i}` }));
    else rules.push({ inbound: 'probe-in', outbound: exit });
  }
  if (runtime.directProbePort) rules.push({ inbound: 'probe-direct', outbound: 'direct' });
  rules.push({ action: 'sniff' });
  rules.push({ type: 'logical', mode: 'or', rules: [{ protocol: 'dns' }, { port: 53 }], action: 'hijack-dns' });
  // The core's own helper processes (latency tests) must never loop through the tunnel.
  const own = [runtime.corePath, runtime.xrayPath].filter(Boolean).map((p) => `(?i)^${escapeRe(path.win32.normalize(p))}$`);
  if (tun && own.length) rules.push({ process_path_regex: own, outbound: 'direct' });
  if (lan) {
    // Never for the internet at large, and no way into what listens on this computer only.
    rules.push({ type: 'logical', mode: 'and', rules: [{ inbound: 'lan-in' }, { source_ip_is_private: true, invert: true }], action: 'reject' });
    rules.push({ inbound: 'lan-in', ip_cidr: ['127.0.0.0/8', '0.0.0.0/8', '::1/128'], action: 'reject' });
  }
  rules.push({ ip_is_private: true, outbound: 'direct' });
  rules.push(...custom);
  if (ads) rules.push({ rule_set: 'ads', action: 'reject' });
  if (viaServer.length) rules.push(...toExit({ rule_set: 'services' }));
  if (!dnsOnly) {
    if (s.blockQuic) {
      rules.push(appMode === 'only'
        ? { type: 'logical', mode: 'and', rules: [appRule, { network: 'udp', port: 443 }], action: 'reject' }
        : { network: 'udp', port: 443, action: 'reject' });
    }
    if (appRule && appMode === 'only') rules.push(...viaRemoteDns(appRule));
    if (appRule) rules.push({ ...appRule, outbound: appMode === 'only' ? exit : 'direct' });
    if (s.bypassIran && final !== 'direct') {
      rules.push({ domain_suffix: ['ir'], outbound: 'direct' });
      for (const t of iranSets) rules.push({ rule_set: t, outbound: 'direct' });
    }
    if (slots.length > 1) slots.forEach((_, i) => rules.push({ rule_set: `slot-${i}`, outbound: `slot-${i}` }));
  }

  // --- inbounds -----------------------------------------------------------------
  const inbounds = [...link.inbound];
  if (tun) {
    inbounds.push({
      type: 'tun', tag: 'tun-in', interface_name: 'Raha',
      address: s.ipv6 ? ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'] : ['172.19.0.1/30'],
      mtu: Number(s.mtu) || 1500, auto_route: true, strict_route: !!s.strictRoute, stack: s.tunStack,
    });
  }
  if (pool) {
    inbounds.push({ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: Number(s.mixedPort) });
    // The same port number for other devices. Windows hands connections to 127.0.0.1 to the inbound above.
    if (lan) inbounds.push({ type: 'mixed', tag: 'lan-in', listen: '0.0.0.0', listen_port: Number(s.mixedPort), users: login(s.lanPassword) });
  }
  if (!pool && !dnsOnly && runtime.systemPort) {
    // Where the Windows proxy setting points. This traffic follows the app list.
    inbounds.push({ type: 'mixed', tag: 'system-in', listen: '127.0.0.1', listen_port: runtime.systemPort });
  }
  if (runtime.probePort) inbounds.push({ type: 'mixed', tag: 'probe-in', listen: '127.0.0.1', listen_port: runtime.probePort, users: pool ? servers.map((_, i) => ({ username: `t${i}`, password: runtime.clashSecret })) : login(runtime.clashSecret) });
  if (runtime.directProbePort) inbounds.push({ type: 'mixed', tag: 'probe-direct', listen: '127.0.0.1', listen_port: runtime.directProbePort, users: login(runtime.clashSecret) });

  const cfg = {
    log: { level: s.logLevel, timestamp: true },
    dns: {
      servers: dnsServers, rules: dnsRules,
      final: final === 'direct' && !dnsOnly ? 'dns-direct' : 'dns-remote',
      strategy: s.ipv6 ? 'prefer_ipv4' : 'ipv4_only',
    },
    inbounds, outbounds, endpoints,
    route: {
      // Binding to the physical NIC is what prevents a loop under TUN; without TUN the OS routes decide.
      rules, final, auto_detect_interface: tun, find_process: true,
      default_domain_resolver: { server: 'dns-direct' },
    },
    experimental: {
      clash_api: { external_controller: `127.0.0.1:${runtime.clashPort}`, secret: runtime.clashSecret },
    },
  };
  if (ruleSets.length) cfg.route.rule_set = ruleSets;
  if (runtime.cachePath) cfg.experimental.cache_file = { enabled: true, path: runtime.cachePath, store_fakeip: fake };
  return { config: cfg, xray: link.xray, exit, final };
}

/**
 * Minimal config for measuring latency of many servers at once: one local port,
 * where the proxy user name (t0, t1, …) selects the server.
 * @returns {{config: object, xray: object|null}}
 */
function buildTestConfig({ settings, servers, runtime }) {
  const s = { ...DEFAULTS, ...settings };
  const outbounds = [{ type: 'direct', tag: 'direct' }];
  const endpoints = [];
  const link = bridge(servers, runtime, s);
  servers.forEach((srv, i) => {
    const o = { ...link.outbound(srv), tag: `t${i}` };
    (o.type === 'wireguard' ? endpoints : outbounds).push(o);
  });
  const config = {
    log: { level: 'error' },
    dns: { servers: [parseDns(dnsUrl(DNS_DIRECT, s.dnsDirect, s.dnsDirectCustom), 'dns-direct')].map((d) => (d.server && !isIp(d.server) ? { type: 'local', tag: 'dns-direct' } : d)), strategy: s.ipv6 ? 'prefer_ipv4' : 'ipv4_only' },
    outbounds, endpoints,
    inbounds: [...link.inbound, { type: 'mixed', tag: 'test-in', listen: '127.0.0.1', listen_port: runtime.probePort, users: servers.map((_, i) => ({ username: `t${i}`, password: runtime.clashSecret })) }],
    route: {
      rules: [...link.rule('direct'), ...servers.map((_, i) => ({ auth_user: [`t${i}`], outbound: `t${i}` }))],
      default_domain_resolver: { server: 'dns-direct' },
    },
    experimental: { clash_api: { external_controller: `127.0.0.1:${runtime.clashPort}`, secret: runtime.clashSecret } },
  };
  return { config, xray: link.xray };
}

module.exports = { slotCount, buildConfig, buildTestConfig, parseDns, appRegex, DEFAULTS, DNS_REMOTE, DNS_DIRECT, DNS_ALL, RULE_TYPES, USER };
