'use strict';
// Windows' own tools by full path. Looked up by bare name, a program of the same name in the
// folder the app was started from (or earlier in PATH) would run instead, possibly as administrator.
const path = require('path');

const system32 = (...p) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...p);

module.exports = {
  EXPLORER: path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'),
  WHOAMI: system32('whoami.exe'),
  IPCONFIG: system32('ipconfig.exe'),
  TAR: system32('tar.exe'),
  REG: system32('reg.exe'),
  TZUTIL: system32('tzutil.exe'),
  POWERSHELL: system32('WindowsPowerShell', 'v1.0', 'powershell.exe'),
};
