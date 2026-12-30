'use strict';
// Linux: the programs of the start menu, where they really live, and their pictures. What a menu entry starts is often
// a script or a link; the core sees the program itself, so for most the folder it lives in is what counts.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { getLang } = require('./lang');

const home = os.homedir();
const dataDirs = (env = process.env) => [...new Set([env.XDG_DATA_HOME || path.join(home, '.local/share'), ...(env.XDG_DATA_DIRS || '').split(':'), '/usr/local/share', '/usr/share',
  '/var/lib/flatpak/exports/share', path.join(home, '.local/share/flatpak/exports/share'), '/var/lib/snapd/desktop'].filter((d) => d && !d.startsWith(env.APPDIR || '\0')))];
// Many programs share these, so there only the one file is meant.
const SHARED = new Set(['/', '/bin', '/sbin', '/usr', '/usr/bin', '/usr/sbin', '/usr/games', '/usr/local', '/usr/local/bin', '/usr/local/games', '/usr/lib', '/usr/lib64', '/usr/libexec', '/usr/share', '/lib', '/lib64', '/opt', '/snap', '/snap/bin', '/app', '/app/bin', '/home', '/tmp', '/var', '/etc', '/root', '/run', '/mnt', '/media',
  '/usr/lib/x86_64-linux-gnu', home, path.join(home, 'bin'), path.join(home, '.local'), path.join(home, '.local/bin'), path.join(home, '.local/share')]);

const read = (f, max = 65536) => { let h; try { h = fs.openSync(f, 'r'); const b = Buffer.alloc(max); return b.subarray(0, fs.readSync(h, b, 0, max, 0)).toString('utf8'); } catch { return ''; } finally { if (h !== undefined) fs.closeSync(h); } };
const real = (f) => { try { return fs.realpathSync(f); } catch { return ''; } };

/** The words of an Exec line, without %U and its like. */
function words(exec) {
  return [...exec.matchAll(/"((?:\\.|[^"\\])*)"|(\S+)/g)].map((m) => (m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2])).filter((w) => !/^%[a-zA-Z]$/.test(w));
}

function entry(text, lang) {
  const part = /^\[Desktop Entry\]\s*$([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(text)?.[1];
  if (!part) return null;
  const get = (k) => new RegExp(`^${k.replace(/[[\]]/g, '\\$&')}[ \\t]*=[ \\t]*(.*?)\\s*$`, 'm').exec(part)?.[1] || '';
  if (get('Type') !== 'Application' || get('NoDisplay') === 'true' || get('Hidden') === 'true' || get('Terminal') === 'true') return null;
  return { name: get(`Name[${lang}]`) || get('Name'), exec: get('Exec'), icon: get('Icon') };
}

/** Folder or file that stands for a program, from the path of what is started. */
function placeOf(file) {
  let dir = path.dirname(file);
  if (path.basename(dir) === 'bin' && !SHARED.has(dir)) dir = path.dirname(dir);
  return SHARED.has(dir) ? { path: file, folder: false } : { path: dir, folder: true };
}

/** @returns {{path: string, folder: boolean}|null} */
function programOf(exec, search = (process.env.PATH || '').split(':')) {
  const w = words(exec);
  while (w.length && (w[0] === 'env' || path.basename(w[0]) === 'env' || /^\w+=/.test(w[0]))) w.shift();
  if (!w.length || /^(flatpak|sh|bash|xdg-open|pkexec|gtk-launch)$/.test(path.basename(w[0]))) return null; // flatpaks are found while they run
  const snap = /^\/snap\/bin\/([\w-]+)/.exec(w[0]);
  if (snap) return { path: `/snap/${snap[1]}`, folder: true };
  const file = path.isAbsolute(w[0]) ? w[0] : search.map((d) => path.join(d, w[0])).find((f) => fs.existsSync(f));
  const target = file && real(file);
  if (!target) return null;
  if (path.basename(target) === 'snap') return { path: `/snap/${path.basename(file).split('.')[0]}`, folder: true };
  if (/\.AppImage$/i.test(target)) return { path: target, folder: true };
  if (/^steam(-runtime|\.sh)?$/.test(path.basename(target))) { const s = steamDir(); if (s) return { path: s, folder: true }; }
  const place = placeOf(target);
  if (place.folder) return place;
  // A script in a shared folder usually names the folder of the program.
  const script = read(target, 8192);
  if (script.startsWith('#!')) for (const [f] of script.matchAll(/\/(?:opt|usr\/lib|usr\/lib64|usr\/share|usr\/libexec)\/[\w.+/-]+/g)) {
    const p = placeOf(f.endsWith('/') ? `${f}x` : f);
    if (p.folder && fs.existsSync(f) && !/^\/usr\/share\/(applications|icons|doc|bash|glib|locale)/.test(f)) return p;
  }
  return place;
}

const steamDir = () => ['.local/share/Steam', '.steam/debian-installation', '.steam/steam'].map((d) => real(path.join(home, d))).find(Boolean) || '';
/** Games may be on other disks. */
function steamGames(root) {
  if (root !== steamDir()) return [];
  return [...new Set([...read(path.join(root, 'steamapps/libraryfolders.vdf')).matchAll(/"path"\s+"([^"]+)"/g)].map((m) => real(path.join(m[1], 'steamapps'))).filter((d) => d && !d.startsWith(`${root}/`)))];
}

const icons = new Map(); // place → name or file of the picture
function menuApps(lang = getLang(), dirs = dataDirs()) {
  const seen = new Set();
  const out = new Map();
  for (const dir of dirs.map((d) => path.join(d, 'applications'))) {
    let files = [];
    try { files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.desktop')).sort(); } catch { continue; }
    for (const f of files) {
      if (seen.has(f)) continue; // the user's own copy of an entry comes first
      seen.add(f);
      const e = entry(read(path.join(dir, f)), lang);
      const p = e?.name && programOf(e.exec);
      if (!p) continue;
      // A program may have an entry for its settings as well; the one that only starts it gives the name.
      const { length } = words(e.exec);
      if (length >= out.get(p.path)?.length) continue;
      if (e.icon) icons.set(p.path, e.icon);
      out.set(p.path, { length, app: { ...p, name: e.name } });
    }
  }
  return [...out.values()].map((x) => x.app);
}

/** What the user is running now, as [path of the program, name of its flatpak]. */
function running(proc = '/proc', uid = process.getuid?.()) {
  const out = new Map();
  for (const pid of fs.readdirSync(proc).filter((x) => /^\d+$/.test(x))) {
    try {
      if (fs.statSync(path.join(proc, pid)).uid !== uid) continue;
      const exe = fs.readlinkSync(path.join(proc, pid, 'exe')).replace(/ \(deleted\)$/, '');
      if (!out.has(exe)) out.set(exe, exe.startsWith('/app/') ? /^name=(.+)$/m.exec(read(path.join(proc, pid, 'root/.flatpak-info')))?.[1] || '' : '');
    } catch { /* gone, or someone else's */ }
  }
  return [...out];
}

function listApps() {
  const seen = new Map();
  for (const a of menuApps()) seen.set(a.path, { ...a, running: false, window: false });
  for (const [exe, flatpak] of running()) {
    const a = [...seen.values()].find((x) => (x.folder ? exe.startsWith(`${x.path}/`) : exe === x.path));
    if (a) a.running = a.window = true;
    else if (flatpak) { const name = flatpak.split('.').pop(); seen.set(exe, { path: exe, folder: false, name, running: true, window: true }); icons.set(exe, flatpak); }
  }
  return [...seen.values()].sort((a, b) => b.window - a.window || a.name.localeCompare(b.name));
}

/** A picture as a data: address, or ''. */
function iconOf(p) {
  if (!icons.size) menuApps();
  const name = icons.get(p);
  if (!name) return '';
  const files = path.isAbsolute(name) ? [name] : dataDirs().flatMap((d) => [...['64x64', '48x48', '128x128', '256x256', '512x512', '32x32'].map((s) => path.join(d, 'icons/hicolor', s, 'apps', `${name}.png`)),
    path.join(d, 'icons/hicolor/scalable/apps', `${name}.svg`), path.join(d, 'pixmaps', `${name}.png`), path.join(d, 'pixmaps', `${name}.svg`), path.join(d, 'pixmaps', name)]);
  for (const f of files) {
    const type = { '.png': 'png', '.svg': 'svg+xml' }[path.extname(f)];
    try { if (type && fs.statSync(f).size < 1e6) return `data:image/${type};base64,${fs.readFileSync(f, 'base64')}`; } catch { /* the next one */ }
  }
  return '';
}

module.exports = { listApps, menuApps, programOf, placeOf, running, iconOf, steamGames, SHARED, entry, words };
