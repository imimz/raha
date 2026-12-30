'use strict';
// Raha for Android without its looks: the user's data, and turning it into something the cores can run.
// Reading links, building configurations and handling subscriptions is the same code as on Windows (src/lib).
const { DEFAULTS: WINDOWS, DNS_REMOTE, DNS_DIRECT, DNS_ALL, parseDns, buildConfig, buildTestConfig } = require('../../src/lib/config');
const { isXray } = require('../../src/lib/xray');
const library = require('../../src/lib/library');
const place = require('../../src/lib/place');
const warp = require('../../src/lib/warp');
const { COUNTRIES } = require('../../src/lib/zones');
const { tr, getLang } = require('../../src/lib/lang');

const DEFAULTS = {
  ...Object.fromEntries(['appMode', 'selected', 'mtu', 'ipv6', 'dnsRemote', 'dnsRemoteCustom', 'dnsDirect', 'dnsDirectCustom', 'dnsMode', 'dnsModeCustom', 'bypassIran', 'blockAds', 'blockQuic',
    'fragment', 'mux', 'warpMode', 'warpEndpoint', 'testUrl', 'disguise', 'subInterval', 'updateCheck', 'logLevel'].map((k) => [k, WINDOWS[k]])),
  mode: 'tun', apps: [],
  mixedPort: 2080, proxyToo: false, // the local proxy: a mode of its own, and beside the VPN once it was used
  theme: 'system', boot: false,
  logLevel: 'warn', // more of it costs battery, and it would name every site visited
};
const ENUMS = {
  mode: ['tun', 'proxy', 'dns'], appMode: ['all', 'only', 'except'], fragment: ['off', 'record', 'tcp'], warpMode: ['off', 'before', 'after'], theme: ['dark', 'light', 'system'], logLevel: ['error', 'warn', 'info', 'debug'],
};
const RULES = {
  'geosite-ir': 'https://raw.githubusercontent.com/Chocolate4U/Iran-sing-box-rules/rule-set/geosite-ir.srs',
  'geoip-ir': 'https://raw.githubusercontent.com/Chocolate4U/Iran-sing-box-rules/rule-set/geoip-ir.srs',
  ads: 'https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-category-ads-all.srs',
};
// What the speed test downloads, up to three times for one server: a megabyte is the most the core reads of an answer.
const FILES = [{ url: 'https://speed.cloudflare.com/__down?bytes=1048576', bytes: 1048576 }, { url: 'https://cachefly.cachefly.net/1mb.test', bytes: 1048576 }];
const MOST = 30; // servers of one speed test
const RELEASES = 'https://github.com/imimz/raha/releases';
const NEEDS_RESTART = ['mode', 'appMode', 'apps', 'mtu', 'ipv6', 'dnsRemote', 'dnsRemoteCustom', 'dnsDirect', 'dnsDirectCustom', 'dnsMode', 'dnsModeCustom', 'bypassIran', 'blockAds', 'blockQuic',
  'fragment', 'mux', 'mixedPort', 'proxyToo', 'warpMode', 'warpEndpoint', 'logLevel'];
// Put to use without asking, a moment after the last tap.
const AT_ONCE = ['bypassIran', 'blockAds'];
const SOON = 1200;
/** Older versions had more settings, such as rules for sites; what cannot be seen any more must not go on working. */
const known = (s = {}) => Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, s[k] ?? v]));
const PKG = /^[A-Za-z]\w*(\.\w+)+$/;

/**
 * @param {(name: string, ...args) => Promise<any>} phone  what only Android can do, see Bridge.java
 * @param {(type: string, value: any) => void} tell        news for the window
 */
class Logic {
  constructor(phone, tell = () => {}) {
    Object.assign(this, { phone, tell, data: null, state: { status: 'off' }, rules: {}, dirty: false, update: { state: '' }, cores: { offers: [] }, coreWork: null, tried: new Set(), auto: false });
  }

  async load() {
    const got = await this.phone('load');
    let d = {};
    try { d = JSON.parse(got.data || '{}'); } catch { /* damaged; start afresh rather than not at all */ }
    this.info = { version: got.version, core: got.core, sdk: got.sdk, pkg: got.pkg };
    this.rulesDir = got.rulesDir;
    this.rules = got.rules || {};
    this.state = got.state;
    this.wish = !!got.connect;
    this.cores = got.cores || this.cores;
    this.disguise = got.disguise || {};
    this.data = { servers: [], subs: [], warp: null, readBy: '', ...d, settings: known(d.settings) };
    // What a server cannot do is kept in words, and so is what the notification says; both are said again in a new language.
    const other = this.data.language !== getLang();
    library.revive(this.data, { all: other || this.data.readBy !== got.version });
    Object.assign(this.data, { readBy: got.version, language: getLang() });
    if (other && this.data.servers.length) this.changed();
    // Found earlier and not installed yet: said again each time the app is opened.
    if (this.data.found && newer(this.data.found.version, got.version)) this.update = this.data.found; else delete this.data.found;
    return this;
  }

  /** Saves, and prepares what the service starts with, so that it also works without the window. */
  changed() {
    this.tell('changed');
    this.locateSoon();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush().catch(() => {}), 250);
  }

  async flush() {
    clearTimeout(this.timer);
    await this.phone('save', JSON.stringify(this.data));
    let run = '';
    try { run = JSON.stringify(await this.prepare()); } catch { /* nothing to connect to yet */ }
    await this.phone('saveRun', run);
  }

  set(patch) {
    const { settings } = this.data;
    const p = this.validate(patch);
    // Programs that were told to use the proxy must not lose it when the user goes back to the VPN.
    if (p.mode === 'proxy') p.proxyToo = true;
    const touched = Object.keys(p).filter((k) => JSON.stringify(p[k]) !== JSON.stringify(settings[k]));
    Object.assign(settings, p);
    if (this.active() && touched.some((k) => NEEDS_RESTART.includes(k) && !AT_ONCE.includes(k))) this.dirty = true;
    this.changed();
    // With DNS only, no connection passes through the app; only the list of ads matters there.
    if (this.active() && touched.some((k) => AT_ONCE.includes(k) && (settings.mode !== 'dns' || k === 'blockAds'))) this.applySoon();
  }

  applySoon() {
    clearTimeout(this.applying);
    this.applying = setTimeout(() => { if (this.active()) this.connect().catch((e) => this.tell('failed', e.message)); }, SOON);
  }

  validate(patch) {
    const out = {};
    for (const [k, v] of Object.entries(patch)) {
      if (!(k in DEFAULTS)) continue;
      if (typeof v !== typeof DEFAULTS[k] || Array.isArray(v) !== Array.isArray(DEFAULTS[k]) || (ENUMS[k] && !ENUMS[k].includes(v))) throw new Error(tr('مقدار تنظیم نامعتبر است'));
      if (k === 'mtu' && !(Number.isInteger(v) && v >= 1280 && v <= 9000)) throw new Error(tr('MTU باید بین ۱۲۸۰ و ۹۰۰۰ باشد'));
      if (/^dns\w+Custom$/.test(k) && v.trim()) parseDns(v.trim(), 'x');
      if (k === 'testUrl' && !library.isUrl(v)) throw new Error(tr('نشانی تست باید با http یا https شروع شود'));
      if (k === 'warpEndpoint' && v && !/^\[?[\w.:-]+\]?:\d+$/.test(v)) throw new Error(tr('Endpoint باید به شکل 162.159.192.1:2408 باشد'));
      if (k === 'apps' && !v.every((a) => typeof a?.name === 'string' && PKG.test(a.pkg))) throw new Error(tr('فهرست برنامه‌ها نامعتبر است'));
      if (k === 'mixedPort' && !(Number.isInteger(v) && v >= 1024 && v <= 65535)) throw new Error(tr('پورت باید بین ۱۰۲۴ و ۶۵۵۳۵ باشد'));
      out[k] = v;
    }
    return out;
  }

  active() { return ['on', 'connecting'].includes(this.state.status); }

  // --- what to start ---

  /** Servers for this connection. With "auto", one the core refuses would stop all of them, so it is left out. */
  async pick() {
    const { settings: s, servers } = this.data;
    if (s.mode === 'dns' || s.selected === 'warp') return [];
    if (s.selected !== 'auto') {
      const one = servers.find((x) => x.id === s.selected);
      if (!one) throw new Error(tr('اول یک سرور انتخاب کن'));
      if (!one.outbound) throw new Error(one.unsupported || tr('این سرور پشتیبانی نمی‌شود'));
      return [one];
    }
    const good = await this.good(servers.filter((x) => x.outbound));
    if (!good.length) throw new Error(tr('هیچ سرور قابل استفاده‌ای در فهرست نیست'));
    return good;
  }

  /** Finds bad ones by halves. Remembered per server, for as long as its text stays the same. */
  async good(list) {
    this.known ||= new Map();
    const ask = async (part) => {
      if (!part.length) return;
      const bad = await this.phone('check', this.finish(buildTestConfig({ settings: { ...DEFAULTS }, servers: part, runtime: RUNTIME(part) }), part).config.replace(/"@p\d+"/g, '1'));
      if (!bad) for (const x of part) this.known.set(x.id, true);
      else if (part.length === 1) this.known.set(part[0].id, false);
      else { const mid = part.length >> 1; await ask(part.slice(0, mid)); await ask(part.slice(mid)); }
    };
    // Xray's servers are only a local port to sing-box; there is nothing to refuse.
    await ask(list.filter((x) => !isXray(x) && !this.known.has(x.id)));
    return list.filter((x) => isXray(x) || this.known.get(x.id));
  }

  serverName() {
    const { settings: s, servers } = this.data;
    if (s.mode === 'dns') return tr`فقط DNS (${s.dnsMode === 'custom' ? s.dnsModeCustom : tr(DNS_ALL[s.dnsMode]?.label || '')})`;
    return s.selected === 'auto' ? tr('خودکار، سریع‌ترین سرور') : s.selected === 'warp' ? 'Cloudflare WARP' : servers.find((x) => x.id === s.selected)?.name || '';
  }

  async prepare() {
    const s = this.data.settings;
    const servers = await this.pick();
    const ruleFiles = Object.fromEntries(Object.keys(this.rules).map((k) => [k, `${this.rulesDir}/${k}.srs`]));
    const runtime = { ...RUNTIME(servers), directProbePort: '@p', ruleFiles };
    // Which apps go through the tunnel is Android's own business (below), so the core hears nothing of it.
    const built = buildConfig({ settings: { ...s, apps: [], appMode: 'all', tunStack: 'mixed', strictRoute: false, proxyApps: [] }, servers, warp: this.data.warp, runtime });
    const proxyPort = s.mode === 'proxy' || (s.mode === 'tun' && s.proxyToo) ? s.mixedPort : 0;
    if (proxyPort) built.config.inbounds.push({ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: proxyPort });
    const tun = built.config.inbounds.find((i) => i.type === 'tun');
    if (tun) delete tun.interface_name;
    // With DNS only, nothing but the questions themselves has to pass through the app.
    if (s.mode === 'dns') tun.route_address = tun.address.map((a) => a.replace(/1\/(\d+)$/, (_, n) => (n === '126' ? '2/128' : '2/32')));
    if (s.mode === 'tun' && s.appMode !== 'all' && s.apps.length) {
      const list = s.apps.map((a) => a.pkg);
      // Raha itself goes along with the chosen ones, so that it can refresh subscriptions through the tunnel.
      if (s.appMode === 'only') tun.include_package = [...list, this.info.pkg]; else tun.exclude_package = list;
    }
    return {
      ...this.finish(built, servers), name: this.serverName(), mode: s.mode, proxyPort, testUrl: s.testUrl, probe: s.mode !== 'dns', boot: s.boot,
      // Only the whole phone can be somewhere else, so with the proxy or DNS alone it stays where it is.
      ...(s.disguise && s.mode === 'tun' && { disguise: { trace: place.TRACE, sites: place.CITIES, countries: COUNTRIES } }),
      noAnswer: s.selected === 'auto' ? tr('هیچ‌کدام از سرورها جواب نمی‌دهند.') : tr('سرور جواب نمی‌دهد؛ یکی دیگر را امتحان کن.'),
    };
  }

  /** The parts that are different here: no control port, and questions to the core do not need one either. */
  finish({ config, xray }, servers) {
    config.inbounds = config.inbounds.filter((i) => ['tun-in', 'xray-dial', 'mixed-in'].includes(i.tag));
    delete config.experimental;
    config.route.find_process = false;
    config.route.auto_detect_interface = true;
    const n = servers.filter(isXray).length;
    return { config: JSON.stringify(config), xray: xray ? JSON.stringify(xray) : '', ports: n ? n + 1 : 0 };
  }

  async connect() {
    this.dirty = false;
    clearTimeout(this.timer);
    clearTimeout(this.applying);
    await this.phone('save', JSON.stringify(this.data));
    await this.phone('saveRun', JSON.stringify(await this.prepare())); // says what is missing, if something is
    await this.phone('connect');
    const need = [this.data.settings.bypassIran && 'geosite-ir', this.data.settings.blockAds && 'ads'].filter(Boolean);
    if (need.some((k) => !this.rules[k])) this.wantRules = true; // once the way out is open
  }

  disconnect() { this.dirty = false; return this.phone('disconnect'); }

  async select(id) {
    const { data } = this;
    if (!['auto', 'warp'].includes(id) && !data.servers.some((s) => s.id === id && s.outbound)) throw new Error(tr('این سرور قابل استفاده نیست'));
    data.settings.selected = id;
    this.changed();
    if (this.active() && data.settings.mode !== 'dns') await this.connect();
  }

  // --- servers and subscriptions ---

  async fetch(url, o = {}) {
    const r = await this.phone('http', { url, method: o.method, headers: o.headers, body: o.body });
    return { ok: r.status >= 200 && r.status < 300, status: r.status, headers: r.headers, text: r.body, json: async () => JSON.parse(r.body) };
  }

  async refreshSub(sub, { fresh = false } = {}) {
    try {
      let res;
      try { res = await this.fetch(sub.url, { headers: { 'User-Agent': `Raha/${this.info.version}` } }); } catch { throw new Error(tr('سرور ساب در دسترس نیست')); }
      if (!res.ok) throw new Error(tr`سرور ساب خطای ${res.status} داد`);
      if (!fresh && !this.data.subs.includes(sub)) throw new Error(tr('این ساب حذف شده است'));
      const before = this.data.settings.selected;
      const r = library.applySub(this.data, sub, res.text, res.headers);
      if (this.active() && before !== this.data.settings.selected) this.dirty = true;
      return r;
    } catch (e) { sub.error = e.message; throw e; } finally { if (!fresh) this.changed(); }
  }

  async refreshAll() {
    const out = { ok: 0, failed: 0 };
    for (const s of [...this.data.subs]) await this.refreshSub(s).then(() => out.ok++, () => out.failed++);
    return out;
  }

  async add(text) {
    const { urls, rest } = library.classify(text);
    const out = { added: 0, subs: 0, duplicate: 0, errors: [] };
    for (const url of urls) {
      try {
        const sub = library.newSub(this.data, url, '');
        const r = await this.refreshSub(sub, { fresh: true });
        if (this.data.subs.some((s) => s.id === sub.id)) continue;
        this.data.subs.push(sub);
        out.subs++; out.added += r.count;
      } catch (e) { out.errors.push(e.message); }
    }
    if (rest.trim()) {
      const r = library.addManual(this.data, rest);
      out.added += r.added; out.duplicate += r.duplicate; out.errors.push(...r.errors.map((e) => e.error || String(e)));
    }
    this.changed();
    if (!out.added && !out.duplicate) throw new Error(out.errors[0] || tr('لینک یا کانفیگی در این متن پیدا نشد'));
    return out;
  }

  rename(kind, id, name) {
    const x = this.data[kind].find((s) => s.id === id);
    if (!x || !name.trim()) return;
    x.name = name.trim().slice(0, 100);
    if (kind === 'subs') x.renamed = true;
    this.changed();
  }
  removeServer(id) { library.removeServers(this.data, (s) => s.id === id); this.changed(); }
  removeSub(id) { this.data.subs = this.data.subs.filter((s) => s.id !== id); library.removeServers(this.data, (s) => s.groupId === id); this.changed(); }
  removeDead(groupId) {
    const n = this.data.servers.length;
    library.removeServers(this.data, (s) => s.groupId === groupId && s.delay < 0);
    this.changed();
    return n - this.data.servers.length;
  }

  /** Asks each server once, for its delay and, if that is not known, its country; the answers come in one by one. */
  async test(groupId) {
    if (this.testing) return;
    const all = this.data.servers.filter((s) => s.outbound && (!groupId || s.groupId === groupId));
    this.testing = new Map(all.map((s) => [s.id, true]));
    this.tell('changed');
    try {
      if (this.locating) { await this.phone('stopTest'); await this.locating; }
      const good = await this.good(all);
      for (const s of all) if (!good.includes(s)) { s.delay = -2; this.testing.delete(s.id); }
      if (good.length) await this.ask(good, (s) => place.stale(s));
    } finally { this.testing = null; this.changed(); }
  }

  /**
   * Real download speed, one server after the other. Resolves to { best: { name, speed } or null }; to null if stopped.
   * @param {string[]} ids
   */
  async speed(ids) {
    if (this.testing) throw new Error(tr('یک تست دیگر در حال اجراست'));
    const all = this.data.servers.filter((s) => s.outbound && ids.includes(s.id));
    this.testing = new Map(all.map((s) => [s.id, true]));
    this.speeding = { id: '', done: 0, total: 0, best: null, stopped: false };
    const job = this.speeding;
    this.tell('changed');
    try {
      if (this.locating) { await this.phone('stopTest'); await this.locating; }
      const good = await this.good(all);
      for (const s of all) if (!good.includes(s)) { s.delay = -2; this.testing.delete(s.id); }
      if (good.length && !job.stopped) {
        this.asked = good;
        const built = buildTestConfig({ settings: this.data.settings, servers: good, runtime: RUNTIME(good) });
        await this.phone('speed', { ...this.finish(built, good), testUrl: this.data.settings.testUrl, files: FILES, most: MOST }, good.length);
      }
      return job.stopped ? null : { best: job.best };
    } finally { this.asked = null; this.testing = null; this.speeding = null; this.changed(); }
  }

  stopTest() { if (this.speeding) this.speeding.stopped = true; return this.phone('stopTest'); }

  async ask(good, where) {
    this.asked = good;
    try {
      const built = buildTestConfig({ settings: this.data.settings, servers: good, runtime: RUNTIME(good) });
      await this.phone('test', { ...this.finish(built, good), testUrl: this.data.settings.testUrl, where: good.map(where), places: place.SITES }, good.length);
    } finally { this.asked = null; }
  }

  /** New servers are asked for their country by themselves, a moment after they were added. */
  locateSoon() {
    if (!this.auto || this.locating || this.testing || !place.due(this.data.servers, this.tried).length) return;
    clearTimeout(this.later);
    this.later = setTimeout(() => this.locate(), 1500);
  }

  locate() {
    const list = place.due(this.data.servers, this.tried);
    if (this.locating || this.testing || !list.length) return this.locating;
    this.locating = (async () => {
      this.silent = [];
      this.answered = false;
      const good = await this.good(list);
      for (const s of list) this.tried.add(s.raw);
      if (good.length && !this.testing) await this.ask(good, () => true);
      // Not marked as dead: nobody asked for a test, and it may be the phone that is offline.
      if (this.answered) for (const s of this.silent) place.settle(this.data.servers, s.raw, '');
    })().catch(() => {}).finally(() => { this.locating = null; this.changed(); });
    return this.locating;
  }

  // --- lists of sites, WARP, backup, updates ---

  async updateRules({ quiet = false } = {}) {
    for (const [tag, url] of Object.entries(RULES)) this.rules = await this.phone('rules', tag, url);
    if (!quiet && this.active() && (this.data.settings.bypassIran || this.data.settings.blockAds)) this.applySoon();
    this.changed();
  }

  async warpRegister() {
    const keys = await this.phone('wgKeys');
    this.data.warp = await warp.register((u, o) => this.fetch(u, o), undefined, keys);
    this.changed();
  }
  async warpLicense(key) {
    if (!/^\w{8}-\w{8}-\w{8}$/.test(key.trim())) throw new Error(tr('کلید باید به شکل xxxxxxxx-xxxxxxxx-xxxxxxxx باشد'));
    this.data.warp = await warp.applyLicense((u, o) => this.fetch(u, o), this.data.warp, key.trim());
    this.changed();
  }
  warpRemove() {
    this.data.warp = null;
    if (this.data.settings.selected === 'warp') this.data.settings.selected = '';
    this.set({ warpMode: 'off' });
  }
  async warpScan(onProgress) {
    if (this.active()) throw new Error(tr('برای جست‌وجوی Endpoint، اول VPN را قطع کن'));
    return warp.scan(this.data.warp, { onProgress, ping: async (t) => { const ms = await this.phone('wgPing', JSON.stringify({ ...t, port: Number(t.port) })); return ms < 0 ? null : ms; } });
  }

  backup() { return JSON.stringify({ raha: 1, android: true, proxySplit: true, settings: this.data.settings, servers: this.data.servers, subs: this.data.subs, warp: this.data.warp }, null, 1); }

  /** Also takes the backup of Raha for Windows: its servers and subscriptions; the programs and sites there mean nothing here. */
  async restore(text) {
    let j;
    try { j = JSON.parse(text); } catch { j = null; }
    const ok = (...v) => v.every((x) => typeof x === 'string' && x);
    if (j?.raha !== 1 || !Array.isArray(j.servers) || !Array.isArray(j.subs) || !j.servers.every((s) => ok(s?.id, s?.raw, s?.name, s?.groupId))
      || !j.subs.every((s) => ok(s?.id, s?.name) && library.isUrl(s.url))) throw new Error(tr('این فایل پشتیبان رها نیست'));
    const from = { ...j.settings };
    if (!j.android) {
      for (const k of ['apps', 'appMode', 'theme', 'mode', 'mtu', 'logLevel', 'mixedPort']) delete from[k];
      // The proxy section of Windows has servers of its own; here there is one list, without doubles.
      const theirs = new Set(['proxy', ...j.subs.filter((s) => s.proxy).map((s) => s.id)]);
      const urls = new Set(j.subs.filter((s) => !s.proxy).map((s) => s.url));
      const have = new Set(j.servers.filter((s) => !theirs.has(s.groupId)).map((s) => s.raw));
      const keep = new Set(j.subs.filter((s) => s.proxy && !urls.has(s.url)).map((s) => s.id));
      j.servers = j.servers.filter((s) => !theirs.has(s.groupId) || keep.has(s.groupId) || (s.groupId === 'proxy' && !have.has(s.raw)))
        .map((s) => (s.groupId === 'proxy' ? { ...s, groupId: 'manual' } : s)).map(({ off, ...s }) => s);
      j.subs = j.subs.filter((s) => !s.proxy || keep.has(s.id)).map(({ proxy, ...s }) => s);
    }
    const settings = this.validate(from);
    if (this.active()) await this.disconnect();
    Object.assign(this.data, { settings: { ...DEFAULTS, ...settings }, servers: j.servers, subs: j.subs, warp: j.warp || null });
    library.revive(this.data, { all: true });
    const { selected } = this.data.settings;
    if (selected && !['auto', 'warp'].includes(selected) && !this.data.servers.some((s) => s.id === selected)) this.data.settings.selected = '';
    this.dirty = false;
    this.changed();
  }

  /** The release page's list of checksums says both what the newest version is and what its file must be. */
  async checkUpdate() {
    if (this.update.state === 'downloading') return;
    const res = await this.fetch(`${RELEASES}/latest/download/SHA256SUMS.txt`);
    if (!res.ok) throw new Error(tr('صفحه‌ی نسخه‌ها در دسترس نیست'));
    this.data.updateAsked = Date.now();
    const m = /^([0-9a-f]{64}) +\*?(Raha-Android-(\d+\.\d+\.\d+)\.apk)$/im.exec(res.text);
    this.update = m && newer(m[3], this.info.version) ? { state: 'ready', version: m[3], sha256: m[1], url: `${RELEASES}/download/v${m[3]}/${m[2]}` } : { state: 'none' };
    if (this.update.state === 'ready') this.data.found = this.update; else delete this.data.found;
    this.changed();
  }
  async installUpdate() {
    if (this.update.state !== 'ready') return;
    const u = this.update;
    this.update = { ...u, state: 'downloading', got: 0, size: 0 };
    this.tell('changed');
    try { await this.phone('install', u.url, 0, u.sha256); } finally { this.update = u; this.tell('changed'); }
  }

  // --- the cores, which get new versions of their own (Cores.java) ---

  async checkCores() {
    if (this.coreWork) return;
    this.cores = await this.phone('coresCheck');
    this.data.coresAsked = Date.now();
    this.changed();
  }

  /** All that are new, one after the other. One that does not work on this phone does not keep the other from being used. */
  async installCores() {
    if (this.coreWork || !this.cores.offers.length) return;
    const done = []; let failed = null;
    try {
      for (const o of [...this.cores.offers]) {
        this.coreWork = { ...o, got: 0 };
        this.tell('changed');
        try { this.cores = await this.phone('coreInstall', o.name); done.push(o); } catch (e) { failed = e; if (e.message === tr('لغو شد')) break; }
      }
    } finally { this.coreWork = null; this.tell('changed'); }
    if (failed) this.cores = (await this.phone('cores')) || this.cores;
    await this.useCores(done, failed);
    if (failed) throw failed;
  }

  /** A new sing-box needs the app to start again, a new Xray only the connection, and only one that uses it. */
  async useCores(done, failed) {
    if (done.some((o) => o.name === 'sing-box')) {
      this.data.news = [tr`${done.map(coreName).join(tr(' و '))} آماده است`, failed?.message].filter(Boolean).join(tr('؛ '));
      await this.restart();
    } else if (done.length && this.active() && (await this.prepare()).xray) await this.connect();
  }

  async restart() {
    const again = this.active();
    await this.flush();
    await this.phone('restart', again);
  }

  /** To the cores Raha came with. */
  async ownCores() {
    const r = await this.phone('coresBack');
    this.cores = r.cores;
    if (r.restart) { this.data.news = tr('هسته‌های خود رها برگشتند'); await this.restart(); } else { this.changed(); if (this.active()) await this.connect(); }
  }

  /** Things that are due, asked for whenever the window opens. */
  upkeep() {
    const { settings: s, subs } = this.data;
    if (s.subInterval && subs.some((x) => Date.now() - x.updatedAt > s.subInterval * 3600e3)) this.refreshAll().catch(() => {});
    if (s.updateCheck && Date.now() - (this.data.updateAsked || 0) > 12 * 3600e3) this.checkUpdate().catch(() => {});
    if (s.updateCheck && Date.now() - (this.data.coresAsked || 0) > 6 * 3600e3) this.checkCores().catch(() => {});
    const oldest = Math.min(...Object.values(this.rules));
    if (this.state.status !== 'on') return;
    if (this.wantRules) {
      // The very first time: the user asked for these when connecting, so they are put to use at once.
      this.wantRules = false;
      this.updateRules({ quiet: true }).then(() => this.state.status === 'on' && this.connect()).catch(() => {});
    } else if (oldest < Infinity && Date.now() - oldest > 7 * 86400e3) this.updateRules({ quiet: true }).catch(() => {}); // used from the next start on
  }

  /** News from the phone. */
  heard(type, value) {
    if (type === 'state') {
      this.state = value;
      if (value.status === 'off') this.dirty = false;
      if (value.status === 'on' && value.delay > 0 && this.wantRules) this.upkeep();
    } else if (type === 'disguise') this.disguise = value;
    else if (type === 'delay' && this.asked) {
      const s = this.asked[value.i];
      const now = this.data.servers.find((x) => x.id === s.id); // a refresh may have replaced it
      if (this.locating) { if (value.ms > 0) this.answered = true; else this.silent.push(s); }
      if (now && (value.ms > 0 || !this.locating)) now.delay = value.ms;
      this.testing?.delete(s.id);
    } else if (type === 'speeding' && this.speeding) Object.assign(this.speeding, { id: this.asked[value.i].id, done: value.done, total: value.total });
    else if (type === 'speed' && this.speeding) {
      const s = this.data.servers.find((x) => x.id === this.asked[value.i].id);
      this.speeding.id = '';
      if (s) Object.assign(s, { speed: value.speed, speedAt: Date.now() });
      if (s && value.speed > (this.speeding.best?.speed || 0)) this.speeding.best = { name: s.name, speed: value.speed };
    } else if (type === 'place' && this.asked) {
      place.settle(this.data.servers, this.asked[value.i].raw, value.country);
    } else if (type === 'download') Object.assign(this.update, value);
    else if (type === 'coreDownload' && this.coreWork) Object.assign(this.coreWork, value);
    else if (type === 'coreBack') this.phone('cores').then((c) => { this.cores = c; this.tell('changed'); }).catch(() => {});
  }

  async publicIp(which) {
    const text = await this.phone('get', which === 'direct' ? 'probe-direct' : 'probe-in', 'https://www.cloudflare.com/cdn-cgi/trace');
    const o = Object.fromEntries(text.trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    if (!o.ip) throw new Error(tr('IP معلوم نشد'));
    return { ip: o.ip, country: o.loc };
  }
}

/** Ports and the password are filled in at each start, see Runner.java. */
const RUNTIME = (servers) => {
  const n = servers.filter(isXray).length;
  return { clashPort: 1, clashSecret: '@secret', probePort: '@p', dialPort: '@p0', xrayPorts: Array.from({ length: n }, (_, i) => `@p${i + 1}`) };
};

const coreName = (o) => `${o.name === 'xray' ? 'Xray' : 'sing-box'} ${o.version}`;

const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('-')[0].split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

module.exports = { MOST, Logic, DEFAULTS, RULES, DNS_REMOTE, DNS_DIRECT, DNS_ALL, isXray, newer, coreName };
