'use strict';
const c = require('./fixture');
const { SITES } = require('../src/lib/place');
const { test, assert, HIDDEN, curl, makeEngine, freePort, sleep, fakeProxy, dir, path, fs, http, execFile, LINUX, EXE, CURL } = c;

let servers; let webPort; let ports; let wgClient; let wgServer;
test.before(async () => { await c.setup(); ({ servers, webPort, ports, wgClient, wgServer } = c); });
test.after(c.cleanup);

test('the hidden address is unreachable without the tunnel', async () => {
  assert.equal(await new Promise((r) => execFile(CURL, ['-s', '-m', '2', '--noproxy', '*', `http://${HIDDEN}:${webPort}/`], (e, o) => r(e ? null : o))), null);
});

test('every protocol carries traffic', { concurrency: 4 }, async (t) => {
  await Promise.all(servers.map((s) => t.test(s.name, async () => {
    const e = makeEngine(`p-${s.name}`, { selected: s.id, mixedPort: await freePort() });
    await e.connect();
    assert.equal(e.state.status, 'on', e.state.error);
    assert.ok(e.state.delay > 0, `latency test failed\n${e.logs}\n--- server\n${c.serverLog.split('\n').slice(-25).join('\n')}`);
    assert.equal(await curl(e.runtime.systemPort, `http://${HIDDEN}:${webPort}/`), 'through-the-tunnel');
    await e.disconnect();
    assert.equal(e.state.status, 'off');
    assert.equal(await curl(e.runtime.systemPort, `http://${HIDDEN}:${webPort}/`), null);
  })));
});

test('the system proxy follows the app list', async () => {
  const chosen = path.join(dir, 'chosen', `steam${EXE}`); // curl under another name stands in for Steam
  fs.mkdirSync(path.dirname(chosen));
  const curlExe = LINUX ? '/usr/bin/curl' : path.join(process.env.SystemRoot, 'System32', 'curl.exe');
  fs.copyFileSync(curlExe, chosen);
  for (const [appMode, viaChosen, viaOther] of [['only', 'through-the-tunnel', null], ['except', null, 'through-the-tunnel']]) {
    const e = makeEngine(`app-${appMode}`, { mode: 'proxy', selected: 'vmess-tcp', mixedPort: await freePort(), appMode, apps: [{ path: LINUX ? path.dirname(chosen) : chosen.toUpperCase(), folder: true }] });
    await e.connect();
    assert.equal(e.state.status, 'on', e.state.error);
    const url = `http://${HIDDEN}:${webPort}/`;
    const [a, b] = await Promise.all([curl(e.runtime.systemPort, url, chosen), curl(e.runtime.systemPort, url, curlExe)]);
    assert.equal(fakeProxy.port, e.runtime.systemPort);
    assert.deepEqual([a || null, b || null], [viaChosen, viaOther], appMode);
    await e.disconnect();
  }
});

test('server test: good ones get a latency, dead -1, malformed -2', async () => {
  const e = makeEngine('lat', {});
  const extra = [
    { id: 'dead', outbound: { type: 'trojan', server: '127.0.0.1', server_port: 9, password: 'x', tls: { enabled: true } } },
    { id: 'bad', outbound: { type: 'shadowsocks', server: '127.0.0.1', server_port: 9, method: 'nonsense', password: 'x' } },
  ];
  const got = {};
  await e.testServers([...servers, ...extra], (id, ms) => { got[id] = ms; });
  assert.equal(got.dead, -1); assert.equal(got.bad, -2);
  // Those that answer also tell where they are, if somebody wants to know.
  const was = SITES.splice(0, SITES.length, `http://${HIDDEN}:${webPort}/`, `http://${HIDDEN}:${webPort}/trace`);
  const at = {};
  try { await e.testServers([...servers, ...extra], () => {}, { workDir: path.join(dir, 'where'), want: (s) => s !== servers[0], found: (id, c) => { at[id] = c; } }); } finally { SITES.splice(0, SITES.length, ...was); }
  assert.deepEqual(at, Object.fromEntries(servers.slice(1).map((s) => [s.id, 'DE'])));
  for (const s of servers) assert.ok(got[s.id] > 0, `${s.name}: ${got[s.id]}`);
});

