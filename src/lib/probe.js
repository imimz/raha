'use strict';
// Requests sent through one of the core's local ports.
const http = require('http');
const tls = require('tls');
const { SITES, countryIn } = require('./place');

/**
 * GET a URL through an HTTP proxy on localhost. Resolves to { status, body, ms }.
 * @param {string} [login] "user:password" of that proxy
 */
function get(proxyPort, url, timeout = 8000, login = '') {
  const auth = login ? { 'Proxy-Authorization': `Basic ${Buffer.from(login).toString('base64')}` } : {};
  const u = new URL(url);
  const start = performance.now();
  return new Promise((resolve, reject) => {
    let timer; let conn;
    const fail = (e) => { clearTimeout(timer); conn?.destroy(); reject(e); };
    timer = setTimeout(() => fail(new Error('timeout')), timeout);
    const read = (res) => {
      let body = '';
      const ms = Math.max(1, Math.round(performance.now() - start));
      res.setEncoding('utf8');
      res.on('data', (d) => { if (body.length < 65536) body += d; });
      res.on('error', fail);
      res.on('end', () => { clearTimeout(timer); conn?.destroy(); resolve({ status: res.statusCode, body, ms }); });
    };
    const base = { host: '127.0.0.1', port: proxyPort, agent: false };
    if (u.protocol === 'http:') {
      http.get({ ...base, path: u.href, headers: { Host: u.host, ...auth } }, read).on('error', fail);
      return;
    }
    const target = `${u.hostname}:${u.port || 443}`;
    const req = http.request({ ...base, method: 'CONNECT', path: target, headers: { Host: target, ...auth } });
    req.on('error', fail);
    req.on('connect', (res, socket) => {
      conn = socket;
      if (res.statusCode !== 200) { fail(new Error(`proxy ${res.statusCode}`)); return; }
      const secure = tls.connect({ socket, servername: u.hostname.replace(/^\[|\]$/g, '') });
      secure.on('error', fail);
      // By an agent of its own: given as an option beside `agent: false` the socket is ignored, and the request goes out past the proxy.
      const agent = new http.Agent();
      agent.createConnection = () => secure;
      http.get({ agent, host: u.hostname, path: u.pathname + u.search, headers: { Host: u.host, Connection: 'close' } }, read).on('error', fail);
    });
    req.end();
  });
}

/**
 * How long a server takes to answer, in ms; null if it does not. What is timed is one request and its
 * answer on a connection that is already open. Opening it costs several more round trips (to the server,
 * its handshake, the site, the site's handshake), and adding those shows two to four times the real delay.
 */
function delay(proxyPort, url, timeout = 8000, login = '') {
  const u = new URL(url);
  const secure = u.protocol === 'https:';
  const target = `${u.hostname}:${u.port || (secure ? 443 : 80)}`;
  const times = [];
  return new Promise((resolve) => {
    let conn; let agent;
    const end = () => { clearTimeout(timer); agent?.destroy(); conn?.destroy(); open.destroy(); resolve(times.length ? Math.max(1, Math.round(Math.min(...times))) : null); };
    const timer = setTimeout(end, timeout);
    const ask = (left) => {
      const start = performance.now();
      http.get({ agent, host: u.hostname, path: u.pathname + u.search, headers: { Host: u.host } }, (res) => {
        if (res.statusCode >= 400) { end(); return; }
        times.push(performance.now() - start);
        res.on('error', end);
        res.on('end', () => (left ? setImmediate(ask, left - 1) : end()));
        res.resume();
      }).on('error', end);
    };
    const open = http.request({ host: '127.0.0.1', port: proxyPort, agent: false, method: 'CONNECT', path: target,
      headers: { Host: target, ...(login ? { 'Proxy-Authorization': `Basic ${Buffer.from(login).toString('base64')}` } : {}) } });
    open.on('error', end);
    open.on('connect', (res, socket) => {
      conn = socket;
      conn.on('error', end);
      if (res.statusCode !== 200) { end(); return; }
      const ready = (s) => {
        let given = false;
        agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
        // A site that hangs up after each answer gives no second reading; the first one stands then.
        agent.createConnection = (_o, done) => { if (given) { process.nextTick(done, new Error('closed')); return undefined; } given = true; return s; };
        ask(2);
      };
      if (!secure) { ready(conn); return; }
      const s = tls.connect({ socket: conn, servername: u.hostname.replace(/^\[|\]$/g, '') }, () => ready(s));
      s.on('error', end);
    });
    open.end();
  });
}

/** The public address seen from the other end, from Cloudflare's trace page. */
async function publicIp(port, login) {
  const { body } = await get(port, 'https://www.cloudflare.com/cdn-cgi/trace', 8000, login);
  const o = Object.fromEntries(body.trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  if (!o.ip) throw new Error('no ip');
  return { ip: o.ip, country: o.loc, warp: o.warp === 'on' || o.warp === 'plus' };
}

/** The country the other end is in, as two letters; '' if nobody would say. */
async function country(port, login) {
  for (const url of SITES) {
    const r = await get(port, url, 8000, login).catch(() => null);
    const c = r?.status === 200 && countryIn(r.body);
    if (c) return c;
  }
  return '';
}

module.exports = { get, delay, publicIp, country };
