'use strict';
// In-app "Update": pulls the latest main of the QUAD repo from GitHub (https only, fixed hosts) into the
// company folder as ONE zip download (pure-JS unzip, no tar/unzip needed). Works for a private repo when a
// read-only token is saved in office/data/github-token. Never touches projects/, office/data/,
// company/pricing.json or anything outside ROOT. Locked files are skipped and reported, not fatal.
const fs = require('fs');
const path = require('path');
const https = require('https');
const zlib = require('zlib');
const NEEDS_LOGIN = 'محتاج تسجيل دخول GitHub';
const REPO = 'AmrAdel181922/QUAD';
const HOSTS = ['api.github.com', 'codeload.github.com', 'github.com'];
const SKIP = [/^projects\//, /^office\/data\//, /^office\/node-runtime\//, /^company\/pricing\.json$/, /^\.git\//, /^\.gitignore$/];
const REMOVED = ['.claude/skills/company', '.claude/skills/daily', '.claude/skills/hire', '.claude/skills/meeting'];

function get(host, p, token, hops = 0) {
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': 'quad-office', Accept: 'application/vnd.github+json' };
    if (token && host === 'api.github.com') headers.Authorization = 'Bearer ' + token;
    const req = https.get({ host, path: p, headers }, (r) => {
      if ([301, 302, 307].includes(r.statusCode) && r.headers.location && hops < 5) {
        r.resume(); const u = new URL(r.headers.location);
        if (!HOSTS.includes(u.hostname)) return reject(new Error('redirect'));
        return get(u.hostname, u.pathname + u.search, token, hops + 1).then(resolve, reject);
      }
      if (r.statusCode !== 200) {
        r.resume();
        const e = new Error('HTTP ' + r.statusCode + (r.statusCode === 403 ? ' (حد GitHub)' : '')); e.status = r.statusCode;
        return reject(e);
      }
      const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => resolve(Buffer.concat(c)));
    });
    req.setTimeout(120000, () => req.destroy(new Error('timeout'))); req.on('error', reject);
  });
}

// Minimal zip reader (central directory; stored + deflate).
function unzip(buf) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('zip غير صالح');
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16); const out = [];
  for (let i = 0; i < n; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip تالف');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl); p += 46 + nl + xl + cl;
    if (name.endsWith('/')) continue;
    const ds = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28), raw = buf.subarray(ds, ds + csize);
    out.push({ name, data: method === 0 ? raw : zlib.inflateRawSync(raw) });
  }
  return out;
}

function createUpdater({ ROOT, iso, getFn = get, tokens = async () => [] }) {
  const st = { running: false, last: null };
  const root = path.resolve(ROOT);
  async function run() {
    if (st.running) return st; st.running = true; st.last = { at: iso(), ok: null, msg: 'شغّال…' };
    try {
      let buf = null, lastErr = null;
      for (const t of [''].concat(await tokens())) { // public first (no token), then each credential found on the PC
        try { buf = await getFn('api.github.com', `/repos/${REPO}/zipball/main`, t); break; } catch (e) { lastErr = e; if (![401, 403, 404].includes(e.status)) break; }
      }
      const auth = [401, 403, 404].includes(lastErr && lastErr.status);
      if (!buf) { st.running = false; st.last = { at: iso(), ok: false, needsLogin: auth, msg: auth ? NEEDS_LOGIN : 'التحديث فشل: ' + lastErr.message }; return st; }
      const entries = unzip(buf);
      let changed = 0, removed = 0; const locked = [];
      for (const en of entries) {
        const rel = en.name.split('/').slice(1).join('/');
        if (!rel || rel.includes('..') || SKIP.some((r) => r.test(rel))) continue;
        const dest = path.resolve(root, rel);
        if (!dest.startsWith(root + path.sep)) continue;
        let same = false; try { same = fs.readFileSync(dest).equals(en.data); } catch { /* new file */ }
        if (same) continue;
        try {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          const tmp = dest + '.upd'; fs.writeFileSync(tmp, en.data); fs.renameSync(tmp, dest); changed++;
        } catch (err) { try { fs.rmSync(dest + '.upd', { force: true }); } catch { /* ignore */ } locked.push(rel + ' (' + (err.code || err.message) + ')'); }
      }
      for (const r of REMOVED) { const d = path.resolve(root, r); if (fs.existsSync(d) && d.startsWith(root + path.sep)) { fs.rmSync(d, { recursive: true, force: true }); removed++; } }
      const note = locked.length ? ` (${locked.length} ملف مقفول اتخطّى: ${locked.slice(0, 3).join(', ')})` : '';
      st.last = { at: iso(), ok: !locked.length, changed, removed, locked,
        msg: (changed || removed ? `اتحدّث ${changed} ملف${removed ? ' وإتشال ' + removed + ' قديم' : ''}. اقفل المكتب وافتحه من الأيقونة.` : locked.length ? '' : 'إنت على آخر نسخة.') + note };
    } catch (e) { st.last = { at: iso(), ok: false, msg: 'التحديث فشل: ' + e.message }; }
    st.running = false; return st;
  }
  return { run, status: () => st };
}
module.exports = { createUpdater, unzip };
