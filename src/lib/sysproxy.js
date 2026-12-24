'use strict';
// Sets the Windows (WinINet) proxy and puts the user's previous one back afterwards.
const { execFile, execFileSync } = require('child_process');
const { POWERSHELL, REG } = require('./system');

const KEY = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const BYPASS = ['localhost', '127.*', '10.*', ...Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*`), '192.168.*', '<local>'].join(';');

function ps(script) {
  return new Promise((resolve, reject) => {
    const full = `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;${script}\nexit 0`;
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(full, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 20000, maxBuffer: 16 * 1024 * 1024 }, (err, out, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve(out.trim())));
  });
}

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const NOTIFY = `
Add-Type -Namespace Raha -Name Inet -MemberDefinition '[DllImport("wininet.dll")] public static extern bool InternetSetOption(IntPtr h,int o,IntPtr b,int l);'
[void][Raha.Inet]::InternetSetOption([IntPtr]::Zero,39,[IntPtr]::Zero,0);[void][Raha.Inet]::InternetSetOption([IntPtr]::Zero,37,[IntPtr]::Zero,0)`;

/** The script lib/sites.js hands to browsers, from this run or one that crashed. */
const OURS = '^http://127\\.0\\.0\\.1:\\d+/raha-[0-9a-f]+-[0-9a-f]+\\.pac$';
const isOurPac = (url) => new RegExp(OURS).test(url || '');

// Beside the script, for the few programs that only know the plain setting (Discord's updater). It lives on a
// loopback address of its own, so that it is recognised as ours even after a crash.
const PLAIN_HOST = '127.20.80.1';
const isOurPlain = (server) => new RegExp(`^${PLAIN_HOST.replace(/\./g, '\\.')}:\\d+$`).test(server || '');

const OUR_PLAIN = `([string]$p.ProxyServer -match '^${PLAIN_HOST.replace(/\./g, '\\.')}:')`;

class SystemProxy {
  constructor({ key = KEY, notify = key === KEY } = {}) { this.key = key; this.notify = notify; }

  async read() { return JSON.parse(await ps(this.readScript())); }

  /** Asked every few seconds, so without the weight of PowerShell. */
  peek() {
    return new Promise((resolve, reject) => {
      execFile(REG, ['query', this.key.replace(/^HKCU:/, 'HKCU')], { windowsHide: true, timeout: 5000 }, (err, out) => {
        if (err) { reject(err); return; }
        const value = (name) => new RegExp(`^\\s+${name}\\s+REG_\\w+\\s+(.*?)\\s*$`, 'mi').exec(out)?.[1] || '';
        resolve({ enable: Number(value('ProxyEnable')) || 0, pac: value('AutoConfigURL'), server: value('ProxyServer'), override: value('ProxyOverride') });
      });
    });
  }

  // All of these look again at the moment of writing: a proxy set by someone else is never overwritten.
  setPac(url) {
    return ps(`$k=${q(this.key)};$p=Get-ItemProperty -LiteralPath $k;if((![int]$p.ProxyEnable -or ${OUR_PLAIN}) -and (![string]$p.AutoConfigURL -or [string]$p.AutoConfigURL -match ${q(OURS)})){Set-ItemProperty -LiteralPath $k -Name AutoConfigURL -Value ${q(url)} -Type String\n${this.notify ? NOTIFY : ''}}`);
  }

  setPlain(server) {
    return ps(`$k=${q(this.key)};$p=Get-ItemProperty -LiteralPath $k;if(![int]$p.ProxyEnable -or ${OUR_PLAIN}){\n${this.plainScript(1, server, BYPASS)}\n${this.notify ? NOTIFY : ''}}`);
  }

  /** @param {{server?: string, override?: string}} before what stood there, switched off, before setPlain() */
  clearPlain(before = {}) {
    return ps(`$k=${q(this.key)};$p=Get-ItemProperty -LiteralPath $k;if(${OUR_PLAIN}){\n${this.plainScript(0, before.server, before.override)}\n${this.notify ? NOTIFY : ''}}`);
  }

  plainScript(enable, server, override) {
    const str = (name, v) => (v ? `Set-ItemProperty -LiteralPath $k -Name ${name} -Value ${q(v)} -Type String` : `Remove-ItemProperty -LiteralPath $k -Name ${name} -ErrorAction SilentlyContinue`);
    return [`Set-ItemProperty -LiteralPath $k -Name ProxyEnable -Value ${enable} -Type DWord`, str('ProxyServer', server), str('ProxyOverride', override)].join('\n');
  }

  clearPac() { return ps(this.clearScript(this.notify)); }

  clearScript(notify) {
    return `$k=${q(this.key)};if([string](Get-ItemProperty -LiteralPath $k).AutoConfigURL -match ${q(OURS)}){Remove-ItemProperty -LiteralPath $k -Name AutoConfigURL\n${notify ? NOTIFY : ''}}`;
  }

  /** For Windows shutdown. */
  clearPacSync() {
    const key = this.key.replace(/^HKCU:/, 'HKCU');
    const reg = (...args) => execFileSync(REG, args, { windowsHide: true, timeout: 2000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const now = reg('query', key);
    if (/\sAutoConfigURL\s.*\/raha-[0-9a-f]+-[0-9a-f]+\.pac/.test(now)) reg('delete', key, '/v', 'AutoConfigURL', '/f');
    if (new RegExp(`\\sProxyServer\\s.*\\s${PLAIN_HOST}:`).test(now)) reg('add', key, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '0', '/f');
  }

  readScript() {
    return `$p=Get-ItemProperty -LiteralPath ${q(this.key)};@{enable=[int]$p.ProxyEnable;server=[string]$p.ProxyServer;override=[string]$p.ProxyOverride;pac=[string]$p.AutoConfigURL}|ConvertTo-Json -Compress`;
  }

  write(values) { return ps(this.writeScript(values, this.notify)); }

  writeScript({ enable, server, override, pac }, notify) {
    const str = (name, v) => (v
      ? `Set-ItemProperty -LiteralPath $k -Name ${name} -Value ${q(v)} -Type String`
      : `Remove-ItemProperty -LiteralPath $k -Name ${name} -ErrorAction SilentlyContinue`);
    return ([`$k=${q(this.key)}`, `Set-ItemProperty -LiteralPath $k -Name ProxyEnable -Value ${enable ? 1 : 0} -Type DWord`,
      str('ProxyServer', server), str('ProxyOverride', override), str('AutoConfigURL', pac), notify ? NOTIFY : ''].join('\n'));
  }

  restoreSync(saved) {
    const script = `if((Get-ItemProperty -LiteralPath ${q(this.key)}).ProxyServer -eq ${q(saved.ours)}){\n${this.writeScript(saved.before, false)}\n}\nexit 0`;
    execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 4000 });
  }

  /**
   * @param {object} [held] what an earlier set() returned, if it was never restored
   * @returns the previous settings, to be handed to restore() later
   */
  async set(port, held) {
    const ours = `127.0.0.1:${port}`;
    // One PowerShell for both steps: starting it is what takes the time.
    const before = JSON.parse(await ps(`${this.readScript()}\n${this.writeScript({ enable: 1, server: ours, override: BYPASS, pac: '' }, this.notify)}`));
    // What lib/sites.js set is not the user's; it puts its own back.
    if (isOurPac(before.pac)) before.pac = '';
    if (isOurPlain(before.server)) Object.assign(before, { enable: 0, server: '', override: '' });
    if (held && before.server === held.ours) return { ours, before: held.before }; // still our own entry
    return { ours, before: before.server === ours ? { enable: 0, server: '', override: '', pac: '' } : before };
  }

  /** Leaves the settings alone if someone else has changed them in the meantime. */
  async restore(saved) {
    if (!saved) return false;
    return await ps(`if((Get-ItemProperty -LiteralPath ${q(this.key)}).ProxyServer -eq ${q(saved.ours)}){\n${this.writeScript(saved.before, this.notify)}\n'restored'}`) === 'restored';
  }
}

module.exports = { SystemProxy, ps, isOurPac, isOurPlain, PLAIN_HOST };
