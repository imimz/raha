'use strict';
const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, shell, session, nativeImage, clipboard, nativeTheme, Notification, powerMonitor, screen, desktopCapturer } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { Store } = require('./lib/store');
const { Engine } = require('./lib/engine');
const { Pool, MODES } = require('./lib/pool');
const { SystemProxy } = require('./lib/sysproxy');
const { DeskProxy } = require('./lib/desk');
const { Tunnel } = require('./lib/tunnel');
const linuxapps = require('./lib/linuxapps');
const { LINUX } = require('./lib/os');
const { APPS, SiteProxy, cleanRule, related } = require('./lib/sites');
const { DEFAULTS, DNS_REMOTE, DNS_DIRECT, DNS_ALL, RULE_TYPES, parseDns, buildConfig } = require('./lib/config');
const library = require('./lib/library');
const place = require('./lib/place');
const updates = require('./lib/updates');
const selfupdate = require('./lib/selfupdate');
const warp = require('./lib/warp');
const { WHOAMI, POWERSHELL, EXPLORER } = require('./lib/system');
const { Core } = require('./lib/core');
const { Disguise, LinuxComputer, PretendComputer } = require('./lib/disguise');
const { sampleConfig, isXray } = require('./lib/xray');
const { listApps, steamLibraries, needsFolder, playGames, playGamesRoot, wholeProgram } = require('./lib/apps');
const { tr, guess, setLang, getLang, LANGS } = require('./lib/lang');

const argv = process.argv;
const dataArg = argv.find((a) => a.startsWith('--data='));
if (dataArg) app.setPath('userData', path.resolve(dataArg.slice(7)));
// The tests let "system proxy" write to a key of their own (on Linux a file) instead of the real setting.
const proxyKey = argv.find((a) => a.startsWith('--proxy-key='))?.slice(12);
// And the clock they may change is one in a file.
const pretend = argv.find((a) => a.startsWith('--computer='))?.slice(11);
// They also bring a release page of their own; only one on this computer is accepted.
const releases = argv.find((a) => /^--releases=http:\/\/127\.0\.0\.1:\d+$/.test(a))?.slice(11) || selfupdate.HOME;
// And a file whose download is measured.
const speedUrl = argv.find((a) => /^--speed-url=http:\/\//.test(a))?.slice(12);
app.setAppUserModelId('app.raha.vpn');

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
  return; // exit() lets the rest of this file run, and it would get in the way of the running copy
}

const userDir = app.getPath('userData');
const resDir = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'resources');
const bundledCore = path.join(resDir, 'core');
// sing-box and Xray are updated separately, each into its own folder.
const CORES = {
  'sing-box': { dir: path.join(userDir, 'core'), key: 'coreVersion' },
  xray: { dir: path.join(userDir, 'xray'), key: 'xrayVersion' },
};
const rulesDir = path.join(userDir, 'rules');
const exeOf = (kind) => {
  const { exe } = updates.CORES[kind];
  const f = path.join(CORES[kind].dir, exe);
  return store.data[CORES[kind].key] && fs.existsSync(f) ? f : path.join(bundledCore, exe);
};
const corePath = () => exeOf('sing-box');

const store = new Store(path.join(userDir, 'data.json'), { settings: DEFAULTS, servers: [], subs: [], warp: null, coreVersion: '', xrayVersion: '', usage: {}, readBy: '', proxySplit: false, pings: 0 });
store.data.settings = { ...DEFAULTS, ...store.data.settings };
const data = store.data;
// Until 1.14 there was only Persian; whoever comes from there keeps it. A new user's language is guessed once Electron can tell.
if (!data.settings.language && data.readBy) data.settings.language = 'fa';
setLang(data.settings.language);
// Before 1.8 the ping included every handshake; those numbers must not stand beside the new ones.
if (data.pings !== 1) { for (const s of data.servers) if (s.delay > 0) delete s.delay; data.pings = 1; }
// A newer version may read some links better than the one that stored them.
library.revive(data, { all: data.readBy !== app.getVersion() });
data.readBy = app.getVersion();
library.splitProxy(data);
const newPassword = () => crypto.randomBytes(9).toString('base64url');
if (data.settings.allowLan && !data.settings.lanPassword) data.settings.lanPassword = newPassword();

const cleanRules = (rules) => rules.map(cleanRule).filter((r) => r.value);
data.settings.rules = cleanRules(data.settings.rules); // older versions kept pasted links as they were, which match nothing

let win = null;
let tray = null;
let quitting = false;
let dirty = false;
let traffic = { up: 0, down: 0 };
let stats = [];
const logs = [];

// Linux: Raha stays an ordinary program; a small helper has the permission, see lib/tunnel.js.
const tunnel = LINUX ? new Tunnel({ helper: app.isPackaged ? path.join(resDir, 'raha-tunnel') : path.join(__dirname, '..', 'build', 'linux', 'raha-tunnel'), onEnd: () => { if (!quitting) push('snapshot', snapshot()); } }) : null;
const elevated = !LINUX && (() => {
  try { return /S-1-16-(12288|16384)/.test(execFileSync(WHOAMI, ['/groups'], { windowsHide: true, encoding: 'utf8' })); } catch { return false; }
})();

const isAdmin = () => (tunnel ? tunnel.ready : elevated);
/** Linux: asks for the password before something that needs it. */
async function permit() {
  if (!tunnel) return;
  tunnel.refused = false;
  if (data.settings.mode === 'proxy' || tunnel.ready) return;
  await tunnel.start();
  push('snapshot', snapshot());
}

const sysproxy = new (LINUX ? DeskProxy : SystemProxy)(proxyKey ? { key: proxyKey } : {});
const engine = new Engine({
  workDir: path.join(userDir, 'run'), corePath, xrayPath: () => exeOf('xray'), sysproxy, isAdmin, launch: tunnel?.launch,
  getState: () => ({ settings: data.settings, servers: library.vpnServers(data), warp: data.warp }), ruleFiles: () => updates.ruleFiles(rulesDir),
});
const pool = new Pool({
  workDir: path.join(userDir, 'proxy'), corePath, xrayPath: () => exeOf('xray'),
  getState: () => ({ settings: data.settings, servers: library.proxyServers(data), warp: data.warp }), ruleFiles: () => updates.ruleFiles(rulesDir),
});

const disguise = new Disguise({ file: path.join(userDir, 'disguise.ini'), ask: (url) => engine.ask(url), ...(pretend ? { computer: new PretendComputer(pretend) } : tunnel && { computer: new LinuxComputer(tunnel) }) });
disguise.on('state', (s) => push('disguise', s));
/** On with the VPN, off with it; while a lost connection is being mended it stays as it is. */
function syncDisguise(fresh = false) {
  const { status, mode, warning, blocked } = engine.state;
  const up = status === 'on' && mode !== 'dns';
  const want = !data.settings.disguise || quitting ? 'off' : up && !warning ? 'on' : up || status === 'connecting' || blocked ? 'hold' : 'off';
  return disguise.follow(want, { fresh });
}

const sites = new SiteProxy({
  sysproxy, onState: () => push('snapshot', snapshot()),
  // Also while the proxy section restarts or fails: a site meant for a server should not go out directly.
  getState: () => ({ on: proxyReady && pool.state.status !== 'off', port: data.settings.mixedPort, rules: data.settings.sitesViaProxy ? data.settings.rules : [], apps: data.settings.proxyApps, before: data.plainBefore }),
  saveBefore: (b) => { data.plainBefore = b; store.save(); },
});

// --- network access of the app itself ------------------------------------------------
async function viaSession(name, proxy) {
  const s = session.fromPartition(name);
  await s.setProxy(proxy);
  return (url, o) => s.fetch(url, { ...o, credentials: 'omit', cache: 'no-store' });
}

/** Tries the tunnel first (when it works), then the system's route, then a direct one. */
async function smartFetch(url, options = {}) {
  const st = engine.state;
  const routes = [];
  const own = pool.state.status === 'on' && !pool.state.note ? data.settings.mixedPort : st.status === 'on' && !st.warning && st.mode === 'proxy' ? engine.runtime.systemPort : 0;
  if (own) routes.push(['tunnel', { proxyRules: `http://127.0.0.1:${own}`, proxyBypassRules: '<-loopback>' }]);
  routes.push(['system', { mode: 'system' }], ['direct', { mode: 'direct' }]);
  let last;
  for (const [name, proxy] of routes) {
    try {
      const f = await viaSession(name, proxy);
      return await f(url, { ...options, signal: options.signal || AbortSignal.timeout(25000) });
    } catch (e) { last = e; }
  }
  throw last;
}

// --- new versions of Raha ---------------------------------------------------------------
// The one file that is Raha, if it is one: the portable program, or the AppImage. The variable may also come from another AppImage that started us.
const portableFile = LINUX ? (process.env.APPDIR && process.execPath.startsWith(`${process.env.APPDIR}/`) ? process.env.APPIMAGE : undefined) : process.env.PORTABLE_EXECUTABLE_FILE;
const kind = selfupdate.kindOf({ packaged: app.isPackaged, exe: process.execPath, portable: portableFile });
const downloadDir = path.join(userDir, 'update');
// state: '' | checking | none | ready | downloading | installing
let update = { state: '', kind, version: '', size: 0, got: 0, checked: 0 };
let release = null;
let stopDownload = null;
const setUpdate = (patch) => { update = { ...update, ...patch }; push('update', update); };

async function checkUpdate() {
  if (!['', 'none', 'ready'].includes(update.state)) return;
  const before = update.state;
  setUpdate({ state: 'checking' });
  try {
    release = await selfupdate.latest(smartFetch, kind, { home: releases });
    const fresh = selfupdate.newer(release.version, app.getVersion());
    setUpdate({ state: fresh ? 'ready' : 'none', version: release.version, size: release.size, checked: Date.now() });
    if (fresh && data.updateTold !== release.version) { data.updateTold = release.version; store.save(); notify(tr`نسخه‌ی ${release.version} آماده است؛ از خود برنامه می‌توانی نصبش کنی`); }
  } catch (e) { setUpdate({ state: before }); throw e; }
}

/** Downloads the new version, then closes, installs and opens again. */
async function installUpdate() {
  if (update.state !== 'ready' || !kind) return;
  const target = portableFile ? `${portableFile}.new` : path.join(downloadDir, release.name);
  stopDownload = new AbortController();
  setUpdate({ state: 'downloading', got: 0 });
  // At a steady pace, so that the last number is also shown when the line goes quiet.
  let now = null;
  const ticker = setInterval(() => { if (now) { setUpdate(now); now = null; } }, 300);
  try {
    selfupdate.checkSpace(path.dirname(portableFile || process.execPath));
    await selfupdate.download(smartFetch, release, target, {
      signal: stopDownload.signal,
      onProgress: (got, size) => { now = { got, size }; },
    });
    clearInterval(ticker);
    setUpdate({ state: 'installing' });
    data.updating = { to: release.version };
    await selfupdate.handOver({ kind, file: target, app: portableFile || process.execPath, dir: path.dirname(process.execPath), args: [...keptArgs(), ...(active() ? ['--connect'] : [])] });
  } catch (e) {
    clearInterval(ticker);
    delete data.updating;
    setUpdate({ state: 'ready', got: 0 });
    if (stopDownload.signal.aborted) return;
    if (['EPERM', 'EACCES', 'EROFS'].includes(e.code)) throw new Error(tr('رها اجازه‌ی نوشتن در پوشه‌ی خودش را ندارد؛ فایلش را به پوشه‌ی دیگری ببر'));
    if (e.code === 'ENOSPC') throw new Error(tr('جا روی دیسک تمام شد'));
    throw e;
  }
  quit();
}

/** What a copy that starts in place of this one has to be told again. */
const keptArgs = () => argv.filter((a) => /^--(data|proxy-key|computer|releases|speed-url|remote-debugging-port)=|^--(offscreen|disable-gpu)$/.test(a));

/** The first start after an update: did it work? Also sweeps away what a broken download left. */
function afterUpdate() {
  const { to } = data.updating || {};
  if (to) {
    delete data.updating;
    store.save();
    update.after = { version: to, ok: app.getVersion() === to };
  }
  try { fs.rmSync(downloadDir, { recursive: true, force: true }); if (portableFile) fs.rmSync(`${portableFile}.new`, { force: true }); } catch { /* next time */ }
}

// --- state shared with the window ------------------------------------------------------
const push = (type, value) => { if (win && !win.isDestroyed()) win.webContents.send('push', type, value); };

let speedJob = null; // the speed test that is running
function snapshot() {
  const mine = new Set(library.proxyServers(data));
  return {
    settings: data.settings, subs: data.subs, state: engine.state, disguise: disguise.state, pool: pool.state, stats, dirty, admin: isAdmin(), linux: LINUX, traffic, sites: { state: sites.state, more: data.settings.rules.map(related), apps: Object.entries(APPS).map(([id, { name, note, own }]) => ({ id, name, note: note && tr(note), own })) },
    servers: data.servers.map((x) => { const { outbound, raw, ...s } = x; return { ...s, proxy: mine.has(x), ok: !!outbound, net: isXray({ outbound }) ? outbound.network : undefined, secure: !outbound || isSecure(outbound), unchecked: !!outbound?.tls?.insecure }; }),
    update, speeding: speedJob && { where: speedJob.where, id: speedJob.id, done: speedJob.done, total: speedJob.total },
    warp: data.warp && { plus: data.warp.plus, addresses: data.warp.addresses, createdAt: data.warp.createdAt },
    dns: { remote: labels(DNS_REMOTE), direct: labels(DNS_DIRECT), all: labels(DNS_ALL) },
    rulesReady: Object.keys(updates.ruleFiles(rulesDir)), version: app.getVersion(), cores: current, playGames: playGames(),
  };
}
const labels = (t) => Object.entries(t).map(([k, v]) => [k, tr(v.label)]);
const isSecure = (o) => !!o.tls?.enabled || (isXray({ outbound: o }) ? o.secure :  ['wireguard', 'shadowsocks', 'vmess', 'hysteria', 'hysteria2', 'tuic', 'ssh'].includes(o.type));
const current = { 'sing-box': '', xray: '' };

/** Whether anyone is looking; otherwise the live numbers need not be drawn. */
const watched = () => !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();

let saveTimer;
let vpnServer = data.settings.selected;
function changed({ now = false } = {}) {
  // Adding, removing or refreshing servers may have picked another one.
  if (vpnServer !== data.settings.selected) {
    vpnServer = data.settings.selected;
    if (active() && vpnServer && data.settings.mode !== 'dns') dirty = true;
  }
  syncProxy();
  if (proxyReady) locateSoon();
  clearTimeout(saveTimer);
  if (now) store.save(); else saveTimer = setTimeout(() => store.save(), 300);
  push('snapshot', snapshot());
}

const NEEDS_RECONNECT = ['mode', 'appMode', 'apps', 'tunStack', 'mtu', 'strictRoute', 'ipv6', 'dnsRemote', 'dnsRemoteCustom',
  'dnsDirect', 'dnsDirectCustom', 'dnsMode', 'dnsModeCustom', 'fakeIp', 'bypassIran', 'blockAds', 'blockQuic', 'fragment', 'mux', 'rules', 'warpMode', 'warpEndpoint', 'logLevel'];
const active = () => ['on', 'connecting'].includes(engine.state.status);
/** Some core is running, the VPN's or the proxy section's. */
const live = () => engine.state.status === 'on' || pool.state.status === 'on';

let proxyReady = false; // set once leftovers of a crash are gone and the cores are known
let proxyTimer;
/** Lets the proxy section follow the present settings and servers; it does nothing if they mean no change. */
function syncProxy() {
  clearTimeout(proxyTimer);
  proxyTimer = setTimeout(() => { if (proxyReady && !quitting) { pool.sync(); sites.sync(); } }, 300);
}

const ENUMS = {
  mode: ['tun', 'proxy', 'dns'], poolMode: MODES, appMode: ['all', 'only', 'except'], tunStack: ['mixed', 'system', 'gvisor'], fragment: ['off', 'record', 'tcp'],
  warpMode: ['off', 'before', 'after'], theme: ['dark', 'light', 'system'], language: Object.keys(LANGS), logLevel: ['error', 'warn', 'info', 'debug'],
};
function validate(patch) {
  const out = {};
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULTS)) continue;
    if (typeof v !== typeof DEFAULTS[k] || Array.isArray(v) !== Array.isArray(DEFAULTS[k])) throw new Error(tr('مقدار تنظیم نامعتبر است'));
    if (ENUMS[k] && !ENUMS[k].includes(v)) throw new Error(tr('مقدار تنظیم نامعتبر است'));
    if (k === 'mixedPort' && !(Number.isInteger(v) && v >= 1024 && v <= 65535)) throw new Error(tr('پورت باید عددی بین ۱۰۲۴ و ۶۵۵۳۵ باشد'));
    if (k === 'mixedPort' && v !== data.settings.mixedPort && active() && v === engine.runtime?.systemPort) throw new Error(tr('این پورت را همین حالا بخش VPN رها گرفته است؛ عدد دیگری بگذارید'));
    if (k === 'poolMain' && v && !library.proxyServers(data).some((s) => s.id === v && s.outbound)) throw new Error(tr('این سرور در بخش پروکسی نیست'));
    if (k === 'mtu' && !(Number.isInteger(v) && v >= 1280 && v <= 9000)) throw new Error(tr('MTU باید بین ۱۲۸۰ و ۹۰۰۰ باشد'));
    if (/^dns\w+Custom$/.test(k) && v.trim()) parseDns(v.trim(), 'x');
    if (k === 'lanPassword' && v && !/^[\w.~-]{8,64}$/.test(v)) throw new Error(tr('رمز باید ۸ تا ۶۴ حرف یا عدد انگلیسی باشد'));
    if (k === 'apps' && !v.every((a) => typeof a?.path === 'string' && typeof a.name === 'string')) throw new Error(tr('فهرست برنامه‌ها نامعتبر است'));
    if (k === 'proxyApps' && !v.every((id) => typeof id === 'string' && Object.hasOwn(APPS, id))) throw new Error(tr('این برنامه شناخته نشد'));
    if (k === 'testUrl' && !library.isUrl(v)) throw new Error(tr('نشانی تست باید با http یا https شروع شود'));
    if (k === 'warpEndpoint' && v && !/^\[?[\w.:-]+\]?:\d+$/.test(v)) throw new Error(tr('Endpoint باید به شکل 162.159.192.1:2408 باشد'));
    if (k === 'rules' && !v.every((r) => RULE_TYPES.includes(r.type) && ['proxy', 'direct', 'block'].includes(r.action) && String(r.value || '').trim())) throw new Error(tr('قانون ناقص است'));
    out[k] = k === 'rules' ? v.map(cleanRule) : v;
    if (k === 'rules' && out[k].some((r) => !r.value)) throw new Error(tr('نشانی سایت درست نیست؛ مثلاً instagram.com بنویسید'));
  }
  return out;
}

const reconnect = async () => { await permit(); dirty = false; return engine.connect(); };
/** For places where nobody waits for the outcome. */
const connectQuietly = (fn) => fn().catch((e) => notify(e.message));

function notify(body) {
  if (Notification.isSupported() && (!win || !win.isVisible())) new Notification({ title: tr('رها'), body, icon: path.join(__dirname, 'ui', 'icon.png') }).show();
}

// --- subscriptions ------------------------------------------------------------------------
async function refreshSub(sub, { fresh = false } = {}) {
  try {
    let res;
    try { res = await smartFetch(sub.url, { headers: { 'User-Agent': `Raha/${app.getVersion()}` } }); } catch { throw new Error(tr('سرور ساب در دسترس نیست')); }
    if (!res.ok) throw new Error(tr`سرور ساب خطای ${res.status} داد`);
    const text = (await updates.readBody(res, 12e6)).toString('utf8');
    // It may have been removed while the download was running.
    if (!fresh && !data.subs.includes(sub)) throw new Error(tr('این ساب حذف شده است'));
    return library.applySub(data, sub, text, Object.fromEntries(res.headers));
  } catch (e) { sub.error = e.message; throw e; }
}

let refreshing = null;
function refreshAll() {
  refreshing ||= (async () => {
    const result = { ok: 0, failed: 0 };
    for (const s of [...data.subs]) await refreshSub(s).then(() => result.ok++, () => result.failed++);
    changed();
    return result;
  })().finally(() => { refreshing = null; });
  return refreshing;
}
function upkeep() {
  const h = data.settings.subInterval;
  if (h && data.subs.some((s) => Date.now() - s.updatedAt > h * 3600e3)) refreshAll();
  if (data.settings.updateCheck && Date.now() - update.checked > 12 * 3600e3) checkUpdate().catch(() => {});
  // The core reloads rule files by itself when they change.
  if (live() && updates.rulesAge(rulesDir) > 7) updateRules().catch(() => {});
}
setInterval(upkeep, 15 * 60e3);
if (LINUX) setInterval(() => { if (data.settings.allowLan) syncProxy(); }, 30e3); // the proxy section listens on the network's addresses, which change
setTimeout(upkeep, 45e3); // a computer that is never on for long would otherwise never get there

let updating = null;
/** Downloads the rule files; the core has to accept them before they replace the old ones. */
function updateRules() {
  const check = async (files) => {
    const core = new Core({ corePath: corePath(), workDir: path.join(engine.workDir, 'check'), name: 'rules' });
    const rule_set = Object.entries(files).map(([tag, file]) => ({ type: 'local', tag, format: 'binary', path: file }));
    try { return await core.check({ outbounds: [{ type: 'direct' }], route: { rule_set, rules: [{ rule_set: Object.keys(files), action: 'reject' }] } }); } finally { fs.rmSync(core.configFile, { force: true }); }
  };
  updating ||= updates.updateRules(smartFetch, rulesDir, { check }).finally(() => { updating = null; });
  return updating;
}

// --- where the servers are ------------------------------------------------------------------
const tried = new Set(); // since the start of the program
let locating = false;
let locateTimer; let showTimer;
/** New servers are asked for their country by themselves, a moment after they were added. */
function locateSoon() {
  clearTimeout(locateTimer);
  if (!locating && place.due(data.servers, tried).length) locateTimer = setTimeout(() => locate().catch(() => {}), 1500);
}
function foundPlace(id, country) {
  const s = data.servers.find((x) => x.id === id);
  if (!s) return;
  place.settle(data.servers, s.raw, country);
  // Not through changed(): nothing that is running depends on it. A long list must not be drawn again for each one.
  showTimer ||= setTimeout(() => { showTimer = null; if (quitting) return; store.save(); push('snapshot', snapshot()); }, 800);
}
async function locate() {
  if (locating || testing || quitting) return; // the end of a test comes back here
  const list = place.due(data.servers, tried);
  if (!list.length) return;
  locating = true;
  let answered = false;
  const silent = [];
  for (const s of list) tried.add(s.raw);
  try {
    // One without an answer is not marked as dead: nobody asked, and it may be this computer that is offline.
    await engine.testServers(list, (id, ms) => {
      const s = data.servers.find((x) => x.id === id);
      if (!s) return;
      if (ms > 0) { answered = true; s.delay = ms; push('delay', { id, ms }); } else silent.push(s.raw);
    }, { workDir: path.join(engine.workDir, 'locate'), want: () => true, found: foundPlace });
    if (answered) for (const raw of silent) place.settle(data.servers, raw, '');
  } finally { locating = false; locateSoon(); }
}

// --- calls from the window ----------------------------------------------------------------
let testing = false;
let scanning = false;
const icons = new Map();

const api = {
  snapshot, logs: () => logs.join(''),
  connect: () => reconnect(),
  disconnect: () => engine.disconnect(),
  settings: (patch) => {
    const p = validate(patch);
    if ((p.allowLan ?? data.settings.allowLan) && !(p.lanPassword ?? data.settings.lanPassword)) p.lanPassword = newPassword();
    // "One fixed server" starts with the one in use now.
    if (p.poolMode === 'main' && !(p.poolMain ?? data.settings.poolMain)) p.poolMain = (pool.stats().find((m) => m.used) || library.proxyServers(data).find((s) => s.outbound && !s.off))?.id || '';
    const touched = Object.keys(p).filter((k) => JSON.stringify(p[k]) !== JSON.stringify(data.settings[k]));
    Object.assign(data.settings, p);
    // In "system proxy" mode the VPN itself carries the well-known programs.
    if (active() && touched.some((k) => NEEDS_RECONNECT.includes(k) || (k === 'proxyApps' && data.settings.mode === 'proxy'))) dirty = true;
    if (touched.includes('launchAtLogin') || touched.includes('startHidden')) applyLogin();
    if (touched.includes('theme')) nativeTheme.themeSource = data.settings.theme;
    if (touched.includes('language')) speak();
    if (touched.includes('disguise')) { if (tunnel) tunnel.refused = false; syncDisguise(); }
    changed();
    updateTray();
  },
  select: async (id) => {
    if (!['auto', 'warp'].includes(id) && !library.vpnServers(data).some((s) => s.id === id && s.outbound)) throw new Error(tr('این سرور قابل استفاده نیست'));
    data.settings.selected = vpnServer = id;
    changed();
    if (active() && data.settings.mode !== 'dns') await reconnect();
  },
  /** @param {boolean} [proxy] add to the proxy section instead of the VPN's servers */
  add: async (text, proxy) => {
    const { urls, rest } = library.classify(text);
    const out = { added: 0, subs: 0, duplicate: 0, errors: [] };
    for (const url of urls) {
      try {
        const sub = library.newSub(data, url, '', !!proxy);
        const r = await refreshSub(sub, { fresh: true });
        if (data.subs.some((s) => s.id === sub.id)) continue; // added twice at the same time
        data.subs.push(sub);
        out.subs++; out.added += r.count;
      } catch (e) { out.errors.push({ line: url.slice(0, 60), error: e.message }); } // the others may still work
    }
    if (rest.trim()) {
      const r = library.addManual(data, rest, proxy ? 'proxy' : 'manual');
      out.added += r.added; out.duplicate += r.duplicate; out.errors.push(...r.errors);
    }
    changed();
    if (!out.added && !out.duplicate) throw new Error(out.errors[0]?.error || tr('لینک یا کانفیگی در این متن پیدا نشد'));
    return out;
  },
  addClipboard: async (proxy) => {
    const text = clipboard.readText();
    const picture = text.trim() ? null : clipboard.readImage();
    if (picture && !picture.isEmpty()) return { added: 0, pictures: [picture.toDataURL()] }; // of a QR code; the window reads it
    if (!text.trim()) throw new Error(tr('چیزی کپی نکرده‌ای'));
    return api.add(text, proxy);
  },
  /** The screens as they are without this window in the way, to look for a QR code; the pictures are not kept. */
  grabScreen: async () => {
    const { width, height } = screen.getAllDisplays().reduce((m, d) => ({ width: Math.max(m.width, d.size.width * d.scaleFactor), height: Math.max(m.height, d.size.height * d.scaleFactor) }), { width: 0, height: 0 });
    if (LINUX) win.hide(); else win.setOpacity(0); // Linux windows cannot be made see-through
    try {
      await new Promise((r) => setTimeout(r, 250));
      const l = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(width), height: Math.round(height) } });
      return { added: 0, screen: true, pictures: l.filter((s) => !s.thumbnail.isEmpty()).map((s) => s.thumbnail.toDataURL()) };
    } finally { if (LINUX) win.show(); else win.setOpacity(1); }
  },
  linkOf: (id) => data.servers.find((x) => x.id === id)?.raw || '',
  copyToProxy: () => { const n = library.copyToProxy(data); changed(); return n; },
  poolServer: (id, use) => {
    const s = library.proxyServers(data).find((x) => x.id === id);
    if (!s) return;
    if (use) delete s.off; else s.off = true;
    changed();
  },
  poolCheck: () => pool.check({ all: true }),
  addFile: async (proxy) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: tr('کانفیگ'), extensions: ['conf', 'txt', 'json', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }] });
    let added = 0;
    const pictures = [];
    for (const f of r.filePaths) {
      if (fs.statSync(f).size > 12e6) continue;
      const kind = path.extname(f).slice(1).toLowerCase().replace('jpg', 'jpeg');
      if (['png', 'jpeg', 'webp', 'bmp', 'gif'].includes(kind)) { pictures.push(`data:image/${kind};base64,${fs.readFileSync(f, 'base64')}`); continue; }
      const before = data.servers.length;
      const text = fs.readFileSync(f, 'utf8');
      library.addManual(data, text, proxy ? 'proxy' : 'manual');
      const s = data.servers.at(-1);
      if (data.servers.length === before + 1 && s.name === 'WireGuard') s.name = path.basename(f, path.extname(f));
      added += data.servers.length - before;
    }
    changed();
    return { added, pictures, canceled: r.canceled };
  },
  refreshSub: async (id) => {
    const sub = data.subs.find((s) => s.id === id);
    try { return await refreshSub(sub); } finally { changed(); }
  },
  refreshAll,
  renameSub: (id, name) => { const s = data.subs.find((x) => x.id === id); if (s && name.trim()) { s.name = name.trim().slice(0, 80); s.renamed = true; changed(); } },
  removeSub: (id) => { data.subs = data.subs.filter((s) => s.id !== id); library.removeServers(data, (s) => s.groupId === id); changed(); },
  renameServer: (id, name) => { const s = data.servers.find((x) => x.id === id); if (s && name.trim()) { s.name = name.trim().slice(0, 120); changed(); } },
  removeServer: (id) => { library.removeServers(data, (s) => s.id === id); changed(); },
  removeDead: (groupId) => {
    const n = data.servers.length;
    library.removeServers(data, (s) => s.groupId === groupId && s.delay < 0);
    changed();
    return n - data.servers.length;
  },
  copyLink: (id) => { const s = data.servers.find((x) => x.id === id); if (s) clipboard.writeText(s.raw); },
  copySub: (id) => { const s = data.subs.find((x) => x.id === id); if (s) clipboard.writeText(s.url); },
  test: async (groupId) => {
    if (testing) throw new Error(tr('یک تست دیگر در حال اجراست'));
    testing = true;
    try {
      const list = data.servers.filter((s) => !groupId || s.groupId === groupId);
      await engine.testServers(list, (id, ms) => {
        const s = data.servers.find((x) => x.id === id);
        if (s) { s.delay = ms; push('delay', { id, ms }); }
      }, { want: (s) => place.stale(s), found: foundPlace });
    } finally { testing = false; changed(); }
  },
  /**
   * Resolves to { best: { name, speed } or null }; to null if the user stopped it.
   * @param {string} where which button began it: that one shows how far it is
   */
  speed: async (ids, where) => {
    if (testing) throw new Error(tr('یک تست دیگر در حال اجراست'));
    testing = true;
    const job = speedJob = { where: String(where), id: '', done: 0, total: 0, stop: new AbortController() };
    const { signal } = job.stop;
    const tell = (id, patch) => { const s = data.servers.find((x) => x.id === id); if (s) Object.assign(s, patch); push('speed', { id, patch, job: snapshot().speeding }); };
    push('snapshot', snapshot());
    let best = null;
    try {
      job.end = engine.speedTest(data.servers.filter((s) => ids.includes(s.id)), {
        delay: (id, ms) => tell(id, { delay: ms }),
        next: (id, done, total) => { Object.assign(job, { id, done, total }); tell(id, {}); },
        speed: (id, speed) => { job.id = ''; tell(id, { speed, speedAt: Date.now() }); if (speed > (best?.speed || 0)) best = { name: data.servers.find((s) => s.id === id)?.name, speed }; },
      }, { signal, urls: speedUrl && [speedUrl] });
      await job.end;
      return signal.aborted ? null : { best };
    } finally { testing = false; speedJob = null; changed(); }
  },
  speedStop: () => speedJob?.stop.abort(),
  // Raha's own traffic never enters the tunnel, so it is no choice.
  apps: async () => (await listApps((p) => shell.readShortcutLink(p))).filter((a) => a.path.toLowerCase() !== process.execPath.toLowerCase() && !(LINUX && `${portableFile || process.execPath}/`.startsWith(`${a.path}/`))),
  icon: async (p) => {
    if (LINUX) return linuxapps.iconOf(String(p));
    if (typeof p !== 'string' || !/^[a-z]:\\.*\.exe$/i.test(p)) return '';
    if (!icons.has(p)) icons.set(p, app.getFileIcon(p, { size: 'normal' }).then((i) => (i.isEmpty() ? '' : i.toDataURL()), () => ''));
    return icons.get(p);
  },
  addApps: (list) => {
    const have = new Set(data.settings.apps.map((a) => a.path.toLowerCase()));
    const apps = [...data.settings.apps];
    const put = (a) => { if (!have.has(a.path.toLowerCase())) { have.add(a.path.toLowerCase()); apps.push(a); } };
    for (const a of list.map(wholeProgram)) {
      // Parts of Play Games chosen one by one earlier are covered by its folder.
      const root = playGamesRoot(String(a.path));
      if (root) for (let i = apps.length - 1; i >= 0; i--) if (apps[i].path.length > root.length && playGamesRoot(apps[i].path)) apps.splice(i, 1);
      put({ name: String(a.name), path: String(a.path), folder: !!a.folder || needsFolder(a.path) });
      if (LINUX) for (const d of linuxapps.steamGames(a.path)) put({ name: tr`بازی‌های استیم در ${path.dirname(d)}`, path: d, folder: true });
      if (/\\steam\.exe$/i.test(a.path)) for (const d of steamLibraries(a.path)) put({ name: tr`بازی‌های استیم در ${d.slice(0, 2)}`, path: d, folder: true });
    }
    // Choosing an app without a split mode would do nothing, so switch on the obvious one.
    api.settings({ apps, ...(data.settings.appMode === 'all' ? { appMode: 'only' } : {}) });
  },
  pickApp: async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: LINUX ? [] : [{ name: tr('برنامه'), extensions: ['exe'] }] });
    if (r.filePaths[0]) api.addApps([{ name: path.basename(r.filePaths[0], '.exe'), path: LINUX ? fs.realpathSync(r.filePaths[0]) : r.filePaths[0] }]);
  },
  pickFolder: async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    const f = LINUX && r.filePaths[0] ? fs.realpathSync(r.filePaths[0]) : r.filePaths[0];
    if (!f) return;
    if (LINUX && linuxapps.SHARED.has(f)) throw new Error(tr('این پوشه مال همه‌ی برنامه‌هاست؛ پوشه‌ی خود برنامه یا فایلش را انتخاب کن'));
    if (/^[a-z]:\\?$/i.test(f)) throw new Error(tr('یک پوشه انتخاب کنید، نه کل درایو'));
    api.addApps([{ name: path.basename(f), path: f, folder: true }]);
  },
  warpRegister: async () => { data.warp = await warp.register(smartFetch); changed({ now: true }); },
  warpLicense: async (key) => {
    if (!/^[\w]{8}-[\w]{8}-[\w]{8}$/.test(key.trim())) throw new Error(tr('کلید باید به شکل xxxxxxxx-xxxxxxxx-xxxxxxxx باشد'));
    data.warp = await warp.applyLicense(smartFetch, data.warp, key.trim());
    changed();
  },
  warpRemove: () => {
    data.warp = null;
    if (data.settings.selected === 'warp') data.settings.selected = '';
    api.settings({ warpMode: 'off' });
  },
  warpScan: async () => {
    if (scanning) return null;
    if (active() && data.settings.mode === 'tun') throw new Error(tr('برای جست‌وجوی Endpoint، اول اتصال تونل را قطع کنید'));
    scanning = true;
    try { return await warp.scan(data.warp, { onProgress: (done, total, found) => push('scan', { done, total, found }) }); } finally { scanning = false; }
  },
  ip: async (which) => {
    const st = engine.state;
    if (st.status !== 'on') throw new Error(tr('وصل نیست'));
    return engine.publicIp(which);
  },
  // Ids carry a letter for the core they belong to.
  connections: async () => {
    const names = new Map(data.servers.map((s) => [s.id, s.name]));
    const v = await engine.snapshot().catch(() => null);
    return { list: [...(v?.list || []).map((x) => ({ ...x, id: `v${x.id}` })), ...(pool.last?.list || []).map((x) => ({ ...x, id: `p${x.id}`, proxy: true, server: names.get(x.server) }))] };
  },
  closeConnection: (id) => (id ? (id[0] === 'p' ? pool : engine).closeConnection(id.slice(1)) : Promise.all([engine.closeConnection(), pool.closeConnection()])),
  updateRules: async () => {
    await updateRules();
    if (active() && (data.settings.bypassIran || data.settings.blockAds)) dirty = true;
    changed();
  },
  coreCheck: async (kind) => {
    if (!Object.hasOwn(CORES, kind)) throw new Error(tr('هسته‌ی ناشناخته'));
    const r = await updates.latestCore(smartFetch, kind);
    return { ...r, newer: updates.newer(r.version, current[kind]) };
  },
  coreUpdate: async (kind) => {
    const r = await api.coreCheck(kind);
    if (!r.newer) return;
    let sample;
    if (kind === 'xray') sample = sampleConfig();
    else try {
      const one = data.servers.find((s) => s.outbound && !isXray(s)) || { outbound: { type: 'socks', server: '127.0.0.1', server_port: 1 } };
      sample = buildConfig({ settings: { ...data.settings, mode: 'tun', selected: 'x' }, servers: [one], warp: data.warp, runtime: { clashPort: 1, clashSecret: 'x' } }).config;
    } catch { /* settings are incomplete; the version check still applies */ }
    const was = active();
    const { dir, key } = CORES[kind];
    const target = `${dir}.new`;
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(engine.workDir, { recursive: true });
    await updates.installCore(smartFetch, r, { targetDir: target, workDir: engine.workDir, sampleConfig: sample });
    proxyReady = false;
    await Promise.all([engine.disconnect(), pool.stop()]); // Windows cannot replace a running executable
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.renameSync(target, dir);
      data[key] = r.version;
      current[kind] = r.version;
      changed({ now: true });
    } finally { proxyReady = true; syncProxy(); if (was) reconnect(); }
  },
  updateCheck: checkUpdate,
  updateInstall: installUpdate,
  updateCancel: () => stopDownload?.abort(),
  updateSeen: () => { delete update.after; },
  updatePage: () => shell.openExternal(selfupdate.HOME),
  relaunchAdmin: () => (tunnel ? reconnect() : new Promise((resolve, reject) => {
    store.save();
    const exe = portableFile || process.execPath;
    const args = [...(app.isPackaged ? [] : [app.getAppPath()]), ...keptArgs(), '--connect'];
    const q = (s) => `'${s.replace(/'/g, "''")}'`;
    const list = args.map((a) => q(`"${a}"`)).join(',');
    app.releaseSingleInstanceLock();
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath ${q(exe)} -ArgumentList ${list} -Verb RunAs`], { windowsHide: true }, (e) => {
      if (e) { app.requestSingleInstanceLock(); reject(new Error(tr('اجازه‌ی مدیر داده نشد'))); return; }
      resolve();
      quit();
    });
  })),
  exportData: async () => {
    const r = await dialog.showSaveDialog(win, { defaultPath: 'raha-backup.json' });
    if (r.canceled) return false;
    fs.writeFileSync(r.filePath, JSON.stringify({ raha: 1, proxySplit: true, settings: data.settings, servers: data.servers, subs: data.subs, warp: data.warp }, null, 1));
    return true;
  },
  importData: async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: tr('پشتیبان رها'), extensions: ['json'] }] });
    if (r.canceled) return false;
    let j;
    try { j = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8')); } catch { j = null; }
    const text = (...v) => v.every((x) => typeof x === 'string' && x);
    if (j?.raha !== 1 || !Array.isArray(j.servers) || !Array.isArray(j.subs) || !j.servers.every((s) => text(s?.id, s?.raw, s?.name, s?.groupId))
      || !j.subs.every((s) => text(s?.id, s?.name) && library.isUrl(s.url))) throw new Error(tr('این فایل پشتیبان رها نیست'));
    const settings = validate({ ...j.settings, language: getLang(), ...(Array.isArray(j.settings?.rules) ? { rules: cleanRules(j.settings.rules) } : {}) });
    await engine.disconnect();
    Object.assign(data, { settings: { ...DEFAULTS, ...settings }, servers: j.servers, subs: j.subs, warp: j.warp || null, proxySplit: j.subs.some((s) => s.proxy) || j.servers.some((s) => s.groupId === 'proxy') || !!j.proxySplit });
    library.revive(data, { all: true });
    library.splitProxy(data);
    if (data.settings.allowLan && !data.settings.lanPassword) data.settings.lanPassword = newPassword();
    dirty = false;
    syncDisguise();
    changed({ now: true });
    return true;
  },
  // Telegram has a proxy setting of its own; this link fills it in, and Telegram asks before using it.
  // By way of Explorer, so that a Telegram started by this does not run as administrator like Raha may.
  // The quotes are needed: without them Explorer stumbles over the "=" and opens the Documents folder.
  telegramProxy: () => new Promise((resolve, reject) => {
    if (!app.getApplicationNameForProtocol('tg://')) { reject(new Error(tr('تلگرام روی این سیستم پیدا نشد'))); return; }
    if (LINUX) { shell.openExternal(`tg://socks?server=127.0.0.1&port=${data.settings.mixedPort}`).then(resolve, reject); return; }
    execFile(EXPLORER, [`"tg://socks?server=127.0.0.1&port=${data.settings.mixedPort}"`], { windowsVerbatimArguments: true }, () => resolve());
  }),
  clockSettings: () => (tunnel && !pretend ? disguise.computer.stopAutomatic().then(() => syncDisguise(true)) : shell.openExternal('ms-settings:dateandtime')),
  openLogs: () => shell.openPath(engine.workDir),
  hide: () => win.hide(),
};

ipcMain.handle('call', async (event, name, args) => {
  // Only our own page may call in.
  if (event.senderFrame !== win?.webContents.mainFrame || !Object.hasOwn(api, name)) return { error: tr('درخواست نامعتبر') };
  try { return { value: await api[name](...args) }; } catch (e) { return { error: e.message, code: e.code }; }
});

// --- engine events ---------------------------------------------------------------------------
let last = 'off';
engine.on('state', (s) => {
  push('state', { state: s, dirty });
  updateTray();
  syncDisguise(s.status === 'on' && last !== 'on');
  if (['on', 'off', 'error'].includes(s.status)) syncProxy(); // it may have taken or given back the Windows proxy
  if (s.status === 'on' && last !== 'on') {
    notify(s.warning || tr('وصل شد'));
    const ready = updates.ruleFiles(rulesDir);
    if (!s.warning && ((data.settings.bypassIran && !ready['geosite-ir']) || (data.settings.blockAds && !ready.ads))) api.updateRules().catch(() => {});
  }
  if (s.status === 'error' && last !== 'error') {
    notify(s.error);
  }
  if (s.status === 'off') dirty = false;
  // A tunnel that comes or goes changes the computer's routes under the proxy section's connections.
  const tunnel = s.status === 'on' && s.mode !== 'proxy';
  if (tunnel !== tunnelled) { tunnelled = tunnel; pool.wake().catch(() => {}); }
  last = s.status;
});
let tunnelled = false;
pool.on('state', (s) => {
  if (s.status !== 'on') stats = [];
  push('pool', { pool: s, stats });
  updateTray();
  if (!quitting) sites.sync();
});
pool.on('stats', (s) => { stats = s; if (watched()) push('stats', s); });
// The core can write hundreds of lines a second; the window gets them in bundles.
let logBatch = '';
function log(t) {
  logs.push(t);
  if (logs.length > 1500) logs.splice(0, 500);
  if (!logBatch) setTimeout(() => { if (watched()) push('log', logBatch); logBatch = ''; }, 250);
  logBatch += t;
}
engine.on('log', log);
pool.on('log', log);

let prev = null;
setInterval(async () => {
  if (!live()) { if (prev) { prev = null; traffic = { up: 0, down: 0 }; push('traffic', traffic); } return; }
  // Both sections together; each counts from the start of its own core.
  const v = await engine.snapshot().catch(() => null);
  const s = [v, pool.last];
  const now = Date.now();
  if (prev) {
    const dt = (now - prev.at) / 1000;
    const grown = (k) => s.reduce((sum, x, i) => sum + (x && prev.s[i] ? Math.max(0, x[k] - prev.s[i][k]) : 0), 0);
    const du = grown('up'); const dd = grown('down');
    const day = new Date().toLocaleDateString('en-CA');
    data.usage[day] = (data.usage[day] || 0) + du + dd;
    traffic = { up: du / dt, down: dd / dt, total: s.reduce((sum, x) => sum + (x ? x.up + x.down : 0), 0), today: data.usage[day] };
    if (watched()) push('traffic', traffic);
  }
  prev = { at: now, s };
}, 1000);
setInterval(() => {
  const keys = Object.keys(data.usage).sort();
  for (const k of keys.slice(0, -60)) delete data.usage[k];
  if (live()) store.save();
}, 60e3);

// --- window, tray, life cycle -------------------------------------------------------------------
function applyLogin() {
  if (!app.isPackaged) return;
  if (LINUX) { autostart(); return; }
  app.setLoginItemSettings({ openAtLogin: data.settings.launchAtLogin, path: portableFile || process.execPath, args: data.settings.startHidden ? ['--hidden'] : [] });
}

/** Linux: a file in the folder that every desktop goes through at the start. */
function autostart() {
  const file = path.join(app.getPath('appData'), 'autostart', 'raha.desktop');
  if (!data.settings.launchAtLogin) { fs.rmSync(file, { force: true }); return; }
  const exe = (portableFile || process.execPath).replace(/[\\"`$]/g, '\\$&').replace(/%/g, '%%');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Raha\nIcon=raha\nExec="${exe.replace(/\\/g, '\\\\')}"${data.settings.startHidden ? ' --hidden' : ''}\nX-GNOME-Autostart-enabled=true\n`);
}

function show() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function updateTray() {
  if (!tray) return;
  const s = engine.state.status;
  const label = { on: tr('وصل'), connecting: tr('در حال اتصال'), disconnecting: tr('در حال قطع'), error: tr('خطا'), off: tr('قطع') }[s];
  tray.setToolTip(tr`رها، VPN: ${label}${pool.state.status === 'on' ? tr`، پروکسی ${data.settings.mixedPort} روشن` : ''}`);
  tray.setImage(nativeImage.createFromPath(path.join(__dirname, 'ui', s === 'on' ? 'tray-on.png' : 'tray-off.png')));
  const mode = (m, l) => ({ label: l, type: 'radio', checked: data.settings.mode === m, click: () => { api.settings({ mode: m }); if (active()) connectQuietly(reconnect); } });
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: tr('باز کردن رها'), click: show },
    active() ? { label: tr('قطع VPN'), click: () => api.disconnect() } : { label: tr('وصل VPN'), click: () => connectQuietly(reconnect) },
    { type: 'separator' },
    mode('tun', tr('تونل کل سیستم')), mode('proxy', tr('پروکسی سیستم')), mode('dns', tr('فقط DNS')),
    { type: 'separator' },
    { label: tr('خروج'), click: quit },
  ]));
}

async function quit() {
  if (quitting) return;
  quitting = true;
  if (update.state === 'downloading') stopDownload.abort();
  speedJob?.stop.abort();
  try { await Promise.all([speedJob?.end?.catch(() => {}), sites.stop(), engine.disconnect(), pool.stop(), syncDisguise()]); } catch { /* leaving anyway */ }
  tunnel?.stop();
  clearTimeout(saveTimer);
  store.save();
  app.quit();
}

const loadPage = (page) => win.loadFile(path.join(__dirname, 'ui', 'index.html'), { query: { lang: getLang(), ...(LINUX && { os: 'linux' }), ...(page && { page }) } }).catch(() => {});
/** The window starts afresh in the new language, on the page where it was chosen; what a server could not do is said again. */
function speak() {
  setLang(data.settings.language);
  library.revive(data, { all: true });
  win.setTitle(tr('رها'));
  loadPage('settings');
}

function shutdown() {
  engine.releaseProxySync();
  try { disguise.restoreSync(); } catch { /* the next start tries again */ }
  try { sysproxy.clearPacSync(); } catch { /* not set */ }
  store.save();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1080, height: 740, minWidth: 780, minHeight: 560, show: false, autoHideMenuBar: true, title: tr('رها'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1415' : '#f2f5f5', icon: path.join(__dirname, 'ui', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  loadPage();
  // The checks run on somebody's desktop: out of sight, and without taking the keyboard.
  if (argv.includes('--offscreen')) { win.setSkipTaskbar(true); win.setPosition(-6000, 100); win.showInactive(); }
  win.once('ready-to-show', () => { if (!argv.includes('--hidden') && !argv.includes('--offscreen')) win.show(); });
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    if (!data.settings.closeToTray) { quit(); return; }
    win.hide();
    // Some Linux desktops have no place for the icon, and then nothing on the screen says that Raha is still there.
    if (LINUX && !data.toldHidden) { data.toldHidden = true; notify(tr('رها هنوز روشن است؛ دوباره بازش کنی، پنجره‌اش برمی‌گردد')); }
  });
  // Windows is shutting down: a proxy pointing at a dead port would survive the reboot.
  win.on('session-end', shutdown);
}

app.on('second-instance', show);
app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quit(); } });
app.on('window-all-closed', () => {});
app.on('web-contents-created', (_e, c) => c.session.setPermissionRequestHandler((_w, _p, cb) => cb(false)));

app.whenReady().then(async () => {
  nativeTheme.themeSource = data.settings.theme;
  if (!data.settings.language) { setLang(guess(app.getPreferredSystemLanguages())); data.settings.language = getLang(); }
  afterUpdate();
  createWindow();
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'ui', 'tray-off.png')));
  tray.on('click', show);
  updateTray();
  // Open connections do not survive sleep, and programs would only find out minutes later.
  powerMonitor.on('resume', () => setTimeout(() => { engine.wake().catch(() => {}); pool.wake().catch(() => {}); }, 2500));
  if (LINUX) powerMonitor.on('shutdown', shutdown);
  const recovered = Promise.all([engine.recover(), pool.recover(), disguise.recover()]).catch(() => {});
  const versions = Promise.all(Object.entries(CORES).map(async ([kind, { key }]) => {
    const bundled = await updates.coreVersion(path.join(bundledCore, updates.CORES[kind].exe)).catch(() => '');
    // A newer app may ship a newer core than the one downloaded earlier.
    if (data[key] && bundled && !updates.newer(data[key], bundled)) data[key] = '';
    current[kind] = data[key] ? await updates.coreVersion(exeOf(kind)).catch(() => '') : bundled;
  })).then(() => changed());
  await recovered;
  if (Object.values(CORES).some(({ key }) => data[key])) await versions; // decides which core to start
  proxyReady = true;
  syncProxy();
  locateSoon();
  if (engine.wanted) return; // the user was quicker
  if (argv.includes('--connect') || data.settings.autoConnect) connectQuietly(reconnect);
});
