'use strict';
// Remote access for the phone: owner password (scrypt), session cookies, rate limiting, and a
// Cloudflare tunnel (quick tunnel needs no account; a named tunnel token gives a stable address).
// Nothing is reachable from outside unless a password is set. Local requests (the laptop window) are unchanged.
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const makeTailscale = require('./tailscale');

const SESSION_MS = 30 * 24 * 3600 * 1000;
const COOKIE = 'quad_s';
const PUBLIC_PATHS = new Set(['/login.html', '/login.js', '/manifest.webmanifest', '/sw.js', '/scan.html', '/vendor/jsqr.js', '/icon-192.png', '/icon-512.png', '/icon-maskable.png', '/quad.ico', '/office.css']);

module.exports = function makeRemote({ dataDir, port: initPort, log }) {
  let port = initPort;
  const ts = makeTailscale({ dataDir, port: initPort, log });
  const cfgFile = path.join(dataDir, 'remote.json');
  const sessFile = path.join(dataDir, 'sessions.json');
  let cfg = {}, sess = {}; // sess: sha256(token) -> expiry ms
  try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf-8')); } catch { cfg = {}; }
  try { sess = JSON.parse(fs.readFileSync(sessFile, 'utf-8')); } catch { sess = {}; }
  const saveCfg = () => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(cfgFile, JSON.stringify(cfg), { mode: 0o600 }); };
  const saveSess = () => { try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(sessFile, JSON.stringify(sess), { mode: 0o600 }); } catch { /* ignore */ } };
  const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const hasPassword = () => Boolean(cfg.hash && cfg.salt);

  // ---- password ----
  // Phones add trailing spaces and compose Arabic differently: compare NFC text, ignoring leading/trailing whitespace.
  const canon = (pw) => String(pw).normalize('NFC').trim();
  function setPassword(pw) {
    if (typeof pw !== 'string') return false;
    pw = canon(pw);
    if (pw.length < 8 || pw.length > 200) return false;
    cfg.salt = crypto.randomBytes(16).toString('hex');
    cfg.hash = crypto.scryptSync(pw, cfg.salt, 64).toString('hex');
    if (cfg.enabled === undefined) cfg.enabled = true;
    sess = {}; saveSess(); saveCfg();
    return true;
  }
  function checkPassword(pw) {
    if (!hasPassword() || typeof pw !== 'string' || pw.length > 200) return false;
    const b = Buffer.from(cfg.hash, 'hex');
    // canonical form first; the raw text second so hashes saved by older versions still work
    for (const cand of new Set([canon(pw), pw])) {
      const a = crypto.scryptSync(cand, cfg.salt, 64);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
    }
    return false;
  }

  // ---- rate limit (per client IP + a global cap) ----
  const fails = new Map(); // key -> {n, until}
  let globalFails = { n: 0, at: 0 };
  function limited(ip) {
    const f = fails.get(ip); const now = Date.now();
    if (f && f.until > now) return Math.ceil((f.until - now) / 1000);
    if (globalFails.n >= 30 && now - globalFails.at < 600000) return 60;
    return 0;
  }
  function fail(ip) {
    const now = Date.now(); const f = fails.get(ip) || { n: 0, until: 0 };
    f.n++; if (f.n >= 5) f.until = now + Math.min(3600000, 30000 * 2 ** (f.n - 5));
    fails.delete(ip); fails.set(ip, f); // re-insert: Map order = least recently failed first
    if (now - globalFails.at > 600000) globalFails = { n: 0, at: now }; globalFails.n++;
    while (fails.size > 500) fails.delete(fails.keys().next().value); // evict oldest only, never clear (would reset lockouts)
  }

  // ---- sessions ----
  function newSession() {
    const t = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    for (const k of Object.keys(sess)) if (sess[k] < now) delete sess[k];
    sess[sha(t)] = now + SESSION_MS; saveSess();
    return t;
  }
  function cookieOf(req) {
    const m = String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='));
    return m ? m.slice(COOKIE.length + 1) : '';
  }
  function authed(req) { const t = cookieOf(req); const e = t && sess[sha(t)]; return Boolean(e && e > Date.now()); }
  function logout(req) { const t = cookieOf(req); if (t) { delete sess[sha(t)]; saveSess(); } }
  function logoutAll() { sess = {}; saveSess(); }
  const setCookie = (t) => `${COOKIE}=${t}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`;
  const clearCookie = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

  // ---- who is calling ----
  // The server binds 127.0.0.1 only, so anything not local arrives through the tunnel.
  function isRemote(req) {
    const h = String(req.headers.host || '').toLowerCase();
    const localHost = h === `127.0.0.1:${port}` || h === `localhost:${port}`;
    return !localHost || Boolean(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']);
  }
  function remoteHostOk(req) {
    const h = String(req.headers.host || '').toLowerCase().split(':')[0];
    if (!h) return false;
    const pub = cfg.publicHost ? String(cfg.publicHost).toLowerCase() : '';
    if (pub && mode() === 'tunnel' && cfg.tunnelToken) return h === pub; // named tunnel: only the configured host
    return h.endsWith('.trycloudflare.com') || h.endsWith('.ts.net') || (Boolean(pub) && h === pub);
  }
  const clientIp = (req) => {
    // Header trust depends on the path in: Cloudflare sets cf-connecting-ip; Tailscale serve does not, so there the client-controlled header is ignored.
    if (/\.ts\.net(:\d+)?$/i.test(String(req.headers.host || ''))) return String(req.headers['tailscale-user-login'] || String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress || '?');
    return String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '?');
  };
  const originOk = (req) => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host.toLowerCase() === String(req.headers.host || '').toLowerCase(); } catch { return false; } };

  // ---- tunnel ----
  const mode = () => (cfg.mode === 'tunnel' ? 'tunnel' : 'tailscale'); // Tailscale is the default; the quick tunnel is the fallback
  let tun = { phase: 'off', url: null, error: null, proc: null };
  const exeName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const binPath = path.join(dataDir, 'bin', exeName);
  function findBin() {
    if (fs.existsSync(binPath)) return binPath;
    for (const d of String(process.env.PATH || '').split(path.delimiter)) { const p = path.join(d, exeName); try { if (d && fs.statSync(p).isFile()) return p; } catch { /* next */ } }
    return null;
  }
  const DL_HOSTS = /^(github\.com|api\.github\.com|([a-z0-9-]+\.)*githubusercontent\.com)$/;
  const dlUrlOk = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && DL_HOSTS.test(x.hostname); } catch { return false; } };
  const fileSha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  function getJson(url) {
    return new Promise((resolve, reject) => {
      if (!dlUrlOk(url)) return reject(new Error('blocked url'));
      const rq = https.get(url, { headers: { 'User-Agent': 'quad-office', Accept: 'application/vnd.github+json' } }, (res) => {
        if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
        const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(c).toString())); } catch (e) { reject(e); } });
      });
      rq.setTimeout(30000, () => rq.destroy(new Error('timeout'))); rq.on('error', reject);
    });
  }
  function download(url, dest, hops = 0) {
    return new Promise((resolve, reject) => {
      if (hops > 5) return reject(new Error('too many redirects'));
      if (!dlUrlOk(url)) return reject(new Error('blocked download url'));
      https.get(url, { headers: { 'User-Agent': 'quad-office' } }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) { res.resume(); return resolve(download(new URL(res.headers.location, url).href, dest, hops + 1)); }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error('download HTTP ' + res.statusCode)); }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const tmp = dest + '.part'; const ws = fs.createWriteStream(tmp);
        res.pipe(ws); ws.on('finish', () => ws.close(() => { fs.renameSync(tmp, dest); resolve(); }));
        ws.on('error', reject); res.on('error', reject);
      }).on('error', reject);
    });
  }
  async function ensureBin() {
    const f = findBin(); if (f) return f;
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    const asset = process.platform === 'win32' ? `cloudflared-windows-${arch}.exe` : process.platform === 'darwin' ? `cloudflared-darwin-${arch}.tgz` : `cloudflared-linux-${arch}`;
    if (asset.endsWith('.tgz')) throw new Error('install cloudflared manually on macOS');
    tun.phase = 'downloading'; log('tunnel: downloading cloudflared');
    // Pin to the release's published SHA-256 digest (GitHub API); fail closed when none is published or it differs.
    const rel = await getJson('https://api.github.com/repos/cloudflare/cloudflared/releases/latest');
    const a = (rel.assets || []).find((x) => x.name === asset);
    const want = a && /^sha256:([0-9a-f]{64})$/i.exec(a.digest || '');
    if (!a || !want) throw new Error('cloudflared checksum not published; refusing to download');
    await download(a.browser_download_url, binPath + '.dl');
    if (fileSha(binPath + '.dl') !== want[1].toLowerCase()) { try { fs.rmSync(binPath + '.dl', { force: true }); } catch { /* ignore */ } throw new Error('cloudflared checksum mismatch'); }
    fs.renameSync(binPath + '.dl', binPath);
    if (process.platform !== 'win32') fs.chmodSync(binPath, 0o755);
    return binPath;
  }
  function stopTunnel() { if (tun.proc) { try { tun.proc.kill(); } catch { /* gone */ } } tun = { phase: 'off', url: null, error: null, proc: null }; }
  let starting = false;
  async function startTunnel() {
    if (starting || tun.proc || !hasPassword() || cfg.enabled === false || mode() !== 'tunnel' || process.env.QUAD_NO_TUNNEL) return;
    starting = true;
    try {
      const bin = await ensureBin();
      tun.phase = 'starting'; tun.error = null;
      const named = cfg.tunnelToken && cfg.publicHost;
      const args = named ? ['tunnel', '--no-autoupdate', 'run', '--token', cfg.tunnelToken] : ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`];
      const p = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      tun.proc = p;
      if (named) tun.url = 'https://' + cfg.publicHost;
      let buf = '';
      const on = (c) => {
        buf = (buf + c).slice(-3000);
        if (!named) { const m = buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/); if (m && tun.proc === p) { tun.url = m[0]; tun.phase = 'up'; log('tunnel up'); } }
        else if (/Registered tunnel connection/i.test(buf) && tun.proc === p) { tun.phase = 'up'; log('named tunnel up'); }
      };
      p.stdout.on('data', on); p.stderr.on('data', on);
      p.on('error', (e) => { if (tun.proc === p) tun = { phase: 'error', url: null, error: e.message, proc: null }; });
      p.on('exit', (code) => {
        if (tun.proc !== p) return;
        tun = { phase: 'error', url: null, error: 'tunnel exited ' + code, proc: null };
        if (cfg.enabled !== false && hasPassword()) setTimeout(() => startTunnel().catch(() => {}), 10000).unref();
      });
    } catch (e) { tun = { phase: 'error', url: null, error: e.message, proc: null }; log('tunnel: ' + e.message); }
    finally { starting = false; }
  }

  function status() {
    return { mode: mode(), hasPassword: hasPassword(), enabled: cfg.enabled !== false, phase: tun.phase, url: tun.url, error: tun.error, stable: Boolean(cfg.tunnelToken && cfg.publicHost), publicHost: cfg.publicHost || '' };
  }
  function configure(b) {
    if (b.mode === 'tunnel' || b.mode === 'tailscale') { cfg.mode = b.mode; if (b.mode === 'tailscale') stopTunnel(); else ts.stop().catch(() => {}); }
    if (typeof b.enabled === 'boolean') { cfg.enabled = b.enabled; if (!b.enabled) { stopTunnel(); ts.stop().catch(() => {}); } }
    if (typeof b.publicHost === 'string' && typeof b.tunnelToken === 'string') {
      const h = b.publicHost.trim().toLowerCase(), t = b.tunnelToken.trim();
      if (!h && !t) { delete cfg.publicHost; delete cfg.tunnelToken; stopTunnel(); }
      else if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) && /^[\w.=-]{20,2000}$/.test(t)) { cfg.publicHost = h; cfg.tunnelToken = t; stopTunnel(); }
      else return false;
    }
    saveCfg();
    if (cfg.enabled !== false) startTunnel(); return true;
  }
  const active = () => hasPassword() && cfg.enabled !== false;

  // ---- request gate. Returns true when it handled (rejected / answered) the request. ----
  // send(res, code, body, ctype, extraHeaders)
  function gate(req, res, urlPath, send) {
    if (!isRemote(req)) return false;
    if (!active() || !remoteHostOk(req)) { send(res, 403, { errors: ['remote access is off'] }); return true; }
    if (!originOk(req)) { send(res, 403, { errors: ['bad origin'] }); return true; }
    if (req.method === 'POST' && urlPath === '/api/remote/login') return false; // handled by server via login()
    if (authed(req)) {
      if (/^\/api\/remote\/(?!me$|logout$)/.test(urlPath) || /^\/api\/claude\/login/.test(urlPath)) { send(res, 403, { errors: ['local only'] }); return true; }
      return false;
    }
    if (req.method === 'GET' && PUBLIC_PATHS.has(urlPath)) return false;
    if (urlPath.startsWith('/api/')) { send(res, 401, { errors: ['login required'] }); return true; }
    res.writeHead(302, { Location: '/login.html', 'Cache-Control': 'no-store' }); res.end(); return true;
  }
  function login(req, res, body, send) {
    const ip = clientIp(req), wait = limited(ip);
    if (wait) return send(res, 429, { errors: ['too many attempts'], wait }, undefined, { 'Retry-After': String(wait) });
    if (checkPassword(body && body.password)) { fails.delete(ip); globalFails = { n: 0, at: 0 }; return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': setCookie(newSession()) }); }
    fail(ip); return send(res, 401, { errors: ['wrong password'] });
  }

  process.on('exit', () => { if (tun.proc) { try { tun.proc.kill(); } catch { /* gone */ } } });
  return { ts, setPort(p) { port = p; ts.setPort(p); if (active()) setTimeout(() => startTunnel().catch(() => {}), 500); }, checkPassword, remoteHostOk, _fails: fails, _fail: fail, limited, gate, login, isRemote, authed, logout, logoutAll, setPassword, status, configure, active, clearCookie, startTunnel, hasPassword };
};
