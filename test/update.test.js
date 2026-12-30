'use strict';
// New versions of Raha itself, against a release page made here.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const crypto = require('crypto'); const fs = require('fs'); const http = require('http'); const os = require('os'); const path = require('path');
const up = require('../src/lib/selfupdate');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raha up ')); // with a space, like many user names
const body = crypto.randomBytes(3e6); const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let mode = 'ok'; let asked = []; let sums = '';
const server = http.createServer((q, r) => {
  asked.push([q.method, q.url, q.headers.range]);
  if (q.url === '/latest/download/SHA256SUMS.txt') { if (mode === 'down') r.statusCode = 503; r.end(sums); return; }
  if (!q.url.startsWith('/download/')) { r.statusCode = 404; r.end(); return; }
  const from = mode === 'no-range' ? 0 : Number(/bytes=(\d+)-/.exec(q.headers.range || '')?.[1] || 0);
  if (from) { r.statusCode = 206; r.setHeader('content-range', `bytes ${from}-${body.length - 1}/${body.length}`); }
  const part = body.subarray(from); r.setHeader('content-length', part.length);
  if (q.method === 'HEAD') { r.end(); return; }
  if (mode === 'dead') { r.write(part.subarray(0, from ? 0 : 1000)); setTimeout(() => r.destroy(), 20); return; }
  if (mode === 'silent') { r.write(part.subarray(0, 1000)); return; }
  if (part.length > 1e6 && (mode === 'cuts' || mode === 'no-range' && !q.headers.range)) { r.write(part.subarray(0, 9e5)); setTimeout(() => r.destroy(), 60); return; }
  r.end(part);
});
let home;
test.before(async () => { await new Promise((r) => server.listen(0, '127.0.0.1', r)); home = `http://127.0.0.1:${server.address().port}`; sums = `${'a'.repeat(64)}  Raha-Portable-2.0.10.exe\n${sha(body)} *Raha-Setup-2.0.10.exe\r\n`; });
test.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
const file = path.join(dir, 'x', 'new.exe');
const get = (m, o = {}) => { mode = m; asked = []; return up.latest(fetch, 'setup', { home }).then((r) => up.download(fetch, r, file, { pause: 5, stall: 2000, tries: 3, ...o })); };

test('the newest version, each kind of copy with its own file', async () => {
  mode = 'ok';
  const s = await up.latest(fetch, 'setup', { home });
  assert.deepEqual(s, { version: '2.0.10', name: 'Raha-Setup-2.0.10.exe', sha256: sha(body), url: `${home}/download/v2.0.10/Raha-Setup-2.0.10.exe`, size: body.length });
  assert.equal((await up.latest(fetch, 'portable', { home })).name, 'Raha-Portable-2.0.10.exe');
  assert.ok(up.newer('2.0.10', '2.0.9')); assert.ok(!up.newer('2.0.10', '2.0.10')); assert.ok(!up.newer('1.9.9', '1.10.0'));
  mode = 'down'; await assert.rejects(up.latest(fetch, 'setup', { home }), /503/); mode = 'ok';
  const keep = sums; sums = '<html>blocked</html>'; await assert.rejects(up.latest(fetch, 'setup', { home }), /پیدا نشد/);
  sums = `${'a'.repeat(64)}  Raha-Setup-../../evil-2.0.0.exe`; await assert.rejects(up.latest(fetch, 'setup', { home }), /پیدا نشد/); sums = keep;
});

test('a download goes on after breaks, and starts over where the server cannot continue', async () => {
  const seen = [];
  await get('cuts', { onProgress: (a, b) => seen.push([a, b]) });
  assert.equal(sha(fs.readFileSync(file)), sha(body)); assert.ok(asked.filter((a) => a[2]).length >= 2, 'continued');
  assert.deepEqual(seen.at(-1), [body.length, body.length]); assert.ok(seen.every(([a, b], i) => b === body.length && (!i || a > seen[i - 1][0])));
  await get('no-range'); assert.equal(sha(fs.readFileSync(file)), sha(body));
});

test('nothing stays behind of a wrong, dead, silent, cancelled or oversized download', async () => {
  const gone = () => assert.ok(!fs.existsSync(file));
  mode = 'ok'; const r = await up.latest(fetch, 'setup', { home });
  await assert.rejects(up.download(fetch, { ...r, sha256: '0'.repeat(64) }, file), /یکی نیست/); gone();
  await assert.rejects(up.download(fetch, { ...r, url: `${home}/none` }, file, { pause: 5 }), /404/); gone();
  await assert.rejects(up.download(fetch, r, file, { max: 1e6 }), /بزرگ/); gone();
  await assert.rejects(get('dead'), /نیمه‌کاره/); gone();
  await assert.rejects(get('silent', { stall: 150 }), /نیمه‌کاره/); gone();
  const stop = new AbortController(); setTimeout(() => stop.abort(), 200);
  const t = Date.now(); await assert.rejects(get('silent', { signal: stop.signal })); gone(); assert.ok(Date.now() - t < 1500);
});

test('only an installed or a portable copy updates itself', { skip: process.platform !== 'win32' }, () => {
  const d = path.join(dir, 'kinds'); fs.mkdirSync(d); const at = { packaged: true, exe: path.join(d, 'Raha.exe') };
  assert.equal(up.kindOf(at), ''); assert.equal(up.kindOf({ ...at, portable: 'C:\\x.exe' }), 'portable'); assert.equal(up.kindOf({ ...at, packaged: false }), '');
  fs.writeFileSync(path.join(d, 'Uninstall Raha.exe'), ''); assert.equal(up.kindOf(at), 'setup');
});

test('the helper replaces a portable file once it is free, and Raha comes back even if installing fails', { skip: process.platform !== 'win32' }, async () => {
  const cmd = path.join(process.env.SystemRoot, 'System32', 'cmd.exe');
  const until = async (f) => { for (let i = 0; i < 150; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
  const d = path.join(dir, "it's $env`X [1]"); fs.mkdirSync(d);
  const make = (name, extra = '') => { const f = path.join(d, name); fs.writeFileSync(f, Buffer.concat([fs.readFileSync(cmd), Buffer.from(extra)])); return f; };
  const mark = (k) => path.join(os.tmpdir(), `raha-up-${process.pid}-${k}.txt`);
  const jobs = [['portable', make('p.exe'), make('p.exe.new', 'NEW')], ['setup', make('s.exe'), path.join(d, 'broken.exe')]];
  fs.writeFileSync(jobs[1][2], 'not a program');
  const held = fs.openSync(jobs[0][1], 'r'); // still in use for a moment
  for (const [kind, app, f] of jobs) await up.handOver({ kind, file: f, app, dir: d, args: ['/d', '/c', `echo.>${mark(kind)}`], pid: 999999 });
  setTimeout(() => fs.closeSync(held), 2500);
  assert.ok(await until(() => jobs.every(([k]) => fs.existsSync(mark(k)))), 'both were started again');
  for (const [k, , f] of jobs) { fs.rmSync(mark(k)); assert.ok(!fs.existsSync(f)); }
  assert.ok(fs.readFileSync(jobs[0][1]).subarray(-3).equals(Buffer.from('NEW')));
});
