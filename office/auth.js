'use strict';
// In-app Claude sign-in: runs `claude auth login` from the server, captures the OAuth URL
// (the CLI "opens a browser"; BROWSER points at a shim that records the URL instead), and lets the
// UI open it in its own popup. The CLI listens on a localhost callback, so login completes by itself;
// a pasted code is the fallback. No tokens are ever read or stored here: the CLI keeps its own login.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

module.exports = function makeAuth({ findClaude, childEnv, dataDir, log }) {
  let proc = null;
  let st = { phase: 'idle', url: null, error: null, startedAt: 0 };
  let cache = { at: 0, v: null };
  const urlFile = path.join(dataDir, 'login-url.txt');

  const quoteArg = (a) => '"' + String(a).replace(/"/g, '') + '"'; // cmd.exe: quoted so & | < > ^ stay literal
  const wrap = (bin, args) => (/\.cmd$/i.test(bin)
    ? [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '""' + bin + '" ' + args.map(quoteArg).join(' ') + '"'], true]
    : [bin, args, false]);

  function status(force) {
    return new Promise((resolve) => {
      const bin = findClaude();
      if (!bin) return resolve({ available: false, loggedIn: false });
      if (!force && cache.v && Date.now() - cache.at < 8000) return resolve(cache.v);
      const env = childEnv();
      delete env.ANTHROPIC_AUTH_TOKEN; delete env.ANTHROPIC_BASE_URL; delete env.ANTHROPIC_API_KEY;
      const [cmd, args, verb] = wrap(bin, ['auth', 'status', '--json']);
      execFile(cmd, args, { env, timeout: 10000, windowsHide: true, windowsVerbatimArguments: verb }, (err, out) => {
        let j = null;
        try { j = JSON.parse(String(out)); } catch { /* not json */ }
        const v = { available: true, loggedIn: Boolean(j && j.loggedIn && j.authMethod !== 'none'), method: j && j.authMethod, login: { phase: st.phase, error: st.error } };
        if (v.loggedIn && st.phase !== 'idle') { st = { phase: 'idle', url: null, error: null, startedAt: 0 }; }
        cache = { at: Date.now(), v };
        resolve(v);
      });
    });
  }

  function stop() { if (proc) { try { proc.kill(); } catch { /* gone */ } proc = null; } }

  function start() {
    const bin = findClaude();
    if (!bin) return { ok: false, error: 'Claude Code not found on this computer' };
    stop();
    try { fs.mkdirSync(dataDir, { recursive: true }); fs.rmSync(urlFile, { force: true }); } catch { /* ignore */ }
    // BROWSER shim: records the URL, opens nothing.
    const shimJs = path.join(dataDir, 'browser-shim.js');
    fs.writeFileSync(shimJs, `require('fs').writeFileSync(${JSON.stringify(urlFile)}, process.argv[2] || '');\n`);
    let browser = shimJs;
    if (process.platform === 'win32') {
      browser = path.join(dataDir, 'browser-shim.cmd');
      fs.writeFileSync(browser, `@"${process.execPath}" "${shimJs}" "%~1"\r\n`);
    } else {
      browser = path.join(dataDir, 'browser-shim.sh');
      fs.writeFileSync(browser, `#!/bin/sh\nexec "${process.execPath}" "${shimJs}" "$1"\n`, { mode: 0o755 });
    }
    const env = childEnv();
    delete env.ANTHROPIC_AUTH_TOKEN; delete env.ANTHROPIC_BASE_URL; delete env.ANTHROPIC_API_KEY;
    env.BROWSER = browser;
    const [cmd, args, verb] = wrap(bin, ['auth', 'login', '--claudeai']);
    st = { phase: 'starting', url: null, error: null, startedAt: Date.now() };
    try {
      proc = spawn(cmd, args, { env, windowsHide: true, windowsVerbatimArguments: verb, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { st = { phase: 'error', url: null, error: e.message, startedAt: 0 }; return { ok: false, error: e.message }; }
    const me = proc;
    let buf = '';
    const grab = (c) => {
      buf = (buf + c).slice(-4000);
      if (!st.url) { const m = buf.match(/https:\/\/claude\.(?:ai|com)\/\S*authorize\S*/); if (m && st.phase === 'starting') { st.fallbackUrl = m[0]; } }
    };
    me.stdout.on('data', grab); me.stderr.on('data', grab);
    me.on('error', (e) => { if (proc === me) { st.phase = 'error'; st.error = e.message; proc = null; } });
    me.on('exit', (code) => {
      if (proc !== me) return;
      proc = null; cache.at = 0;
      if (code === 0) { st = { phase: 'done', url: null, error: null, startedAt: 0 }; log('login: ok'); }
      else if (st.phase !== 'idle') { st.phase = 'error'; st.error = 'login exited with code ' + code; log('login: ' + st.error); }
    });
    setTimeout(() => { if (proc === me) { stop(); st = { phase: 'error', url: null, error: 'timeout', startedAt: 0 }; } }, 5 * 60 * 1000).unref();
    return { ok: true };
  }

  // Poll: the shim file gives the callback-capable URL; stdout URL (code-paste flow) is the fallback.
  function poll() {
    if (st.phase === 'starting' || st.phase === 'waiting') {
      let u = null;
      try { u = fs.readFileSync(urlFile, 'utf-8').trim(); } catch { /* not yet */ }
      if (u && /^https:\/\/claude\.(ai|com)\//.test(u)) { st.url = u; st.phase = 'waiting'; }
      else if (st.fallbackUrl && Date.now() - st.startedAt > 4000) { st.url = st.fallbackUrl; st.phase = 'waiting'; }
    }
    return { phase: st.phase, url: st.url, error: st.error };
  }

  function code(c) {
    if (!proc || typeof c !== 'string' || !/^[\w#.\-~%]{6,400}$/.test(c.trim())) return false;
    try { proc.stdin.write(c.trim() + '\n'); return true; } catch { return false; }
  }

  return { status, start, poll, code, stop };
};
