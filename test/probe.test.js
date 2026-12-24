'use strict';
// The ping: the time of one answer, whatever opening the connection costs.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const net = require('net');
const probe = require('../src/lib/probe');

const listen = (s) => new Promise((r) => { s.listen(0, '127.0.0.1', () => r(s.address().port)); });

test('ping', async (t) => {
  let site = (q, r) => setTimeout(() => r.writeHead(204).end(), 40);
  let asked = 0;
  const web = http.createServer((q, r) => { asked++; site(q, r); });
  const webPort = await listen(web);
  const seen = [];
  const proxy = http.createServer();
  // Opening a connection takes 400 ms here, as it does through a far server with its handshakes.
  proxy.on('connect', (q, s) => {
    seen.push(q.headers['proxy-authorization']);
    s.on('error', () => {});
    setTimeout(() => { const c = net.connect(webPort, '127.0.0.1', () => { s.write('HTTP/1.1 200 OK\r\n\r\n'); c.pipe(s); s.pipe(c); }); c.on('error', () => s.destroy()); }, 400);
  });
  const port = await listen(proxy);
  t.after(() => { for (const s of [web, proxy]) { s.closeAllConnections(); s.close(); } });
  const url = 'http://site.test/generate_204';

  const ms = await probe.delay(port, url, 5000, 'a:b');
  assert.ok(ms >= 35 && ms < 250, `${ms} ms`);
  assert.equal(asked, 3);
  assert.deepEqual(seen, [`Basic ${Buffer.from('a:b').toString('base64')}`], 'one connection is enough');

  site = (q, r) => setTimeout(() => r.writeHead(204, { Connection: 'close' }).end(), 40);
  const once = await probe.delay(port, url, 5000);
  assert.ok(once >= 35 && once < 250, `a site that hangs up: ${once}`);

  let n = 0;
  site = (q, r) => { if (!n++) r.writeHead(204).end(); };
  assert.ok(await probe.delay(port, url, 900) > 0, 'one answer is enough to be alive');
  site = () => {};
  assert.equal(await probe.delay(port, url, 700), null, 'no answer');
  site = (q, r) => r.writeHead(502).end();
  assert.equal(await probe.delay(port, url, 2000), null, 'an error page is no answer');
  assert.equal(await probe.delay(1, url, 2000), null, 'closed port');
});
