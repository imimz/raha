'use strict';
// "Incognito": while the VPN is on, the computer's time zone and country are those of the server. Sites see the
// server's address anyway, and a clock in Tehran beside it gives the user away. What stood there before is kept in
// a file until it has been put back, so that a crash does not leave the computer in another country.
const { EventEmitter } = require('events');
const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const { countryIn, TRACE, CITIES } = require('./place');
const { COUNTRIES, WINDOWS } = require('./zones');
const GEO_IDS = require('./geoids');
const { REG, TZUTIL, cleanEnv } = require('./system');
const { tr } = require('./lang');

const GEO = 'HKCU\\Control Panel\\International\\Geo';
const windowsName = new Map(Object.entries(WINDOWS).flatMap(([w, l]) => l.split(' ').map((z) => [z, w])));

/** Where an address is, from the answer of either site; null if it does not say. */
function placeIn(text) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  const country = String(j?.country_code || j?.country || '');
  if (!Object.hasOwn(COUNTRIES, country)) return null;
  const zone = String(j.timezone?.id || j.timezone || '');
  // A zone this list does not know would mean nothing to Windows either.
  return { country, city: typeof j.city === 'string' ? j.city.slice(0, 60) : '', zone: windowsName.has(zone) ? zone : COUNTRIES[country][0] };
}
const byCountry = (country) => (Object.hasOwn(COUNTRIES, country) ? { country, city: '', zone: COUNTRIES[country][0] } : null);

/** What of Windows this needs. Neither the time zone nor the country asks for an administrator. Without PowerShell, which may take half a minute on a slow computer. */
class Computer {
  run(file, args) {
    return new Promise((resolve, reject) => { execFile(file, args, { windowsHide: true, timeout: 10000 }, (e, out) => (e ? reject(e) : resolve(out.trim()))); });
  }

  async read() {
    const [zone, geo] = await Promise.all([this.run(TZUTIL, ['/g']), this.run(REG, ['query', GEO]).catch(() => '')]);
    return { zone, nation: /\bNation\s+REG_SZ\s+(\d+)/.exec(geo)?.[1] || '', name: /\bName\s+REG_SZ\s+(\w+)/.exec(geo)?.[1] || '' };
  }

  async setZone(zone) { await this.run(TZUTIL, ['/s', zone]); }
  setZoneSync(zone) { execFileSync(TZUTIL, ['/s', zone], { windowsHide: true, timeout: 3000 }); }
  readZoneSync() { return execFileSync(TZUTIL, ['/g'], { windowsHide: true, timeout: 3000, encoding: 'utf8' }).trim(); }
  /** How this computer calls the time zone of a place. */
  zoneOf(place) { return windowsName.get(place.zone); }
  nationOf(country) { return String(GEO_IDS[country] || ''); }
  /** The two values Windows' own settings page writes; the name came with Windows 10, and stays out where there was none. */
  async setNation({ nation, name }) {
    await this.run(REG, ['add', GEO, '/v', 'Nation', '/t', 'REG_SZ', '/d', nation, '/f']);
    if (name) await this.run(REG, ['add', GEO, '/v', 'Name', '/t', 'REG_SZ', '/d', name, '/f']);
  }
  /** Whether Windows sets the zone by itself, from where the computer is; it may undo ours. */
  async automatic() { return /Start\s+REG_DWORD\s+0x3\b/.test(await this.run(REG, ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\tzautoupdate', '/v', 'Start']).catch(() => '')); }
}

/** Linux has a time zone by its usual name and no country. Changing it needs the helper that runs as root, which also puts it back if Raha dies. */
const AUTO = ['org.gnome.desktop.datetime', 'automatic-timezone'];
class LinuxComputer {
  /** @param {Tunnel} tunnel see lib/tunnel.js */
  constructor(tunnel) { this.tunnel = tunnel; }

  readZoneSync() { return fs.readlinkSync('/etc/localtime').replace(/^.*\/zoneinfo\//, ''); }
  async read() { return { zone: this.readZoneSync(), nation: '', name: '' }; }
  async setZone(zone) {
    // Asked every few minutes; the user should not be.
    if (this.tunnel.refused) throw new Error('refused');
    await this.tunnel.start();
    await this.tunnel.zone(zone);
  }
  setZoneSync() { /* the helper does it once Raha is gone */ }
  zoneOf(place) { return place.zone; }
  nationOf() { return ''; }
  async setNation() { /* there is none */ }
  automatic() { return new Promise((resolve) => { execFile('gsettings', ['get', ...AUTO], { timeout: 5000, env: cleanEnv() }, (e, out) => resolve(!e && /true/.test(out))); }); }
  stopAutomatic() { return new Promise((resolve, reject) => { execFile('gsettings', ['set', ...AUTO, 'false'], { timeout: 5000, env: cleanEnv() }, (e) => (e ? reject(e) : resolve())); }); }
}

/** For the tests: a computer in a file. The clock of the one they run on is not theirs to change. */
class PretendComputer {
  constructor(file) { this.file = file; }

  readAll() { return JSON.parse(fs.readFileSync(this.file, 'utf8')); }
  put(o) { fs.writeFileSync(this.file, JSON.stringify({ ...this.readAll(), ...o })); }
  async read() { const { zone, nation } = this.readAll(); return { zone, nation }; }
  readZoneSync() { return this.readAll().zone; }
  setZoneSync(zone) { this.put({ zone }); }
  async setZone(zone) { if (this.readAll().refuse) throw new Error('refused'); this.put({ zone }); }
  zoneOf(place) { return windowsName.get(place.zone); }
  nationOf(country) { return String(country.charCodeAt(0) * 100 + country.charCodeAt(1)); }
  async setNation({ nation }) { this.put({ nation }); }
  async automatic() { return !!this.readAll().automatic; }
}

// An INI file because the uninstaller has to read it as well, see build/installer.nsh.
const toIni = (o) => Object.entries(o).map(([k, v]) => `[${k}]\r\nzone=${v.zone}\r\nnation=${v.nation}\r\nname=${v.name || ''}\r\n`).join('');
function fromIni(text) {
  const part = (name) => { const m = new RegExp(`\\[${name}\\]\\r?\\nzone=(.*)\\r?\\nnation=(\\d*)\\r?\\nname=(\\w*)`).exec(text); return m && { zone: m[1].trim(), nation: m[2], name: m[3] }; };
  const [before, ours] = [part('before'), part('ours')];
  return before?.zone && ours ? { before, ours } : null;
}

class Disguise extends EventEmitter {
  /** @param {object} o { file: where the old values are kept, ask: (url) => Promise<string> by way of the server, computer, every: ms } */
  constructor({ file, ask, computer = new Computer(), every = 180e3, again = 30e3 }) {
    super();
    Object.assign(this, { file, ask, computer, every, again, state: { on: false }, wanted: false, turn: 0, queue: Promise.resolve() });
  }

  setState(s) { this.state = s; this.emit('state', s); }
  serial(fn) { const p = this.queue.then(fn); this.queue = p.catch(() => {}); return p; }
  kept() { try { return fromIni(fs.readFileSync(this.file, 'latin1')); } catch { return null; } }

  /** @param {'on'|'off'|'hold'} want  "hold" while a connection is being mended: neither is right, so nothing changes */
  follow(want, { fresh = false } = {}) {
    if (want === 'hold') { clearTimeout(this.timer); this.timer = null; return this.queue; }
    const on = want === 'on';
    if (on === this.wanted && !fresh && (!on || this.timer)) return this.queue;
    this.wanted = on;
    clearTimeout(this.timer);
    this.timer = null;
    const turn = ++this.turn;
    return on ? this.look(turn) : this.serial(() => this.restore()).catch(() => {});
  }

  /** Also asked again now and then: "automatic" may have moved on to a server in another country. */
  async look(turn) {
    const next = (ms) => { if (turn !== this.turn) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.look(turn), ms); this.timer.unref?.(); };
    next(this.every);
    try {
      const trace = await this.ask(TRACE).catch(() => '');
      const ip = /^ip=(\S+)/m.exec(trace)?.[1] || '';
      if (turn !== this.turn || (ip && this.state.on && ip === this.ip)) return;
      let place = null;
      for (const url of CITIES) { place = placeIn(await this.ask(url).catch(() => '')); if (place) break; }
      place ||= byCountry(countryIn(trace));
      if (turn !== this.turn) return;
      if (!place) { if (!this.state.on) this.setState({ on: false, error: tr('جای سرور معلوم نشد؛ کمی بعد دوباره پرسیده می‌شود.') }); next(this.again); return; }
      await this.serial(async () => { if (turn === this.turn) await this.apply(place); });
      this.ip = ip;
    } catch { if (turn === this.turn) { this.setState({ on: false, error: tr('ویندوز اجازه نداد ساعت عوض شود.') }); next(this.every); } }
  }

  async apply(place) {
    const now = await this.computer.read();
    const held = this.kept();
    // Whatever is not ours was put there by the user, and is what they get back.
    const before = held ? { zone: now.zone === held.ours.zone ? held.before.zone : now.zone, ...(now.nation === held.ours.nation ? { nation: held.before.nation, name: held.before.name } : { nation: now.nation, name: now.name }) } : now;
    const ours = { zone: this.computer.zoneOf(place), nation: before.nation && this.computer.nationOf(place.country), name: before.name && place.country };
    fs.writeFileSync(this.file, toIni({ before, ours }), { flush: true });
    if (now.zone !== ours.zone) await this.computer.setZone(ours.zone);
    if (ours.nation && now.nation !== ours.nation) await this.computer.setNation(ours).catch(() => {}); // sites do not see it, some programs do
    this.setState({ on: true, ...place, automatic: await this.computer.automatic() });
  }

  /** Puts back only what is still as this left it. */
  async restore() {
    this.ip = '';
    const held = this.kept();
    if (held) {
      const now = await this.computer.read();
      if (now.zone === held.ours.zone && now.zone !== held.before.zone) await this.computer.setZone(held.before.zone);
      if (held.before.nation && now.nation === held.ours.nation && now.nation !== held.before.nation) await this.computer.setNation(held.before).catch(() => {});
      fs.rmSync(this.file, { force: true });
    }
    if (this.state.on || this.state.error) this.setState({ on: false });
  }

  /** After a crash. */
  recover() { return this.serial(() => this.restore()).catch(() => {}); }

  /** Windows is shutting down and waits for nothing slow: the clock now, the rest at the next start. */
  restoreSync() {
    this.turn++;
    const held = this.kept();
    if (held && this.computer.readZoneSync() === held.ours.zone) this.computer.setZoneSync(held.before.zone);
  }
}

module.exports = { Disguise, Computer, LinuxComputer, PretendComputer, placeIn, byCountry, windowsName };
