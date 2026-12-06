// Acceptance: scripts/seed.js and scripts/backup.js run as real processes. Spec: NFR-5 (daily backup, RPO <= 24 h), NFR-10/US-9 (first director can log in).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../server/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SECRET = 'x'.repeat(40);
const run = (script, env) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', script)], {
  cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH, SESSION_SECRET: SECRET, ...env } });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'halaqa-scr-'));

test('seed: refuses without env or with a short password (exit 1, nothing written)', () => {
  const dir = tmp(); const dbPath = path.join(dir, 'app.db');
  const none = run('seed.js', { DB_PATH: dbPath });
  assert.equal(none.status, 1); assert.match(none.stderr, /SEED_DIRECTOR_USER/);
  const short = run('seed.js', { DB_PATH: dbPath, SEED_DIRECTOR_USER: 'boss', SEED_DIRECTOR_PASSWORD: '123456789' });
  assert.equal(short.status, 1); assert.match(short.stderr, />= 10/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('seed: creates one director, is idempotent, and the director can log in through the app', async () => {
  const dir = tmp(); const dbPath = path.join(dir, 'app.db');
  const env = { DB_PATH: dbPath, SEED_DIRECTOR_USER: 'boss', SEED_DIRECTOR_PASSWORD: 'long-enough-pass' };
  try {
    const first = run('seed.js', env);
    assert.equal(first.status, 0, first.stderr); assert.match(first.stdout, /director created/);
    const second = run('seed.js', env);
    assert.equal(second.status, 0, second.stderr); assert.match(second.stdout, /director already exists/);
    const db = new DatabaseSync(dbPath);
    assert.deepEqual(db.prepare("SELECT username, role, active FROM users").all().map((r) => ({ ...r })), [{ username: 'boss', role: 'director', active: 1 }]);
    assert.equal(db.prepare('SELECT password_hash p FROM users').get().p.includes('long-enough-pass'), false, 'no plaintext password');
    db.close();
    const config = { port: 0, dbPath, sessionSecret: SECRET, cookieSecure: false, hostOrigin: '', tz: 'Africa/Cairo',
      backupDir: path.join(dir, 'b'), trustProxy: false, log: () => {} };
    const { server } = createApp(config);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const res = await fetch(base + '/api/auth/staff/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        body: JSON.stringify({ username: 'boss', password: 'long-enough-pass' }) });
      assert.equal(res.status, 200);
    } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('backup: writes a consistent copy of today, keeps only the newest 30 files, copy opens and has data', () => {
  const dir = tmp(); const dbPath = path.join(dir, 'app.db'); const backupDir = path.join(dir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  // 35 old backups (1999-01-01 .. 1999-02-04): 36 with today's copy, so the 6 oldest must go.
  const oldNames = [];
  for (let d = 0; d < 35; d++) {
    const date = new Date(Date.UTC(1999, 0, 1 + d)).toISOString().slice(0, 10);
    oldNames.push(`app-${date}.db`); fs.writeFileSync(path.join(backupDir, `app-${date}.db`), 'old');
  }
  try {
    assert.equal(run('seed.js', { DB_PATH: dbPath, SEED_DIRECTOR_USER: 'boss', SEED_DIRECTOR_PASSWORD: 'long-enough-pass' }).status, 0);
    const env = { DB_PATH: dbPath, BACKUP_DIR: backupDir };
    const r1 = run('backup.js', env);
    assert.equal(r1.status, 0, r1.stderr); assert.match(r1.stdout, /backup written/);
    const r2 = run('backup.js', env); // same day: replaces, must not fail
    assert.equal(r2.status, 0, r2.stderr);
    const files = fs.readdirSync(backupDir).filter((f) => /^app-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    assert.equal(files.length, 30);
    for (const f of oldNames.slice(0, 6)) assert.ok(!files.includes(f), `oldest ${f} removed`);
    assert.ok(files.includes(oldNames[34]), 'newest old copy kept');
    const today = `app-${new Date().toISOString().slice(0, 10)}.db`;
    assert.ok(files.includes(today), 'today copy present');
    const copy = new DatabaseSync(path.join(backupDir, today), { readOnly: true });
    try {
      assert.equal(copy.prepare("SELECT COUNT(*) c FROM users WHERE role = 'director'").get().c, 1);
    } finally { copy.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
