'use strict';
// Trying servers out in throwaway cores: which ones the core accepts, and how fast each answers.
const fs = require('fs');
const path = require('path');
const { Core, XrayCore, freePorts } = require('./core');
const { buildTestConfig } = require('./config');
const { isXray } = require('./xray');
const probe = require('./probe');

/**
 * One malformed server makes the core reject the whole file, so invalid ones are
 * found by splitting the list in halves until each bad entry is isolated.
 * @param {object} o { workDir, corePath, xrayPath, settings }
 */
async function dropInvalid(servers, { workDir, corePath, xrayPath, settings }) {
  const dir = path.join(workDir, 'check');
  const runtime = { clashPort: 1, clashSecret: 'x', probePort: 1, dialPort: 2, xrayPorts: servers.map((_, i) => 1000 + (i % 60000)) };
  let n = 0;
  const test = async (part) => {
    if (!part.length) return [];
    const viaXray = isXray(part[0]);
    const core = viaXray ? new XrayCore({ corePath: xrayPath, workDir: dir, name: `c${n++}` }) : new Core({ corePath, workDir: dir, name: `c${n++}` });
    const built = buildTestConfig({ settings, servers: part, runtime });
    const bad = await core.check(viaXray ? built.xray : built.config);
    fs.rmSync(core.configFile, { force: true });
    if (!bad) return part;
    if (part.length === 1) return [];
    const mid = part.length >> 1;
    return [...await test(part.slice(0, mid)), ...await test(part.slice(mid))];
  };
  const good = new Set((await Promise.all([test(servers.filter((x) => !isXray(x))), test(servers.filter(isXray))])).flat());
  return servers.filter((x) => good.has(x));
}

/** Starts a core that offers each of these servers by a login of its own, for as long as `use` takes. */
async function withServers(good, { workDir, corePath, xrayPath, settings }, use) {
  const core = new Core({ corePath, workDir: path.join(workDir, 'test') });
  const xray = new XrayCore({ corePath: xrayPath, workDir: core.workDir });
  const [clashPort, probePort, dialPort, ...xrayPorts] = await freePorts(3 + good.filter(isXray).length);
  const runtime = { clashPort, clashSecret: core.secret, probePort, dialPort, xrayPorts, xrayPath };
  try {
    const built = buildTestConfig({ settings, servers: good, runtime });
    if (built.xray) await xray.start(built.xray);
    await core.start(built.config, runtime);
    await use(probePort, (i) => `t${i}:${core.secret}`);
  } finally { await Promise.all([core.stop(), xray.stop()]); }
}

async function usable(servers, onResult, o) {
  const good = await dropInvalid(servers.filter((x) => x.outbound), o);
  const ok = new Set(good.map((x) => x.id));
  for (const x of servers) if (!ok.has(x.id)) onResult(x.id, -2);
  return good;
}

/** Asks many at once. @param {(i: number) => Promise} ask */
async function each(count, ask) {
  let next = 0;
  await Promise.all(Array.from({ length: 16 }, async () => { while (next < count) await ask(next++); }));
}

/**
 * Latency of many servers: one real HTTP request through each. -1 = no answer, -2 = unusable.
 * @param {object} o as above, and { want: (server) => boolean, found: (id, country) => void } to ask where they are too
 */
async function testServers(servers, onResult, o) {
  const good = await usable(servers, onResult, o);
  if (!good.length) return;
  await withServers(good, o, (port, login) => each(good.length, async (i) => {
    const ms = await probe.delay(port, o.settings.testUrl, 7000, login(i)) ?? -1;
    onResult(good[i].id, ms);
    if (ms > 0 && o.want?.(good[i])) o.found(good[i].id, await probe.country(port, login(i)));
  }));
}

const MOST = 30; // servers of one speed test: each costs time and some of its quota
/**
 * Real download speed. The servers are pinged first; those that answer are then measured one after the other,
 * lowest ping first, because two at a time would only share this computer's own line.
 * @param {object} on { delay: (id, ms), next: (id, done, total), speed: (id, bytes a second, 0 = hardly anything) }
 * @param {object} o as above, and { signal, urls }
 */
async function speedTest(servers, on, o) {
  const { signal, urls } = o;
  const good = await usable(servers, on.delay, o);
  if (!good.length || signal?.aborted) return;
  await withServers(good, o, async (port, login) => {
    const alive = [];
    await each(good.length, async (i) => {
      if (signal?.aborted) return;
      const ms = await probe.delay(port, o.settings.testUrl, 7000, login(i)) ?? -1;
      if (signal?.aborted) return;
      on.delay(good[i].id, ms);
      if (ms > 0) alive.push({ i, ms });
    });
    const list = alive.sort((a, b) => a.ms - b.ms).slice(0, MOST);
    for (const [done, { i }] of list.entries()) {
      if (signal?.aborted) return;
      on.next(good[i].id, done, list.length);
      const rate = await probe.speed(port, { login: login(i), signal, urls });
      if (!signal?.aborted) on.speed(good[i].id, rate ?? 0);
    }
  });
}

module.exports = { dropInvalid, testServers, speedTest, MOST };
