'use strict';
// GitHub token storage. On Windows the token is encrypted with DPAPI (current-user scope) through the
// PowerShell that ships with Windows - nothing to install, no manual step. If DPAPI is unavailable, or on
// other systems, it falls back to a file with owner-only permissions (0600; icacls on Windows).
// `exec` is injectable (tests): exec(cmd, args, input) -> { status, stdout }.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];
const PROTECT = "$s=[Console]::In.ReadToEnd().Trim(); ConvertTo-SecureString $s -AsPlainText -Force | ConvertFrom-SecureString";
const UNPROTECT = "$s=[Console]::In.ReadToEnd().Trim(); $ss=ConvertTo-SecureString $s; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss))";
const PREFIX = 'dpapi:';

const realExec = (cmd, args, input) => {
  const r = spawnSync(cmd, args, { input, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  return { status: r.status, stdout: r.stdout || '' };
};

function createTokenStore({ file, platform = process.platform, exec = realExec }) {
  const dpapi = (script, input) => {
    try { const r = exec('powershell.exe', [...PS, script], input); const o = (r.stdout || '').trim(); return r.status === 0 && o ? o : ''; } catch { return ''; }
  };
  const writePlain = (t) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, t, { mode: 0o600 });
    if (platform === 'win32') { try { const u = process.env.USERNAME; if (u) exec('icacls', [file, '/inheritance:r', '/grant:r', `${u}:F`], ''); } catch { /* best effort */ } }
  };
  function save(token) {
    const t = String(token || '').trim();
    if (!t) throw Object.assign(new Error('empty token'), { code: 'EEMPTY' });
    if (platform === 'win32') {
      const enc = dpapi(PROTECT, t);
      if (enc && /^[0-9a-fA-F]+$/.test(enc)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, PREFIX + enc, { mode: 0o600 });
        return 'dpapi';
      }
    }
    writePlain(t);
    return 'file';
  }
  function read() {
    let raw; try { raw = fs.readFileSync(file, 'utf8').trim(); } catch { return ''; }
    if (raw.startsWith(PREFIX)) return platform === 'win32' ? dpapi(UNPROTECT, raw.slice(PREFIX.length)) : '';
    if (raw && platform === 'win32') { try { save(raw); } catch { /* keep legacy plain file */ } } // upgrade an old plain token in place
    return raw;
  }
  return { save, read };
}
module.exports = { createTokenStore, PREFIX };
