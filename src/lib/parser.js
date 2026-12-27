'use strict';
// Turns share links, WireGuard .conf files, sing-box JSON and subscription
// bodies into a flat list of servers: { name, type, server, port, outbound, raw }.
// `outbound` is a sing-box 1.14 outbound (or a wireguard endpoint) without a tag,
// or, for what only Xray can speak, an entry made by xray.js (engine: 'xray').

const { needsXray, buildXray, Unsupported } = require('./xray');
const { tr } = require('./lang');

const SCHEMES = /^(vmess|vless|trojan|ss|hysteria2|hy2|hysteria|tuic|wireguard|wg|anytls|socks5?|naive\+https):\/\//i;

function b64decode(s) {
  const clean = String(s).trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!clean || /[^A-Za-z0-9+/=]/.test(clean)) return null;
  return Buffer.from(clean, 'base64').toString('utf8');
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

function port(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(tr('پورت نامعتبر است'));
  return n;
}

const truthy = (v) => v === true || v === 1 || v === '1' || v === 'true';
const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);

// scheme://userinfo@host:port/path?query#name — parsed by hand, because the URL
// class mangles userinfo and rejects port ranges such as 443,20000-30000.
function splitLink(link) {
  const m = /^([a-z0-9+]+):\/\/([^#]*)(?:#(.*))?$/is.exec(link.trim());
  if (!m) throw new Error(tr('لینک قابل خواندن نیست'));
  let body = m[2];
  const q = body.indexOf('?');
  const params = {};
  if (q >= 0) {
    for (const part of body.slice(q + 1).split('&')) {
      const i = part.indexOf('=');
      if (i <= 0) continue;
      const key = part.slice(0, i);
      // Panels written in Python send the spaces of these JSON values as '+'.
      const value = ['extra', 'fm'].includes(key) ? part.slice(i + 1).replace(/\+/g, ' ') : part.slice(i + 1);
      params[key] = safeDecode(value);
    }
    body = body.slice(0, q);
  }
  const at = body.lastIndexOf('@');
  const user = at >= 0 ? body.slice(0, at) : '';
  const hostport = (at >= 0 ? body.slice(at + 1) : body).replace(/\/.*$/s, '');
  const hp = /^(\[[^\]]+\]|[^:]*)(?::(.+))?$/.exec(hostport) || [];
  return {
    scheme: m[1].toLowerCase(),
    body, user, params,
    host: (hp[1] || '').replace(/^\[|\]$/g, ''),
    portText: hp[2] || '',
    name: m[3] ? safeDecode(m[3]).trim() : '',
  };
}

function buildTls({ security, sni, host, fp, alpn, pbk, sid, insecure, server }, quic = false) {
  if (!quic && security !== 'tls' && security !== 'reality') return undefined;
  const tls = { enabled: true };
  const name = sni || host || server;
  if (name) tls.server_name = name;
  if (truthy(insecure)) tls.insecure = true;
  const a = list(alpn);
  if (a.length) tls.alpn = a;
  if (security === 'reality') {
    if (!pbk) throw new Error(tr('کلید عمومی Reality در لینک نیست'));
    tls.reality = { enabled: true, public_key: pbk, short_id: sid || '' };
    tls.utls = { enabled: true, fingerprint: fp || 'chrome' };
  } else if (fp && fp !== 'none' && !quic) {
    tls.utls = { enabled: true, fingerprint: fp };
  }
  return tls;
}

function buildTransport(net, p) {
  const kind = (net || 'tcp').toLowerCase();
  const path = p.path || '/';
  switch (kind) {
    case 'tcp':
    case 'raw':
      if (p.headerType === 'http') {
        return { type: 'http', host: list(p.host), path: list(path)[0] || '/', method: 'GET' };
      }
      return undefined;
    case 'ws': {
      const t = { type: 'ws', path };
      const ed = /[?&]ed=(\d+)/.exec(path);
      if (ed) {
        t.path = path.replace(/[?&]ed=\d+/, '') || '/';
        t.max_early_data = Number(ed[1]);
        t.early_data_header_name = 'Sec-WebSocket-Protocol';
      }
      if (p.host) t.headers = { Host: p.host };
      return t;
    }
    case 'grpc':
    case 'gun':
      return { type: 'grpc', service_name: p.serviceName || p.path || '' };
    case 'h2':
    case 'http':
      return { type: 'http', host: list(p.host), path };
    case 'httpupgrade': {
      const t = { type: 'httpupgrade', path: path.replace(/[?&]ed=\d+/, '') || '/' };
      if (p.host) t.host = p.host;
      return t;
    }
    case 'quic':
      return { type: 'quic' };
    default:
      throw new Unsupported(tr`ترابرد ${kind} پشتیبانی نمی‌شود`);
  }
}

const tidy = (o) => {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
};

function parseVmess(link) {
  const encoded = link.replace(/^vmess:\/\//i, '').split('#')[0];
  let j = null;
  try { j = JSON.parse(b64decode(encoded)); } catch { /* not the base64 JSON form */ }
  if (!j) return parseVlessLike(link, 'vmess');
  const net = j.net || 'tcp';
  const p = {
    host: j.host, path: j.path, serviceName: j.path,
    headerType: net === 'tcp' ? j.type : undefined,
  };
  const security = j.tls === true || j.tls === 'tls' ? 'tls' : j.tls === 'reality' ? 'reality' : '';
  // For mKCP this format keeps the seed in "path" and the header in "type"; for XHTTP "type" is the mode.
  const viaXray = () => buildXray('vmess', {
    server: String(j.add || '').trim(), port: port(j.port), cred: j.id,
    params: {
      ...j, type: net, security, headerType: j.type, seed: j.seed || (/kcp/i.test(net) ? j.path : undefined),
      mode: j.mode || (['auto', 'packet-up', 'stream-up', 'stream-one'].includes(j.type) ? j.type : undefined),
    },
  });
  return {
    name: String(j.ps || '').trim(),
    outbound: () => (needsXray(net, '', j.fm) ? viaXray() : tidy({
      type: 'vmess', server: String(j.add || '').trim(), server_port: port(j.port),
      uuid: j.id, security: j.scy || 'auto', alter_id: Number(j.aid) || 0,
      tls: buildTls({
        security, sni: j.sni, host: j.host, fp: j.fp, alpn: j.alpn, pbk: j.pbk, sid: j.sid,
        insecure: j.allowInsecure ?? j.insecure, server: j.add,
      }),
      transport: buildTransport(net, p),
    })),
    server: j.add, port: j.port, type: 'vmess',
  };
}

function parseVlessLike(link, type) {
  const u = splitLink(link);
  const p = u.params;
  const security = p.security || (type === 'trojan' ? 'tls' : '');
  const cred = safeDecode(u.user);
  return {
    name: u.name, type, server: u.host, port: u.portText,
    outbound: () => {
      if (!cred) throw new Error(tr('شناسه‌ی کاربری در لینک نیست'));
      if (needsXray(p.type, type === 'vless' ? p.encryption : '', p.fm, security === 'tls' && (p.pcs || p.vcn || p.ech))) {
        return buildXray(type, { server: u.host, port: port(u.portText || 443), cred, params: { ...p, security, scy: p.encryption } });
      }
      const out = { type, server: u.host, server_port: port(u.portText || 443) };
      if (type === 'trojan') out.password = cred; else out.uuid = cred;
      if (type === 'vless' && p.flow) out.flow = p.flow.replace(/-udp443$/, '');
      if (type === 'vmess') { out.security = p.encryption || 'auto'; out.alter_id = 0; }
      out.tls = buildTls({
        security, sni: p.sni || p.peer, host: p.host, fp: p.fp, alpn: p.alpn, pbk: p.pbk, sid: p.sid,
        insecure: p.allowInsecure ?? p.insecure, server: u.host,
      });
      out.transport = buildTransport(p.type, p);
      return tidy(out);
    },
  };
}

function parseSS(link) {
  const u = splitLink(link);
  let { user, host, portText } = u;
  if (!user) {
    // Legacy form: ss://base64(method:password@host:port)
    const dec = b64decode(u.body.replace(/\/$/, ''));
    const m = dec && /^(.*)@(\[[^\]]+\]|[^:@]+):(\d+)$/s.exec(dec);
    if (!m) throw new Error(tr('لینک Shadowsocks قابل خواندن نیست'));
    [, user, host, portText] = m;
    host = host.replace(/^\[|\]$/g, '');
  } else {
    user = safeDecode(user);
    if (!user.includes(':')) user = b64decode(user) || '';
  }
  const i = user.indexOf(':');
  return {
    name: u.name, type: 'shadowsocks', server: host, port: portText,
    outbound: () => {
      if (i < 1) throw new Error(tr('روش رمزنگاری Shadowsocks در لینک نیست'));
      const out = {
        type: 'shadowsocks', server: host, server_port: port(portText),
        method: user.slice(0, i).toLowerCase(), password: user.slice(i + 1),
      };
      if (out.method === 'chacha20-poly1305') out.method = 'chacha20-ietf-poly1305';
      if (u.params.plugin) {
        const [name, ...opts] = u.params.plugin.split(';');
        const plugin = name === 'simple-obfs' ? 'obfs-local' : name;
        if (!['obfs-local', 'v2ray-plugin'].includes(plugin)) {
          throw new Unsupported(tr`افزونه‌ی ${name} پشتیبانی نمی‌شود`);
        }
        out.plugin = plugin;
        out.plugin_opts = opts.join(';');
      }
      return out;
    },
  };
}

function parseHy2(link) {
  const u = splitLink(link);
  const p = u.params;
  return {
    name: u.name, type: 'hysteria2', server: u.host, port: u.portText,
    outbound: () => {
      const out = { type: 'hysteria2', server: u.host };
      const ranges = [...list(u.portText), ...list(p.mport)];
      if (ranges.length > 1 || /-/.test(ranges[0] || '')) {
        out.server_ports = ranges.map((r) => {
          const [a, b] = r.split('-');
          return `${port(a)}:${port(b || a)}`;
        });
      } else {
        out.server_port = port(ranges[0] || 443);
      }
      const auth = safeDecode(u.user) || p.auth;
      if (auth) out.password = auth;
      if (p.obfs && p.obfs !== 'none') {
        if (p.obfs !== 'salamander') throw new Unsupported(tr`مبهم‌سازی ${p.obfs} پشتیبانی نمی‌شود`);
        out.obfs = { type: 'salamander', password: p['obfs-password'] || '' };
      }
      out.tls = buildTls({ sni: p.sni || p.peer, alpn: p.alpn || 'h3', insecure: p.insecure ?? p.allowInsecure, server: u.host }, true);
      return out;
    },
  };
}

function parseHy1(link) {
  const u = splitLink(link);
  const p = u.params;
  return {
    name: u.name, type: 'hysteria', server: u.host, port: u.portText,
    outbound: () => {
      if (p.protocol && p.protocol !== 'udp') throw new Unsupported(tr`پروتکل ${p.protocol} در Hysteria پشتیبانی نمی‌شود`);
      return tidy({
        type: 'hysteria', server: u.host, server_port: port(u.portText),
        up_mbps: parseInt(p.upmbps, 10) || 20, down_mbps: parseInt(p.downmbps, 10) || 100,
        auth_str: p.auth || safeDecode(u.user) || undefined,
        obfs: p.obfsParam || undefined,
        tls: buildTls({ sni: p.peer || p.sni, alpn: p.alpn || 'hysteria', insecure: p.insecure, server: u.host }, true),
      });
    },
  };
}

function parseTuic(link) {
  const u = splitLink(link);
  const p = u.params;
  return {
    name: u.name, type: 'tuic', server: u.host, port: u.portText,
    outbound: () => {
      const user = safeDecode(u.user);
      const i = user.indexOf(':');
      return tidy({
        type: 'tuic', server: u.host, server_port: port(u.portText || 443),
        uuid: i >= 0 ? user.slice(0, i) : user,
        password: i >= 0 ? user.slice(i + 1) : p.password,
        congestion_control: p.congestion_control || 'bbr',
        udp_relay_mode: p.udp_relay_mode || undefined,
        tls: buildTls({ sni: p.sni, alpn: p.alpn || 'h3', insecure: p.allow_insecure ?? p.allowInsecure ?? p.insecure, server: u.host }, true),
      });
    },
  };
}

function parseAnytls(link) {
  const u = splitLink(link);
  const p = u.params;
  return {
    name: u.name, type: 'anytls', server: u.host, port: u.portText,
    outbound: () => ({
      type: 'anytls', server: u.host, server_port: port(u.portText || 443), password: safeDecode(u.user),
      tls: buildTls({
        security: p.security === 'reality' ? 'reality' : 'tls', sni: p.sni || p.peer, fp: p.fp, alpn: p.alpn,
        pbk: p.pbk, sid: p.sid, insecure: p.insecure ?? p.allowInsecure, server: u.host,
      }),
    }),
  };
}

function parseSocks(link) {
  const u = splitLink(link);
  let user = safeDecode(u.user);
  if (user && !user.includes(':')) user = b64decode(user) || user;
  const i = user.indexOf(':');
  return {
    name: u.name, type: 'socks', server: u.host, port: u.portText,
    outbound: () => tidy({
      type: 'socks', server: u.host, server_port: port(u.portText || 1080), version: '5',
      username: user ? (i >= 0 ? user.slice(0, i) : user) : undefined,
      password: i >= 0 ? user.slice(i + 1) : undefined,
    }),
  };
}

function parseNaive(link) {
  const u = splitLink(link);
  const user = safeDecode(u.user);
  const i = user.indexOf(':');
  return {
    name: u.name, type: 'naive', server: u.host, port: u.portText,
    outbound: () => ({
      type: 'naive', server: u.host, server_port: port(u.portText || 443),
      username: i >= 0 ? user.slice(0, i) : user, password: i >= 0 ? user.slice(i + 1) : '',
      tls: { enabled: true, server_name: u.params.sni || u.host },
    }),
  };
}

const cidr = (a) => (a.includes('/') ? a : `${a}/${a.includes(':') ? 128 : 32}`);

function parseReserved(v) {
  if (!v) return undefined;
  const nums = list(v).map(Number);
  if (nums.length === 3 && nums.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) return nums;
  const raw = Buffer.from(String(v), 'base64');
  return raw.length === 3 ? [...raw] : undefined;
}

function wgEndpoint({ privateKey, addresses, peers, mtu }) {
  if (!privateKey) throw new Error(tr('کلید خصوصی WireGuard وجود ندارد'));
  if (!addresses.length) throw new Error(tr('نشانی WireGuard وجود ندارد'));
  if (!peers.length) throw new Error(tr('بخش Peer در کانفیگ WireGuard نیست'));
  return {
    type: 'wireguard', mtu: Number(mtu) || 1280, address: addresses.map(cidr), private_key: privateKey,
    peers: peers.map((x) => tidy({
      address: x.host, port: port(x.port), public_key: x.publicKey,
      pre_shared_key: x.psk || undefined,
      allowed_ips: x.allowed?.length ? x.allowed.map(cidr) : ['0.0.0.0/0', '::/0'],
      persistent_keepalive_interval: Number(x.keepalive) || undefined,
      reserved: x.reserved,
    })),
  };
}

function parseWgLink(link) {
  const u = splitLink(link);
  const p = Object.fromEntries(Object.entries(u.params).map(([k, v]) => [k.toLowerCase(), v]));
  // In a query string '+' may arrive as a space.
  const key = (v) => (v ? String(v).trim().replace(/ /g, '+') : undefined);
  return {
    name: u.name, type: 'wireguard', server: u.host, port: u.portText,
    outbound: () => wgEndpoint({
      privateKey: key(safeDecode(u.user) || p.privatekey), addresses: list(p.address || p.ip), mtu: p.mtu,
      peers: [{
        host: u.host, port: u.portText, publicKey: key(p.publickey || p.peerpublickey || p.peer_public_key),
        psk: key(p.presharedkey || p.psk), allowed: list(p.allowedips),
        keepalive: p.keepalive || p.persistentkeepalive, reserved: parseReserved(p.reserved),
      }],
    }),
  };
}

function parseWgConf(text, fallbackName = 'WireGuard') {
  const iface = {};
  const peers = [];
  let cur = null;
  let name = '';
  for (const line of text.split(/\r?\n/)) {
    const note = /^\s*#\s*(?:name\s*=\s*)?(.+)$/i.exec(line);
    if (note && !name && !cur) name = note[1].trim();
    const s = line.replace(/[#;].*$/, '').trim();
    if (/^\[interface\]$/i.test(s)) cur = iface;
    else if (/^\[peer\]$/i.test(s)) peers.push(cur = {});
    else if (cur) {
      const i = s.indexOf('=');
      if (i > 0) {
        const k = s.slice(0, i).trim().toLowerCase();
        const v = s.slice(i + 1).trim();
        cur[k] = cur[k] ? `${cur[k]},${v}` : v; // Address and AllowedIPs may repeat
      }
    }
  }
  const mapped = peers.map((x) => {
    const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(x.endpoint || '');
    if (!m) throw new Error(tr('Endpoint در کانفیگ WireGuard نیست'));
    return {
      host: m[1], port: m[2], publicKey: x.publickey, psk: x.presharedkey,
      allowed: list(x.allowedips), keepalive: x.persistentkeepalive, reserved: parseReserved(x.reserved),
    };
  });
  // AmneziaWG obfuscation fields change the wire format; plain WireGuard cannot talk to such a server.
  const amnezia = ['s1', 's2', 'h1', 'h2', 'h3', 'h4'].some((k, i) => iface[k] && iface[k] !== '0' && iface[k] !== String(i - 1));
  return {
    name: name || fallbackName, type: 'wireguard', server: mapped[0]?.host, port: mapped[0]?.port,
    outbound: () => {
      if (amnezia) throw new Unsupported(tr('کانفیگ AmneziaWG پشتیبانی نمی‌شود'));
      return wgEndpoint({ privateKey: iface.privatekey, addresses: list(iface.address), mtu: iface.mtu, peers: mapped });
    },
  };
}

function finish(parsed, raw) {
  const s = { type: parsed.type, raw, server: String(parsed.server || ''), port: String(parsed.port || '') };
  try {
    s.outbound = parsed.outbound();
    if (!s.server) throw new Error(tr('نشانی سرور در لینک نیست'));
  } catch (e) {
    if (!(e instanceof Unsupported)) throw e;
    delete s.outbound;
    s.unsupported = e.message;
  }
  s.name = (parsed.name || `${s.server}:${s.port}`).slice(0, 200);
  return s;
}

function parseLink(link) {
  const l = link.trim();
  const scheme = (/^([a-z0-9+]+):\/\//i.exec(l) || [])[1]?.toLowerCase();
  const parsers = {
    vmess: parseVmess, vless: (x) => parseVlessLike(x, 'vless'), trojan: (x) => parseVlessLike(x, 'trojan'),
    ss: parseSS, hysteria2: parseHy2, hy2: parseHy2, hysteria: parseHy1, tuic: parseTuic,
    wireguard: parseWgLink, wg: parseWgLink, anytls: parseAnytls, socks: parseSocks, socks5: parseSocks,
    'naive+https': parseNaive,
  };
  if (!parsers[scheme]) throw new Error(tr('این نوع لینک شناخته نشد'));
  return finish(parsers[scheme](l), l);
}

// Real servers only. Other sing-box types act on this computer (tailscale joins it to someone's
// network, tor starts a program) or are not servers at all.
const JSON_TYPES = new Set(['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria', 'hysteria2', 'tuic', 'wireguard', 'anytls', 'socks', 'http', 'naive', 'ssh', 'shadowtls']);

function parseSingboxJson(j) {
  const arr = Array.isArray(j) ? j : j.type ? [j] : [...(j.outbounds || []), ...(j.endpoints || [])];
  const out = [];
  for (const o of arr) {
    if (!o || typeof o !== 'object' || !JSON_TYPES.has(o.type)) continue;
    const { tag, detour, domain_resolver, domain_strategy, engine, xray, ...rest } = o;
    const peer = o.type === 'wireguard' ? o.peers?.[0] || {} : null;
    if (o.type === 'wireguard' && !o.peers) continue; // pre-1.11 outbound form
    out.push({
      name: String(tag || o.server || o.type).slice(0, 200), type: o.type, raw: JSON.stringify(rest),
      server: String(peer ? peer.address : o.server || ''), port: String(peer ? peer.port : o.server_port || ''),
      outbound: rest,
    });
  }
  return out;
}

/**
 * Parse anything a user may paste or a subscription may return.
 * @returns {{servers: object[], errors: {line: string, error: string}[]}}
 */
function parseText(input, fallbackName) {
  let text = String(input || '').replace(/^\uFEFF/, '').trim();
  const servers = [];
  const errors = [];
  if (!text) return { servers, errors };

  if (!SCHEMES.test(text) && !text.includes('://')) {
    const dec = b64decode(text);
    if (dec && (dec.includes('://') || /^\s*[[{]/.test(dec))) text = dec.trim();
  }
  if (/^\[interface\]/im.test(text)) {
    return { servers: [finish(parseWgConf(text, fallbackName), text)], errors };
  }
  if (/^[[{]/.test(text)) {
    try { return { servers: parseSingboxJson(JSON.parse(text)), errors }; } catch { /* fall through to line parsing */ }
  }
  if (/^\s*proxies\s*:/m.test(text)) {
    throw new Error(tr('این ساب به قالب Clash است؛ از پنل لینک ساب معمولی (V2Ray یا sing-box) را بردارید'));
  }
  for (const line of text.split(/\r?\n/)) {
    const l = line.trim();
    if (!l || l.startsWith('#') || l.startsWith('//')) continue;
    try { servers.push(parseLink(l)); } catch (e) { errors.push({ line: l.slice(0, 60), error: e.message }); }
  }
  return { servers, errors };
}

function parseUserInfo(header) {
  if (!header) return null;
  const o = {};
  for (const part of header.split(';')) {
    const [k, v] = part.split('=').map((x) => x.trim());
    if (k && v && Number.isFinite(Number(v))) o[k.toLowerCase()] = Number(v);
  }
  if (!Object.keys(o).length) return null;
  return { used: (o.upload || 0) + (o.download || 0), total: o.total || 0, expire: o.expire || 0 };
}

module.exports = { parseText, parseLink, parseWgConf, parseUserInfo, b64decode, SCHEMES };
