'use strict';
// The proxy section: a port that is open for as long as the app runs, with cores of its own, so that
// nothing the VPN does can interrupt it. Its servers are watched, and a load balancer decides
// which of them the next connection takes. No Electron in here.
const { EventEmitter } = require('events');
const path = require('path');
const os = require('os');
const { LINUX } = require('./os');
const { Core, XrayCore, freePorts, portFree, sleep } = require('./core');
const { buildConfig, slotCount, DEFAULTS } = require('./config');
const { dropInvalid } = require('./bench');
const { Meter } = require('./meter');
const { isXray } = require('./xray');
const probe = require('./probe');
const { tr } = require('./lang');

const MODES = ['fastest', 'load', 'stable', 'spread', 'main'];
const MAX = 300;          // servers in use at once; the rest of a huge subscription would only be tested for nothing
const DEAD = 'هیچ‌کدام از سرورهای پروکسی جواب نمی‌دهند. رها مدام دوباره امتحان می‌کند.';
/** Linux: where other devices of the network reach this computer. They change with the network, so sync() looks again. */
const lanAddresses = () => (LINUX ? Object.entries(os.networkInterfaces()).filter(([n]) => n !== 'Raha').flatMap(([, l]) => l).filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address).sort() : []);
// Settings that end up in the core's configuration; the others take effect while it runs.
const IN_CONFIG = ['mixedPort', 'allowLan', 'lanPassword', 'ipv6', 'dnsRemote', 'dnsRemoteCustom', 'dnsDirect', 'dnsDirectCustom',
  'bypassIran', 'blockAds', 'blockQuic', 'fragment', 'mux', 'rules', 'logLevel'];

const mean = (l) => l.reduce((a, b) => a + b, 0) / l.length;
const answers = (m) => m.history.filter((x) => x !== null);
/** The middle one of the last three answers, so that one slow reply does not move everything. */
const ping = (m) => { const l = answers(m).slice(-3).sort((a, b) => a - b); return l.length ? l[l.length >> 1] : Infinity; };
/** Average, plus how much it jumps about, plus a heavy price for every time it did not answer. */
function steadiness(m) {
  const l = answers(m);
  if (!l.length) return Infinity;
  const avg = mean(l);
  return avg + 2 * Math.sqrt(mean(l.map((x) => (x - avg) ** 2))) + 3000 * (1 - l.length / m.history.length);
}

/** The best one, but the present one stays until another is clearly better; hopping about helps nobody. */
function best(list, score, present) {
  const top = list.reduce((a, b) => (score(b) < score(a) ? b : a));
  return present && list.includes(present) && score(present) <= score(top) * 1.25 + 30 ? present : top;
}

/**
 * Deals the slots out by how busy each server is: its share of the open connections and of the
 * traffic of the last seconds. The idle ones get most slots, the busiest one maybe none.
 */
function byLoad(list, count) {
  const conns = list.reduce((a, m) => a + m.conns, 0) || 1;
  const speed = list.reduce((a, m) => a + m.speed, 0) || 1;
  const load = new Map(list.map((m) => [m, m.conns / conns + m.speed / speed]));
  const out = Array.from({ length: count }, () => {
    const m = list.reduce((a, b) => (load.get(b) < load.get(a) ? b : a));
    load.set(m, load.get(m) + 2 / count);
    return m;
  });
  return out.sort((a, b) => list.indexOf(a) - list.indexOf(b)); // so that as few slots as possible change
}

class Pool extends EventEmitter {
  /** @param {object} o { workDir, corePath, xrayPath, getState: () => ({settings, servers, warp}), ruleFiles } */
  constructor(o) {
    super();
    Object.assign(this, o);
    this.state = { status: 'off' };   // off | starting | on | error; note = why it is on but useless, or the error
    this.queue = Promise.resolve();
    this.wanted = 0;
    this.tries = 0;
    this.signature = '';
    this.members = [];
    this.slots = [];
    this.last = null;                 // latest traffic reading
    this.times = { active: 60000, idle: 300000, all: 300000, dead: 15000, tick: 1000, stall: 5000, avoid: 180000 };
  }

  setState(s) { this.state = s; this.emit('state', s); }

  serial(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  newTicket() {
    clearTimeout(this.retryTimer);
    return ++this.wanted;
  }

  /** Ends cores a crash left behind. */
  recover() {
    return this.serial(() => Promise.all([
      new Core({ corePath: this.corePath(), workDir: this.workDir }).killStale(), new XrayCore({ corePath: this.xrayPath(), workDir: this.workDir }).killStale()]));
  }

  /**
   * Brings the proxy in line with the settings and servers of this moment. Safe to call after any
   * change: the cores only restart, and connections only break, if their configuration is affected.
   */
  sync() {
    const { settings, servers, warp } = this.getState();
    const on = settings.keepAlive && servers.some((s) => s.outbound && !s.off);
    const signature = on ? JSON.stringify([IN_CONFIG.map((k) => settings[k]), servers.filter((s) => s.outbound).map((s) => s.id).sort(), Object.keys(this.ruleFiles?.() || {}),
      settings.allowLan && lanAddresses(), settings.warpMode === 'before' && [settings.warpEndpoint, warp?.privateKey]]) : '';
    if (signature === this.signature) {
      if (this.core?.ready) { this.assign(); if (this.members.some((m) => m.alive === null && this.enabled(m))) this.check(); }
      return this.queue;
    }
    if (!on) return this.stop();
    this.signature = signature;
    this.tries = 0;
    this.setState({ status: 'starting' });
    return this.start();
  }

  stop() {
    this.newTicket();
    this.signature = '';
    return this.serial(async () => { await this.halt(); if (!this.signature) this.setState({ status: 'off' }); });
  }

  start() {
    const ticket = this.newTicket();
    return this.serial(() => this.run(ticket));
  }

  async halt() {
    clearTimeout(this.checkTimer);
    clearInterval(this.ticker);
    const { core, xray } = this;
    this.core = null; this.xray = null; this.members = []; this.slots = []; this.last = null; this.current = null;
    await Promise.all([core?.stop(), xray?.stop()]);
  }

  async run(ticket) {
    const stale = () => ticket !== this.wanted;
    if (stale()) return;
    try {
      await this.halt();
      const { settings, servers, warp } = this.getState();
      const usable = servers.filter((s) => s.outbound);
      const list = [...usable.filter((s) => !s.off), ...usable.filter((s) => s.off)].slice(0, MAX);
      if (!await this.waitForPort(settings, stale)) {
        if (stale()) return;
        throw new Error(tr`پورت ${settings.mixedPort} را برنامه‌ی دیگری گرفته است. عددش را عوض کنید یا آن برنامه را ببندید.`);
      }
      try { await this.launch(list, settings, warp, stale); } catch (e) {
        await this.halt();
        if (stale()) return;
        // One bad server spoils the whole configuration. Looking for it takes time, so only when needed.
        const good = await dropInvalid(list, { workDir: this.workDir, corePath: this.corePath(), xrayPath: this.xrayPath(), settings });
        if (stale()) return;
        if (!good.length || good.length === list.length) throw e;
        await this.launch(good, settings, warp, stale);
      }
      if (stale()) return;
      this.since = Date.now();
      this.setState({ status: 'on', note: null });
      this.ticker = setInterval(() => this.tick().catch(() => {}), this.times.tick);
      this.check({ all: true });
    } catch (e) {
      if (stale()) return;
      await this.halt();
      if (!stale()) this.failed(e.message);
    }
  }

  async launch(list, settings, warp, stale) {
    const core = new Core({ corePath: this.corePath(), workDir: this.workDir });
    const n = list.filter(isXray).length;
    const [clashPort, probePort, ...bridged] = await freePorts(2 + (n && n + 1));
    const runtime = {
      clashPort, probePort, clashSecret: core.secret, ruleFiles: this.ruleFiles?.() || {}, corePath: this.corePath(),
      lan: lanAddresses(), ...(n ? { dialPort: bridged[0], xrayPorts: bridged.slice(1), xrayPath: this.xrayPath() } : {}),
    };
    const built = buildConfig({ settings: { ...settings, mode: 'pool' }, servers: list, warp, runtime });
    core.on('log', (t) => this.emit('log', t));
    core.on('exit', (_c, why) => this.crashed(core, why));
    this.core = core;
    if (built.xray) {
      const xray = new XrayCore({ corePath: this.xrayPath(), workDir: this.workDir });
      xray.on('log', (t) => this.emit('log', t));
      xray.on('exit', (_c, why) => this.crashed(core, why));
      this.xray = xray;
      await xray.start(built.xray);
      if (stale()) return;
    }
    await core.start(built.config, runtime);
    this.probePort = probePort;
    this.meter = new Meter();
    this.members = list.map((s, i) => ({ id: s.id, tag: `server-${i}`, login: `t${i}:${core.secret}`, history: [], stalls: [], alive: null, ms: null, conns: 0, speed: 0 }));
    this.slots = Array(slotCount(list)).fill(this.members[0]); // what a new group points at
    this.dns = this.members[0];
    this.turn = 0;
    this.seen = new Map();
    this.usedAt = Date.now();
  }

  /** A copy of the app that is just closing (after "run as administrator") may hold the port a little longer. */
  async waitForPort({ mixedPort, allowLan }, stale) {
    for (let i = 0; i < 12 && !stale(); i++) {
      if (await portFree(mixedPort) && (!allowLan || LINUX || await portFree(mixedPort, '0.0.0.0'))) return true;
      await sleep(150);
    }
    return false;
  }

  crashed(core, why) {
    if (this.core !== core || core.failed) return;
    core.failed = true; // both halves may report the same end
    const ticket = this.newTicket();
    this.serial(async () => { if (ticket === this.wanted) { await this.halt(); this.failed(why); } });
  }

  // Never given up on: other programs rely on this port.
  failed(why) {
    if (this.since && Date.now() - this.since > 60000) this.tries = 0;
    this.since = 0;
    this.setState({ status: 'error', note: why });
    const ticket = this.wanted;
    this.retryTimer = setTimeout(() => { if (ticket === this.wanted) this.start(); }, Math.min(1000 * 2 ** this.tries++, 30000));
    this.retryTimer.unref();
  }

  // --- health -------------------------------------------------------------------------------
  enabled(m) { return !this.getState().servers.find((s) => s.id === m.id)?.off; }

  async measure(m) {
    const { core } = this;
    // Not the core's own delay test: that one ignores http addresses.
    const once = () => probe.delay(this.probePort, this.getState().settings.testUrl, 5000, m.login);
    const gone = () => this.core !== core || !core.ready;
    let ms = await once();
    if (gone()) return;
    ms ??= await once();
    if (gone()) return;
    const died = m.alive && ms === null;
    m.history = [...m.history, ms].slice(-10);
    m.ms = ms; m.alive = ms !== null;
    await this.assign();
    // Programs would sit waiting on its open connections for minutes; closed ones they open again elsewhere.
    if (died && this.members.some((x) => x.alive)) await this.closeFor(m);
  }

  /** Measures the servers in use, or all of them, a few at a time. */
  check({ all = false } = {}) {
    if (this.checking && (this.checking.all || !all)) return this.checking.done;
    const { core } = this;
    const before = this.checking?.done;
    const job = { all };
    job.done = (async () => {
      await before;
      if (!core?.ready || this.core !== core) return;
      clearTimeout(this.checkTimer);
      const { settings } = this.getState();
      if (all) this.turn += this.slots.length; // more servers than slots: others get a turn now
      const members = this.members.filter((m) => this.enabled(m) && (all || m.alive === null || this.slots.includes(m) || (settings.poolMode === 'main' && m.id === settings.poolMain)));
      let next = 0;
      await Promise.all(Array.from({ length: 16 }, async () => { while (next < members.length && this.core === core) await this.measure(members[next++]); }));
      if (this.core !== core) return;
      if (all) this.checkedAll = Date.now();
      const alive = this.members.some((m) => m.alive && this.enabled(m));
      if (!alive && !all && this.members.length > members.length) { setImmediate(() => this.check({ all: true })); return; }
      // WireGuard servers look names up through the pool itself, so a dead one must not keep that place.
      if (!alive) await this.point(this.members.filter((m) => this.enabled(m)).at(this.turn++ % members.length));
      const note = alive ? null : tr(DEAD);
      if (this.state.status === 'on' && note !== this.state.note) this.setState({ status: 'on', note });
      this.plan(alive);
    })().catch(() => {}).finally(() => { if (this.checking === job) this.checking = null; });
    this.checking = job;
    return job.done;
  }

  plan(alive) {
    const { active, idle, all, dead } = this.times;
    const wait = !alive ? dead : Date.now() - this.usedAt > idle ? idle : active;
    clearTimeout(this.checkTimer);
    this.checkTimer = setTimeout(() => this.check({ all: !alive || Date.now() - this.checkedAll >= Math.max(all, this.members.length * 3000) }), wait);
    this.checkTimer.unref();
  }

  /** After sleep, or when the VPN changed the computer's routes: open connections look alive but are dead. */
  async wake() {
    if (!this.core?.ready) return;
    await this.closeConnection().catch(() => {});
    await this.check({ all: true });
  }

  /**
   * A server may answer the ping and still leave part of the requests unanswered. That shows in the real
   * traffic: something was sent and nothing came back. Two different sites have to fail, as one alone may
   * simply be down. Such a server is avoided for a few minutes, if there is another.
   */
  shaky(m) {
    const from = Date.now() - this.times.avoid;
    m.stalls = m.stalls.filter((x) => x.at > from);
    return new Set(m.stalls.map((x) => x.host)).size > 1;
  }

  // --- load balancing -----------------------------------------------------------------------
  /** Which server each slot should use now, or null to leave everything as it is. */
  choose() {
    const { settings } = this.getState();
    const mode = MODES.includes(settings.poolMode) ? settings.poolMode : DEFAULTS.poolMode;
    const answering = this.members.filter((m) => m.alive && this.enabled(m));
    const sound = answering.filter((m) => !this.shaky(m));
    const alive = sound.length ? sound : answering;
    const count = this.slots.length;
    if (!alive.length) {
      // Nothing is known yet, or nothing answers. Only make sure that no switched-off server is used.
      const any = this.members.filter((m) => this.enabled(m));
      return this.slots.every((m) => this.enabled(m)) || !any.length ? null : Array(count).fill(any[0]);
    }
    if (mode === 'load') return byLoad(alive, count);
    if (mode === 'spread') return Array.from({ length: count }, (_, i) => alive[(i + (alive.length > count ? this.turn : 0)) % alive.length]);
    const main = mode === 'main' && answering.find((m) => m.id === settings.poolMain);
    this.current = main || best(alive, mode === 'stable' ? steadiness : ping, this.current);
    return Array(count).fill(this.current);
  }

  /** Points the slots at the servers they should use. New connections follow at once, open ones stay where they are. */
  async assign() {
    if (this.assigning) { this.again = true; return; }
    this.assigning = true;
    try {
      do {
        this.again = false;
        const { core } = this;
        const want = this.choose();
        if (!want || !core?.ready) return;
        for (let i = 0; i < want.length; i++) {
          if (this.slots[i] === want[i]) continue;
          await core.api(`/proxies/slot-${i}`, { method: 'PUT', body: { name: want[i].tag } });
          if (this.core !== core) return;
          this.slots[i] = want[i];
        }
        // Name lookups keep one connection open, so they move only when they have to.
        if (!want.includes(this.dns)) {
          await core.api('/proxies/pool-dns', { method: 'PUT', body: { name: want[0].tag } });
          if (this.core !== core) return;
          this.dns = want[0];
        }
      } while (this.again);
    } catch { /* the core is going down; that is handled elsewhere */ } finally { this.assigning = false; }
  }

  async point(m) {
    const { core } = this;
    if (!m) return;
    for (const tag of [...this.slots.keys()].map((i) => `slot-${i}`).concat('pool-dns')) await core.api(`/proxies/${tag}`, { method: 'PUT', body: { name: m.tag } }).catch(() => {});
    if (this.core === core) { this.slots.fill(m); this.dns = m; }
  }

  // --- traffic --------------------------------------------------------------------------------
  async tick() {
    const { core } = this;
    if (!core?.ready || this.ticking) return;
    this.ticking = true;
    try {
      const s = await this.meter.read(core);
      if (this.core !== core) return;
      const now = Date.now();
      const dt = Math.max(0.2, (now - (this.last?.at || now - 1000)) / 1000);
      const byTag = new Map(this.members.map((m) => [m.tag, m]));
      const sums = new Map(this.members.map((m) => [m, { conns: 0, bytes: 0, stuck: [] }]));
      const seen = new Map();
      for (const c of s.list) {
        const m = byTag.get(c.out);
        c.server = m?.id;
        if (!m) continue;
        const was = this.seen.get(c.id) || { up: 0, down: 0, at: now };
        const sum = sums.get(m);
        sum.conns++;
        sum.bytes += c.up - was.up + c.down - was.down;
        // Asked something and heard nothing for a while. (UDP need not answer.)
        if (c.net === 'tcp' && c.up > 0 && c.down === 0 && now - was.at > this.times.stall && !was.told) { sum.stuck.push(c); was.told = true; }
        seen.set(c.id, { up: c.up, down: c.down, at: was.at, told: was.told });
      }
      this.seen = seen;
      let ask = false;
      for (const [m, x] of sums) {
        m.conns = x.conns;
        m.speed = m.speed * 0.6 + (x.bytes / dt) * 0.4;
        if (m.speed < 1) m.speed = 0;
        if (!x.stuck.length) continue;
        ask = true;
        const before = this.shaky(m);
        m.stalls.push(...x.stuck.map((c) => ({ host: c.host, at: now })));
        if (this.shaky(m) && !before) m.history = [...m.history, null].slice(-10); // counts against it for "stable"
        // What is waiting may still get its answer, so it is left alone; new connections go elsewhere.
        if (this.shaky(m) && !before) await this.assign();
      }
      if (this.core !== core) return;
      if (seen.size) this.usedAt = now;
      this.last = { ...s, at: now };
      if (ask) this.check();
      if (this.getState().settings.poolMode === 'load') await this.assign();
      this.emit('stats', this.stats());
    } finally { this.ticking = false; }
  }

  stats() {
    const used = new Set(this.slots);
    const known = this.members.some((m) => m.alive);
    return this.members.map((m) => ({ id: m.id, ms: m.ms, alive: m.alive, conns: m.conns, speed: Math.round(m.speed), used: known && used.has(m), shaky: this.shaky(m) }));
  }

  async closeFor(m) {
    const { core } = this;
    const { list } = await this.meter.read(core);
    await Promise.all(list.filter((c) => c.out === m.tag).map((c) => core.api(`/connections/${encodeURIComponent(c.id)}`, { method: 'DELETE' }).catch(() => {})));
  }

  closeConnection(id) { return this.core?.api(id ? `/connections/${encodeURIComponent(id)}` : '/connections', { method: 'DELETE' }); }
}

module.exports = { Pool, MODES, byLoad, best, steadiness, ping };
