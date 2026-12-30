'use strict';
// Linux: the "system proxy" is a setting of the desktop. GNOME and its relatives (Cinnamon, Budgie, Unity…) keep it in
// gsettings, where most programs look; KDE has a file of its own. Same methods as SystemProxy in lib/sysproxy.js.
const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cleanEnv } = require('./system');
const { isOurPac } = require('./sysproxy');
const { tr } = require('./lang');

const LOCAL = ['localhost', '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '::1'];
const options = () => ({ timeout: 5000, encoding: 'utf8', env: cleanEnv() });
const run = ([file, ...args]) => new Promise((resolve, reject) => { execFile(file, args, options(), (e, out) => (e ? reject(e) : resolve(out))); });
const runSync = ([file, ...args]) => execFileSync(file, args, { ...options(), stdio: ['ignore', 'pipe', 'ignore'] });

/**
 * A desktop: the command that shows its proxy settings, how to read the answer, and the commands that write them.
 * What it reads is { kind: 'none'|'manual'|'auto'|other, server, pac, raw }; raw is what puts everything back.
 */
const G = 'org.gnome.system.proxy';
const PARTS = ['http', 'https', 'ftp', 'socks'];
const gnome = {
  show: ['gsettings', 'list-recursively', G],
  read(text) {
    const raw = {};
    for (const l of text.split('\n')) { const m = /^(org\.gnome\.system\.proxy\S*) (\S+) (.*)$/.exec(l.trim()); if (m) raw[`${m[1]} ${m[2]}`] = m[3]; }
    const word = (k) => (raw[k] || '').replace(/^'(.*)'$/, '$1');
    return { kind: word(`${G} mode`) || 'none', server: `${word(`${G}.http host`)}:${raw[`${G}.http port`]}`, pac: word(`${G} autoconfig-url`), raw };
  },
  // The mode comes last, so that no program meets a half-written setting.
  write: (raw) => Object.entries(raw).filter(([k]) => /^\S+ (mode|autoconfig-url|ignore-hosts|host|port)$/.test(k)).sort(([a], [b]) => / mode$/.test(a) - / mode$/.test(b)).map(([k, v]) => ['gsettings', 'set', ...k.split(' '), v]),
  manual: (host, port) => ({ ...Object.fromEntries(PARTS.flatMap((p) => [[`${G}.${p} host`, `'${host}'`], [`${G}.${p} port`, String(port)]])), [`${G} ignore-hosts`]: `[${LOCAL.map((x) => `'${x}'`).join(', ')}]`, [`${G} mode`]: "'manual'" }),
  auto: (url) => ({ [`${G} autoconfig-url`]: `'${url}'`, [`${G} mode`]: "'auto'" }),
  none: { [`${G} autoconfig-url`]: "''", [`${G} mode`]: "'none'" },
};

const KEYS = ['ProxyType', 'Proxy Config Script', 'httpProxy', 'httpsProxy', 'ftpProxy', 'socksProxy', 'NoProxyFor', 'ReversedException'];
const KIO = ['dbus-send', '--type=signal', '/KIO/Scheduler', 'org.kde.KIO.Scheduler.reparseSlaveConfiguration', 'string:'];
/** @param {string} tool kwriteconfig6 or kwriteconfig5 */
const kde = (tool, file = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'kioslaverc')) => ({
  file,
  read(text) {
    const part = /^\[Proxy Settings\]\r?\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(text)?.[1] || '';
    const raw = Object.fromEntries(KEYS.map((k) => [k, new RegExp(`^${k}(?:\\[\\$\\w+\\])?=(.*)$`, 'm').exec(part)?.[1] ?? null]));
    return { kind: { 0: 'none', 1: 'manual', 2: 'auto' }[raw.ProxyType || 0] || 'other', server: (raw.httpProxy || '').replace(/^\w+:\/\//, '').replace(/[ :](\d+)\/?$/, ':$1'), pac: raw['Proxy Config Script'] || '', raw };
  },
  write: (raw) => [...Object.entries(raw).map(([k, v]) => [tool, '--file', file, '--group', 'Proxy Settings', '--key', k, ...(v === null ? ['--delete'] : ['--', v])]), KIO],
  manual: (host, port) => ({ httpProxy: `http://${host} ${port}`, httpsProxy: `http://${host} ${port}`, ftpProxy: `http://${host} ${port}`, socksProxy: `socks://${host} ${port}`, NoProxyFor: LOCAL.join(','), ReversedException: 'false', ProxyType: '1' }),
  auto: (url) => ({ 'Proxy Config Script': url, ProxyType: '2' }),
  none: { 'Proxy Config Script': null, ProxyType: '0' },
});

/** For the tests: a desktop in a file. */
const pretend = (file) => ({
  name: 'pretend', file,
  read: (text) => { const raw = { kind: 'none', server: '', pac: '', ...JSON.parse(text || '{}') }; return { ...raw, raw }; },
  write: (raw) => [['node:write', JSON.stringify(raw)]],
  manual: (host, port) => ({ kind: 'manual', server: `${host}:${port}` }), auto: (url) => ({ kind: 'auto', pac: url }), none: { kind: 'none', pac: '' },
});

/** The desktops whose setting counts here; on KDE both, because many programs only know that of GNOME. */
async function find(desktop = process.env.XDG_CURRENT_DESKTOP || '') {
  const has = (c) => run(c).then(() => true, () => false);
  const out = [];
  if (/KDE/i.test(desktop)) for (const tool of ['kwriteconfig6', 'kwriteconfig5']) if (!out.length && await has([tool, '--help'])) out.push({ name: 'kde', ...kde(tool) });
  if (await has(['gsettings', 'get', G, 'mode'])) out.push({ name: 'gnome', ...gnome });
  return out;
}

class DeskProxy {
  /** @param {{key?: string}} [o] key: a file in place of the real desktop, for the tests */
  constructor({ key } = {}) { this.key = key; }

  async desks() {
    this.found ||= this.key ? [pretend(this.key)] : await find();
    if (!this.found.length) { this.found = null; throw new Error(tr('میزکار این لینوکس تنظیم پروکسی‌ای ندارد که رها بشناسد. روش «تونل» را انتخاب کن.')); }
    return this.found;
  }

  text(d) { try { return fs.readFileSync(d.file, 'utf8'); } catch { return ''; } }
  async look(d) { return d.read(d.file ? this.text(d) : await run(d.show)); }
  lookSync(d) { return d.read(d.file ? this.text(d) : runSync(d.show)); }
  put(d, raw) { fs.writeFileSync(d.file, JSON.stringify({ ...JSON.parse(this.text(d) || '{}'), ...JSON.parse(raw) })); }
  async write(d, raw) { for (const c of d.write(raw)) if (c[0] === 'node:write') this.put(d, c[1]); else await run(c).catch((e) => { if (c !== KIO) throw e; }); }
  writeSync(d, raw) { for (const c of d.write(raw)) if (c[0] === 'node:write') this.put(d, c[1]); else try { runSync(c); } catch (e) { if (c !== KIO) throw e; } }

  /** In the words of Windows, which lib/sites.js speaks. */
  async peek() {
    const all = await Promise.all((await this.desks()).map((d) => this.look(d)));
    const auto = all.filter((x) => x.kind === 'auto').map((x) => x.pac || 'wpad');
    const manual = all.find((x) => !['none', 'auto'].includes(x.kind));
    // Someone else's entry on either desktop counts before ours on the other.
    return { enable: manual ? 1 : 0, server: manual?.server || '', override: '', pac: auto.find((x) => !isOurPac(x)) || auto[0] || '' };
  }

  read() { return this.peek(); }

  async setPac(url) {
    for (const d of await this.desks()) { const now = await this.look(d); if (now.kind === 'none' || (now.kind === 'auto' && isOurPac(now.pac))) await this.write(d, d.auto(url)); }
  }

  async clearPac() { for (const d of await this.desks()) { const now = await this.look(d); if (now.kind === 'auto' && isOurPac(now.pac)) await this.write(d, d.none); } }

  clearPacSync() { for (const d of this.found || []) { const now = this.lookSync(d); if (now.kind === 'auto' && isOurPac(now.pac)) this.writeSync(d, d.none); } }

  // Only Discord's updater on Windows needs these.
  async setPlain() { /* nothing */ }
  async clearPlain() { /* nothing */ }

  /** @param {object} [held] what an earlier set() returned, if it was never restored */
  async set(port, held) {
    const ours = `127.0.0.1:${port}`;
    const before = {};
    for (const d of await this.desks()) {
      const now = await this.look(d);
      const mine = now.kind === 'manual' && (now.server === held?.ours || now.server === ours);
      before[d.name] = mine && held?.before[d.name] ? held.before[d.name] : mine || (now.kind === 'auto' && isOurPac(now.pac)) ? { ...now.raw, ...d.none } : now.raw;
      await this.write(d, d.manual('127.0.0.1', port));
    }
    return { ours, before };
  }

  /** Leaves the settings alone if someone else has changed them in the meantime. */
  async restore(saved) {
    let done = false;
    for (const d of saved ? await this.desks() : []) {
      const now = await this.look(d);
      if (now.kind !== 'manual' || now.server !== saved.ours || !saved.before[d.name]) continue;
      await this.write(d, saved.before[d.name]);
      done = true;
    }
    return done;
  }

  restoreSync(saved) {
    for (const d of this.found || []) { const now = this.lookSync(d); if (now.kind === 'manual' && now.server === saved.ours && saved.before[d.name]) this.writeSync(d, saved.before[d.name]); }
  }
}

module.exports = { DeskProxy, gnome, kde, find };
