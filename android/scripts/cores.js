'use strict';
// New versions of the two cores for phones that already have Raha; run by .github/workflows/cores.yml.
//   cores.js look <old>                  which versions are to be built ("old" is a copy of the branch "cores", or empty)
//   cores.js pack <name> <version> <out> the freshly built files, compressed, with their checksums
//   cores.js publish <old> <new> <out>   the next content of the branch; signs with the key in CORES_KEY
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '..');
const here = JSON.parse(fs.readFileSync(path.join(root, 'core', 'cores.json'), 'utf8'));
const PUBLIC = crypto.createPublicKey({ key: Buffer.from(fs.readFileSync(path.join(root, 'core', 'cores.pub'), 'utf8'), 'base64'), format: 'der', type: 'spki' });
const REPO = { 'sing-box': 'SagerNet/sing-box', xray: 'XTLS/Xray-core' };
const ABIS = ['arm64-v8a', 'armeabi-v7a'];
const VERSION = /^\d+(\.\d+){1,3}$/;
const LIST = `list-${here.api}.txt`;
const AGE = 24 * 3600e3; // a release that is withdrawn is mostly withdrawn on its first day

const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
const fileName = (name, version, abi) => `${name}-${version}-${abi}.so.gz`;

/** What a list says, or null if it is not there. One with a wrong signature is an error: somebody else wrote it. */
function read(file, key = PUBLIC) {
  if (!fs.existsSync(file)) return null;
  const [text, sign] = fs.readFileSync(file, 'utf8').trim().split('\n');
  if (!crypto.verify('sha256', Buffer.from(text), key, Buffer.from(sign || '', 'base64'))) throw new Error(`${file}: wrong signature`);
  return JSON.parse(text);
}
const write = (file, list, key) => {
  const text = JSON.stringify(list);
  fs.writeFileSync(file, `${text}\n${crypto.sign('sha256', Buffer.from(text), key).toString('base64')}\n`);
};
const named = (list) => Object.entries(list.cores).flatMap(([n, c]) => Object.keys(c.files).map((abi) => fileName(n, c.version, abi)));

async function newest(name, get = fetch, now = Date.now()) {
  const headers = { 'User-Agent': 'raha', ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) };
  const res = await get(`https://api.github.com/repos/${REPO[name]}/releases/latest`, { headers });
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  const r = await res.json();
  const v = r.tag_name.replace(/^v/, '');
  if (!VERSION.test(v)) throw new Error(`${name}: strange version ${r.tag_name}`);
  return now - Date.parse(r.published_at) < AGE ? null : v;
}

/** What the branch should have, and which of it still has to be built. */
async function look(old, get, now, key) {
  const list = read(path.join(old, LIST), key);
  const out = {};
  for (const name of Object.keys(REPO)) {
    const have = list?.cores[name]?.version;
    const base = have && !newer(here[name], have) ? have : here[name];
    const last = await newest(name, get, now);
    out[name] = last && newer(last, base) ? last : base;
    out[`build-${name}`] = out[name] !== have;
  }
  out.any = Object.keys(REPO).some((n) => out[`build-${n}`]);
  return out;
}

function pack(name, version, out, from) {
  if (!REPO[name] || !VERSION.test(version)) throw new Error('unknown core');
  fs.mkdirSync(out, { recursive: true });
  const files = {};
  for (const abi of ABIS) {
    const so = fs.readFileSync(from(abi));
    if (so.length < 10e6 || so.readUInt32BE(0) !== 0x7f454c46) throw new Error(`${name} for ${abi} is not a library`);
    const gz = zlib.gzipSync(so, { level: 9 });
    fs.writeFileSync(path.join(out, fileName(name, version, abi)), gz);
    files[abi] = { size: so.length, gz: gz.length, sha256: crypto.createHash('sha256').update(so).digest('hex') };
  }
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify({ version, files }));
}

function publish(old, fresh, out, key, pub = PUBLIC) {
  const before = read(path.join(old, LIST), pub);
  const list = { api: here.api, cores: { ...before?.cores } };
  for (const name of Object.keys(REPO)) {
    const f = path.join(fresh, `${name}.json`);
    if (fs.existsSync(f)) list.cores[name] = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!list.cores[name]) throw new Error(`${name} is missing`);
  }
  fs.mkdirSync(out, { recursive: true });
  // Kept: the files of the list before, for phones that are downloading right now, and everything for older versions of Raha.
  const keep = new Set(before ? named(before) : []);
  if (fs.existsSync(old)) {
    for (const f of fs.readdirSync(old).filter((x) => /^list-\d+\.txt$/.test(x) && x !== LIST)) {
      for (const n of named(read(path.join(old, f), pub))) keep.add(n);
      fs.copyFileSync(path.join(old, f), path.join(out, f));
    }
  }
  for (const n of keep) if (fs.existsSync(path.join(old, n))) fs.copyFileSync(path.join(old, n), path.join(out, n));
  for (const [name, c] of Object.entries(list.cores)) {
    for (const [abi, want] of Object.entries(c.files)) {
      const n = fileName(name, c.version, abi);
      if (fs.existsSync(path.join(fresh, n))) fs.copyFileSync(path.join(fresh, n), path.join(out, n));
      const so = zlib.gunzipSync(fs.readFileSync(path.join(out, n)));
      if (so.length !== want.size || crypto.createHash('sha256').update(so).digest('hex') !== want.sha256) throw new Error(`${n} is not the file in the list`);
    }
  }
  write(path.join(out, LIST), list, key);
  read(path.join(out, LIST), pub); // the very key the app has
  fs.writeFileSync(path.join(out, 'README.md'), `# Cores for Raha on Android\n\nMade by \`.github/workflows/cores.yml\` out of the unmodified sources of sing-box and Xray-core. Raha downloads them by itself when the user agrees; nothing here has to be installed by hand.\n\n${Object.entries(list.cores).map(([n, c]) => `- ${n} ${c.version}`).join('\n')}\n`);
  return list;
}

module.exports = { newer, look, newest, pack, publish, read, write, LIST, ABIS, here };

if (require.main === module) {
  (async () => {
    const [what, ...a] = process.argv.slice(2);
    if (what === 'look') {
      const o = await look(a[0]);
      const text = Object.entries(o).map(([k, v]) => `${k}=${v}`).join('\n');
      console.log(text);
      if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${text}\n`);
    } else if (what === 'pack') {
      const [name, version, out] = a;
      pack(name, version, out, name === 'xray' ? (abi) => path.join(root, 'app', 'src', 'main', 'jniLibs', abi, 'libxray.so') : (abi) => path.join(root, 'app', 'libs', 'jni', abi, 'libbox.so'));
    } else if (what === 'publish') {
      if (!process.env.CORES_KEY) throw new Error('The secret CORES_KEY is not set: Settings > Secrets and variables > Actions');
      console.log(JSON.stringify(publish(a[0], a[1], a[2], crypto.createPrivateKey(process.env.CORES_KEY)), null, 1));
    } else throw new Error('look, pack or publish');
  })().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
