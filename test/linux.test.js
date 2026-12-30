'use strict';
// What is different on Linux. Most of it is plain logic and runs anywhere; the rest needs a Linux.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path'); const zlib = require('zlib');
const { execFileSync } = require('child_process');
const { appRegex } = require('../src/lib/config');
const { cleanEnv } = require('../src/lib/system');
const { DeskProxy, gnome, kde } = require('../src/lib/desk');
const { SiteProxy } = require('../src/lib/sites');
const { Tunnel } = require('../src/lib/tunnel');
const { LinuxComputer, Disguise } = require('../src/lib/disguise');
const { TRACE, CITIES } = require('../src/lib/place');
const la = require('../src/lib/linuxapps');
const { unzip } = require('../src/lib/unzip');
const up = require('../src/lib/selfupdate');
const lang = require('../src/lib/lang');
const en = require('../src/lib/lang/en');
const own = require('../src/lib/lang/linux');

const LINUX = process.platform === 'linux';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raha-linux-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('no text speaks of Windows', () => {
  // Shown on Windows or on the phone only.
  const elsewhere = ['نصب شروع نشد؛ PowerShell ویندوز در دسترس نیست', 'فایل پشتیبان رهای ویندوز را هم می‌خواند',
    'آپدیتش فقط پروکسی ساده‌ی ویندوز را می‌شناسد، پس وقتی روشن است رها آن را هم پر می‌کند. برنامه‌های دیگر مثل قبل مستقیم می‌روند، ولی رها باید باز بماند.'];
  const WINDOWS = /ویندوز|Windows|PowerShell|\bexe\b/;
  for (const [k, v] of Object.entries(own)) {
    assert.ok(k in en, `not in the code: ${k}`);
    assert.ok(v.fa && v.en, k);
    assert.doesNotMatch(v.fa + v.en, WINDOWS);
    assert.doesNotMatch(v.en, /[؀-ۿ]/);
    for (const t of [v.fa, v.en]) assert.deepEqual(t.match(/\{\d\}/g), k.match(/\{\d\}/g), k);
  }
  assert.deepEqual(Object.keys(en).filter((k) => WINDOWS.test(k + en[k]) && !own[k] && !elsewhere.includes(k)), []);
  try {
    lang.setLinux(true); assert.equal(lang.tr('مثل ویندوز'), 'مثل سیستم'); lang.setLang('en'); assert.equal(lang.tr('مثل ویندوز'), 'Same as the system');
  } finally { lang.setLinux(LINUX); lang.setLang('fa'); }
});

test('a program is known by its path, a folder by what is in it, an AppImage by the folder it is unpacked to', () => {
  const is = (app, p) => new RegExp(appRegex(app, true)).test(p);
  assert.ok(is({ path: '/usr/bin/a+b' }, '/usr/bin/a+b')); assert.ok(!is({ path: '/usr/bin/a+b' }, '/usr/bin/a+bc')); assert.ok(!is({ path: '/usr/bin/a' }, '/usr/bin/A'));
  assert.ok(is({ path: '/opt/x y/', folder: true }, '/opt/x y/lib/z')); assert.ok(!is({ path: '/opt/x', folder: true }, '/opt/xy/z'));
  assert.ok(is({ path: '/home/u/Obsidian-1.2.AppImage', folder: true }, '/tmp/.mount_Obsidi1aB2c3/obsidian'));
  assert.ok(!is({ path: '/home/u/Obsidian-1.2.AppImage', folder: true }, '/tmp/.mount_Other11aB2c3/obsidian'));
});

test('an entry of the start menu', () => {
  assert.deepEqual(la.words('env A=1 "/opt/My App/run" --x %U'), ['env', 'A=1', '/opt/My App/run', '--x']);
  const e = '[Desktop Entry]\nType=Application\nName=Files\nName[fa]=پرونده‌ها\nExec=/usr/bin/files %U\nIcon=files\n[Desktop Action new]\nName=New\nExec=/bin/other\n';
  assert.deepEqual(la.entry(e, 'fa'), { name: 'پرونده‌ها', exec: '/usr/bin/files %U', icon: 'files' });
  assert.equal(la.entry(e, 'en').name, 'Files');
  for (const x of ['NoDisplay=true', 'Hidden=true', 'Terminal=true']) assert.equal(la.entry(e.replace('Type=Application', `Type=Application\n${x}`), 'en'), null);
  assert.equal(la.entry(e.replace('Application', 'Link'), 'en'), null); assert.equal(la.entry('nonsense', 'en'), null);
});

test('where a program lives', { skip: !LINUX }, () => {
  const put = (f, text = 'x') => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, { mode: 0o755 }); return p; };
  const app = put('opt/app/bin/app'); fs.symlinkSync(app, path.join(dir, 'link'));
  assert.deepEqual(la.programOf(`${dir}/link %U`), { path: path.join(dir, 'opt/app'), folder: true });
  assert.deepEqual(la.programOf('env X=1 sort --help'), { path: fs.realpathSync('/usr/bin/sort'), folder: false });
  assert.equal(la.programOf('flatpak run org.x.Y'), null); assert.equal(la.programOf('/nowhere/at/all'), null); assert.equal(la.programOf('"unclosed'), null);
  assert.deepEqual(la.programOf(put('My.AppImage')), { path: path.join(dir, 'My.AppImage'), folder: true });
  assert.deepEqual(la.programOf('/snap/bin/firefox %u'), { path: '/snap/firefox', folder: true });
  const menu = path.join(dir, 'share'); put('share/applications/a.desktop', `[Desktop Entry]\nType=Application\nName=A\nExec=${app}\nIcon=${path.join(dir, 'i.png')}\n`); put('i.png', 'png');
  put('share/applications/a-settings.desktop', `[Desktop Entry]\nType=Application\nName=A Settings\nExec=${app} --settings\n`);
  assert.deepEqual(la.menuApps('en', [menu]), [{ path: path.join(dir, 'opt/app'), folder: true, name: 'A' }]);
  assert.match(la.iconOf(path.join(dir, 'opt/app')), /^data:image\/png;base64,/);
  assert.ok(la.running().some(([exe]) => exe === fs.realpathSync(process.execPath)));
  assert.ok(Array.isArray(la.listApps()));
});

test('zip files', () => {
  const crc = Buffer.alloc(4); const parts = []; const index = []; let at = 0;
  for (const [name, text, method] of [['LICENSE', 'free', 0], ['xray', 'x'.repeat(5000), 8]]) {
    const n = Buffer.from(name); const d = Buffer.from(text); const p = method ? zlib.deflateRawSync(d) : d;
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50); head.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(method, 10); crc.copy(c, 16); c.writeUInt32LE(p.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(head, n, p); index.push(c, n); at += 30 + n.length + p.length;
  }
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(2, 10); end.writeUInt32LE(at, 16);
  const zip = Buffer.concat([...parts, ...index, end]);
  assert.deepEqual([...unzip(zip)].map(([k, v]) => [k, v.length]), [['LICENSE', 4], ['xray', 5000]]);
  assert.deepEqual([...unzip(zip, (x) => x === 'xray').keys()], ['xray']);
  assert.throws(() => unzip(zip, undefined, 100), /large/); assert.throws(() => unzip(Buffer.from('nothing at all, but longer than that')), /not a zip/);
});

test('programs of the system do not get the libraries of the AppImage', () => {
  const env = { APPDIR: '/tmp/.mount_x', APPIMAGE: '/a', PATH: '/tmp/.mount_x/usr/bin:/usr/bin', LD_LIBRARY_PATH: '/tmp/.mount_x/usr/lib:', HOME: '/h' };
  assert.deepEqual(cleanEnv(env), { PATH: '/usr/bin', HOME: '/h' });
  assert.equal(cleanEnv({ ...env, APPDIR: '' }).PATH, env.PATH);
});

test('GNOME: what is read is what puts everything back', () => {
  const G = 'org.gnome.system.proxy';
  const text = `${G} autoconfig-url ''\n${G} ignore-hosts ['localhost', '127.0.0.0/8', '::1']\n${G} mode 'none'\n${G} use-same-proxy true\n${G}.http host 'mine'\n${G}.http port 81\n${G}.http use-authentication false\n`;
  const now = gnome.read(text);
  assert.deepEqual([now.kind, now.server, now.pac], ['none', 'mine:81', '']);
  const back = gnome.write(now.raw);
  assert.deepEqual(back.at(-1), ['gsettings', 'set', G, 'mode', "'none'"]);
  assert.deepEqual(back.find((c) => c[3] === 'ignore-hosts').at(-1), "['localhost', '127.0.0.0/8', '::1']");
  assert.ok(!back.some((c) => /use-/.test(c[3])));
  assert.equal(gnome.write(gnome.manual('127.0.0.1', 5)).at(-1).at(-1), "'manual'");
});

test('KDE: the file is read in all its forms', () => {
  const k = kde('kwriteconfig6', '/x/kioslaverc');
  const now = k.read('[Other]\nProxyType=2\n[Proxy Settings][$Version]\nupdate=1\n[Proxy Settings]\nProxyType=1\nProxy Config Script=http://c/p.pac\nhttpProxy[$e]=http://127.0.0.1 2080\n[Last]\nProxyType=4\n');
  assert.deepEqual([now.kind, now.server, now.pac, now.raw.socksProxy], ['manual', '127.0.0.1:2080', 'http://c/p.pac', null]);
  assert.equal(k.read('[Proxy Settings]\nProxyType=1\nhttpProxy=http://h:3128/\n').server, 'h:3128');
  assert.deepEqual([k.read('').kind, k.read('[Proxy Settings]\nProxyType=3\n').kind], ['none', 'other']);
  const w = k.write(now.raw);
  assert.deepEqual(w.find((c) => c.includes('socksProxy')).at(-1), '--delete');
  assert.equal(w.at(-1)[0], 'dbus-send');
});

/** The same story for a pretended desktop and, on a Linux that has one, for the real settings. */
async function story(p, other) {
  const before = await p.read(); assert.equal(before.enable, 0);
  const saved = await p.set(2080); assert.equal((await p.read()).server, '127.0.0.1:2080'); assert.equal((await p.read()).enable, 1);
  assert.equal(await p.restore(saved), true); assert.deepEqual(await p.read(), before);
  p.restoreSync(await p.set(2080)); assert.deepEqual(await p.read(), before);
  const second = await p.set(2081, await p.set(2080)); assert.equal((await p.read()).server, '127.0.0.1:2081');
  assert.equal(await p.restore(second), true); assert.deepEqual(await p.read(), before);
  const again = await p.set(2080); await other(); assert.equal(await p.restore(again), false); assert.match((await p.read()).server, /^other:1$/);
  const st = { on: true, port: 2080, rules: [], apps: ['spotify', 'discord'] };
  const s = new SiteProxy({ sysproxy: p, getState: () => st, saveBefore: () => assert.fail('no plain setting on Linux'), every: 1e6 });
  if (!LINUX) st.apps = ['spotify'];
  await s.sync(); assert.equal(s.state, 'busy'); assert.equal((await p.read()).server, 'other:1');
  for (const d of await p.desks()) await p.write(d, { ...d.none });
  await s.sync(); assert.equal(s.state, 'on'); const { pac } = await p.read();
  assert.match(await (await fetch(pac)).text(), /spotify\.com/);
  const mode = await p.set(2082); assert.equal((await p.read()).enable, 1); await p.restore(mode); assert.equal((await p.read()).pac, '', 'our own script is not taken for the user\'s');
  await s.sync(); p.clearPacSync(); assert.equal((await p.read()).pac, '');
  await s.sync(); await s.stop(); assert.equal((await p.read()).pac, ''); assert.equal((await p.read()).enable, 0);
}
test('the proxy setting: set, put back, and left to others', async () => {
  const p = new DeskProxy({ key: path.join(dir, 'desk.json') });
  await story(p, () => fs.writeFileSync(path.join(dir, 'desk.json'), JSON.stringify({ kind: 'manual', server: 'other:1' })));
});

// Changes the settings of whoever runs this, so only on a computer that is thrown away afterwards.
const CI = LINUX && !!process.env.CI;
for (const desktop of ['GNOME', 'KDE']) test(`the real settings of ${desktop}`, { skip: !CI || !process.env.DBUS_SESSION_BUS_ADDRESS }, async (t) => {
  const was = process.env.XDG_CURRENT_DESKTOP; process.env.XDG_CURRENT_DESKTOP = desktop;
  try {
    const p = new DeskProxy(); const names = (await p.desks()).map((d) => d.name); t.diagnostic(names.join());
    assert.ok(names.includes('gnome')); if (desktop === 'KDE' && !names.includes('kde')) { t.skip('no KDE tools here'); return; }
    await story(p, async () => { for (const d of await p.desks()) await p.write(d, d.manual('other', 1)); });
  } finally { process.env.XDG_CURRENT_DESKTOP = was; if (was === undefined) delete process.env.XDG_CURRENT_DESKTOP; }
});

test('an AppImage gets the new AppImage, a package the page', async () => {
  const sums = ['Raha-Setup-9.0.0.exe', 'Raha-Linux-9.0.0.AppImage', 'Raha-Linux-9.0.0.deb'].map((n, i) => `${String(i).repeat(64)}  ${n}`).join('\n');
  const web = async (u, o) => (o?.method === 'HEAD' ? { ok: false } : { ok: true, body: [Buffer.from(sums)] });
  assert.equal((await up.latest(web, 'appimage')).name, 'Raha-Linux-9.0.0.AppImage');
  assert.equal((await up.latest(web, '')).name, LINUX ? 'Raha-Linux-9.0.0.deb' : 'Raha-Setup-9.0.0.exe');
});

test('an AppImage is replaced and started again', { skip: !LINUX }, async () => {
  const app = path.join(dir, "it's a [1].AppImage"); const mark = path.join(dir, 'mark');
  fs.writeFileSync(app, 'old'); fs.writeFileSync(`${app}.new`, `#!/bin/sh\necho "$1" > '${mark}'\n`);
  await up.handOver({ kind: 'appimage', file: `${app}.new`, app, args: ['--a b'], pid: 999999 });
  for (let i = 0; i < 50 && !fs.existsSync(mark); i++) await sleep(100);
  await sleep(50); assert.equal(fs.readFileSync(mark, 'utf8'), '--a b\n'); assert.ok(!fs.existsSync(`${app}.new`));
  assert.equal(up.kindOf({ packaged: true, exe: '/x/raha', portable: app }), 'appimage'); assert.equal(up.kindOf({ packaged: true, exe: process.execPath }), '');
});

// --- the helper that runs as root; sudo stands in for pkexec, whose own part is tried by scripts/smoke.js ---
const HELPER = path.join(__dirname, '..', 'build', 'linux', 'raha-tunnel');
const pkexec = path.join(dir, 'pkexec');
function helper(o = {}) {
  fs.writeFileSync(pkexec, '#!/bin/sh\nexec sudo -n PKEXEC_UID="$(id -u)" "$@"\n', { mode: 0o755 });
  return new Tunnel({ helper: HELPER, pkexec, policy: '/none', ...o });
}

test('without a password nothing happens, and it is not asked again by itself', { skip: !LINUX }, async () => {
  for (const [code, text] of [[126, /داده نشد/], [127, /pkexec/], [3, /oh no/]]) {
    fs.writeFileSync(pkexec, `#!/bin/sh\necho 'oh no' >&2\nexit ${code}\n`, { mode: 0o755 });
    const t = new Tunnel({ helper: HELPER, pkexec, policy: '/none' });
    await assert.rejects(t.start(), text); assert.ok(t.refused && !t.ready);
    await assert.rejects(new LinuxComputer(t).setZone('Europe/Berlin'), /refused/);
  }
  await assert.rejects(new Tunnel({ helper: HELPER, pkexec: '/none/pkexec', policy: '/none' }).start(), /pkexec/);
  fs.rmSync(pkexec);
});

test('the clock goes to Germany and back, also when Raha dies', { skip: !CI }, async () => {
  let ended; const t = helper({ onEnd: () => ended?.() }); const pc = new LinuxComputer(t);
  const was = pc.readZoneSync(); assert.ok(was);
  const answers = { [TRACE]: 'ip=1.2.3.4\nloc=DE\n', [CITIES[0]]: JSON.stringify({ ip: '1.2.3.4', city: 'Berlin', country: 'DE', timezone: 'Europe/Berlin' }) };
  const make = () => new Disguise({ file: path.join(dir, 'disguise.ini'), ask: async (u) => answers[u], computer: pc });
  const d = make();
  await d.follow('on'); assert.equal(d.state.error || '', ''); assert.equal(pc.readZoneSync(), 'Europe/Berlin');
  await d.follow('off'); assert.equal(pc.readZoneSync(), was);
  for (const bad of ['../../etc/passwd', '/etc/passwd', 'No/Where', '$(id)', '']) await assert.rejects(t.zone(bad));
  assert.throws(() => t.order('zone', 'a\nrun')); assert.equal(pc.readZoneSync(), was);
  await make().follow('on'); assert.equal(pc.readZoneSync(), 'Europe/Berlin');
  const gone = new Promise((r) => { ended = r; }); t.stop(); await gone;
  assert.equal(pc.readZoneSync(), was);
});

test('the tunnel of Linux carries what it should, with no more rights than it needs', { skip: !CI }, async () => {
  const c = require('./fixture');
  await c.setup();
  const t = helper(); let lost = false; t.onEnd = () => { lost = true; };
  const { EXE, HIDDEN, webPort, dir: work } = c;
  const url = `http://${HIDDEN}:${webPort}/`;
  const get = (exe) => new Promise((r) => { c.execFile(exe, ['-s', '-f', '-m', '4', '--noproxy', '*', url], (e, out) => r(e ? null : out)); });
  const chosen = path.join(work, 'chosen', `browser${EXE}`); fs.mkdirSync(path.dirname(chosen)); fs.copyFileSync('/usr/bin/curl', chosen);
  try {
    assert.equal(await get('/usr/bin/curl'), null);
    await t.start();
    for (const [name, settings, plain, picked] of [['all', {}, true, true], ['strict', { strictRoute: true, ipv6: true }, true, true], ['only', { appMode: 'only' }, false, true], ['except', { appMode: 'except' }, true, false]]) {
      const e = c.makeEngine(`tun-${name}`, { mode: 'tun', selected: 'vmess-tcp', apps: [{ path: path.dirname(chosen), folder: true }], ...settings });
      e.launch = t.launch; e.isAdmin = () => t.ready;
      await e.connect(); assert.equal(e.state.status, 'on', `${name}: ${e.state.error}\n${e.logs.slice(-1500)}`);
      const YES = 'through-the-tunnel';
      assert.deepEqual([await get('/usr/bin/curl'), await get(chosen)], [plain ? YES : null, picked ? YES : null], `${name}\n${e.logs.slice(-3000)}`);
      if (name === 'all') {
        await sleep(1500);
        const pid = execFileSync('pgrep', ['-f', `${c.corePath} run -c ${path.join(work, 'tun-all')}`], { encoding: 'utf8' }).split('\n').filter(Boolean).at(-1);
        const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
        assert.equal(/^Uid:\s+(\d+)\s+(\d+)/m.exec(status)[1], String(process.getuid())); assert.equal(/^CapBnd:\s+(\w+)/m.exec(status)[1], '0000000000003000');
        assert.match(execFileSync('resolvectl', ['dns', 'Raha'], { encoding: 'utf8' }), /172\.19\.0\.2/);
        assert.match(execFileSync('resolvectl', ['domain', 'Raha'], { encoding: 'utf8' }), /~\./);
        assert.match(await (await fetch('https://www.cloudflare.com/cdn-cgi/trace').catch(() => ({ text: () => 'loc=none' }))).text(), /loc=/);
      }
      // One that is killed comes back like on Windows; the helper only starts it again.
      if (name === 'strict') { t.child.kill(); for (let i = 0; i < 100 && e.state.status === 'on'; i++) await sleep(50); for (let i = 0; i < 200 && e.state.status !== 'on'; i++) await sleep(50); assert.equal(e.state.status, 'on', e.state.error); assert.equal(await get(chosen), YES); }
      await e.disconnect(); assert.equal(e.state.status, 'off');
      assert.ok(!fs.existsSync('/sys/class/net/Raha')); assert.equal(await get('/usr/bin/curl'), null);
    }
    // Raha is gone: so is the tunnel.
    const e = c.makeEngine('tun-end', { mode: 'tun', selected: 'vmess-tcp', autoReconnect: false }); e.launch = t.launch; e.isAdmin = () => t.ready;
    await e.connect(); assert.ok(fs.existsSync('/sys/class/net/Raha'));
    t.stop(); for (let i = 0; i < 100 && !lost; i++) await sleep(50);
    assert.ok(lost && !fs.existsSync('/sys/class/net/Raha'));
  } finally { t.stop(); await c.cleanup(); }
});
