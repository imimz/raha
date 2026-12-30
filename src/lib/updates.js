'use strict';
// Rule files and core updates. Downloads go through the caller's fetch.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { TAR } = require('./system');
const { LINUX } = require('./os');
const { unzip } = require('./unzip');
const { tr } = require('./lang');

const RULES = {
  'geosite-ir': 'https://raw.githubusercontent.com/Chocolate4U/Iran-sing-box-rules/rule-set/geosite-ir.srs',
  'geoip-ir': 'https://raw.githubusercontent.com/Chocolate4U/Iran-sing-box-rules/rule-set/geoip-ir.srs',
  ads: 'https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-category-ads-all.srs',
};

const run = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { windowsHide: true, timeout: 60000 }, (e, out, err) => (e ? reject(new Error((err || e.message).trim())) : resolve(out)));
});

function ruleFiles(dir) {
  return Object.fromEntries(Object.keys(RULES).map((k) => [k, path.join(dir, `${k}.srs`)]).filter(([, f]) => fs.existsSync(f)));
}

/** Reads a response, but never more than `max` bytes, however much the other side sends. */
async function readBody(res, max) {
  const parts = [];
  let size = 0;
  for await (const part of res.body || []) {
    size += part.length;
    if (size > max) throw new Error(tr('پاسخ سرور بیش از اندازه بزرگ است'));
    parts.push(part);
  }
  return Buffer.concat(parts);
}

async function download(fetchFn, url, max = 200e6) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(300000) });
  if (!res.ok) throw new Error(tr`دانلود ناموفق بود (کد ${res.status})`);
  return readBody(res, max);
}

/** @param {(files: object) => Promise<string|null>} [check] asks the core; a file it cannot read would stop every connection */
async function updateRules(fetchFn, dir, { rules = RULES, check } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const fresh = {};
  await Promise.all(Object.entries(rules).map(async ([tag, url]) => {
    const buf = await download(fetchFn, url);
    // "SRS" is the magic of a compiled rule-set; anything else is an error page.
    if (buf.subarray(0, 3).toString('latin1') !== 'SRS') throw new Error(tr('فایل قوانین دریافتی سالم نیست'));
    fresh[tag] = path.join(dir, `${tag}.srs.tmp`);
    fs.writeFileSync(fresh[tag], buf);
  }));
  try {
    if (check && await check(fresh)) throw new Error(tr('هسته فایل قوانین تازه را نمی‌خواند؛ فایل‌های قبلی ماندند'));
    for (const f of Object.values(fresh)) fs.renameSync(f, f.slice(0, -4));
  } finally { for (const f of Object.values(fresh)) fs.rmSync(f, { force: true }); }
}

/** Age of the oldest rule file in days; 0 when there is none. */
function rulesAge(dir) {
  return Math.max(0, ...Object.values(ruleFiles(dir)).map((f) => (Date.now() - fs.statSync(f).mtimeMs) / 86400e3));
}

const arm = process.arch === 'arm64';
const CORES = {
  'sing-box': { api: 'https://api.github.com/repos/SagerNet/sing-box/releases/latest', exe: LINUX ? 'sing-box' : 'sing-box.exe', asset: (v) => (LINUX ? `sing-box-${v}-linux-${arm ? 'arm64' : 'amd64'}.tar.gz` : `sing-box-${v}-windows-${arm ? 'arm64' : 'amd64'}.zip`), check: ['check', '-c'] },
  xray: { api: 'https://api.github.com/repos/XTLS/Xray-core/releases/latest', exe: LINUX ? 'xray' : 'xray.exe', asset: () => `Xray-${LINUX ? 'linux' : 'windows'}-${arm ? 'arm64-v8a' : '64'}.zip`, check: ['run', '-test', '-c'] },
};

const coreVersion = async (exe) => (/^(?:sing-box version|Xray) (\S+)/m.exec(await run(exe, ['version'])) || [])[1] || '';
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('-')[0].split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

async function latestCore(fetchFn, kind = 'sing-box', api = CORES[kind].api) {
  const j = JSON.parse((await download(fetchFn, api)).toString('utf8'));
  const version = String(j.tag_name || '').replace(/^v/, '');
  const asset = (j.assets || []).find((a) => a.name === CORES[kind].asset(version));
  if (!asset) throw new Error(tr('فایل ویندوزی نسخه‌ی تازه پیدا نشد'));
  return { kind, version, url: asset.browser_download_url, digest: asset.digest || '', size: asset.size };
}

/** The cores among the files of a release, into a new folder. */
async function unpack(buf, dir) {
  fs.mkdirSync(dir);
  if (LINUX && buf.readUInt16BE(0) === 0x504b) { // "PK": the tar of Linux knows no zip files
    for (const [name, data] of unzip(buf, (n) => /^(xray|LICENSE)$/.test(n))) fs.writeFileSync(path.join(dir, name), data, { mode: name === 'LICENSE' ? 0o644 : 0o755 });
    return;
  }
  fs.writeFileSync(`${dir}.pack`, buf);
  await run(LINUX ? 'tar' : TAR, ['-xf', `${dir}.pack`, '-C', dir]);
}

/** Installs a core only if its checksum matches and it accepts the current configuration. */
async function installCore(fetchFn, release, { targetDir, workDir, sampleConfig }) {
  const core = CORES[release.kind || 'sing-box'];
  if (!/^sha256:[0-9a-f]{64}$/.test(release.digest)) throw new Error(tr('امضای فایل هسته در گیت‌هاب نیست؛ نصب نشد'));
  const buf = await download(fetchFn, release.url);
  if (`sha256:${crypto.createHash('sha256').update(buf).digest('hex')}` !== release.digest) throw new Error(tr('فایل دانلودشده با امضای رسمی نمی‌خواند؛ نصب نشد'));
  const tmp = fs.mkdtempSync(path.join(workDir, 'core-'));
  try {
    await unpack(buf, path.join(tmp, 'x'));
    // sing-box packs its files in a folder, Xray does not.
    const top = path.join(tmp, 'x');
    const src = fs.existsSync(path.join(top, core.exe)) ? top : path.join(top, fs.readdirSync(top)[0]);
    const exe = path.join(src, core.exe);
    if (await coreVersion(exe) !== release.version) throw new Error(tr('نسخه‌ی هسته‌ی دانلودشده درست نیست'));
    if (sampleConfig) {
      fs.writeFileSync(path.join(tmp, 'c.json'), JSON.stringify(sampleConfig));
      await run(exe, [...core.check, path.join(tmp, 'c.json')]).catch(() => { throw new Error(tr('هسته‌ی تازه با تنظیمات این برنامه سازگار نیست؛ هسته‌ی فعلی ماند')); });
    }
    fs.mkdirSync(targetDir, { recursive: true });
    // Xray's geo databases and wintun are not used here: routing and the tunnel are sing-box's job.
    for (const f of fs.readdirSync(src).filter((x) => /^(sing-box|xray)(\.exe)?$|^libcronet\.(dll|so)$|^LICENSE$/i.test(x))) fs.copyFileSync(path.join(src, f), path.join(targetDir, f));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

module.exports = { unpack, ruleFiles, rulesAge, readBody, updateRules, latestCore, installCore, coreVersion, newer, CORES };
