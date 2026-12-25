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

/**
 * Latency of many servers: one real HTTP request through each. -1 = no answer, -2 = unusable.
 * @param {object} o as above, and { want: (server) => boolean, found: (id, country) => void } to ask where they are too
 */
async function testServers(servers, onResult, o) {
  const { workDir, corePath, xrayPath, settings } = o;
  const good = await dropInvalid(servers.filter((x) => x.outbound), o);
  const ok = new Set(good.map((x) => x.id));
  for (const x of servers) if (!ok.has(x.id)) onResult(x.id, -2);
  if (!good.length) return;
  const core = new Core({ corePath, workDir: path.join(workDir, 'test') });
  const xray = new XrayCore({ corePath: xrayPath, workDir: core.workDir });
  const [clashPort, probePort, dialPort, ...xrayPorts] = await freePorts(3 + good.filter(isXray).length);
  const runtime = { clashPort, clashSecret: core.secret, probePort, dialPort, xrayPorts, xrayPath };
  try {
    const built = buildTestConfig({ settings, servers: good, runtime });
    if (built.xray) await xray.start(built.xray);
    await core.start(built.config, runtime);
    let next = 0;
    await Promise.all(Array.from({ length: 16 }, async () => {
      while (next < good.length) {
        const i = next++;
        const login = `t${i}:${core.secret}`;
        const ms = await probe.delay(runtime.probePort, settings.testUrl, 7000, login) ?? -1;
        onResult(good[i].id, ms);
        if (ms > 0 && o.want?.(good[i])) o.found(good[i].id, await probe.country(runtime.probePort, login));
      }
    }));
  } finally { await Promise.all([core.stop(), xray.stop()]); }
}

module.exports = { dropInvalid, testServers };
