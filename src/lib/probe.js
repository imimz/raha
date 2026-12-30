'use strict';
// Requests sent through one of the core's local ports.
const http = require('http');
const tls = require('tls');
const { SITES, countryIn } = require('./place');

/**
 * Asks for a URL through an HTTP proxy on localhost. Resolves to { res, close } as soon as the answer begins;
 * unless closed by then, it all ends after `timeout`.
 * @param {string} [login] "user:password" of that proxy
 * @param {AbortSignal} [signal]
 */
function open(proxyPort, url, timeout, login = '', signal) {
  const auth = login ? { 'Proxy-Authorization': `Basic ${Buffer.from(login).toString('base64')}` } : {};
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    let conn; let first;
    const close = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); conn?.destroy(); first?.destroy(); };
    const fail = (e) => { close(); reject(e); };
    const stop = () => fail(new Error('stopped'));
    const timer = setTimeout(() => fail(new Error('timeout')), timeout);
    if (signal?.aborted) { stop(); return; }
    signal?.addEventListener('abort', stop);
    const answer = (res) => resolve({ res, close });
    const base = { host: '127.0.0.1', port: proxyPort, agent: false };
    if (u.protocol === 'http:') {
      first = http.get({ ...base, path: u.href, headers: { Host: u.host, ...auth } }, answer).on('error', fail);
      return;
    }
    const target = `${u.hostname}:${u.port || 443}`;
    first = http.request({ ...base, method: 'CONNECT', path: target, headers: { Host: target, ...auth } });
    first.on('error', fail);
    first.on('connect', (res, socket) => {
      conn = socket;
      if (res.statusCode !== 200) { fail(new Error(`proxy ${res.statusCode}`)); return; }
      const secure = tls.connect({ socket, servername: u.hostname.replace(/^\[|\]$/g, '') });
      secure.on('error', fail);
      // By an agent of its own: given as an option beside `agent: false` the socket is ignored, and the request goes out past the proxy.
      const agent = new http.Agent();
      agent.createConnection = () => secure;
      http.get({ agent, host: u.hostname, path: u.pathname + u.search, headers: { Host: u.host, Connection: 'close' } }, answer).on('error', fail);
    });
    first.end();
  });
}

/** GET a small page. Resolves to { status, body, ms }. */
async function get(proxyPort, url, timeout = 8000, login = '') {
  const start = performance.now();
  const { res, close } = await open(proxyPort, url, timeout, login);
  const ms = Math.max(1, Math.round(performance.now() - start));
  let body = '';
  res.setEncoding('utf8');
  try { for await (const d of res) if (body.length < 65536) body += d; } finally { close(); }
  return { status: res.statusCode, body, ms };
}

// Where a download is measured: the next one is asked if the first refuses. Some servers cannot reach Cloudflare.
const LIMIT = 5 * 2 ** 20;
const FILES = [`https://speed.cloudflare.com/__down?bytes=${LIMIT}`, 'https://cachefly.cachefly.net/10mb.test'];
/**
 * How fast a server really downloads, in bytes a second; null if hardly anything arrives. A ping says nothing about
 * that. The first moments, in which every connection is still speeding up, are left out if there is enough after them.
 * @param {object} [o] { login, signal, urls, span: ms of downloading at most, wait: ms on top of that for everything before it }
 */
async function speed(proxyPort, { login, signal, urls = FILES, wait = 5000, span = 3500, ramp = 700 } = {}) {
  for (const url of urls) {
    if (signal?.aborted) return null;
    const got = await open(proxyPort, url, wait + span, login, signal).catch(() => null);
    if (!got) continue;
    const { res, close } = got;
    if (res.statusCode >= 400) { close(); continue; }
    const rate = await new Promise((resolve) => {
      const start = performance.now();
      let bytes = 0; let early = 0;
      const end = () => {
        clearTimeout(timer);
        const t = performance.now() - start;
        resolve(bytes < 20000 ? null : (t > 2 * ramp && bytes > early ? (bytes - early) / (t - ramp) : bytes / Math.max(t, 1)) * 1000);
      };
      const timer = setTimeout(end, span);
      res.on('data', (d) => {
        bytes += d.length;
        // Counted from the end of the ramp, not from the next piece: a pause there is part of how fast it is.
        if (performance.now() - start < ramp) early = bytes;
        if (bytes >= LIMIT) end();
      });
      for (const e of ['end', 'error', 'close']) res.on(e, end);
    });
    close();
    if (rate) return Math.round(rate);
  }
  return null;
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

module.exports = { get, delay, speed, publicIp, country, LIMIT };
