'use strict';
// The user's own site rules: reading what was typed, the domains a site needs besides its own, and
// letting browsers open "through a server" sites by way of the proxy section while the VPN is off.
const crypto = require('crypto');
const http = require('http');
const net = require('net');
const { isOurPac, isOurPlain, PLAIN_HOST } = require('./sysproxy');

/** Pictures, video and scripts of big sites come from other domains; without them a page opens half. */
const RELATED = {
  'instagram.com': ['cdninstagram.com', 'fbcdn.net', 'facebook.com', 'facebook.net'],
  'facebook.com': ['fbcdn.net', 'facebook.net', 'fb.com', 'messenger.com'],
  'threads.net': ['threads.com', 'cdninstagram.com', 'fbcdn.net'],
  'whatsapp.com': ['whatsapp.net', 'wa.me'],
  'youtube.com': ['youtu.be', 'ytimg.com', 'googlevideo.com', 'ggpht.com', 'youtube-nocookie.com', 'youtubei.googleapis.com'],
  'x.com': ['twitter.com', 'twimg.com', 't.co'],
  'twitter.com': ['x.com', 'twimg.com', 't.co'],
  'telegram.org': ['t.me', 'telegram.me', 'cdn-telegram.org', 'telesco.pe'],
  'tiktok.com': ['tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokv.com', 'ttwstatic.com', 'ibytedtos.com'],
  'discord.com': ['discord.gg', 'discordapp.com', 'discordapp.net', 'discord.media'],
  'spotify.com': ['scdn.co', 'spotifycdn.com'],
  'netflix.com': ['nflxvideo.net', 'nflximg.net', 'nflxext.com', 'nflxso.net'],
  'reddit.com': ['redd.it', 'redditmedia.com', 'redditstatic.com'],
  'pinterest.com': ['pinimg.com'],
  'twitch.tv': ['ttvnw.net', 'jtvnw.net', 'twitchcdn.net'],
  'soundcloud.com': ['sndcdn.com'],
  'pornhub.com': ['phncdn.com'],
  'chatgpt.com': ['openai.com', 'oaistatic.com', 'oaiusercontent.com'],
  'openai.com': ['chatgpt.com', 'oaistatic.com', 'oaiusercontent.com'],
  'slack.com': ['slack-edge.com', 'slack-msgs.com', 'slackb.com', 'slack-files.com'],
  'notion.so': ['notion.com', 'notion.site', 'notion-static.com', 'notionusercontent.com'],
  'claude.ai': ['anthropic.com', 'claude.com', 'claudeusercontent.com'],
};

/**
 * Programs people ask for most. They follow the Windows proxy setting, so their domains are all it takes.
 * plain: a part of it does not understand the script and needs the plain setting too.
 */
const APPS = {
  discord: { name: 'Discord', site: 'discord.com', plain: true, note: 'چت، عکس و آپدیت؛ تماس صوتی از پروکسی رد نمی‌شود' },
  spotify: { name: 'Spotify', site: 'spotify.com' },
  whatsapp: { name: 'WhatsApp', site: 'whatsapp.com', note: 'پیام و عکس؛ تماس از پروکسی رد نمی‌شود' },
  instagram: { name: 'Instagram', site: 'instagram.com' },
  tiktok: { name: 'TikTok', site: 'tiktok.com' },
  chatgpt: { name: 'ChatGPT', site: 'chatgpt.com' },
  claude: { name: 'Claude', site: 'claude.ai' },
  notion: { name: 'Notion', site: 'notion.so' },
  slack: { name: 'Slack', site: 'slack.com' },
  figma: { name: 'Figma', site: 'figma.com' },
  twitch: { name: 'Twitch', site: 'twitch.tv' },
};
const appRules = (ids) => ids.filter((id) => APPS[id]).map((id) => ({ type: 'domain_suffix', value: APPS[id].site, action: 'proxy', enabled: true }));

const split = (v) => String(v ?? '').split(/[\s,،]+/).filter(Boolean);
const isDomainRule = (r) => /^domain/.test(r.type);

/** "https://www.example.com/page" → "example.com": people paste what the address bar shows. */
function cleanDomain(text, type) {
  let s = text.toLowerCase();
  const url = /^[a-z][a-z0-9+.-]*:\/\//.test(s);
  if (type === 'domain_keyword' && !url) return s;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '').replace(/^.*@/, '').replace(/:\d+$/, '').replace(/^\*?\.+/, '').replace(/\.+$/, '');
  if (/[^\x00-\x7f]/.test(s)) { try { s = new URL(`http://${s}`).hostname; } catch { return ''; } }
  if (type !== 'domain' && /^www\..+\./.test(s)) s = s.slice(4);
  return /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(s) ? s : '';
}

/** The rule with a value the core understands; an empty value means nothing usable was typed. */
function cleanRule(r) {
  if (!isDomainRule(r)) return r;
  return { ...r, value: [...new Set(split(r.value).map((v) => cleanDomain(v, r.type)).filter(Boolean))].join(', ') };
}

/** Domains to be sent the same way as this rule's own. */
function related(r) {
  if (r.type !== 'domain_suffix' || r.action !== 'proxy') return [];
  const own = split(r.value);
  const more = own.flatMap((v) => Object.entries(RELATED).find(([k]) => v === k || v.endsWith(`.${k}`))?.[1] || []);
  return [...new Set(more)].filter((d) => !own.includes(d));
}

/** What the browser has to bring to the proxy; which way each goes from there is up to the core. */
function wanted(rules) {
  const out = { suffix: [], exact: [], keyword: [] };
  for (const raw of rules) {
    if (raw.enabled === false || raw.action !== 'proxy' || !isDomainRule(raw)) continue;
    const r = cleanRule(raw);
    out[{ domain_suffix: 'suffix', domain: 'exact', domain_keyword: 'keyword' }[r.type]].push(...split(r.value), ...related(r));
  }
  for (const k of Object.keys(out)) out[k] = [...new Set(out[k])].sort();
  return out;
}

const chosen = (w, host) => w.exact.includes(host) || w.suffix.some((s) => host === s || host.endsWith(`.${s}`)) || w.keyword.some((k) => host.includes(k));

const pacScript = (w, port) => `var s=${JSON.stringify(w.suffix)},e=${JSON.stringify(w.exact)},k=${JSON.stringify(w.keyword)};
function FindProxyForURL(url,host){
host=host.toLowerCase();var i;
for(i=0;i<e.length;i++)if(host===e[i])return P;
for(i=0;i<s.length;i++)if(host===s[i]||host.slice(-s[i].length-1)==='.'+s[i])return P;
for(i=0;i<k.length;i++)if(host.indexOf(k[i])>=0)return P;
return 'DIRECT';}
var P='PROXY 127.0.0.1:${port}';
`;

/**
 * Tells Windows, through an automatic proxy script, which few sites belong to the proxy section.
 * It steps back whenever someone else (another VPN program, or Raha's own "system proxy" mode) has
 * set a proxy, and returns once that is gone.
 */
class SiteProxy {
  /** @param {object} o { sysproxy, getState: () => ({ on, port, rules, apps, before }), onState, saveBefore, every } */
  constructor(o) {
    Object.assign(this, { every: 15000 }, o);
    this.token = crypto.randomBytes(12).toString('hex'); // a web page must not be able to read the list
    this.state = 'off';      // off | on | busy
    this.queue = Promise.resolve();
  }

  setState(s) { if (s !== this.state) { this.state = s; this.onState?.(s); } }

  async listen() {
    if (this.server) return;
    const server = http.createServer((req, res) => {
      if (req.method !== 'GET' || !req.url.startsWith(`/raha-${this.token}-`)) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-type': 'application/x-ns-proxy-autoconfig', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(this.script);
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    server.unref();
    this.server = server;
  }

  /**
   * The plain setting has no list of sites, and everything that reads it comes here. So this small proxy
   * does the sorting: chosen sites on to the proxy section, everything else straight out as before.
   */
  async listenPlain() {
    if (this.plain) return;
    const quiet = (...s) => s.forEach((x) => x.on('error', () => s.forEach((y) => y.destroy())).on('close', () => s.forEach((y) => y.destroy())));
    const server = http.createServer((req, res) => {
      let u;
      try { u = new URL(req.url); } catch { res.writeHead(400).end(); return; }
      const via = chosen(this.wanted, u.hostname);
      const { 'proxy-connection': _, ...headers } = req.headers;
      const out = http.request({ ...(via ? { host: '127.0.0.1', port: this.port, path: req.url } : { host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || 80, path: u.pathname + u.search }), method: req.method, headers },
        (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      out.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
      res.on('close', () => out.destroy());
      req.pipe(out);
    });
    server.on('connect', (req, client, first) => {
      const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url);
      if (!m) { client.destroy(); return; }
      const via = chosen(this.wanted, m[1].toLowerCase());
      const out = via ? net.connect(this.port, '127.0.0.1') : net.connect(Number(m[2]), m[1]);
      quiet(client, out);
      out.on('connect', () => {
        if (via) out.write(`CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\n\r\n`); else client.write('HTTP/1.1 200 OK\r\n\r\n');
        if (first.length) out.write(first);
        out.pipe(client); client.pipe(out);
      });
    });
    server.on('clientError', (_e, s) => s.destroy());
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, PLAIN_HOST, resolve); });
    server.unref();
    this.plain = server;
  }

  /** Puts the plain setting there if a chosen program needs it, and takes it away if not. */
  async applyPlain(now, need) {
    const ours = isOurPlain(now.server);
    if (!need) { if (ours) await this.sysproxy.clearPlain(this.getState().before); return; }
    await this.listenPlain();
    const server = `${PLAIN_HOST}:${this.plain.address().port}`;
    if (now.enable && now.server === server) return;
    if (!ours && now.server) this.saveBefore?.({ server: now.server, override: now.override });
    await this.sysproxy.setPlain(server);
  }

  /** Follows the present rules and Windows settings; cheap when nothing has changed. */
  sync() {
    this.queue = this.queue.then(() => this.apply()).catch(() => {});
    return this.queue;
  }

  async apply() {
    clearTimeout(this.timer);
    const { on, port, rules, apps = [] } = this.getState();
    const w = wanted([...rules, ...appRules(apps)]);
    this.wanted = w; this.port = port;
    if (this.stopped || !on || !(w.suffix.length + w.exact.length + w.keyword.length)) {
      this.script = pacScript(wanted([]), port); // should the setting outlive this for a moment, it sends nothing here
      if (this.url !== null) { await this.sysproxy.clearPac(); await this.applyPlain(await this.sysproxy.peek(), false); this.url = null; }
      this.setState('off');
      return;
    }
    this.timer = setTimeout(() => this.sync(), this.every);
    this.timer.unref();
    await this.listen();
    this.script = pacScript(w, port);
    // A new address for new contents: browsers keep a script they already have.
    const url = `http://127.0.0.1:${this.server.address().port}/raha-${this.token}-${crypto.createHash('sha1').update(this.script).digest('hex').slice(0, 10)}.pac`;
    const now = await this.sysproxy.peek();
    const free = (!now.enable || isOurPlain(now.server)) && (!now.pac || isOurPac(now.pac));
    if (free ? now.pac !== url : isOurPac(now.pac)) await (free ? this.sysproxy.setPac(url) : this.sysproxy.clearPac());
    await this.applyPlain(now, free && apps.some((id) => APPS[id]?.plain));
    this.url = url;
    this.setState(free ? 'on' : 'busy');
  }

  async stop() {
    this.stopped = true;
    await this.sync();
    this.server?.close();
    this.plain?.close();
  }
}

module.exports = { APPS, SiteProxy, cleanRule, related, wanted, pacScript, split };
