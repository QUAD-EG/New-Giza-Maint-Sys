'use strict';
// GitHub access for the in-app updater with NO manual token: (1) token saved in office/data/github-token,
// (2) credentials already on the PC via `git credential fill` (Git Credential Manager) or `gh auth token`,
// (3) in-app GitHub device sign-in (user just types a short code on github.com; the office opens the page).
// Uses GitHub CLI's public OAuth client id (device flow needs no secret). Hosts are fixed; deps are injectable.
const https = require('https');
const { spawn } = require('child_process');
const CLIENT_ID = '178c6fc778ccc6e0'; // GitHub CLI public device-flow client id (not a secret)

function run(bin, args, input, env) {
  return new Promise((resolve) => {
    let out = ''; let done = false; let p;
    const end = (v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
    const t = setTimeout(() => { try { p.kill(); } catch { /* ignore */ } end(''); }, 8000);
    try { p = spawn(bin, args, { windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', ...env }, stdio: ['pipe', 'pipe', 'ignore'] }); } catch { return end(''); }
    p.on('error', () => end('')); p.stdout.on('data', (d) => { out += d; }); p.on('close', (c) => end(c === 0 ? out : ''));
    p.stdin.on('error', () => {}); p.stdin.end(input || '');
  });
}
const parseCred = (s) => { const m = /^password=(.+)$/m.exec(s || ''); return m ? m[1].trim() : ''; };
async function machineTokens(r = run) {
  const gits = ['git']; if (process.platform === 'win32') gits.push('C:\\Program Files\\Git\\cmd\\git.exe');
  const found = [];
  for (const g of gits) { const t = parseCred(await r(g, ['credential', 'fill'], 'protocol=https\nhost=github.com\n\n')); if (t) { found.push(t); break; } }
  const gh = (await r('gh', ['auth', 'token'])).trim(); if (gh) found.push(gh);
  return found;
}

function post(host, path, form) {
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams(form).toString();
    const req = https.request({ host, path, method: 'POST', headers: { 'User-Agent': 'quad-office', Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, (r) => {
      const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => { try { resolve(JSON.parse(Buffer.concat(c).toString())); } catch (e) { reject(e); } });
    });
    req.setTimeout(20000, () => req.destroy(new Error('timeout'))); req.on('error', reject); req.end(body);
  });
}

function createDeviceLogin({ save, postFn = post, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const st = { state: 'idle' };
  let gen = 0, starting = false;
  async function start() {
    if (st.state === 'waiting' || starting) return st; // `starting` is set synchronously, so concurrent calls cannot both pass
    starting = true;
    const my = ++gen;
    try {
      const d = await postFn('github.com', '/login/device/code', { client_id: CLIENT_ID, scope: 'repo' });
      if (!d || !d.device_code) throw new Error((d && (d.error_description || d.error)) || 'no device code');
      Object.keys(st).forEach((k) => delete st[k]);
      Object.assign(st, { state: 'waiting', userCode: d.user_code, url: d.verification_uri || 'https://github.com/login/device', expiresAt: Date.now() + (d.expires_in || 900) * 1000 });
      (async () => {
        let wait = (d.interval || 5) * 1000;
        while (my === gen && Date.now() < st.expiresAt) {
          await sleep(wait);
          if (my !== gen) return; // superseded by a newer start()
          let r; try { r = await postFn('github.com', '/login/oauth/access_token', { client_id: CLIENT_ID, device_code: d.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }); } catch { continue; }
          if (my !== gen) return;
          if (!r || typeof r !== 'object') continue;
          if (r.access_token) { try { save(r.access_token); st.state = 'done'; } catch (e) { st.state = 'error'; st.msg = 'تعذّر حفظ التوكن: ' + e.code; } return; }
          if (r.error === 'slow_down') wait += 5000;
          else if (r.error && r.error !== 'authorization_pending') { st.state = 'error'; st.msg = r.error_description || r.error; return; }
        }
        if (my === gen && st.state === 'waiting') { st.state = 'error'; st.msg = 'انتهت المهلة'; }
      })().catch((e) => { st.state = 'error'; st.msg = e.message; });
    } catch (e) { Object.assign(st, { state: 'error', msg: 'تعذّر بدء تسجيل الدخول: ' + e.message }); }
    finally { starting = false; }
    return st;
  }
  return { start, status: () => st };
}
module.exports = { machineTokens, createDeviceLogin, parseCred, CLIENT_ID };
