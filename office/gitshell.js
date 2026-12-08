'use strict';
// Git Bash for employees that need a shell (Claude Code on Windows requires it), with NO admin rights:
// use an existing Git Bash if present, otherwise download the official PortableGit self-extracting archive
// (git-for-windows releases) into data/bin/PortableGit (per user) and extract it silently.
// Process/network work goes through injectable `deps` so it can be tested with stubs.
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFile } = require('child_process');

const API = 'https://api.github.com/repos/git-for-windows/git/releases/latest';

const HOST_OK = /^(github\.com|api\.github\.com|([a-z0-9-]+\.)*githubusercontent\.com)$/;
const urlOk = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && HOST_OK.test(x.hostname); } catch { return false; } };

function defaultDeps() {
  const get = (url, opts, hops = 0) => new Promise((resolve, reject) => {
    if (hops > 5) return reject(new Error('too many redirects'));
    if (!urlOk(url)) return reject(new Error('blocked url (https + GitHub hosts only)'));
    https.get(url, { headers: { 'User-Agent': 'quad-office', Accept: 'application/vnd.github+json' }, ...opts }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) { res.resume(); return resolve(get(new URL(res.headers.location, url).href, opts, hops + 1)); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      resolve(res);
    }).on('error', reject);
  });
  return {
    platform: process.platform, env: process.env,
    exists: (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } },
    json: async (url) => { const res = await get(url); let b = ''; res.setEncoding('utf8'); for await (const c of res) b += c; return JSON.parse(b); },
    download: async (url, dest) => {
      const res = await get(url, { headers: { 'User-Agent': 'quad-office', Accept: '*/*' } }); fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest + '.part'; const ws = fs.createWriteStream(tmp);
      await new Promise((ok, bad) => { res.pipe(ws); ws.on('finish', ok); ws.on('error', bad); res.on('error', bad); });
      fs.renameSync(tmp, dest);
    },
    sha256: (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'),
    run: (bin, args, timeout = 600000) => new Promise((resolve) => execFile(bin, args, { timeout, windowsHide: true }, (err) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, err: err ? err.message : '' }))),
    rm: (p) => { try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ } },
  };
}

module.exports = function makeGitShell({ dataDir, log, deps }) {
  const d = Object.assign(defaultDeps(), deps || {});
  const win = d.platform === 'win32';
  const P = path.win32;
  const root = P.join(dataDir, 'bin', 'PortableGit');
  const portableBash = P.join(root, 'bin', 'bash.exe');
  let st = { phase: win ? 'idle' : 'ready', bash: null, error: null, source: null }; // idle|downloading|extracting|ready|error
  let job = null;
  const say = (m) => { try { log && log('gitshell: ' + m); } catch { /* ignore */ } };

  function find() {
    if (!win) return null;
    const e = d.env;
    if (e.CLAUDE_CODE_GIT_BASH_PATH && d.exists(e.CLAUDE_CODE_GIT_BASH_PATH)) return { path: e.CLAUDE_CODE_GIT_BASH_PATH, source: 'env' };
    const c = [];
    for (const k of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) if (e[k]) c.push(P.join(e[k], 'Git', 'bin', 'bash.exe'));
    if (e.LOCALAPPDATA) c.push(P.join(e.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe'));
    const hit = c.find((x) => d.exists(x)); if (hit) return { path: hit, source: 'system' };
    if (d.exists(portableBash)) return { path: portableBash, source: 'portable' };
    return null;
  }
  function refresh() { const f = find(); if (f) st = { phase: 'ready', bash: f.path, error: null, source: f.source }; return f; }

  async function install() {
    const exe = P.join(dataDir, 'bin', 'PortableGit-setup.exe');
    try {
      st = { phase: 'downloading', bash: null, error: null, source: null };
      const rel = await d.json(API);
      const arch = /arm64/i.test(d.env.PROCESSOR_ARCHITECTURE || '') ? 'arm64' : '64-bit';
      const a = (rel.assets || []).find((x) => new RegExp('^PortableGit-.*-' + arch + '\\.7z\\.exe$', 'i').test(x.name));
      if (!a || !/^https:\/\/github\.com\//.test(a.browser_download_url || '')) throw new Error('PortableGit asset not found');
      say('downloading ' + a.name);
      // Release assets carry a published digest ("sha256:<hex>"); fail closed without one or on mismatch.
      const want = /^sha256:([0-9a-f]{64})$/i.exec(a.digest || '');
      if (!want) throw new Error('PortableGit checksum not published; refusing to install');
      await d.download(a.browser_download_url, exe);
      if (String(await d.sha256(exe)).toLowerCase() !== want[1].toLowerCase()) throw new Error('PortableGit checksum mismatch');
      st.phase = 'extracting';
      d.rm(root);
      const r = await d.run(exe, ['-y', '-o' + root]); // 7-zip SFX: silent, per-user, no UAC
      d.rm(exe);
      if (!d.exists(portableBash)) throw new Error('bash.exe missing after extract' + (r.err ? ': ' + r.err : ''));
      st = { phase: 'ready', bash: portableBash, error: null, source: 'portable' }; say('ready ' + portableBash);
    } catch (e) { d.rm(exe); st = { phase: 'error', bash: null, error: String(e.message || e), source: null }; say('failed: ' + st.error); }
  }
  // Starts (once) in the background when no Git Bash exists. Returns immediately.
  function ensure() {
    if (!win || refresh()) return job;
    if (st.phase === 'downloading' || st.phase === 'extracting') return job;
    job = install().finally(() => { job = null; }); return job;
  }
  function status() { if (st.phase !== 'downloading' && st.phase !== 'extracting') refresh(); return { ...st, needed: win }; }
  // Env var for spawned claude processes (undefined when nothing to set).
  function bashPath() { const f = refresh(); return f ? f.path : null; }
  return { ensure, status, bashPath, retry: () => { if (st.phase === 'error') st.phase = 'idle'; return ensure(); } };
};
module.exports.urlOk = urlOk;
