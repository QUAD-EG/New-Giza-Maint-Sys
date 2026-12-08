'use strict';
// "Try the test version": runs a built project's workspace on this computer, bound to 127.0.0.1,
// only when the owner clicks. Only projects/<ID>/workspace with a package.json "start" script qualify.
const fs = require('fs');
const path = require('path');
const net = require('net');

// Workspace code is untrusted: give it only harmless OS variables, never the office's secrets/tokens.
const SAFE_ENV = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'LANG', 'LC_ALL', 'TZ', 'NODE_ENV'];
function safeEnv(src = process.env) { const o = {}; for (const k of SAFE_ENV) if (src[k] !== undefined) o[k] = src[k]; return o; }
// pkg.main must be a plain relative path that stays inside the workspace.
function mainOk(ws, main) {
  if (typeof main !== 'string' || !main || main.includes('\0') || path.isAbsolute(main) || path.win32.isAbsolute(main)) return false;
  if (main.split(/[\\/]+/).includes('..')) return false;
  const full = path.resolve(ws, main); const base = path.resolve(ws);
  if (full !== base && !full.startsWith(base + path.sep)) return false;
  try { const rp = fs.realpathSync(full), rb = fs.realpathSync(base); if (!rp.startsWith(rb + path.sep)) return false; } catch { return false; }
  return true;
}

function createTestRuns({ ROOT }) {
  const runs = new Map(); // project id -> { port, url, pid, started_at, child }
  const projDir = path.join(ROOT, 'projects');

  function candidates() {
    let ids = [];
    try { ids = fs.readdirSync(projDir).filter((d) => /^P-\d{3}$/.test(d)); } catch { return []; }
    return ids.map((id) => {
      const ws = path.join(projDir, id, 'workspace');
      let pkg = null;
      try { pkg = JSON.parse(fs.readFileSync(path.join(ws, 'package.json'), 'utf-8')); } catch { /* none */ }
      const main = pkg && pkg.main ? pkg.main : 'server.js';
      const ok = Boolean(pkg && pkg.scripts && pkg.scripts.start && mainOk(ws, main));
      return { id, runnable: ok, running: runs.has(id), url: runs.has(id) ? runs.get(id).url : null };
    });
  }

  function freePort() {
    return new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => { const port = srv.address().port; srv.close(() => resolve(port)); });
    });
  }

  async function start(id) {
    if (!/^P-\d{3}$/.test(id)) return [null, 400, 'invalid project id'];
    if (runs.has(id)) return [{ id, url: runs.get(id).url }, 200, null];
    const c = candidates().find((x) => x.id === id);
    if (!c || !c.runnable) return [null, 404, 'no runnable workspace for this project'];
    const ws = path.join(projDir, id, 'workspace');
    const pkg = JSON.parse(fs.readFileSync(path.join(ws, 'package.json'), 'utf-8'));
    const main = pkg.main || 'server.js';
    const port = await freePort();
    const child = require('child_process').spawn(process.execPath, [main], {
      cwd: ws, env: { ...safeEnv(), PORT: String(port), HOST: '127.0.0.1' }, windowsHide: true, stdio: 'ignore',
    });
    const run = { port, url: `http://127.0.0.1:${port}/`, pid: child.pid, started_at: new Date().toISOString(), child };
    runs.set(id, run);
    child.on('exit', () => { if (runs.get(id) === run) runs.delete(id); });
    child.on('error', () => { if (runs.get(id) === run) runs.delete(id); });
    return [{ id, url: run.url }, 201, null];
  }

  function stop(id) {
    if (!/^P-\d{3}$/.test(id)) return [null, 400, 'invalid project id'];
    const run = runs.get(id);
    if (!run) return [null, 404, 'not running'];
    try { run.child.kill(); } catch { /* already gone */ }
    runs.delete(id);
    return [{ id, stopped: true }, 200, null];
  }

  return { candidates, start, stop, list: () => candidates() };
}

module.exports = { createTestRuns, safeEnv, mainOk };
