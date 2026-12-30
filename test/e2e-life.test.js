'use strict';
const c = require('./fixture');
const { test, assert, HIDDEN, curl, makeEngine, freePort, sleep, fakeProxy, dir, path, fs, http, execFile } = c;

let servers; let webPort; let ports; let wgClient; let wgServer;
test.before(async () => { await c.setup(); ({ servers, webPort, ports, wgClient, wgServer } = c); });
test.after(c.cleanup);

test('auto mode skips a malformed server and connects', async () => {
  const e = makeEngine('auto', { selected: 'auto', mixedPort: await freePort() });
  e.test.servers = [{ id: 'bad', outbound: { type: 'shadowsocks', server: 'h', server_port: 9, method: 'nonsense', password: 'x' } }, ...servers.slice(2, 5)];
  await e.connect();
  assert.equal(e.state.status, 'on', e.state.error);
  assert.equal(await curl(e.runtime.systemPort, `http://${HIDDEN}:${webPort}/`), 'through-the-tunnel');
  await e.disconnect();
});

test('core crash: reconnects by itself, and gives up cleanly when told not to', async () => {
  const e = makeEngine('crash', { selected: 'vmess-tcp', mode: 'proxy', mixedPort: await freePort() });
  await e.connect();
  assert.equal(e.state.status, 'on', e.state.error);
  const back = new Promise((r) => { let down = false; e.on('state', (s) => { if (s.status === 'connecting') down = true; if (down && s.status === 'on') r(); }); });
  process.kill(e.core.child.pid);
  await Promise.race([back, sleep(12000).then(() => assert.fail('no reconnect'))]);
  assert.equal(await curl(e.runtime.systemPort, `http://${HIDDEN}:${webPort}/`), 'through-the-tunnel');

  for (const killSwitch of [true, false]) {
    Object.assign(e.test.settings, { autoReconnect: false, killSwitch });
    if (e.state.status !== 'on') await e.connect();
    const n = fakeProxy.restored || 0;
    const failed = new Promise((r) => { e.on('state', (s) => s.status === 'error' && r()); });
    process.kill(e.core.child.pid);
    await failed;
    assert.equal((fakeProxy.restored || 0) - n, killSwitch ? 0 : 1);
  }
  await e.disconnect();
});

test('clear errors: no server, no admin rights', async () => {
  const e = makeEngine('err', { selected: 'gone' });
  await e.connect(); assert.match(e.state.error, /سرور/);
  e.test.settings.mode = 'tun';
  await e.connect(); assert.equal(e.state.code, 'NEED_ADMIN');
});

test('quick connect/disconnect clicks end up off, with no core left', async () => {
  const e = makeEngine('race', { selected: 'vmess-tcp', mixedPort: await freePort() });
  e.connect(); e.disconnect(); e.connect(); await sleep(150); await e.disconnect();
  assert.equal(e.state.status, 'off'); assert.equal(e.core, null);
});


test('speed test: pings first, measures the living one by one, can be stopped', async () => {
  const e = makeEngine('speed', { mixedPort: await freePort() });
  const dead = { id: 'dead', outbound: { type: 'shadowsocks', server: '127.0.0.1', server_port: 9, method: 'aes-256-gcm', password: 'x' } };
  const bad = { id: 'bad', outbound: { ...dead.outbound, method: 'nonsense' } };
  const urls = [`http://${HIDDEN}:${webPort}/file`];
  const run = async (list, more = {}) => {
    const got = { delay: {}, speed: {}, next: [] };
    let now = '';
    await e.speedTest(list, { delay: (id, ms) => { got.delay[id] = ms; }, next: (id, done, total) => { assert.equal(now, ''); now = id; got.next.push([done, total]); more.next?.(); }, speed: (id, v) => { assert.equal(now, id); now = ''; got.speed[id] = v; } }, { urls, ...more });
    return got;
  };
  const got = await run([bad, dead, ...servers]);
  assert.deepEqual([got.delay.bad, got.delay.dead, got.speed.bad, got.speed.dead], [-2, -1, undefined, undefined]);
  assert.equal(Object.keys(got.speed).length, servers.length);
  for (const s of servers) assert.ok(got.speed[s.id] > 1e6, `${s.id} ${got.speed[s.id]}`);
  assert.deepEqual(got.next, servers.map((_, i) => [i, servers.length]));

  const stop = new AbortController();
  const half = await run(servers, { signal: stop.signal, next: () => stop.abort() });
  assert.deepEqual([half.next.length, Object.keys(half.speed).length], [1, 0]);
  assert.ok(!fs.existsSync(path.join(e.workDir, 'test', 'core.pid')), 'its core is gone');
});
