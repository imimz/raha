'use strict';
const fs = require('fs');
const path = require('path');
const { ps } = require('./sysproxy');
const { LINUX } = require('./os');
const { tr } = require('./lang');

/** Programs that are running now, one row per executable. */
async function runningApps() {
  const out = await ps(`Get-Process|Where-Object{$_.Path}|Group-Object Path|ForEach-Object{$p=$_.Group[0];[pscustomobject]@{path=$p.Path;name=[string]$p.Description;window=[bool]($_.Group|Where-Object{$_.MainWindowHandle -ne 0})}}|ConvertTo-Json -Compress`);
  if (!out) return [];
  const windows = (process.env.SystemRoot || 'C:\\Windows').toLowerCase();
  return [].concat(JSON.parse(out))
    .filter((a) => !a.path.toLowerCase().startsWith(windows))
    .map((a) => ({ path: a.path, name: a.name.trim() || path.win32.basename(a.path, '.exe'), running: true, window: a.window }));
}

function walk(dir, depth = 4, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth > 0) walk(p, depth - 1, out);
    else if (/\.lnk$/i.test(e.name)) out.push(p);
  }
  return out;
}

/** Programs with a Start-menu shortcut. `readLink` is Electron's shell.readShortcutLink. */
function installedApps(readLink) {
  const roots = [process.env.ProgramData, process.env.APPDATA].filter(Boolean).map((r) => path.join(r, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
  const out = [];
  for (const lnk of roots.flatMap((r) => walk(r))) {
    let target;
    try { ({ target } = readLink(lnk)); } catch { continue; }
    if (!/\.exe$/i.test(target || '') || !fs.existsSync(target)) continue;
    const name = path.basename(lnk, path.extname(lnk));
    if (/uninstall|حذف/i.test(name) || /unins\w*\.exe$/i.test(target)) continue;
    out.push({ path: target, name });
  }
  return out;
}

/**
 * Discord, Slack and other Squirrel apps point their shortcut at Update.exe while
 * the real program lives in a versioned sub-folder, so they are matched by folder.
 */
const needsFolder = (p) => /\\update\.exe$/i.test(p) || /\\(steam|epicgameslauncher|riotclientservices|battle\.net( launcher)?|galaxyclient|eadesktop|ubisoftconnect|upc)\.exe$/i.test(p);

/** Steam keeps games in several library folders, possibly on other drives. */
function steamLibraries(steamExe) {
  const root = path.win32.dirname(steamExe);
  const dirs = new Set();
  try {
    const vdf = fs.readFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8');
    for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) {
      const d = path.win32.normalize(m[1].replace(/\\\\/g, '\\'));
      if (d.toLowerCase() !== root.toLowerCase()) dirs.add(path.win32.join(d, 'steamapps'));
    }
  } catch { /* no extra libraries */ }
  return [...dirs];
}

/**
 * Google Play Games runs every game inside its emulator (crosvm.exe); the program people
 * recognise, client.exe, is only the shop window. So the whole folder counts as one program.
 */
const PLAY_NAME = 'بازی‌های گوگل پلی';
const playGamesRoot = (p) => /^.*?\\Google\\Play Games(?=\\|$)/i.exec(p)?.[0] || '';
const playGames = (dirs = [process.env.ProgramW6432, process.env.ProgramFiles]) => dirs.filter(Boolean).map((d) => path.win32.join(d, 'Google', 'Play Games'))
  .find((d) => fs.existsSync(path.win32.join(d, 'current', 'emulator', 'crosvm.exe'))) || '';
const wholeProgram = (a) => { const root = playGamesRoot(a.path); return root ? { ...a, name: tr(PLAY_NAME), path: root, folder: true } : a; };

const rank = (a) => (a.window ? 2 : a.running ? 1 : 0);

async function listApps(readLink) {
  if (LINUX) return require('./linuxapps').listApps();
  const seen = new Map();
  for (const a of [...installedApps(readLink), ...await runningApps().catch(() => [])].map(wholeProgram)) {
    const k = a.path.toLowerCase();
    const old = seen.get(k);
    if (old) Object.assign(old, { running: old.running || a.running, window: old.window || a.window });
    else seen.set(k, { ...a, folder: !!a.folder || needsFolder(a.path) });
  }
  return [...seen.values()].sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name));
}

module.exports = { listApps, steamLibraries, needsFolder, playGames, playGamesRoot, wholeProgram };
