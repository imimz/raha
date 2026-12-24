'use strict';
const c = require('./fixture');
const { test, assert, HIDDEN, curl, makeEngine, freePort, sleep, fakeProxy, dir, path, fs, http, execFile } = c;
const { wgPing, blake2s } = require('../src/lib/wg');
const warpLib = require('../src/lib/warp');

let servers; let webPort; let ports; let wgClient; let wgServer;
test.before(async () => { await c.setup(); ({ servers, webPort, ports, wgClient, wgServer } = c); });
test.after(c.cleanup);

test('WARP chains: config over WARP, and WARP over config', async () => {
  // The WireGuard server plays Cloudflare. "Before" reaches the config server via its tunnel address.
  const warp = { privateKey: wgClient.privateKey, peerKey: wgServer.publicKey, addresses: ['10.99.0.2/32'], reserved: [0, 0, 0], endpoint: `127.0.0.1:${ports.wg}` };
  for (const warpMode of ['before', 'after']) {
    const e = makeEngine(`warp-${warpMode}`, { selected: 'x', warpMode, mixedPort: await freePort() }, { warp });
    const base = servers.find((s) => s.name === 'vmess-tcp');
    const srv = { ...base, id: 'x', outbound: { ...base.outbound, server: warpMode === 'before' ? '10.99.0.1' : '127.0.0.1' } };
    e.test.servers = [srv];
    await e.connect();
    assert.equal(e.state.status, 'on', e.state.error);
    assert.equal(await curl(e.runtime.systemPort, `http://${HIDDEN}:${webPort}/`), 'through-the-tunnel', warpMode);
    await e.disconnect();
  }
});

test('WireGuard handshake probe and WARP scanner', async () => {
  assert.equal(blake2s(Buffer.from('abc')).toString('hex'), '508c5e8c327c14e2e1a72ba34eeb452f37458b209ed63a294d999b4c86675982');
  const o = { privateKey: wgClient.privateKey, peerKey: wgServer.publicKey };
  assert.ok(await wgPing({ host: '127.0.0.1', port: ports.wg, ...o }) > 0);
  assert.equal(await wgPing({ host: '127.0.0.1', port: ports.wg, privateKey: o.privateKey, peerKey: wgClient.publicKey, timeout: 500 }), null);
  await sleep(100);
  const best = await warpLib.scan({ ...o }, { list: ['127.0.0.1:9', `127.0.0.1:${ports.wg}`] });
  assert.deepEqual(best.map((b) => b.endpoint), [`127.0.0.1:${ports.wg}`]);
});

test('WARP registration against a stand-in API', async () => {
  const seen = [];
  const api = http.createServer((q, r) => {
    let b = ''; q.on('data', (d) => { b += d; }).on('end', () => {
      seen.push([q.method, q.url, JSON.parse(b), q.headers.authorization]);
      r.end(JSON.stringify(q.method === 'POST' ? { id: 'ID', token: 'TK', config: { client_id: 'AQID', peers: [{ public_key: 'PK' }], interface: { addresses: { v4: '172.16.0.2', v6: '2606::1' } } } } : { warp_plus: true }));
    });
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${api.address().port}`;
  const acc = await warpLib.register(fetch, base);
  assert.deepEqual([acc.reserved, acc.addresses], [[1, 2, 3], ['172.16.0.2/32', '2606::1/128']]);
  assert.equal((await warpLib.applyLicense(fetch, acc, 'LIC', base)).plus, true);
  assert.deepEqual(seen[1], ['PUT', '/reg/ID/account', { license: 'LIC' }, 'Bearer TK']);
  api.close();
});

