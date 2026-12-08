'use strict';
// Tailscale from inside the app: detect, install (official installer), sign in (login URL captured for an
// in-app popup), publish the office with `tailscale serve` (tailnet-only HTTPS), status, stop.
// All process/network work goes through injectable `deps` so the logic can be tested with stubs.
const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn, execFile } = require('child_process');

const INSTALLER_URL = 'https://pkgs.tailscale.com/stable/tailscale-setup-latest.exe';
const URL_RE = /https:\/\/[^\s"'<>]+/;

function defaultDeps(dataDir) {
  return {
    platform: process.platform,
    env: process.env,
    exists: (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } },
    run: (bin, args, timeout = 20000) => new Promise((resolve) => {
      execFile(bin, args, { timeout, windowsHide: true }, (err, out, errOut) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: String(out || ''), err: String(errOut || '') }));
    }),
    spawn: (bin, args, extraEnv) => spawn(bin, args, { env: extraEnv ? { ...process.env, ...extraEnv } : process.env, windowsHide: true, windowsVerbatimArguments: /cmd(\.exe)?$/i.test(bin), stdio: ['ignore', 'pipe', 'pipe'] }),
    download: (url, dest, hops = 0) => new Promise((resolve, reject) => {
      if (hops > 5) return reject(new Error('too many redirects'));
      https.get(url, { headers: { 'User-Agent': 'quad-office' } }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) { res.resume(); return resolve(defaultDeps(dataDir).download(new URL(res.headers.location, url).href, dest, hops + 1)); }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error('download HTTP ' + res.statusCode)); }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const tmp = dest + '.part'; const ws = fs.createWriteStream(tmp);
        res.pipe(ws); ws.on('finish', () => ws.close(() => { fs.renameSync(tmp, dest); resolve(); }));
        ws.on('error', reject); res.on('error', reject);
      }).on('error', reject);
    }),
  };
}

module.exports = function makeTailscale({ dataDir, port: initPort, log, deps }) {
  const d = Object.assign(defaultDeps(dataDir), deps || {});
  let port = initPort;
  const win = d.platform === 'win32';
  let st = { phase: 'idle', error: null, loginUrl: null, progress: 0 }; // phase: idle|installing|logging-in|serving|error
  let loginProc = null;

  function find() {
    const exe = win ? 'tailscale.exe' : 'tailscale';
    const cands = [];
    if (win) for (const k of ['ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432']) if (d.env[k]) cands.push(path.win32.join(d.env[k], 'Tailscale', exe));
    if (win && d.env.LOCALAPPDATA) cands.push(path.win32.join(d.env.LOCALAPPDATA, 'Tailscale', exe));
    for (const dir of String(d.env.PATH || d.env.Path || '').split(win ? ';' : ':')) if (dir) cands.push((win ? path.win32 : path).join(dir, exe));
    return cands.find((c) => d.exists(c)) || null;
  }

  // Parses `tailscale status --json`.
  async function probe(bin) {
    const r = await d.run(bin, ['status', '--json']);
    let j = null; try { j = JSON.parse(r.out); } catch { /* not json */ }
    if (!j) return { backend: 'Unknown', dns: '', raw: r.err || r.out };
    const dns = String((j.Self && j.Self.DNSName) || '').replace(/\.$/, '').toLowerCase();
    return { backend: j.BackendState || 'Unknown', dns, loginUrl: j.AuthURL || '' };
  }
  async function serveOn(bin) {
    const r = await d.run(bin, ['serve', 'status']);
    return r.code === 0 && new RegExp('127\\.0\\.0\\.1:' + port + '\\b').test(r.out);
  }

  // Full status for the UI. Never throws.
  async function status() {
    const bin = find();
    const base = { platform: d.platform, installed: Boolean(bin), phase: st.phase, error: st.error, progress: st.progress, loginUrl: st.loginUrl, signedIn: false, serving: false, url: null };
    if (!bin) return base;
    if (st.phase === 'installing') return base; // installer still running
    const p = await probe(bin);
    base.backend = p.backend;
    base.signedIn = p.backend === 'Running';
    if (!base.signedIn && p.loginUrl && st.phase === 'logging-in' && !st.loginUrl) { st.loginUrl = p.loginUrl; base.loginUrl = p.loginUrl; }
    if (base.signedIn) {
      if (st.phase === 'logging-in') { st = { phase: 'idle', error: null, loginUrl: null, progress: 0 }; base.phase = 'idle'; base.loginUrl = null; }
      base.serving = await serveOn(bin);
      if (base.serving && p.dns) base.url = 'https://' + p.dns;
      base.dns = p.dns;
    }
    return base;
  }

  async function install() {
    if (!win) return { ok: false, error: 'التثبيت التلقائي للويندوز بس' };
    if (find()) return { ok: true };
    if (st.phase === 'installing') return { ok: true };
    st = { phase: 'installing', error: null, loginUrl: null, progress: 0 };
    const dest = path.join(dataDir, 'bin', 'tailscale-setup.exe');
    (async () => {
      try {
        log('tailscale: downloading installer');
        await d.download(INSTALLER_URL, dest);
        st.progress = 50;
        // `start` goes through ShellExecute, so Windows shows its own admin (UAC) prompt; plain spawn would fail with EACCES.
        // The path travels in an env var (never spliced into the command string), so cmd metacharacters in it stay inert.
        const p = d.spawn(d.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"start "" /wait "%QUAD_TS_SETUP%" /quiet"'], { QUAD_TS_SETUP: dest });
        const code = await new Promise((res) => { p.on('error', () => res(-1)); p.on('exit', (c) => res(c)); });
        for (let i = 0; i < 120 && !find(); i++) await new Promise((r) => setTimeout(r, d.pollMs === undefined ? 1500 : d.pollMs));
        if (!find()) throw new Error(code === 0 ? 'التثبيت خلص بس الأداة مش ظاهرة' : 'التثبيت اتلغى أو فشل (' + code + ')');
        st = { phase: 'idle', error: null, loginUrl: null, progress: 100 };
        log('tailscale: installed');
      } catch (e) { st = { phase: 'error', error: e.message, loginUrl: null, progress: 0 }; log('tailscale: ' + e.message); }
    })();
    return { ok: true };
  }

  function login() {
    const bin = find();
    if (!bin) return { ok: false, error: 'Tailscale مش متسطّب' };
    if (loginProc) { try { loginProc.kill(); } catch { /* gone */ } loginProc = null; }
    st = { phase: 'logging-in', error: null, loginUrl: null, progress: 0 };
    const p = d.spawn(bin, ['up']);
    loginProc = p;
    let buf = '';
    const on = (c) => {
      buf = (buf + c).slice(-4000);
      const m = buf.match(URL_RE);
      if (m && loginProc === p && st.phase === 'logging-in') st.loginUrl = m[0].replace(/[.,)]+$/, '');
    };
    p.stdout.on('data', on); p.stderr.on('data', on);
    p.on('error', (e) => { if (loginProc === p) { loginProc = null; st = { phase: 'error', error: e.message, loginUrl: null, progress: 0 }; } });
    p.on('exit', (code) => {
      if (loginProc !== p) return; loginProc = null;
      if (code === 0) st = { phase: 'idle', error: null, loginUrl: null, progress: 0 };
      else if (st.phase === 'logging-in') st = { phase: 'error', error: 'تسجيل الدخول لم يكتمل', loginUrl: null, progress: 0 };
    });
    return { ok: true };
  }

  async function serve() {
    const bin = find();
    if (!bin) return { ok: false, error: 'Tailscale مش متسطّب' };
    const p = await probe(bin);
    if (p.backend !== 'Running') return { ok: false, error: 'لازم تسجّل دخول Tailscale الأول' };
    st = { phase: 'serving', error: null, loginUrl: null, progress: 0 };
    const r = await d.run(bin, ['serve', '--bg', '--https=443', 'http://127.0.0.1:' + port], 30000);
    if (r.code !== 0) {
      st = { phase: 'error', error: (r.err || r.out || 'serve failed').trim().split('\n').slice(0, 3).join(' ').slice(0, 300), loginUrl: null, progress: 0 };
      return { ok: false, error: st.error };
    }
    st = { phase: 'idle', error: null, loginUrl: null, progress: 0 };
    log('tailscale: serving');
    return { ok: true };
  }

  async function stop() {
    const bin = find();
    if (loginProc) { try { loginProc.kill(); } catch { /* gone */ } loginProc = null; }
    st = { phase: 'idle', error: null, loginUrl: null, progress: 0 };
    if (!bin) return { ok: true };
    const r = await d.run(bin, ['serve', '--https=443', 'off']);
    return r.code === 0 ? { ok: true } : { ok: false, error: (r.err || r.out).trim().slice(0, 200) };
  }

  return { find, status, install, login, serve, stop, setPort(p) { port = p; }, INSTALLER_URL };
};
