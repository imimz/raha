'use strict';
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const crypto = require('crypto');
const dgram = require('dgram');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { POWERSHELL } = require('./system');
const { LINUX } = require('./os');
const { tr } = require('./lang');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// eslint-disable-next-line no-control-regex
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

// Between choosing a port and using it, another core of this app may be starting too.
const promised = new Map();

/** Several distinct local ports, each free for both TCP and UDP. */
async function freePorts(count) {
  for (const [p, at] of promised) if (Date.now() - at > 30000) promised.delete(p);
  const held = [];
  const ports = [];
  // Windows gives out neighbours one after another, and may have set a whole stretch of them aside for UDP
  // (Hyper-V, WSL); then only a jump elsewhere helps.
  let jump = false;
  try {
    for (let tries = 0; ports.length < count && tries < count + 200; tries++) {
      const tcp = net.createServer();
      const open = await new Promise((resolve) => { tcp.once('error', () => resolve(false)); tcp.listen(jump ? 10000 + Math.floor(Math.random() * 50000) : 0, '127.0.0.1', () => resolve(true)); });
      if (!open) { jump = true; continue; }
      held.push(tcp); // kept open until the end, so the system cannot hand out the same port twice
      const { port } = tcp.address();
      if (promised.has(port)) continue;
      const udp = dgram.createSocket('udp4');
      const ok = await new Promise((resolve) => { udp.once('error', () => resolve(false)); udp.bind(port, '127.0.0.1', () => resolve(true)); });
      if (ok) { held.push(udp); ports.push(port); promised.set(port, Date.now()); } else { udp.close(); jump = true; }
    }
  } finally { await Promise.all(held.map((s) => new Promise((r) => s.close(r)))); }
  if (ports.length < count) throw new Error(tr('پورت آزاد کافی در سیستم نیست'));
  return ports;
}

function portFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
}

const commandLine = (pid) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' '); } catch { return ''; } };

/** Turns the core's fatal messages into something a person can act on. */
function explain(text) {
  const t = plain(text);
  if (/access is denied|requires? (elevat|administrator|privilege)|operation not permitted/i.test(t)) return tr('برای حالت تونل، برنامه باید با دسترسی مدیر (Administrator) اجرا شود.');
  if (/address already in use|only one usage of each socket/i.test(t)) return tr('پورت پروکسی را برنامه‌ی دیگری گرفته است. در تنظیمات پورت را عوض کنید.');
  if (/configure tun interface|create tun|wintun/i.test(t)) return tr('ساخت کارت شبکه‌ی مجازی ناموفق بود. اگر VPN دیگری روشن است، آن را ببندید و دوباره وصل شوید.');
  if (/no available network interface|no route to internet/i.test(t)) return tr('اینترنت سیستم وصل نیست.');
  const m = /FATAL\S*\s*(.*)$/m.exec(t);
  return tr`هسته اجرا نشد: ${(m ? m[1] : t.trim().split('\n').pop() || tr('دلیل نامشخص')).slice(0, 220)}`;
}

/** One running sing-box process, controlled through its Clash API. */
class Core extends EventEmitter {
  /** @param {Function} [o.launch] starts the process in place of spawn(): on Linux the tunnel needs a permission, see lib/tunnel.js */
  constructor({ corePath, workDir, name = 'core', launch = spawn }) {
    super();
    Object.assign(this, { corePath, workDir, name, launch, child: null, tail: '' });
    this.secret = crypto.randomBytes(16).toString('hex');
    this.pidFile = path.join(workDir, `${name}.pid`);
    this.configFile = path.join(workDir, `${name}.json`);
  }

  get running() { return !!this.child; }

  /** Ends a core left behind by a crash of the app — only if that PID is still our core. */
  async killStale() {
    let pid;
    try { pid = Number(fs.readFileSync(this.pidFile, 'utf8')); } catch { return; }
    fs.rmSync(this.pidFile, { force: true });
    if (!Number.isInteger(pid) || pid <= 0) return;
    // The PID may belong to someone else by now, even to another VPN app's own xray.exe or
    // sing-box.exe, so only a process running with our configuration file is ours.
    const query = `[Console]::OutputEncoding=[Text.Encoding]::UTF8;(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`;
    const line = LINUX ? commandLine(pid) : await new Promise((r) => execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', query], { windowsHide: true, timeout: 15000 }, (e, out) => r(e ? '' : out)));
    if (line.toLowerCase().includes(this.configFile.toLowerCase())) {
      try { process.kill(pid); } catch { /* already gone */ }
      await sleep(400);
    }
  }

  writeConfig(config) {
    fs.mkdirSync(this.workDir, { recursive: true });
    fs.writeFileSync(this.configFile, JSON.stringify(config, null, 1), { mode: 0o600 });
  }

  // What differs between the two kinds of core.
  get checkArgs() { return ['check', '-c', this.configFile, '-D', this.workDir]; }

  get runArgs() { return ['run', '-c', this.configFile, '-D', this.workDir]; }

  explain() { return explain(this.tail); }

  probe() { return this.api('/version', { timeout: 800 }); }

  check(config) {
    this.writeConfig(config);
    return new Promise((resolve) => {
      execFile(this.corePath, this.checkArgs, { windowsHide: true, timeout: 20000 },
        (err, out, stderr) => resolve(err ? plain(stderr || out || err.message) : null));
    });
  }

  async start(config, { clashPort } = {}) {
    await this.stop();
    this.port = clashPort;
    this.writeConfig(config);
    this.tail = '';
    const child = this.launch(this.corePath, this.runArgs, { windowsHide: true, cwd: this.workDir, stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    if (child.pid) fs.writeFileSync(this.pidFile, String(child.pid));
    let ended = false;
    const onData = (buf) => {
      const text = plain(buf.toString('utf8'));
      this.tail = (this.tail + text).slice(-6000);
      this.emit('log', text);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => { this.tail += `FATAL ${e.message}`; });
    child.on('close', (code) => {
      ended = true;
      const wasCurrent = this.child === child;
      if (wasCurrent) { this.child = null; fs.rmSync(this.pidFile, { force: true }); }
      if (wasCurrent && this.ready) { this.ready = false; this.emit('exit', code, this.explain()); }
    });
    const until = Date.now() + 20000;
    while (Date.now() < until) {
      if (ended) { fs.rmSync(this.configFile, { force: true }); throw new Error(this.explain()); }
      if (this.child !== child) throw new Error(tr('لغو شد'));
      try { await this.probe(); } catch { await sleep(60); continue; }
      this.ready = true;
      // It has been read; servers' passwords need not lie around in a second place.
      fs.rmSync(this.configFile, { force: true });
      return;
    }
    await this.stop();
    throw new Error(tr('هسته در زمان مقرر آماده نشد'));
  }

  async stop() {
    const child = this.child;
    if (!child) return;
    this.ready = false;
    this.child = null;
    const closed = new Promise((r) => child.once('close', r));
    child.kill();
    await Promise.race([closed, sleep(4000)]);
    fs.rmSync(this.pidFile, { force: true });
  }

  async api(p, { method = 'GET', body, timeout = 5000 } = {}) {
    const res = await fetch(`http://127.0.0.1:${this.port}${p}`, {
      method, headers: { Authorization: `Bearer ${this.secret}` }, body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
    if (res.status === 204) return null;
    const j = await res.json();
    if (!res.ok) throw new Error(j.message || `HTTP ${res.status}`);
    return j;
  }
}

const reachable = (port) => new Promise((resolve, reject) => {
  const s = net.connect(port, '127.0.0.1', () => { s.destroy(); resolve(); });
  s.once('error', reject);
});

/** The Xray process beside sing-box. It has no control API; it is ready once all its ports answer. */
class XrayCore extends Core {
  constructor(o) { super({ name: 'xray', ...o }); }

  get checkArgs() { return ['run', '-test', '-c', this.configFile]; }

  get runArgs() { return ['run', '-c', this.configFile]; }

  // Xray nests its errors as "a > b > c"; the last part is the reason.
  explain() {
    if (/ENOENT/.test(this.tail)) return tr('فایل هسته‌ی Xray پیدا نشد. شاید آنتی‌ویروس آن را حذف کرده است.');
    const line = this.tail.trim().split('\n').filter((l) => /fail|error|panic/i.test(l)).pop() || '';
    return tr`هسته‌ی Xray از کار افتاد: ${(line.split(' > ').pop().trim() || tr('دلیل نامشخص')).slice(0, 220)}`;
  }

  /** @param {number[]} [ports] TCP ports that must answer before Xray counts as ready */
  async start(config, { ports = config.inbounds.map((i) => i.port) } = {}) {
    this.ports = ports;
    await super.start(config);
  }

  async probe() { for (const p of this.ports) await reachable(p); }
}

module.exports = { Core, XrayCore, freePorts, freePort, portFree, explain, sleep };
