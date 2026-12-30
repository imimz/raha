'use strict';
// What a running core is carrying: totals and the list of open connections.
const path = require('path');
const { LINUX } = require('./os');

const { normalize, basename } = LINUX ? path.posix : path.win32;

const exe = (p) => (p || '').replace(/ \(.*\)$/, '');

class Meter {
  constructor() { this.up = 0; this.down = 0; this.live = new Map(); }

  /**
   * @param {Core} core
   * @param {string[]} [own] paths of the app's own cores
   */
  async read(core, own = []) {
    const j = await core.api('/connections');
    const all = j.connections || [];
    const ours = new Set(own.map((p) => normalize(p).toLowerCase()));
    // Xray's link to its server passes through sing-box again, and in tunnel mode the proxy section's
    // cores pass through the VPN's. Counting those would double the traffic.
    const inner = (c) => /xray-dial/.test(c.metadata.type || '') || ours.has(normalize(exe(c.metadata.processPath)).toLowerCase());
    const live = new Map();
    for (const c of all) {
      if (!inner(c)) continue;
      const [up, down] = this.live.get(c.id) || [0, 0];
      this.up += c.upload - up; this.down += c.download - down;
      live.set(c.id, [c.upload, c.download]);
    }
    this.live = live;
    return {
      up: Math.max(0, j.uploadTotal - this.up), down: Math.max(0, j.downloadTotal - this.down),
      list: all.filter((c) => !inner(c) && !/probe/.test(c.metadata.type || '')).map((c) => ({
        id: c.id, host: c.metadata.host || c.metadata.destinationIP, port: c.metadata.destinationPort, net: c.metadata.network,
        app: c.metadata.processPath ? basename(exe(c.metadata.processPath)) : '',
        up: c.upload, down: c.download, start: c.start, via: c.chains?.at(-1) === 'direct' || c.chains?.[0] === 'direct' ? 'direct' : 'tunnel', out: c.chains?.[0],
      })),
    };
  }
}

module.exports = { Meter };
