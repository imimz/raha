'use strict';
// Windows' own tools by full path. Looked up by bare name, a program of the same name in the
// folder the app was started from (or earlier in PATH) would run instead, possibly as administrator.
const path = require('path');

const system32 = (...p) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...p);

/**
 * Linux: the surroundings for the system's own programs. An AppImage puts its libraries and settings in front
 * of everyone's, and those programs would trip over them.
 */
function cleanEnv(env = process.env) {
  if (!env.APPDIR) return env;
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(APPDIR|APPIMAGE|ARGV0|OWD)$/.test(k)));
  for (const k of ['PATH', 'XDG_DATA_DIRS', 'LD_LIBRARY_PATH', 'GSETTINGS_SCHEMA_DIR']) {
    const rest = (out[k] || '').split(':').filter((d) => d && !d.startsWith(env.APPDIR)).join(':');
    if (rest) out[k] = rest; else delete out[k];
  }
  return out;
}

module.exports = {
  cleanEnv,
  EXPLORER: path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'),
  WHOAMI: system32('whoami.exe'),
  IPCONFIG: system32('ipconfig.exe'),
  TAR: system32('tar.exe'),
  REG: system32('reg.exe'),
  TZUTIL: system32('tzutil.exe'),
  POWERSHELL: system32('WindowsPowerShell', 'v1.0', 'powershell.exe'),
};
