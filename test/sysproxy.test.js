'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SystemProxy, ps } = require('../src/lib/sysproxy');

test('system proxy: set, restore, and hands off when changed by someone else', { skip: process.platform !== 'win32' }, async () => {
  const key = `HKCU:\\Software\\RahaTest-${process.pid}`; // never the real key
  await ps(`New-Item -Path '${key}' -Force|Out-Null;Set-ItemProperty '${key}' ProxyEnable 1 -Type DWord;Set-ItemProperty '${key}' ProxyServer '127.0.0.1:999'`);
  try {
    const p = new SystemProxy({ key });
    const before = await p.read();
    const saved = await p.set(2080);
    assert.equal((await p.read()).server, '127.0.0.1:2080');
    assert.equal(await p.restore(saved), true);
    assert.deepEqual(await p.read(), before);
    p.restoreSync(await p.set(2080)); // the Windows-shutdown path
    assert.deepEqual(await p.read(), before);
    // Reconnecting (even on another port) must not forget what the user had before.
    const second = await p.set(2081, await p.set(2080));
    assert.equal((await p.read()).server, '127.0.0.1:2081');
    assert.equal(await p.restore(second), true);
    assert.deepEqual(await p.read(), before);
    const again = await p.set(2080);
    await p.write({ enable: 1, server: 'other:1', override: '', pac: '' });
    assert.equal(await p.restore(again), false);
    assert.equal((await p.read()).server, 'other:1');
  } finally { await ps(`Remove-Item -Path '${key}' -Recurse -Force`); }
});
