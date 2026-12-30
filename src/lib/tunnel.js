'use strict';
// Linux: the helper that runs as root (build/linux/raha-tunnel). Raha itself never does. The password is asked once,
// the first time something needs it; the helper then stays until Raha is closed.
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const { cleanEnv } = require('./system');
const { tr } = require('./lang');

const POLICY = '/usr/share/polkit-1/actions/app.raha.policy';
const DNS = '172.19.0.2'; // beside the address of the tunnel in lib/config.js; the core answers every question sent there
const MARK = '@raha ';

class Tunnel {
  /** @param {object} o { helper: its path, onEnd: called when it is gone, policy, pkexec } */
  constructor(o) { Object.assign(this, { policy: POLICY, pkexec: 'pkexec', refused: false, child: null, process: null, n: 0, zones: [] }, o); }

  get ready() { return !!this.process; }

  /** Asks for the password, unless that has been done. */
  start() {
    if (this.ready) return Promise.resolve();
    this.starting ||= this.open().finally(() => { this.starting = null; });
    return this.starting;
  }

  /** Installed from a package it has a rule of its own, and the question says what it is for. Root cannot look into an AppImage, so from there the text itself is handed over. */
  command() {
    let known = false;
    try { known = fs.readFileSync(this.policy, 'utf8').includes(`>${this.helper}<`); } catch { /* not installed */ }
    return known ? [this.helper] : ['/bin/sh', '-c', fs.readFileSync(this.helper, 'utf8'), 'raha-tunnel'];
  }

  open() {
    return new Promise((resolve, reject) => {
      const p = spawn(this.pkexec, this.command(), { stdio: ['pipe', 'pipe', 'pipe'], env: cleanEnv() });
      let rest = ''; let why = '';
      p.stdin.on('error', () => {});
      p.stderr.on('data', (d) => { why = (why + d).slice(-500); });
      p.stdout.setEncoding('utf8');
      p.stdout.on('data', (d) => {
        const lines = (rest + d).split('\n');
        rest = lines.pop();
        const said = [];
        for (const l of lines) if (l.startsWith(MARK)) { if (said.length) this.log(said.splice(0)); this.hear(l.slice(MARK.length), p, resolve); } else said.push(l);
        if (said.length) this.log(said);
      });
      const ended = (code) => {
        const was = this.process === p;
        if (was) this.process = null;
        this.leave(code);
        for (const z of this.zones.splice(0)) z.reject(new Error('the helper ended'));
        if (was) this.onEnd?.();
        this.refused = !was;
        reject(new Error(code === 126 ? tr('اجازه‌ی مدیر داده نشد') : code === 'ENOENT' || code === 127 ? tr('لینوکس نتوانست رمز مدیر را بپرسد. باید polkit (دستور pkexec) نصب باشد و رمز را درست بزنی.')
          : tr`بخش تونل اجرا نشد: ${why.trim().split('\n').pop() || code}`));
      };
      p.on('error', (e) => ended(e.code || e.message));
      p.on('close', ended);
    });
  }

  log(lines) { this.child?.stdout.emit('data', Buffer.from(`${lines.join('\n')}\n`)); }

  hear(word, p, started) {
    const [what, a, b] = word.split(' ');
    if (what === 'ready') { this.process = p; this.refused = false; started(); }
    if (what === 'exit' && Number(a) === this.n) this.leave(Number(b));
    if (what === 'zone') { const z = this.zones.shift(); if (a === 'ok') z?.resolve(); else z?.reject(new Error(`zone ${a}`)); }
  }

  leave(code) { const c = this.child; this.child = null; c?.emit('close', code); }

  order(...lines) {
    if (!this.ready) throw new Error(tr('این حالت به دسترسی مدیر نیاز دارد.'));
    if (lines.some((l) => /[\n\r\0]/.test(l))) throw new Error('bad path');
    this.process.stdin.write(`${lines.join('\n')}\n`);
  }

  /** Stands in for child_process.spawn() in lib/core.js; the arguments are those of Core.runArgs. */
  launch = (exe, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    child.kill = () => { if (this.child === child && this.ready) this.order('end'); };
    this.child = child;
    this.order('run', String(++this.n), exe, args[args.indexOf('-c') + 1], args[args.indexOf('-D') + 1], DNS);
    return child;
  };

  /** Sets the time zone of the computer. */
  zone(name) {
    return new Promise((resolve, reject) => { this.order('zone', name); this.zones.push({ resolve, reject }); });
  }

  stop() { this.process?.stdin.end(); }
}

module.exports = { Tunnel, POLICY };
