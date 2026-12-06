import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';
import { packPassword } from '../server/auth.js';

export async function startApp(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halaqa-'));
  const config = { port: 0, dbPath: path.join(dir, 'app.db'), sessionSecret: 'x'.repeat(40), cookieSecure: false,
    hostOrigin: '', tz: 'Africa/Cairo', backupDir: path.join(dir, 'b'), trustProxy: false, log: () => {}, ...extra };
  const { server, db } = createApp(config);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const addUser = (username, role, password = 'password-12345') => Number(db.prepare(
    "INSERT INTO users (username, password_hash, role, full_name, active, created_at) VALUES (?,?,?,?,1,'2026-01-01T00:00:00Z')")
    .run(username, packPassword(password), role, `name-${username}`).lastInsertRowid);
  const close = async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); };
  return { base, db, config, addUser, close, client: () => client(base) };
}

export function client(base) {
  let cookie = '';
  const c = {
    async req(method, url, body, headers = {}) {
      const h = { 'X-Requested-With': 'fetch', ...headers };
      if (cookie) h.Cookie = cookie;
      if (body !== undefined) h['Content-Type'] = 'application/json';
      const res = await fetch(base + url, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
      const sc = res.headers.getSetCookie?.() || [];
      for (const s of sc) { const kv = s.split(';')[0]; cookie = kv === 'sid=' ? '' : kv; }
      const text = await res.text();
      let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
      return { status: res.status, json, headers: res.headers, text };
    },
    get: (u) => c.req('GET', u),
    post: (u, b = {}) => c.req('POST', u, b),
    put: (u, b) => c.req('PUT', u, b),
    patch: (u, b) => c.req('PATCH', u, b),
    login: (username, password = 'password-12345') => c.post('/api/auth/staff/login', { username, password }),
  };
  return c;
}
