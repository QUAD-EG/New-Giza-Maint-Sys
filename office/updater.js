'use strict';
// In-app "Update": pulls the latest main of the QUAD repo from GitHub (https only, fixed hosts) into the
// company folder. Never touches projects/, office/data/, company/pricing.json or anything outside ROOT.
const fs = require('fs');
const path = require('path');
const https = require('https');
const REPO = 'AmrAdel181922/QUAD';
const SKIP = [/^projects\//, /^office\/data\//, /^company\/pricing\.json$/, /^\.git\//, /^\.gitignore$/];
// Old command files that were removed upstream: delete them locally too.
const REMOVED = ['.claude/skills/company', '.claude/skills/daily', '.claude/skills/hire', '.claude/skills/meeting'];

function get(host, p, bin, hops = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get({ host, path: p, headers: { 'User-Agent': 'quad-office', Accept: 'application/vnd.github+json' } }, (r) => {
      if ([301, 302].includes(r.statusCode) && r.headers.location && hops < 3) {
        r.resume(); const u = new URL(r.headers.location);
        if (!['api.github.com', 'raw.githubusercontent.com', 'codeload.github.com'].includes(u.hostname)) return reject(new Error('redirect'));
        return get(u.hostname, u.pathname + u.search, bin, hops + 1).then(resolve, reject);
      }
      if (r.statusCode !== 200) { r.resume(); return reject(new Error('HTTP ' + r.statusCode)); }
      const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => resolve(Buffer.concat(c)));
    });
    req.setTimeout(30000, () => req.destroy(new Error('timeout'))); req.on('error', reject);
  });
}

function createUpdater({ ROOT, iso, getFn = get }) {
  const st = { running: false, last: null };
  async function run() {
    if (st.running) return st; st.running = true; st.last = { at: iso(), ok: null, msg: 'شغّال…' };
    try {
      const tree = JSON.parse(await getFn('api.github.com', `/repos/${REPO}/git/trees/main?recursive=1`));
      const files = (tree.tree || []).filter((e) => e.type === 'blob' && !SKIP.some((r) => r.test(e.path)) && !e.path.includes('..'));
      let changed = 0;
      for (const f of files) {
        const dest = path.resolve(ROOT, f.path);
        if (!dest.startsWith(path.resolve(ROOT) + path.sep)) continue;
        const buf = await getFn('raw.githubusercontent.com', `/${REPO}/main/${f.path.split('/').map(encodeURIComponent).join('/')}`, true);
        let same = false; try { same = fs.readFileSync(dest).equals(buf); } catch { /* new file */ }
        if (same) continue;
        fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, buf); changed++;
      }
      let removed = 0;
      for (const r of REMOVED) { const d = path.resolve(ROOT, r); if (fs.existsSync(d) && d.startsWith(path.resolve(ROOT) + path.sep)) { fs.rmSync(d, { recursive: true, force: true }); removed++; } }
      st.last = { at: iso(), ok: true, changed, removed, msg: changed || removed ? `اتحدّث ${changed} ملف${removed ? ' وإتشال ' + removed + ' قديم' : ''}. اقفل المكتب وافتحه من الأيقونة.` : 'إنت على آخر نسخة.' };
    } catch (e) { st.last = { at: iso(), ok: false, msg: 'التحديث فشل: ' + e.message }; }
    st.running = false; return st;
  }
  return { run, status: () => st };
}
module.exports = { createUpdater };
