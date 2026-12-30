'use strict';
// New versions of Raha itself: asks GitHub, downloads, checks, and lets Windows PowerShell swap the
// program once it has closed, because a running program cannot replace itself.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { POWERSHELL, cleanEnv } = require('./system');
const { LINUX } = require('./os');
const { newer, readBody } = require('./updates');
const { tr } = require('./lang');

const HOME = 'https://github.com/imimz/raha/releases';
const LINE = /^([0-9a-f]{64})\s+\*?(Raha-(Setup|Portable|Linux)-(\d+\.\d+\.\d+)\.(exe|AppImage|deb))$/;
const kindIn = (m) => (m[3] === 'Linux' ? m[5] : m[3]).toLowerCase();
const NEEDS = 800e6; // the download, and the old and new files beside each other
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** How this copy came here: 'setup', 'portable', 'appimage', or '' for one that does not replace itself: a build folder, or a package, which belongs to the system. */
function kindOf({ packaged, exe, portable }) {
  if (!packaged) return '';
  if (portable) return LINUX ? 'appimage' : 'portable';
  const dir = path.dirname(exe);
  return fs.readdirSync(dir).some((f) => /^Uninstall .+\.exe$/i.test(f)) ? 'setup' : '';
}

/**
 * The list of checksums names the newest files and their version, and unlike GitHub's API
 * it may be asked as often as one likes.
 */
async function latest(fetchFn, kind, { home = HOME } = {}) {
  const res = await fetchFn(`${home}/latest/download/SHA256SUMS.txt`);
  if (!res.ok) throw new Error(tr`گیت‌هاب جواب درستی نداد (کد ${res.status})`);
  const all = (await readBody(res, 1e5)).toString('utf8').split(/\r?\n/).map((l) => LINE.exec(l.trim())).filter(Boolean);
  const m = all.find((x) => kindIn(x) === (kind || (LINUX ? 'deb' : 'setup')));
  if (!m) throw new Error(tr('فایل نسخه‌ی تازه در گیت‌هاب پیدا نشد'));
  const url = `${home}/download/v${m[4]}/${m[2]}`;
  const size = await fetchFn(url, { method: 'HEAD' }).then((r) => (r.ok ? Number(r.headers.get('content-length')) || 0 : 0), () => 0);
  return { version: m[4], name: m[2], sha256: m[1], url, size };
}

/**
 * Downloads into a file. A broken connection goes on where it stopped; a file that is not
 * exactly the published one is deleted.
 * @param {object} o { signal, onProgress(got, total), stall: ms without data, tries: failures in a row, pause: ms }
 */
async function download(fetchFn, { url, sha256, size = 0 }, file, { signal, onProgress = () => {}, stall = 30000, tries = 6, pause = 2000, max = 500e6 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const out = await fs.promises.open(file, 'w');
  let hash = crypto.createHash('sha256'); let got = 0; let total = size; let failed = 0; let done = false;
  try {
    while (!done) {
      signal?.throwIfAborted();
      const before = got;
      const quiet = new AbortController();
      let timer; let reader;
      const stalled = new Promise((_, no) => { quiet.signal.addEventListener('abort', () => no(new Error('stalled'))); signal?.addEventListener('abort', () => no(signal.reason), { once: true }); });
      stalled.catch(() => {});
      const alive = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(), stall); };
      try {
        alive();
        const res = await Promise.race([fetchFn(url, { headers: got ? { Range: `bytes=${got}-` } : {}, signal: signal ? AbortSignal.any([signal, quiet.signal]) : quiet.signal }), stalled]);
        if (![200, 206].includes(res.status)) throw Object.assign(new Error(tr`دانلود ناموفق بود (کد ${res.status})`), { final: res.status === 404 });
        if (res.status === 200 && got) { got = 0; hash = crypto.createHash('sha256'); await out.truncate(0); }
        if (res.status === 206 && !(res.headers.get('content-range') || '').startsWith(`bytes ${got}-`)) throw new Error('wrong part');
        const rest = Number(res.headers.get('content-length')) || 0;
        if (rest) total = got + rest;
        reader = res.body.getReader();
        for (;;) {
          const { done: end, value } = await Promise.race([reader.read(), stalled]);
          if (end) break;
          if (got + value.length > max) throw Object.assign(new Error(tr('فایل نسخه‌ی تازه بیش از اندازه بزرگ است')), { final: true });
          await out.write(value, 0, value.length, got);
          hash.update(value); got += value.length;
          alive(); onProgress(got, total);
        }
        if (total && got < total) throw new Error('cut off');
        done = true;
      } catch (e) {
        reader?.cancel().catch(() => {});
        if (signal?.aborted || e.final || /^E[A-Z]+$/.test(e.code || '')) throw e; // cancelled, or the disk is full
        failed = got - before > 65536 ? 0 : failed + 1; // a trickle is no progress, or it would never end
        if (failed >= tries) throw new Error(tr('دانلود نیمه‌کاره ماند؛ اینترنت را بررسی و دوباره امتحان کن'));
        await wait(pause);
      } finally { clearTimeout(timer); }
    }
    if (hash.digest('hex') !== sha256) throw new Error(tr('فایل دانلودشده با فایل منتشرشده یکی نیست؛ نصب نشد'));
    await out.close();
  } catch (e) {
    await out.close().catch(() => {});
    fs.rmSync(file, { force: true });
    throw e;
  }
}

/** Enough room for both versions? Unknown counts as yes. */
function checkSpace(dir) {
  let free = Infinity;
  try { const s = fs.statfsSync(dir); free = s.bavail * s.bsize; } catch { /* not told */ }
  if (free < NEEDS) throw new Error(tr('جا روی دیسک کم است؛ حدود ۸۰۰ مگابایت آزاد کن'));
}

// Values arrive as environment variables, so that no path can be read as a command.
const COMMON = `$ErrorActionPreference='SilentlyContinue';$f=$env:RAHA_UP_FILE;$app=$env:RAHA_UP_APP;$a=$env:RAHA_UP_ARGS;$i=$env:RAHA_UP_SETUP;$p=[int]$env:RAHA_UP_PID;
Get-ChildItem env:RAHA_UP_*|Remove-Item;
Wait-Process -Id $p -Timeout 60;`;
const START = 'if($a){Start-Process -FilePath $app -ArgumentList $a}else{Start-Process -FilePath $app}';
const SCRIPTS = {
  // Whatever becomes of the installation, Raha comes back. If nothing is left to start, the installer shows itself.
  setup: `${COMMON}
try{Start-Process -FilePath $f -ArgumentList $i -Wait -ErrorAction Stop}catch{};
if(Test-Path -LiteralPath $app){Remove-Item -LiteralPath $f -Force;${START}}else{Start-Process -FilePath $f}`,
  // The portable file is in use until its own launcher has cleaned up.
  portable: `${COMMON}
for($n=0;$n -lt 120;$n++){try{[IO.File]::Replace($f,$app,[NullString]::Value);break}catch{Start-Sleep -Milliseconds 500}};
${START}`,
};
const quote = (a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '')}"` : a);

// A child of Raha would end together with it, and PowerShell does not run without a console; a child of a child is free.
const LAUNCH = "$ErrorActionPreference='Stop';Start-Process -FilePath $env:RAHA_UP_SHELL -WindowStyle Hidden -ArgumentList ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"'+$env:RAHA_UP_DO+'\"')";

/**
 * Starts the helper that waits for this process to end, installs, and starts Raha again.
 * @param {object} o { kind, file, app: what to start afterwards, dir: where Raha is installed, args, pid }
 */
function handOver({ kind, file, app, dir, args = [], pid = process.pid }) {
  if (kind === 'appimage') {
    // Linux lets a running file be replaced; only the start has to wait.
    fs.chmodSync(file, 0o755);
    fs.renameSync(file, app);
    spawn('/bin/sh', ['-c', 'while kill -0 "$0" 2>/dev/null; do sleep 0.3; done; exec "$@"', String(pid), app, ...args], { detached: true, stdio: 'ignore', cwd: path.dirname(app), env: cleanEnv() }).unref();
    return Promise.resolve();
  }
  // /D must come last and without quotes, even when the path has spaces: a rule of the installer.
  const env = { ...process.env, RAHA_UP_SHELL: POWERSHELL, RAHA_UP_DO: SCRIPTS[kind].replace(/\n/g, ''), RAHA_UP_PID: String(pid), RAHA_UP_FILE: file, RAHA_UP_APP: app, RAHA_UP_ARGS: args.map(quote).join(' '), RAHA_UP_SETUP: `/S --updated /D=${dir}` };
  return new Promise((resolve, reject) => {
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', LAUNCH], { windowsHide: true, env, cwd: path.dirname(POWERSHELL), timeout: 30000 },
      (e) => (e ? reject(new Error(tr('نصب شروع نشد؛ PowerShell ویندوز در دسترس نیست'))) : resolve()));
  });
}

module.exports = { HOME, kindOf, latest, download, checkSpace, handOver, newer };
