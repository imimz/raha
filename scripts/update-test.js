'use strict';
// A real update from start to end: an old copy finds, downloads and installs a newer one and comes back.
// The builds must be a program of another name (RahaTest, app.raha.test), so that the Raha installed on
// this computer has nothing to do with it:
//   npx electron-builder --win nsis portable -c.appId=app.raha.test -c.productName=RahaTest -c.win.executableName=RahaTest
//     -c.nsis.createDesktopShortcut=false -c.nsis.createStartMenuShortcut=false -c.extraMetadata.version=...
// Usage: node scripts/update-test.js <setup|portable> <old.exe> <new.exe> <new version> [--broken: a download that cannot be installed] [--github: the published version, portable only]
const crypto = require('crypto'); const fs = require('fs'); const http = require('http'); const os = require('os'); const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { freePort, sleep } = require('../test/fixture');
const { ps } = require('../src/lib/sysproxy');

const [kind, oldExe, newExe, version] = process.argv.slice(2); const broken = process.argv.includes('--broken'); const github = process.argv.includes('--github');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raha update ')); // with a space
const key = `HKCU:\\Software\\RahaSmoke-${process.pid}`;
const problems = [];
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${kind}${broken ? ' (broken)' : ''}: ${name} ${extra}`); if (!ok) problems.push(name); };

(async () => {
  if (!/RahaTest/.test(path.basename(oldExe)) || (!github && !/RahaTest/.test(path.basename(newExe)))) throw new Error('only builds named RahaTest: the real one would replace the Raha of this computer');
  if (github && kind !== 'portable') throw new Error('the published installer would replace the Raha of this computer');
  await ps(`New-Item -Path '${key}' -Force|Out-Null;Set-ItemProperty '${key}' ProxyEnable 0 -Type DWord`);
  const body = broken || github ? Buffer.from('not a program') : fs.readFileSync(newExe); const name = `Raha-${kind === 'setup' ? 'Setup' : 'Portable'}-${version}.exe`;
  let cut = !broken; const ranges = [];
  const server = http.createServer((q, r) => {
    if (q.url === '/latest/download/SHA256SUMS.txt') { r.end(`${crypto.createHash('sha256').update(body).digest('hex')}  ${name}\n`); return; }
    if (q.url !== `/download/v${version}/${name}`) { r.statusCode = 404; r.end(); return; }
    const from = Number(/bytes=(\d+)-/.exec(q.headers.range || '')?.[1] || 0);
    if (from) { ranges.push(from); r.statusCode = 206; r.setHeader('content-range', `bytes ${from}-${body.length - 1}/${body.length}`); }
    r.setHeader('content-length', body.length - from);
    if (q.method === 'HEAD') { r.end(); return; }
    if (cut) { cut = false; r.write(body.subarray(0, 5e6)); setTimeout(() => r.destroy(), 1000); return; } // the line drops once
    r.end(body.subarray(from));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const app = path.join(dir, 'My Apps'); fs.mkdirSync(app);
  let exe;
  if (kind === 'setup') { execFileSync(oldExe, ['/S', `/D=${app}`], { windowsVerbatimArguments: true }); exe = path.join(app, 'RahaTest.exe'); } else { exe = path.join(app, 'my raha.exe'); fs.copyFileSync(oldExe, exe); }
  const data = path.join(dir, 'data'); const port = await freePort(); const mixed = await freePort();
  fs.mkdirSync(data); fs.writeFileSync(path.join(data, 'data.json'), JSON.stringify({ settings: { mixedPort: mixed, theme: 'light' }, updating: undefined }));
  const start = Date.now();
  spawn(exe, [`--data=${data}`, `--proxy-key=${key}`, `--remote-debugging-port=${port}`, '--disable-features=CalculateNativeWinOcclusion', '--disable-gpu', '--offscreen', ...(github ? [] : [`--releases=http://127.0.0.1:${server.address().port}`])], { stdio: 'ignore' });

  const page = async (ms) => {
    for (const t = Date.now(); Date.now() - t < ms; await sleep(300)) {
      const target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((x) => x.type === 'page' && /index\.html/.test(x.url))).catch(() => null);
      if (!target) continue;
      const ws = new WebSocket(target.webSocketDebuggerUrl); let n = 0; const waiting = new Map();
      await new Promise((r) => { ws.onopen = r; ws.onerror = r; });
      ws.onmessage = (m) => { const j = JSON.parse(m.data); waiting.get(j.id)?.(j.result?.result?.value); };
      const js = (expression) => new Promise((r) => { const id = ++n; waiting.set(id, r); setTimeout(() => r(undefined), 5000).unref(); if (ws.readyState !== 1) r(undefined); else ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })); });
      return { js, closed: () => ws.readyState > 1, until: async (e, t2 = 20000) => { for (const s = Date.now(); Date.now() - s < t2; await sleep(150)) if (await js(e)) return true; return false; } };
    }
    throw new Error('the window did not open');
  };
  try {
    const a = await page(60000);
    await a.until("typeof S==='object'&&!!S"); const from = await a.js('S.version');
    await a.js("raha.call('updateCheck')");
    check('finds the new version', await a.until(`S.update.state==='ready'&&S.update.version==='${version}'&&S.update.kind==='${kind}'&&!$('updBtn').hidden`), JSON.stringify(await a.js('S.update')));
    await a.js("$('updBtn').click()"); check('asks first', await a.until("$('dlg').open"));
    await a.js("document.querySelector('#dlg .btn.main').click()");
    let gone = false; for (let i = 0; i < 1200 && !gone; i++) { gone = a.closed(); if (!gone) await sleep(150); }
    check('closes by itself', gone, gone ? '' : JSON.stringify(await a.js("({u:S.update,t:$('toast').textContent})")));
    if (!broken && !github) check('went on after the line dropped', ranges.length === 1 && ranges[0] > 0, ranges.join());
    const at = Date.now();
    const b = await page(100000); await b.until("typeof S==='object'&&!!S");
    const now = await b.js('S.version');
    check(broken ? 'the old version comes back' : 'comes back as the new version', now === (broken ? from : version), `${from} -> ${now}, away for ${Math.round((Date.now() - at) / 1000)} s`);
    check('says so', await b.until(broken ? "$('toast').textContent.includes('نصب نشد')" : `$('toast').textContent.includes('${version}')`), await b.js("$('toast').textContent"));
    check('settings are kept', await b.js(`S.settings.mixedPort===${mixed}&&S.settings.theme==='light'`));
    check('nothing is left behind', !fs.existsSync(path.join(data, 'update')) && !fs.existsSync(`${exe}.new`) && !JSON.parse(fs.readFileSync(path.join(data, 'data.json'), 'utf8')).updating);
    if (!broken) { await b.js("raha.call('updateCheck')"); check('and is up to date', await b.until("S.update.state==='none'")); }
  } catch (e) { check('no error', false, e.stack); }
  // Only what was started from this test's own folder, or unpacked by its portable file.
  await ps(`Get-CimInstance Win32_Process|?{$_.CommandLine -like '*${path.basename(dir)}*' -and $_.ProcessId -ne ${process.pid} -and $_.ProcessId -ne $PID}|%{Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue}`).catch(() => {});
  await sleep(1500);
  if (kind === 'setup') try { execFileSync(path.join(app, 'Uninstall RahaTest.exe'), ['/S', `_?=${app}`], { windowsVerbatimArguments: true }); } catch (e) { console.log('uninstall:', e.message); }
  await ps(`Remove-Item '${key}' -Recurse -Force -ErrorAction SilentlyContinue`).catch(() => {});
  server.closeAllConnections(); server.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
  console.log(problems.length ? `${problems.length} problem(s)` : 'all good', `${Math.round((Date.now() - start) / 1000)} s`);
  process.exit(problems.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
