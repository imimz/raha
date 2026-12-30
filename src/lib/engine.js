'use strict';
// The VPN's connection life cycle; the proxy section is in pool.js. No Electron in here, so the tests drive the real thing.
const { EventEmitter } = require('events');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Core, XrayCore, freePorts, portFree, sleep } = require('./core');
const { buildConfig, USER } = require('./config');
const { dropInvalid, testServers, speedTest } = require('./bench');
const { Meter } = require('./meter');
const { IPCONFIG } = require('./system');
const { LINUX } = require('./os');
const { isXray } = require('./xray');
const probe = require('./probe');
const { tr } = require('./lang');

const noAnswer = (servers) => (servers.length === 1 && servers[0].outbound.strictCert
  ? tr('سرور جواب نمی‌دهد. این کانفیگ گواهی نامعتبر را مجاز کرده، ولی Xray دیگر این گزینه را ندارد. از صاحب سرور کانفیگ تازه بگیرید.')
  : tr('هسته روشن است ولی سرور جواب نمی‌دهد. سرور دیگری را امتحان کنید.'));

class Engine extends EventEmitter {
  /**
   * @param {object} o { workDir, corePath: () => string, xrayPath: () => string, getState: () => ({settings, servers, warp}),
   *                     sysproxy, isAdmin, ruleFiles: () => object,
   *                     launch: what starts the core of a tunnel, see Core }
   */
  constructor(o) {
    super();
    Object.assign(this, o);
    this.state = { status: 'off' };
    this.queue = Promise.resolve();
    this.wanted = 0;       // bumped by every connect/disconnect; stale work checks it and quits
    this.retries = 0;
    this.watchFast = 20000;
    this.watchSlow = 150000;
    this.savedProxyFile = path.join(this.workDir, 'previous-proxy.json');
  }

  setState(patch) {
    this.state = { ...patch };
    this.emit('state', this.state);
  }

  /** Clean up after a crash: orphan cores and a system proxy that points nowhere. Connecting waits for it. */
  recover() {
    return this.serial(async () => {
      fs.mkdirSync(this.workDir, { recursive: true });
      await Promise.all([this.workDir, path.join(this.workDir, 'test')].flatMap((workDir) => [
        new Core({ corePath: this.corePath(), workDir }).killStale(), new XrayCore({ corePath: this.xrayPath(), workDir }).killStale(),
      ]));
      // Left behind by a crash, or by versions that kept them: they hold the servers' passwords.
      for (const f of ['core.json', 'xray.json', 'check', 'test']) fs.rmSync(path.join(this.workDir, f), { recursive: true, force: true });
      await this.releaseProxy().catch(() => {});
    });
  }

  async takeProxy(port) {
    let held;
    try { held = JSON.parse(fs.readFileSync(this.savedProxyFile, 'utf8')); } catch { /* not taken yet */ }
    const saved = await this.sysproxy.set(port, held);
    fs.writeFileSync(this.savedProxyFile, JSON.stringify(saved));
  }

  async releaseProxy() {
    let saved;
    try { saved = JSON.parse(fs.readFileSync(this.savedProxyFile, 'utf8')); } catch { return; }
    await this.sysproxy.restore(saved);
    fs.rmSync(this.savedProxyFile, { force: true });
  }

  /** For Windows shutdown, where nothing asynchronous gets to finish. */
  releaseProxySync() {
    try {
      this.sysproxy.restoreSync(JSON.parse(fs.readFileSync(this.savedProxyFile, 'utf8')));
      fs.rmSync(this.savedProxyFile, { force: true });
    } catch { /* nothing was changed */ }
  }

  serial(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  // Also ends a wait for a silent server, so that "disconnect" does not have to sit it out.
  newTicket() {
    clearTimeout(this.watchTimer);
    this.cancelWait?.();
    return ++this.wanted;
  }

  connect({ retry = false } = {}) {
    const ticket = this.newTicket();
    if (!retry) this.retries = 0;
    this.setState({ status: 'connecting', retry: this.retries });
    return this.serial(() => this.doConnect(ticket));
  }

  disconnect() {
    this.newTicket();
    if (this.state.status !== 'off') this.setState({ status: 'disconnecting' });
    return this.serial(async () => {
      const wasTun = this.usingTun;
      await this.teardown();
      if (wasTun) this.flushDns();
      this.setState({ status: 'off' });
    });
  }

  probeDelay() { return probe.delay(this.runtime.probePort, this.getState().settings.testUrl, 8000, `${USER}:${this.runtime.clashSecret}`); }

  /** @param {'tunnel'|'direct'} which */
  publicIp(which) { return probe.publicIp(which === 'direct' ? this.runtime.directProbePort : this.runtime.probePort, `${USER}:${this.runtime.clashSecret}`); }

  /** A page by way of the server, as text. */
  async ask(url) {
    const r = await probe.get(this.runtime.probePort, url, 8000, `${USER}:${this.runtime.clashSecret}`);
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    return r.body;
  }

  // The answer from the moment of connecting does not hold for ever: the network may only come up
  // later (started with Windows), and a server may die. So it is asked again now and then.
  watch(warned) {
    clearTimeout(this.watchTimer);
    this.watchTimer = setTimeout(() => this.recheck(), warned ? this.watchFast : this.watchSlow);
    this.watchTimer.unref();
  }

  async recheck() {
    const { core, wanted } = this;
    if (!core?.ready || this.state.mode === 'dns') return;
    const delay = await this.probeDelay() || await this.probeDelay();
    if (this.core !== core || this.wanted !== wanted || !core.ready) return;
    if (this.state.status !== 'on') return;
    const warning = delay ? null : this.noAnswer;
    if (warning !== this.state.warning) this.setState({ ...this.state, delay, warning });
    this.watch(warning);
  }

  /** After sleep, open connections look alive but are dead; programs would wait on them for minutes. */
  async wake() {
    if (!this.core?.ready) return;
    await this.closeConnection().catch(() => {});
    await this.recheck();
  }

  async teardown({ keepProxy = false } = {}) {
    let problem;
    if (!keepProxy) await this.releaseProxy().catch((e) => { problem = e; });
    await Promise.all([this.core?.stop(), this.xray?.stop()]);
    this.core = null;
    this.xray = null;
    this.usingTun = false;
    if (problem) this.emit('log', `[raha] restoring the system proxy failed: ${problem.message}\n`);
  }

  // Fake or tunnel-only DNS answers must not outlive the tunnel.
  flushDns() { execFile(...(LINUX ? ['resolvectl', ['flush-caches']] : [IPCONFIG, ['/flushdns']]), { windowsHide: true }, () => {}); }

  /** Servers for this connection, without those the core refuses. */
  async pickServers(settings, servers) {
    if (settings.mode === 'dns' || settings.selected === 'warp') return [];
    const usable = servers.filter((x) => x.outbound);
    if (settings.selected !== 'auto') {
      const one = servers.find((x) => x.id === settings.selected);
      if (!one) throw Object.assign(new Error(tr('اول یک سرور انتخاب کنید.')), { code: 'NO_SERVER' });
      if (!one.outbound) throw new Error(one.unsupported || tr('این سرور پشتیبانی نمی‌شود'));
      return [one];
    }
    const good = await dropInvalid(usable, this.bench());
    if (!good.length) throw new Error(tr('هیچ سرور قابل استفاده‌ای در فهرست نیست.'));
    return good;
  }

  async doConnect(ticket) {
    const stale = () => ticket !== this.wanted;
    if (stale()) return;
    try {
      const { settings, servers, warp } = this.getState();
      const tun = settings.mode === 'tun' || settings.mode === 'dns';
      if (tun && !this.isAdmin()) throw Object.assign(new Error(tr('این حالت به دسترسی مدیر نیاز دارد.')), { code: 'NEED_ADMIN' });
      const chosen = await this.pickServers(settings, servers);
      await this.teardown({ keepProxy: settings.mode === 'proxy' });
      if (stale()) return;
      const core = new Core({ corePath: this.corePath(), workDir: this.workDir, ...(tun && this.launch && { launch: this.launch }) });
      // All at once: asking one by one can return the same port twice.
      const viaXray = chosen.filter(isXray).length;
      const [clashPort, probePort, directProbePort, spare, ...bridged] = await freePorts(4 + (viaXray && viaXray + 1));
      const runtime = {
        clashPort, clashSecret: core.secret, probePort, directProbePort,
        cachePath: path.join(this.workDir, 'cache.db'), ruleFiles: this.ruleFiles?.() || {}, corePath: this.corePath(),
        // Beside the proxy section's port, so it is the same every time; from 49152 up Windows deals out ports itself.
        systemPort: settings.mode !== 'proxy' ? 0 : settings.mixedPort + 1 < 49152 && await portFree(settings.mixedPort + 1) ? settings.mixedPort + 1 : spare,
        ...(bridged.length ? { dialPort: bridged[0], xrayPorts: bridged.slice(1), xrayPath: this.xrayPath() } : {}),
      };
      const { config, xray: xrayConfig } = buildConfig({ settings, servers: chosen, warp, runtime });
      core.on('log', (t) => this.emit('log', t));
      core.on('exit', (code, why) => this.onCrash(core, why));
      this.core = core;
      this.runtime = runtime;
      this.meter = new Meter();
      if (xrayConfig) {
        const xray = new XrayCore({ corePath: this.xrayPath(), workDir: this.workDir });
        xray.on('log', (t) => this.emit('log', t));
        xray.on('exit', (code, why) => this.onCrash(core, why)); // one half is useless without the other
        this.xray = xray;
        await xray.start(xrayConfig);
        if (stale()) return;
      }
      await core.start(config, runtime);
      this.usingTun = tun;
      if (stale()) return;
      if (tun) this.flushDns();
      const measure = async () => {
        let ms = null;
        for (let i = 0; i < 2 && !ms && settings.mode !== 'dns' && !stale(); i++) {
          const cancelled = new Promise((r) => { this.cancelWait = () => r(null); });
          ms = await Promise.race([this.probeDelay(), cancelled]);
        }
        return ms;
      };
      const [delay] = await Promise.all([measure(), settings.mode === 'proxy' ? this.takeProxy(runtime.systemPort) : this.releaseProxy()]);
      if (stale() || this.core !== core) return;
      // Being "connected" to a server that passes no traffic is not a success; say so.
      this.noAnswer = noAnswer(chosen);
      const warning = settings.mode === 'dns' || delay ? null : this.noAnswer;
      if (settings.mode !== 'dns') this.watch(warning);
      this.setState({
        status: 'on', since: Date.now(), delay, mode: settings.mode, warning,
      });
    } catch (e) {
      if (stale()) return;
      if (this.retries && this.scheduleRetry(ticket)) return;
      await this.giveUp(e.message, e.code, this.retries > 0);
    }
  }

  scheduleRetry(ticket) {
    if (!this.getState().settings.autoReconnect || this.retries >= 5) return false;
    const wait = Math.min(1000 * 2 ** this.retries++, 15000);
    this.setState({ status: 'connecting', retry: this.retries });
    sleep(wait).then(() => { if (ticket === this.wanted) this.connect({ retry: true }).catch(() => {}); });
    return true;
  }

  async giveUp(why, code, dropped) {
    const { settings } = this.getState();
    // Kill switch: the system proxy keeps pointing at the dead port, so nothing leaks out.
    const hold = dropped && settings.killSwitch && settings.mode === 'proxy';
    await this.teardown({ keepProxy: hold });
    this.setState({ status: 'error', code, blocked: hold, error: hold ? tr`${why} اینترنت برنامه‌ها عمداً بسته مانده؛ برای باز شدن، «قطع» را بزنید.` : why });
  }

  onCrash(core, why) {
    if (this.core !== core || core.failed) return;
    core.failed = true; // both halves may report the same end
    clearTimeout(this.watchTimer);
    const ticket = this.wanted;
    // A core that keeps dying right after start must not be restarted for ever.
    if (this.state.since && Date.now() - this.state.since > 60000) this.retries = 0;
    if (this.scheduleRetry(ticket)) return;
    this.serial(async () => { if (ticket === this.wanted) await this.giveUp(why, undefined, true); });
  }

  /** Latency of many servers, measured beside the connection. */
  testServers(servers, onResult, more) { return testServers(servers, onResult, { ...this.bench(), ...more }); }

  /** How fast many servers download, one after the other. */
  speedTest(servers, on, more) { return speedTest(servers, on, { ...this.bench(), ...more }); }

  bench() { return { workDir: this.workDir, corePath: this.corePath(), xrayPath: this.xrayPath(), settings: this.getState().settings }; }

  async snapshot() { return this.core?.ready ? this.meter.read(this.core, [this.corePath(), this.xrayPath()]) : null; }

  closeConnection(id) { return this.core?.api(id ? `/connections/${encodeURIComponent(id)}` : '/connections', { method: 'DELETE' }); }
}

module.exports = { Engine };
