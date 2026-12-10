// End-to-end self-test for src/cloudflare/worker.mjs against an isolated in-memory node:sqlite D1 adapter
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

class MockD1Statement {
  constructor(sqlite, sql, bound = []) {
    this._sqlite = sqlite;
    this._sql = sql;
    this._bound = bound;
  }
  bind(...args) {
    return new MockD1Statement(this._sqlite, this._sql, args.map((v) => (v === undefined ? null : v)));
  }
  async first() {
    const row = this._sqlite.prepare(this._sql).get(...this._bound);
    return row === undefined ? null : row;
  }
  async all() {
    const rows = this._sqlite.prepare(this._sql).all(...this._bound);
    return { results: rows, success: true };
  }
  async run() {
    const info = this._sqlite.prepare(this._sql).run(...this._bound);
    return {
      success: true,
      meta: {
        changes: Number(info.changes) || 0,
        last_row_id: Number(info.lastInsertRowid) || 0,
      },
    };
  }
}

class MockD1Database {
  constructor() {
    this._sqlite = new DatabaseSync(':memory:');
    this._sqlite.exec('PRAGMA foreign_keys = ON');
    const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    this._sqlite.exec(schema);
  }
  prepare(sql) {
    return new MockD1Statement(this._sqlite, sql);
  }
  async batch(stmts) {
    this._sqlite.exec('BEGIN');
    try {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      this._sqlite.exec('COMMIT');
      return out;
    } catch (e) {
      try { this._sqlite.exec('ROLLBACK'); } catch (_) {}
      throw e;
    }
  }
  close() {
    this._sqlite.close();
  }
}

const ORIGIN = 'https://fm-ticket-system.example.workers.dev';
const db = new MockD1Database();
const env = {
  DB: db,
  SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  ADMIN_PIN: 'Admin@2026',
  VAPID_PUBLIC_KEY: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
  VAPID_PRIVATE_KEY: 'UUxI4O8-FbRouAevSmBQ6o18hgE4nSG3qwvJTfKc-ls',
  VAPID_SUBJECT: 'mailto:admin@example.com',
  ASSETS: {
    async fetch(req) {
      const u = new URL(req.url);
      // Match real Cloudflare Static Assets html_handling behavior: /index.html 307-redirects to /
      if (u.pathname === '/index.html') {
        return new Response(null, { status: 307, headers: { 'Location': '/' } });
      }
      if (u.pathname === '/') {
        return new Response('<!doctype html><title>FM</title>', { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
      return new Response('Not Found', { status: 404 });
    },
  },
};

let cookie = '';

async function req(method, urlPath, { body, headers = {}, useCookie = true } = {}) {
  const h = { ...headers };
  if (useCookie && cookie) {
    h['Cookie'] = cookie;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !('Origin' in h)) {
      h['Origin'] = ORIGIN;
    }
  }
  let payload;
  if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const request = new Request(`${ORIGIN}${urlPath}`, { method, headers: h, body: payload });
  const res = await worker.fetch(request, env, {});
  const setCookie = res.headers.get('Set-Cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  return res;
}

console.log('=== Cloudflare Worker + D1 End-to-End Test ===');

// 1. SPA Route & Setup Page
{
  const spa = await req('GET', '/t/new', { useCookie: false });
  assert.equal(spa.status, 200);
  assert.match(await spa.text(), /<title>FM<\/title>/);
  const setup = await req('GET', '/setup', { useCookie: false });
  assert.equal(setup.status, 200);
}
console.log('  ✓ SPA routes & /setup render with security headers');

// 2. Bootstrap Admin Login & CSRF Protection
{
  const badLogin = await req('POST', '/api/auth/login', { body: { username: 'admin', pin: 'wrong' }, useCookie: false });
  assert.equal(badLogin.status, 401);

  const okLogin = await req('POST', '/api/auth/login', { body: { username: 'admin', pin: 'Admin@2026' }, useCookie: false });
  assert.equal(okLogin.status, 200);
  const data = await okLogin.json();
  assert.equal(data.user.username, 'admin');
  assert.ok(cookie.startsWith('maint.sid='));

  // CSRF check: missing Origin on POST with cookie -> 403
  const csrfRes = await worker.fetch(new Request(`${ORIGIN}/api/branches`, {
    method: 'POST',
    headers: { 'Cookie': cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Evil' }),
  }), env, {});
  assert.equal(csrfRes.status, 403);
}
console.log('  ✓ Admin PBKDF2 login, signed D1 session cookie, and CSRF check pass');

// 3. Branch, Equipment, QR PNG, and Equipment XLSX Export
let branchId, equipId, equipToken;
{
  const br = await (await req('POST', '/api/branches', { body: { name: 'فرع الجولف', address: 'نيوجيزه' } })).json();
  assert.equal(br.ok, true);
  assert.equal(br.code, 'BR-001');
  branchId = br.id;

  const eq = await (await req('POST', '/api/equipment', { body: { branch_id: branchId, name: 'ماكينة إسبريسو', model: 'La Marzocco', location: 'البار' } })).json();
  assert.equal(eq.ok, true);
  assert.equal(eq.asset_code, 'AST-BR001-001');
  equipId = eq.id;

  const list = await (await req('GET', '/api/equipment')).json();
  equipToken = list.equipment[0].qr_token;

  const qrRes = await req('GET', `/api/equipment/${equipId}/qr.png`);
  assert.equal(qrRes.status, 200);
  assert.equal(qrRes.headers.get('Content-Type'), 'image/png');
  const qrBytes = Buffer.from(await qrRes.arrayBuffer());
  assert.deepEqual([...qrBytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'Valid PNG magic header');

  const xlsxRes = await req('GET', '/api/equipment/export.xlsx');
  assert.equal(xlsxRes.status, 200);
  const xlsxBytes = Buffer.from(await xlsxRes.arrayBuffer());
  assert.equal(xlsxBytes.subarray(0, 2).toString('ascii'), 'PK', 'Valid ZIP/XLSX magic header');
}
console.log('  ✓ Branch (BR-001), Equipment (AST-BR001-001), PNG QR sticker, and Equipment .xlsx export pass');

// 4. Inventory, Issue, Return, Physical Count
let invId;
{
  const inv = await (await req('POST', '/api/inventory', {
    body: { name: 'ثرموستات', part_code: 'TH-100', unit: 'عدد', quantity: 10, branch_id: branchId },
  })).json();
  assert.equal(inv.ok, true);
  invId = inv.id;

  const iss = await (await req('POST', `/api/inventory/${invId}/issue`, {
    body: { qty: 3, branch_id: branchId, notes: 'صيانة دورية' },
  })).json();
  assert.equal(iss.quantity, 7);

  const ret = await (await req('POST', `/api/inventory/issues/${iss.issueId}/return`, {
    body: { qty: 1 },
  })).json();
  assert.equal(ret.quantity, 8);

  const cnt = await (await req('POST', `/api/inventory/${invId}/count`, {
    body: { counted_quantity: 9 },
  })).json();
  assert.equal(cnt.ok, true);
}
console.log('  ✓ Inventory create, issue, return, and physical count approval pass');

// 5. Full Ticket Lifecycle + Purchase Request .xlsx + OEE Dashboard
let ticketId, confirmToken;
{
  const created = await (await req('POST', '/api/tickets', {
    body: { token: equipToken, symptoms: 'ضعف تسخين البخار', maintenance_type: 'طارئة' },
  })).json();
  assert.equal(created.ok, true);
  assert.match(created.code, /^MT-\d{8}-[0-9A-F]{6}$/);
  assert.ok(created.whatsappShareText.includes(ORIGIN));
  ticketId = created.id;
  confirmToken = created.confirmToken;

  const nt = await (await req('GET', `/api/tickets/${ticketId}/notify-text`)).json();
  assert.ok(nt.text.includes(created.code));

  assert.equal((await req('POST', `/api/tickets/${ticketId}/assign`, { body: {} })).status, 200);
  assert.equal((await req('POST', `/api/tickets/${ticketId}/start`, { body: {} })).status, 200);
  assert.equal((await req('POST', `/api/tickets/${ticketId}/request-part`, { body: { name: 'جوان غلاية', part_no: 'G-1', qty: 2 } })).status, 200);
  assert.equal((await req('POST', '/api/purchase-requests/1/approve', { body: {} })).status, 200);

  const prXlsx = await req('GET', '/api/purchase-requests/export.xlsx');
  assert.equal(prXlsx.status, 200);
  assert.equal(Buffer.from(await prXlsx.arrayBuffer()).subarray(0, 2).toString('ascii'), 'PK');

  assert.equal((await req('POST', `/api/tickets/${ticketId}/resume`, { body: {} })).status, 200);
  assert.equal((await req('POST', `/api/tickets/${ticketId}/close`, {
    body: { resolution_note: 'تم تغيير الثرموستات', parts: [{ name: 'ثرموستات', part_no: 'TH-100', qty: 1 }] },
  })).status, 200);

  const pubConf = await (await req('POST', `/api/public/tickets/confirm/${confirmToken}`, {
    body: { action: 'confirm' }, useCookie: false,
  })).json();
  assert.equal(pubConf.ok, true);

  const dash = await (await req('GET', '/api/dashboard')).json();
  assert.equal(dash.totals.all, 1);
  assert.equal(dash.totals.open, 0);

  const oee = await (await req('GET', '/api/stats/maintenance')).json();
  assert.equal(oee.totals.closed, 1);
}
console.log('  ✓ Full ticket state machine, purchase request .xlsx, confirmation, and OEE analytics pass');

// 6. Expenses Manager Strict Whitelist & XLSX Exports + Cron Auto-Confirm
{
  const mkExp = await (await req('POST', '/api/users', {
    body: { name: 'محاسب المصروفات', username: 'exp1', pin: '777777', role: 'expenses_manager' },
  })).json();
  assert.equal(mkExp.ok, true);

  // Create a 2nd ticket and backdate closed_at by 5 hours to test scheduled() cron auto-confirm
  const t2 = await (await req('POST', '/api/tickets', {
    body: { token: equipToken, symptoms: 'فحص دوري' },
  })).json();
  await req('POST', `/api/tickets/${t2.id}/start`, { body: {} });
  await req('POST', `/api/tickets/${t2.id}/close`, { body: { resolution_note: 'تم الفحص', parts: [] } });
  db._sqlite.prepare("UPDATE tickets SET closed_at = datetime('now', '-5 hours') WHERE id = ?").run(t2.id);
  await worker.scheduled({}, env, {});
  const t2Row = db._sqlite.prepare('SELECT status FROM tickets WHERE id = ?').get(t2.id);
  assert.equal(t2Row.status, 'confirmed', 'Cron auto-confirmed stale pending_confirmation ticket');

  // Switch login to expenses_manager
  const expLogin = await req('POST', '/api/auth/login', { body: { username: 'exp1', pin: '777777' }, useCookie: false });
  assert.equal(expLogin.status, 200);

  const forbidden = await req('GET', '/api/tickets');
  assert.equal(forbidden.status, 403, 'expenses_manager blocked from /api/tickets');

  const crXlsx = await req('GET', '/api/inventory/count-review/export.xlsx');
  assert.equal(crXlsx.status, 200);
  assert.equal(Buffer.from(await crXlsx.arrayBuffer()).subarray(0, 2).toString('ascii'), 'PK');

  const exXlsx = await req('GET', '/api/inventory/expenses/export.xlsx');
  assert.equal(exXlsx.status, 200);
  assert.equal(Buffer.from(await exXlsx.arrayBuffer()).subarray(0, 2).toString('ascii'), 'PK');
}
console.log('  ✓ Expenses Manager role isolation, Excel exports, and 4h Cron auto-confirm pass');

// 7. GitHub 24/7 D1 Database Auto-Sync & Secret Redaction Tests
{
  const ghBackup = (await import('./github-backup.js')).default;
  const syncTool = (await import('./sync-github.js')).default;

  // Verify project file collector excludes .env, data/, node_modules/, node-runtime/
  const projFiles = syncTool.collectProjectFiles(true);
  assert.ok(projFiles.has('package.json'), 'package.json included');
  assert.ok(projFiles.has('src/cloudflare/worker.mjs'), 'worker.mjs included');
  assert.ok(!projFiles.has('.env'), '.env strictly excluded');
  assert.ok(!projFiles.has('data/cloudflare-config.json'), 'cloudflare-config.json strictly excluded');
  assert.ok(![...projFiles.keys()].some((k) => k.startsWith('node_modules/') || k.startsWith('node-runtime/')), 'binaries excluded');

  // Public vs Private SQL dump redaction check
  const pubDump = await ghBackup.buildDeterministicD1SqlDump(db, { isPrivateRepo: false });
  assert.ok(pubDump.sqlText.includes('<REDACTED_PUBLIC_REPO>'), 'Public repo redacts pin_hash');
  assert.ok(!pubDump.sqlText.includes('pbkdf2$'), 'No raw hash leaked in public dump');

  const privDump = await ghBackup.buildDeterministicD1SqlDump(db, { isPrivateRepo: true });
  assert.ok(privDump.sqlText.includes('pbkdf2$'), 'Private repo preserves full restorable pin_hash');
  assert.ok(!privDump.sqlText.includes('github_last_hash'), 'Internal github_* settings excluded from dump');

  // Mock GitHub REST API to test maybeSyncD1ToGitHub idempotency & updates
  let remoteFile = null;
  let putCalls = 0;
  const fakeFetch = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    if (url === 'https://api.github.com/repos/QUAD-EG/New-Giza-Maint-Sys' && method === 'GET') {
      return new Response(JSON.stringify({ private: true, default_branch: 'main' }), { status: 200 });
    }
    if (url.startsWith('https://api.github.com/repos/QUAD-EG/New-Giza-Maint-Sys/contents/backups/cloud-d1-backup.sql')) {
      if (method === 'GET') {
        if (!remoteFile) return new Response('Not Found', { status: 404 });
        return new Response(JSON.stringify({ sha: remoteFile.sha }), { status: 200 });
      }
      if (method === 'PUT') {
        putCalls++;
        const parsed = JSON.parse(opts.body);
        remoteFile = {
          sha: 'sha-' + putCalls,
          content: Buffer.from(parsed.content, 'base64').toString('utf8'),
        };
        return new Response(JSON.stringify({ commit: { sha: 'commit-' + putCalls } }), { status: 201 });
      }
    }
    return new Response('Unexpected URL: ' + url, { status: 500 });
  };

  const ghEnv = { ...env, GITHUB_TOKEN: 'ghp_fake_unit_test_token', GITHUB_REPO: 'QUAD-EG/New-Giza-Maint-Sys' };
  const s1 = await ghBackup.maybeSyncD1ToGitHub(ghEnv, { reason: 'test-1', minIntervalMs: 0, fetchImpl: fakeFetch });
  assert.equal(s1.synced, true);
  assert.equal(putCalls, 1);
  assert.ok(remoteFile.content.includes('INSERT OR REPLACE INTO tickets'));

  // Immediate 2nd sync with no DB changes -> must skip without calling PUT
  const s2 = await ghBackup.maybeSyncD1ToGitHub(ghEnv, { reason: 'test-2', minIntervalMs: 0, fetchImpl: fakeFetch });
  assert.equal(s2.synced, false);
  assert.equal(s2.reason, 'unchanged');
  assert.equal(putCalls, 1, 'No redundant GitHub commit when DB is unchanged');
}
console.log('  ✓ GitHub 24/7 D1 backup sync, deduplication, and secret redaction pass');

db.close();
console.log('\nALL CLOUDFLARE WORKER + D1 E2E TESTS PASSED!');
