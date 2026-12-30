'use strict';
// Puts the two cores into resources/core: the official release files, unchanged.
// The checksums are the ones GitHub shows on the release pages; a different file is refused.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { unpack } = require('../src/lib/updates');

const LINUX = process.platform === 'linux';
const CORES = LINUX ? [
  { url: 'https://github.com/SagerNet/sing-box/releases/download/v1.14.11/sing-box-1.14.11-linux-amd64.tar.gz', sha256: '4ee312005becc6cdb9315508f42238d2908eac62cde895d2000aa278ec7feeec', files: ['sing-box', 'libcronet.so'] },
  { url: 'https://github.com/XTLS/Xray-core/releases/download/v26.12.22/Xray-linux-64.zip', sha256: '70d9c5eaee8950b117c1a00ee118ae1e65d3bfd4217c7447a4b37b0cb9d7d34e', files: ['xray'] },
] : [
  { url: 'https://github.com/SagerNet/sing-box/releases/download/v1.14.11/sing-box-1.14.11-windows-amd64.zip', sha256: '8cccfc8e6c8f1fe5c52095f62140b86c0b507a94b94010db4281b7dec7c27405', files: ['sing-box.exe', 'libcronet.dll'] },
  { url: 'https://github.com/XTLS/Xray-core/releases/download/v26.12.22/Xray-windows-64.zip', sha256: '911102b2e68f91e38c44a54081657c25c586a1f4119a809b68e24c2e382a369d', files: ['xray.exe'] },
];
// Before a new version of a core goes to phones, the tests run with it (.github/workflows/cores.yml): RAHA_SING_BOX, RAHA_XRAY.
async function other(core, repo, version, name) {
  if (!version || core.url.includes(`/v${version}/`)) return;
  if (!/^\d+(\.\d+){1,3}$/.test(version)) throw new Error('strange version');
  const headers = process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/v${version}`, { headers });
  const file = res.ok && (await res.json()).assets.find((x) => x.name === name);
  if (!file || !/^sha256:[0-9a-f]{64}$/.test(file.digest)) throw new Error(`${repo} ${version}: ${name} not found`);
  Object.assign(core, { url: `https://github.com/${repo}/releases/download/v${version}/${name}`, sha256: file.digest.slice(7) });
}
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const target = path.join(__dirname, '..', 'resources', 'core');

(async () => {
  const { RAHA_SING_BOX: box, RAHA_XRAY: xray } = process.env;
  await other(CORES[0], 'SagerNet/sing-box', box, LINUX ? `sing-box-${box}-linux-amd64.tar.gz` : `sing-box-${box}-windows-amd64.zip`);
  await other(CORES[1], 'XTLS/Xray-core', xray, `Xray-${LINUX ? 'linux' : 'windows'}-64.zip`);
  for (const { url, sha256: want, files } of CORES) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    const zip = Buffer.from(await res.arrayBuffer());
    if (sha256(zip) !== want) throw new Error(`${url}: checksum ${sha256(zip)} is not the expected ${want}`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raha-core-'));
    try {
      const x = path.join(dir, 'x');
      await unpack(zip, x);
      const all = fs.readdirSync(x, { recursive: true }).map(String);
      for (const f of files) {
        const from = all.find((x) => path.basename(x) === f);
        if (!from) throw new Error(`${f} is not in ${url}`);
        fs.copyFileSync(path.join(x, from), path.join(target, f));
        console.log(sha256(fs.readFileSync(path.join(target, f))), f);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
