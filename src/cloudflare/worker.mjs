// Cloudflare Workers + D1 (Cloud SQLite) Backend for FM Maintenance Ticket System
// Runs 24/7 on Cloudflare's Free Tier (no credit card, PC can be turned off).

import nodeCrypto from 'node:crypto';
import helpers from './helpers.js';
import ghBackup from './github-backup.js';
import gdBackup from './gdrive-backup.js';

const { DEFAULT_GITHUB_REPO, maybeSyncD1ToGitHub } = ghBackup;

const {
  randomHex,
  hashPin,
  verifyPin,
  signSid,
  unsignSid,
  parseCookies,
  serializeCookie,
  generateQrPng,
  buildTableXlsx,
  buildEquipmentGroupsXlsx,
  sendWebPush,
} = helpers;

const ROLES = ['manager', 'technician', 'supervisor', 'requester', 'expenses_manager', 'ops_manager', 'ops_supervisor'];
const WHATSAPP_ROLES = ['manager'];
// ops_manager manages these roles only; ops_supervisor manages requesters only; manager manages all
const OPS_MANAGEABLE_ROLES = ['ops_manager', 'ops_supervisor', 'requester', 'expenses_manager'];
const canManageRole = (user, role) => user.role === 'manager'
  || (user.role === 'ops_supervisor' ? role === 'requester' : OPS_MANAGEABLE_ROLES.includes(role));
const INVENTORY_UNITS = ['عدد', 'كيلو', 'علبة', 'كرتونة'];
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

const ROLE_DEFAULT_GROUPS = {
  manager: 'جروب صيانه الجولف 🛠️🧰',
  technician: 'جروب صيانه الجولف 🛠️🧰',
  supervisor: 'جروب صيانه الجولف 🛠️🧰',
  requester: '🆘️ Maintenance',
  expenses_manager: null,
  ops_manager: null,
  ops_supervisor: null,
};

function defaultGroupForRole(role) {
  return Object.prototype.hasOwnProperty.call(ROLE_DEFAULT_GROUPS, role) ? ROLE_DEFAULT_GROUPS[role] : null;
}

function isUnconfiguredGroup(value) {
  const v = String(value ?? '').trim();
  return v === '' || v === 'صيانة المطاعم' || v === ROLE_DEFAULT_GROUPS.manager || v === ROLE_DEFAULT_GROUPS.requester;
}

const VALID_TICKET_STATUSES = new Set([
  'new', 'assigned', 'in_progress', 'awaiting_part', 'pending_confirmation', 'confirmed', 'false_alarm',
]);
const ALLOWED_TRANSITIONS = {
  new: ['assigned', 'in_progress', 'awaiting_part', 'false_alarm'],
  assigned: ['in_progress', 'awaiting_part', 'new', 'false_alarm'],
  in_progress: ['pending_confirmation', 'awaiting_part', 'new', 'false_alarm'],
  awaiting_part: ['new', 'in_progress', 'false_alarm'],
  pending_confirmation: ['confirmed', 'in_progress', 'new', 'false_alarm'],
  confirmed: ['new'],
  false_alarm: ['new'],
};

const EXPENSES_MANAGER_ALLOW = new Set([
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'GET /api/auth/me',
  'GET /api/inventory/count-review',
  'GET /api/inventory/count-review/export.xlsx',
  'GET /api/inventory/count-export.xlsx',
  'GET /api/inventory/expenses/export.xlsx',
  'GET /api/inventory/issues/export.xlsx',
  'GET /api/settings',
  'POST /api/me/change-pin',
  'PUT /api/me/change-pin',
]);

const SETTINGS_KEYS = new Set(['base_url', 'whatsapp_group', 'oee_planned_hours', 'oee_days_per_month']);
const REMEMBER_MS = 90 * 24 * 60 * 60 * 1000;
const SESSION_MS = 12 * 60 * 60 * 1000;

/* ---------------- Timer-free Rate Limiters & LoginGuard (Isolate-safe) ---------------- */

const loginMap = new Map();
const publicHits = { windowAt: 0, map: new Map() };
const ticketHits = { windowAt: 0, map: new Map() };

function checkRateWindow(bucket, key, maxHits, windowMs, now = Date.now()) {
  if (now - bucket.windowAt >= windowMs) {
    bucket.windowAt = now;
    bucket.map.clear();
  }
  const n = (bucket.map.get(key) || 0) + 1;
  bucket.map.set(key, n);
  return n <= maxHits;
}

function loginKeys(ip, username) {
  const u = String(username || '').trim().toLowerCase();
  return { ip: `ip:${ip}`, user: `user:${u}`, pair: `pair:${ip}|${u}` };
}

function isLoginBlocked(key, now = Date.now()) {
  const s = loginMap.get(key);
  return !!s && !!s.blockedUntil && now < s.blockedUntil;
}

function recordLoginFailure(key, now = Date.now()) {
  if (loginMap.size > 500) {
    const firstKey = loginMap.keys().next().value;
    if (firstKey) loginMap.delete(firstKey);
  }
  let s = loginMap.get(key);
  if (!s || now - s.lastAt > 3600000 || (s.blockedUntil && now >= s.blockedUntil)) {
    s = { count: 0, firstAt: now, lastAt: now, blockedUntil: 0, total: s ? s.total : 0 };
    loginMap.set(key, s);
  }
  if (now - s.firstAt > 60000) { s.count = 0; s.firstAt = now; }
  s.count++;
  s.total++;
  s.lastAt = now;
  if (s.count >= 5) {
    s.blockedUntil = now + 15 * 60 * 1000;
    s.count = 0;
    s.firstAt = now;
  }
}

function clearLoginKey(key, now = Date.now()) {
  const s = loginMap.get(key);
  if (!s) return;
  s.count = 0;
  s.firstAt = now;
  s.blockedUntil = 0;
  s.lastAt = now;
}

/* ---------------- Security Headers & Response Builders ---------------- */

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: mediastream:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
  'X-Permitted-Cross-Domain-Policies': 'none',
};

function withSecHeaders(extra = {}, isApi = true) {
  const h = new Headers(BASE_SECURITY_HEADERS);
  if (isApi) h.set('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null) h.set(k, v);
  }
  return h;
}

function jsonOk(data = {}, extraHeaders = {}) {
  const headers = withSecHeaders({ 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders }, true);
  return new Response(JSON.stringify({ ok: true, ...data }), { status: 200, headers });
}

function jsonFail(code, errorMsg, extraHeaders = {}) {
  const headers = withSecHeaders({ 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders }, true);
  return new Response(JSON.stringify({ ok: false, error: errorMsg }), { status: code, headers });
}

/* ---------------- Database & D1 Helpers ---------------- */

async function getSetting(db, key, fallback = '') {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return row && row.value !== null && row.value !== undefined ? String(row.value) : fallback;
}

async function setSettingValue(db, key, value) {
  await db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).bind(key, String(value)).run();
}

function isLanOrLocalUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return true;
  try {
    const u = new URL(s);
    const h = u.hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' ||
      /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
  } catch (_) {
    return true;
  }
}

// Rebuild users with the new role CHECK (mirrors migrate-ops-roles.sql); child data saved/restored because DROP fires FK actions.
const USERS_OPS_ROLES_MIGRATION = [
  `PRAGMA defer_foreign_keys = on`,
  `DROP TABLE IF EXISTS users_new`,
  `DROP TABLE IF EXISTS _mig_tickets`,
  `DROP TABLE IF EXISTS _mig_notifications`,
  `DROP TABLE IF EXISTS _mig_push`,
  `CREATE TABLE users_new (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL,
  username         TEXT NOT NULL UNIQUE,
  pin_hash         TEXT NOT NULL,
  role             TEXT NOT NULL CHECK(role IN ('manager','technician','supervisor','requester','expenses_manager','ops_manager','ops_supervisor')),
  branch_id        INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  full_name        TEXT,
  phone            TEXT,
  job_title        TEXT,
  profile_complete INTEGER NOT NULL DEFAULT 0,
  active           INTEGER NOT NULL DEFAULT 1,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
)`,
  `INSERT INTO users_new (id, name, username, pin_hash, role, branch_id, full_name, phone, job_title, profile_complete, active, created_at)
  SELECT id, name, username, pin_hash, role, branch_id, full_name, phone, job_title, profile_complete, active, created_at FROM users`,
  `CREATE TABLE _mig_tickets AS SELECT id, assigned_to, requester_user_id FROM tickets WHERE assigned_to IS NOT NULL OR requester_user_id IS NOT NULL`,
  `CREATE TABLE _mig_notifications AS SELECT * FROM notifications`,
  `CREATE TABLE _mig_push AS SELECT * FROM push_subscriptions`,
  `DROP TABLE users`,
  `ALTER TABLE users_new RENAME TO users`,
  `UPDATE tickets SET
  assigned_to = (SELECT m.assigned_to FROM _mig_tickets m WHERE m.id = tickets.id),
  requester_user_id = (SELECT m.requester_user_id FROM _mig_tickets m WHERE m.id = tickets.id)
  WHERE id IN (SELECT id FROM _mig_tickets)`,
  `INSERT OR REPLACE INTO notifications SELECT * FROM _mig_notifications`,
  `INSERT OR REPLACE INTO push_subscriptions SELECT * FROM _mig_push`,
  `DROP TABLE _mig_tickets`,
  `DROP TABLE _mig_notifications`,
  `DROP TABLE _mig_push`,
];

async function migrateUsersOpsRoles(db) {
  const row = await db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").first();
  if (!row || !row.sql || String(row.sql).includes("'ops_manager'")) return;
  try {
    await db.batch(USERS_OPS_ROLES_MIGRATION.map((s) => db.prepare(s)));
  } catch (e) {
    console.error('users ops-roles migration failed:', e && e.message);
  }
}

let bootChecked = false;
async function ensureBootstrapped(env, origin) {
  const db = env.DB;
  if (!bootChecked) {
    await migrateUsersOpsRoles(db);
    const countRow = await db.prepare('SELECT COUNT(*) AS n FROM users').first();
    const count = Number(countRow && countRow.n) || 0;
    if (count === 0) {
      const demo = String(env.DEMO || '') === '1';
      const allowDefault = demo || /^(1|true)$/i.test(String(env.ALLOW_DEFAULT_ADMIN_PIN || ''));
      const rawPin = String(env.ADMIN_PIN || (demo ? '1234' : '')).trim();
      if (rawPin && (rawPin !== '1234' || allowDefault) && (rawPin === '1234' || (rawPin.length >= 6 && rawPin.length <= 128))) {
        const pinHash = await hashPin(rawPin);
        await db.prepare(
          `INSERT INTO users (name, username, pin_hash, role, full_name, phone, job_title, profile_complete)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
        ).bind('مدير الصيانة', 'admin', pinHash, 'manager', 'مدير الصيانة', '0100000000', 'مدير صيانة').run();
      }
    }

    const desiredBase = String(env.BASE_URL || origin || '').replace(/\/$/, '');
    const defaults = [
      ['whatsapp_group', env.WHATSAPP_GROUP_NAME || ROLE_DEFAULT_GROUPS.manager],
      ['base_url', desiredBase],
      ['oee_planned_hours', '15'],
      ['oee_days_per_month', '30'],
    ];
    for (const [k, v] of defaults) {
      await db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').bind(k, String(v)).run();
    }

    // If base_url in DB is still an old LAN IP (e.g. migrated from office PC), auto-update to cloud HTTPS origin.
    const currentBase = await getSetting(db, 'base_url', '');
    if (desiredBase && !isLanOrLocalUrl(desiredBase) && isLanOrLocalUrl(currentBase)) {
      await setSettingValue(db, 'base_url', desiredBase);
    }
    bootChecked = true;
  }
}

async function autoConfirmStaleTickets(db) {
  const r = await db.prepare(`
    UPDATE tickets
       SET status = 'confirmed', confirmed_at = datetime('now')
     WHERE status = 'pending_confirmation'
       AND closed_at IS NOT NULL
       AND closed_at <= datetime('now', '-4 hours')
  `).run();
  return Number(r && r.meta && r.meta.changes) || 0;
}

async function markGithubPending(db) {
  await db.prepare(
    "INSERT INTO settings (key, value) VALUES ('github_pending', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
  ).run();
}

async function effectiveBaseUrl(db, env, origin) {
  const saved = (await getSetting(db, 'base_url', '')).replace(/\/$/, '');
  if (saved && !isLanOrLocalUrl(saved)) return saved;
  return String(env.BASE_URL || origin || saved).replace(/\/$/, '');
}

async function notifyUsers(db, ids, title, body, link, type = 'info') {
  const seen = new Set();
  const stmts = [];
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    stmts.push(
      db.prepare('INSERT INTO notifications (user_id, title, body, link, type) VALUES (?,?,?,?,?)')
        .bind(id, title, body, link || null, type)
    );
  }
  if (stmts.length) await db.batch(stmts);
}

async function notifyRole(db, role, title, body, link, type = 'info') {
  const { results } = await db.prepare('SELECT id FROM users WHERE role = ? AND active = 1').bind(role).all();
  await notifyUsers(db, (results || []).map((r) => r.id), title, body, link, type);
}

async function fullTicket(db, id, includePrivate = true) {
  const t = await db.prepare(`
    SELECT t.*, b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name, e.model AS equipment_model,
           e.asset_code AS asset_code, e.serial AS serial, e.location AS location,
           u.name AS technician_name
    FROM tickets t
    JOIN branches b ON b.id = t.branch_id
    LEFT JOIN equipment e ON e.id = t.equipment_id
    LEFT JOIN users u ON u.id = t.assigned_to
    WHERE t.id = ?
  `).bind(id).first();
  if (!t) return null;
  const actionsRes = await db.prepare('SELECT * FROM ticket_actions WHERE ticket_id = ? ORDER BY id').bind(id).all();
  const partsRes = await db.prepare('SELECT * FROM spare_parts WHERE ticket_id = ? ORDER BY id').bind(id).all();
  t.actions = actionsRes.results || [];
  t.parts = partsRes.results || [];
  if (!includePrivate) {
    delete t.confirm_token;
    delete t.requester_key;
    delete t.requester_phone;
  }
  return t;
}

function buildWhatsappMessage(t, kind, base) {
  const url = `${base}/t/track?code=${encodeURIComponent(t.code)}`;
  const confirmUrl = `${base}/t/confirm?token=${t.confirm_token}`;
  const head = {
    new: `🔧 *بلاغ صيانة جديد* — ${t.code}`,
    closed: `🛠️ *تم تنفيذ الصيانة — بانتظار التأكيد* — ${t.code}`,
    confirmed: `✅ *تم تأكيد اتمام الصيانة* — ${t.code}`,
    rejected: `↩️ *تم رفض الصيانة وإعادة فتح الطلب* — ${t.code}`,
    false_alarm: `⚠️ *البلاغ إشعار خاطيء (لا يوجد عطل)* — ${t.code}`,
    awaiting_part: `⏸️ *الصيانة متوقفة لطلب قطعة غيار* — ${t.code}`,
  }[kind] || `🔧 *تحديث على طلب الصيانة* — ${t.code}`;

  const lines = [
    head,
    '',
    `📍 الفرع: ${t.branch_name || '-'}`,
    `🖥️ المعدة: ${t.general_cause ? 'مشكلة عامة — ' + t.general_cause : (t.equipment_name || '-')}${t.asset_code ? ` (${t.asset_code})` : ''}`,
    `📌 الموقع: ${t.location || '-'}`,
    `⚠️ نوع الصيانة: ${t.maintenance_type || '-'}`,
    `🕐 وقت الطلب: ${String(t.created_at || '').replace(' ', ' — ')}`,
    `👤 مقدم الطلب: ${t.requester_name || '-'}${t.requester_role ? ` (${t.requester_role})` : ''}`,
    '',
    `📝 الأعراض: ${t.symptoms || '-'}`,
  ];
  if (t.fault_description) lines.push(`📄 تفاصيل إضافية: ${t.fault_description}`);
  if (kind === 'closed') {
    lines.push('', `🔧 الإجراءات: ${t.resolution_note || '-'}`);
    if (t.technician_name) lines.push(`👷 الفني: ${t.technician_name}`);
    lines.push('', `للتأكيد أو الاعتراض: ${confirmUrl}`);
  }
  lines.push('', `🔗 متابعة التذكرة: ${url}`);
  return lines.join('\n');
}

async function generateTicketCode(db) {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const prefix = `MT-${ymd}-`;
  for (let i = 0; i < 20; i++) {
    const code = prefix + randomHex(3).toUpperCase();
    const exists = await db.prepare('SELECT 1 AS ok FROM tickets WHERE code = ?').bind(code).first();
    if (!exists) return code;
  }
  throw new Error('تعذر توليد كود طلب فريد');
}

async function nextBranchCode(db) {
  let max = 0;
  const { results } = await db.prepare("SELECT code FROM branches WHERE code LIKE 'BR-%'").all();
  for (const r of (results || [])) {
    const m = /^BR-(\d+)$/.exec(String(r.code || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return 'BR-' + String(max + 1).padStart(3, '0');
}

async function nextAssetCode(db, branchId) {
  const branch = branchId == null ? null : await db.prepare('SELECT code FROM branches WHERE id=?').bind(branchId).first();
  const fallback = branchId == null ? 'GEN' : `B${branchId}`;
  const raw = String(branch && branch.code ? branch.code : fallback)
    .trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || fallback;
  const prefix = `AST-${raw}-`;
  const { results } = await db.prepare('SELECT asset_code FROM equipment WHERE asset_code LIKE ?').bind(prefix + '%').all();
  const used = new Set((results || []).map((r) => String(r.asset_code || '')));
  let seq = 1;
  for (const code of used) {
    const match = code.slice(prefix.length).match(/^(\d+)$/);
    if (match) seq = Math.max(seq, Number(match[1]) + 1);
  }
  let code = prefix + String(seq).padStart(3, '0');
  while (used.has(code)) { seq++; code = prefix + String(seq).padStart(3, '0'); }
  return code;
}

function validQty(raw, { integer = true, max = 100000 } = {}) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > max || (integer && !Number.isInteger(n))) return null;
  return n;
}

function validPinValue(raw, env) {
  const pin = String(raw ?? '');
  const demo = String(env.DEMO || '') === '1';
  const allowDefault = demo || /^(1|true)$/i.test(String(env.ALLOW_DEFAULT_ADMIN_PIN || ''));
  if (pin === '1234' && allowDefault) return { ok: true, pin };
  if (pin === '1234' && !allowDefault) return { ok: false, error: 'الرقم السري الافتراضي 1234 ممنوع في الوضع الحقيقي' };
  if (pin.length < 6 || pin.length > 128) return { ok: false, error: 'الرقم السري يجب أن يكون بين 6 و128 حرفاً' };
  return { ok: true, pin };
}

function validPushEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  let u;
  try { u = new URL(endpoint); } catch (_) { return false; }
  if (u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  if (['localhost', '0.0.0.0', '::1'].includes(h)) return false;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h) || h.startsWith('[')) return false;
  return ['.googleapis.com', '.push.services.mozilla.com', '.notify.windows.com', '.push.apple.com']
    .some((s) => h.endsWith(s));
}

async function notifyPushAll(db, env, title, body, url, opts = {}) {
  const pub = String(env.VAPID_PUBLIC_KEY || '').trim();
  const priv = String(env.VAPID_PRIVATE_KEY || '').trim();
  if (!pub || !priv) return { sent: 0, failed: 0 };
  const roles = Array.isArray(opts.roles) && opts.roles.length ? opts.roles : ['manager', 'technician', 'supervisor'];
  const branchId = opts.branchId;
  const { results } = await db.prepare(`
    SELECT ps.id, ps.endpoint, ps.subscription, u.role, u.branch_id
    FROM push_subscriptions ps JOIN users u ON u.id = ps.user_id WHERE u.active = 1
  `).all();
  const subs = (results || []).filter((s) => roles.includes(s.role) &&
    (branchId == null || s.role === 'manager' || s.branch_id == null || String(s.branch_id) === String(branchId)));
  if (!subs.length) return { sent: 0, failed: 0 };
  const payload = JSON.stringify({ title, body, url: url || '/', tag: 'maint-' + Date.now() });
  const vapid = {
    publicKey: pub,
    privateKey: priv,
    subject: String(env.VAPID_SUBJECT || 'mailto:admin@example.com'),
  };
  let sent = 0;
  await Promise.allSettled(subs.map(async (s) => {
    try {
      const subObj = JSON.parse(s.subscription);
      const r = await sendWebPush(subObj, payload, vapid);
      if (r.ok) { sent++; return; }
      if (r.status === 404 || r.status === 410) {
        await db.prepare('DELETE FROM push_subscriptions WHERE id=?').bind(s.id).run();
      }
    } catch (_) {}
  }));
  return { sent, failed: subs.length - sent };
}

/* ---------------- Session Loading & CSRF ---------------- */

async function loadSession(request, db, secret) {
  const cookies = parseCookies(request.headers.get('Cookie') || '');
  const sid = unsignSid(cookies['maint.sid'], secret);
  if (!sid) return { sid: null, user: null };
  const row = await db.prepare('SELECT sess, expires FROM sessions WHERE sid = ?').bind(sid).first();
  if (!row) return { sid: null, user: null };
  if (Number(row.expires) <= Date.now()) {
    await db.prepare('DELETE FROM sessions WHERE sid = ?').bind(sid).run();
    return { sid: null, user: null };
  }
  let parsed;
  try { parsed = JSON.parse(row.sess); } catch (_) { return { sid: null, user: null }; }
  if (!parsed || !parsed.user || !parsed.user.id) return { sid, user: null };

  const fresh = await db.prepare(
    `SELECT id, name, username, role, branch_id, active, full_name, phone, job_title, profile_complete
     FROM users WHERE id = ?`
  ).bind(parsed.user.id).first();

  if (!fresh || !Number(fresh.active)) {
    await db.prepare('DELETE FROM sessions WHERE sid = ?').bind(sid).run();
    return { sid: null, user: null };
  }
  return {
    sid,
    user: {
      id: fresh.id,
      name: fresh.name,
      username: fresh.username,
      role: fresh.role,
      branch_id: fresh.branch_id,
      full_name: fresh.full_name,
      phone: fresh.phone,
      job_title: fresh.job_title,
      profile_complete: !!fresh.profile_complete,
    },
  };
}

async function destroyUserSessions(db, userId, exceptSid = null) {
  const { results } = await db.prepare('SELECT sid, sess FROM sessions').all();
  const stmts = [];
  for (const r of (results || [])) {
    if (exceptSid && r.sid === exceptSid) continue;
    try {
      const p = JSON.parse(r.sess);
      if (p && p.user && String(p.user.id) === String(userId)) {
        stmts.push(db.prepare('DELETE FROM sessions WHERE sid = ?').bind(r.sid));
      }
    } catch (_) {}
  }
  if (stmts.length) await db.batch(stmts);
}

function sameSiteRequest(request, reqUrl, configuredBase) {
  const host = reqUrl.host;
  const check = (val) => {
    try {
      const u = new URL(val);
      if (u.host === host) return true;
      if (configuredBase) return u.host === new URL(configuredBase).host;
      return false;
    } catch (_) { return false; }
  };
  const origin = request.headers.get('Origin');
  if (origin) return check(origin);
  const referer = request.headers.get('Referer');
  if (referer) return check(referer);
  return false;
}

function cloudWaStatus(user, groupName) {
  return {
    userId: user ? user.id : null,
    clientId: user ? `cloud-user-${user.id}` : '',
    enabled: false,
    connected: false,
    initializing: false,
    qrReady: false,
    groupName: groupName || '',
    queued: 0,
    groupId: null,
    lastError: null,
    lastProbe: null,
    lastCode: null,
    qrGeneratedAt: null,
    qrAgeMs: null,
    qrFingerprint: null,
    lastAuthAt: null,
    lastScanAt: null,
    lastReadyAt: null,
    timeline: [{ name: 'cloud-mode', at: new Date().toISOString(), detail: 'الإرسال بنقرة واحدة عبر واتساب + إشعارات الجهاز (Web Push)' }],
    reconnectAttempts: 0,
  };
}

/* ---------------- Main Request Router ---------------- */

async function handleApi(request, env, ctx, reqUrl) {
  const db = env.DB;
  const method = request.method.toUpperCase();
  const pathname = reqUrl.pathname;
  const origin = `${reqUrl.protocol}//${reqUrl.host}`;
  const isHttps = reqUrl.protocol === 'https:';
  const secret = String(env.SESSION_SECRET || 'cf-default-fallback-please-set-session-secret-32chars');
  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || '127.0.0.1';

  await ensureBootstrapped(env, origin);
  const baseUrl = await effectiveBaseUrl(db, env, origin);

  // CSRF Origin/Referer check on state-changing requests carrying cookies
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && request.headers.get('Cookie')) {
    if (!sameSiteRequest(request, reqUrl, baseUrl)) {
      return jsonFail(403, 'طلب من مصدر غير مسموح');
    }
  }

  // Public rate limit
  if (pathname.startsWith('/api/public')) {
    if (!checkRateWindow(publicHits, ip, 240, 60000)) {
      return jsonFail(429, 'طلبات كثيرة — حاول بعد قليل');
    }
  }

  const sess = await loadSession(request, db, secret);
  const user = sess.user;

  // Expenses Manager strict whitelist
  if (user && user.role === 'expenses_manager') {
    if (!EXPENSES_MANAGER_ALLOW.has(`${method} ${pathname}`)) {
      return jsonFail(403, 'ليست لديك صلاحية');
    }
  }

  const readJson = async () => {
    const ct = request.headers.get('Content-Type') || '';
    if (!ct.includes('application/json')) {
      try { return await request.json(); } catch (_) { return {}; }
    }
    return await request.json();
  };

  const requireAuth = () => (user ? null : jsonFail(401, 'تسجيل الدخول مطلوب أولاً'));
  const requireRole = (...roles) => {
    if (!user) return jsonFail(401, 'تسجيل الدخول مطلوب');
    if (!roles.includes(user.role)) return jsonFail(403, 'ليست لديك صلاحية');
    return null;
  };

  let m;

  /* ---------- Auth ---------- */
  if (method === 'POST' && pathname === '/api/auth/login') {
    let body;
    try { body = await readJson(); } catch (_) { return jsonFail(400, 'صيغة الطلب غير صحيحة'); }
    const { username, pin, remember } = body || {};
    if (!username || !pin) return jsonFail(400, 'اسم المستخدم والرقم السري مطلوبان');
    const uname = String(username).trim();
    const keys = loginKeys(ip, uname);
    if (isLoginBlocked(keys.ip) || isLoginBlocked(keys.pair)) {
      return jsonFail(429, 'محاولات دخول كثيرة — حاول بعد 15 دقيقة');
    }
    const u = await db.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?) AND active = 1').bind(uname).first();
    const check = u ? await verifyPin(String(pin), u.pin_hash) : { valid: false, needsUpgrade: false };
    if (!check.valid) {
      recordLoginFailure(keys.ip);
      recordLoginFailure(keys.pair);
      recordLoginFailure(keys.user);
      return jsonFail(401, 'بيانات الدخول غير صحيحة');
    }
    clearLoginKey(keys.ip);
    clearLoginKey(keys.pair);

    // Upgrade legacy bcrypt hash to fast WebCrypto PBKDF2 hash transparently
    if (check.needsUpgrade) {
      const upgraded = await hashPin(String(pin));
      await db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').bind(upgraded, u.id).run();
    }

    if (sess.sid) await db.prepare('DELETE FROM sessions WHERE sid = ?').bind(sess.sid).run();
    const newSid = randomHex(24);
    const rememberFlag = remember === true || remember === 'on' || remember === '1';
    const ttlMs = rememberFlag ? REMEMBER_MS : SESSION_MS;
    const expires = Date.now() + ttlMs;
    const sessUser = {
      id: u.id, name: u.name, username: u.username, role: u.role, branch_id: u.branch_id,
      full_name: u.full_name, phone: u.phone, job_title: u.job_title,
      profile_complete: !!u.profile_complete,
    };
    await db.prepare('INSERT INTO sessions (sid, sess, expires) VALUES (?,?,?)')
      .bind(newSid, JSON.stringify({ user: sessUser, cookie: { expires: new Date(expires).toISOString() } }), expires)
      .run();

    const setCookie = serializeCookie('maint.sid', 's:' + signSid(newSid, secret), {
      maxAgeMs: ttlMs,
      secure: isHttps,
      httpOnly: true,
      sameSite: 'Strict',
    });
    return jsonOk({ user: sessUser }, { 'Set-Cookie': setCookie });
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    if (sess.sid) await db.prepare('DELETE FROM sessions WHERE sid = ?').bind(sess.sid).run();
    const clearCookie = serializeCookie('maint.sid', '', { maxAgeMs: 0, secure: isHttps, httpOnly: true, sameSite: 'Strict' });
    return jsonOk({}, { 'Set-Cookie': clearCookie });
  }

  if (method === 'GET' && pathname === '/api/auth/me') {
    return jsonOk({ user: user || null, demo: String(env.DEMO || '') === '1' });
  }

  if ((method === 'POST' || method === 'PUT') && pathname === '/api/me/change-pin') {
    const deny = requireAuth(); if (deny) return deny;
    const body = await readJson();
    const current = String(body?.current_pin || '');
    const pv = validPinValue(body?.new_pin, env);
    if (!pv.ok) return jsonFail(400, pv.error);
    const u = await db.prepare('SELECT pin_hash FROM users WHERE id=?').bind(user.id).first();
    const check = u ? await verifyPin(current, u.pin_hash) : { valid: false };
    if (!check.valid) return jsonFail(401, 'الرقم السري الحالي غير صحيح');
    const newHash = await hashPin(pv.pin);
    await db.prepare('UPDATE users SET pin_hash=? WHERE id=?').bind(newHash, user.id).run();
    await destroyUserSessions(db, user.id, sess.sid);
    return jsonOk();
  }

  if (method === 'POST' && pathname === '/api/me/profile') {
    const deny = requireAuth(); if (deny) return deny;
    const u = await db.prepare('SELECT * FROM users WHERE id=?').bind(user.id).first();
    if (u.profile_complete) return jsonFail(400, 'البيانات الشخصية محفوظة ولا يمكن تغييرها');
    const body = await readJson();
    const full_name = String(body?.full_name || '').trim();
    const phone = String(body?.phone || '').trim();
    const job_title = String(body?.job_title || '').trim();
    if (!full_name || !phone) return jsonFail(400, 'الاسم الكامل ورقم الهاتف مطلوبان');
    await db.prepare('UPDATE users SET full_name=?, phone=?, job_title=?, profile_complete=1, name=? WHERE id=?')
      .bind(full_name, phone, job_title, full_name, u.id).run();
    return jsonOk({
      user: { ...user, name: full_name, full_name, phone, job_title, profile_complete: true },
    });
  }

  /* ---------- Notifications & Web Push ---------- */
  if (method === 'GET' && pathname === '/api/notifications') {
    const deny = requireAuth(); if (deny) return deny;
    const { results } = await db.prepare(`
      SELECT id, title, body, link, type, read_at, created_at FROM notifications
      WHERE user_id = ? ORDER BY id DESC LIMIT 60
    `).bind(user.id).all();
    const unreadRow = await db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND read_at IS NULL').bind(user.id).first();
    return jsonOk({ notifications: results || [], unread: Number(unreadRow && unreadRow.n) || 0 });
  }

  if (method === 'POST' && pathname === '/api/notifications/read') {
    const deny = requireAuth(); if (deny) return deny;
    await db.prepare("UPDATE notifications SET read_at=datetime('now') WHERE user_id=? AND read_at IS NULL").bind(user.id).run();
    return jsonOk();
  }

  if (method === 'GET' && pathname === '/api/push/vapid-public-key') {
    const deny = requireAuth(); if (deny) return deny;
    const pub = String(env.VAPID_PUBLIC_KEY || '').trim();
    if (!pub) return jsonFail(500, 'مفاتيح Web Push غير مضبوطة في الإعدادات');
    return jsonOk({ publicKey: pub });
  }

  if (method === 'POST' && pathname === '/api/push/subscribe') {
    const deny = requireAuth(); if (deny) return deny;
    const body = await readJson();
    const sub = (body && body.subscription) ? body.subscription : body;
    const endpoint = sub && typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
    if (!validPushEndpoint(endpoint) || !sub.keys || typeof sub.keys.p256dh !== 'string' ||
        typeof sub.keys.auth !== 'string' || sub.keys.p256dh.length > 512 || sub.keys.auth.length > 512) {
      return jsonFail(400, 'بيانات الاشتراك غير صالحة');
    }
    await db.prepare(`
      INSERT INTO push_subscriptions (user_id, endpoint, subscription)
      VALUES (?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, subscription=excluded.subscription
    `).bind(user.id, endpoint, JSON.stringify({
      endpoint,
      keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
      expirationTime: sub.expirationTime || null,
    })).run();
    return jsonOk({ subscribed: true });
  }

  if (method === 'POST' && pathname === '/api/push/unsubscribe') {
    const deny = requireAuth(); if (deny) return deny;
    const body = await readJson();
    const endpoint = String((body && body.endpoint) || '').trim();
    if (endpoint) await db.prepare('DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?').bind(endpoint, user.id).run();
    else await db.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(user.id).run();
    return jsonOk({ subscribed: false });
  }

  /* ---------- Public Routes ---------- */
  if (method === 'GET' && pathname === '/api/public/branches') {
    const { results } = await db.prepare('SELECT id, name FROM branches ORDER BY name').all();
    return jsonOk({ branches: results || [] });
  }

  if (method === 'GET' && pathname === '/api/public/equipment') {
    const branch = reqUrl.searchParams.get('branch');
    let res;
    if (branch === 'general') {
      res = await db.prepare('SELECT id, branch_id, name, asset_code FROM equipment WHERE branch_id IS NULL AND branch_deleted = 0 ORDER BY name').all();
    } else if (branch && branch !== 'all') {
      res = await db.prepare('SELECT id, branch_id, name, asset_code FROM equipment WHERE branch_id = ? ORDER BY name').bind(branch).all();
    } else {
      res = await db.prepare('SELECT id, branch_id, name, asset_code FROM equipment ORDER BY name').all();
    }
    return jsonOk({ equipment: res.results || [] });
  }

  if (method === 'GET' && (m = /^\/api\/public\/equipment\/([^/]+)$/.exec(pathname))) {
    const tokenParam = decodeURIComponent(m[1]);
    const e = await db.prepare(`
      SELECT e.id, e.name, e.asset_code, e.location, b.id AS branch_id,
             CASE WHEN e.branch_deleted = 1 THEN 'N/A' ELSE COALESCE(b.name, 'عام') END AS branch_name
      FROM equipment e LEFT JOIN branches b ON b.id = e.branch_id WHERE e.qr_token = ?
    `).bind(tokenParam).first();
    if (!e) return jsonFail(404, 'المعدة غير موجودة — تأكد من صحة الملصق');
    return jsonOk({ equipment: e });
  }

  if (method === 'GET' && pathname === '/api/public/my-tickets') {
    await autoConfirmStaleTickets(db);
    const key = String(request.headers.get('X-Requester-Key') || reqUrl.searchParams.get('key') || '').trim();
    if (!/^[0-9a-f]{36}$/i.test(key)) return jsonFail(400, 'مفتاح الطلبات غير صالح');
    const { results } = await db.prepare(`
      SELECT t.id, t.code, t.status, t.symptoms, t.maintenance_type, t.created_at, t.resolution_note,
             t.rejection_reason, t.general_cause, b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name, e.asset_code
      FROM tickets t JOIN branches b ON b.id=t.branch_id LEFT JOIN equipment e ON e.id=t.equipment_id
      WHERE t.requester_key = ? ORDER BY t.id DESC
    `).bind(key).all();
    return jsonOk({ tickets: results || [] });
  }

  if (method === 'GET' && (m = /^\/api\/public\/tickets\/confirm\/([^/]+)$/.exec(pathname))) {
    await autoConfirmStaleTickets(db);
    const tok = decodeURIComponent(m[1]);
    const t = await db.prepare(`
      SELECT t.code, t.symptoms, t.maintenance_type, t.status, t.created_at, t.resolution_note, t.general_cause,
             b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name, e.asset_code
      FROM tickets t LEFT JOIN branches b ON b.id = t.branch_id LEFT JOIN equipment e ON e.id = t.equipment_id
      WHERE t.confirm_token = ?
    `).bind(tok).first();
    if (!t) return jsonFail(404, 'الطلب غير موجود');
    return jsonOk({ ticket: t });
  }

  if (method === 'POST' && (m = /^\/api\/public\/tickets\/confirm\/([^/]+)$/.exec(pathname))) {
    const tok = decodeURIComponent(m[1]);
    const t = await db.prepare('SELECT * FROM tickets WHERE confirm_token = ?').bind(tok).first();
    if (!t) return jsonFail(404, 'الطلب غير موجود');
    if (t.status === 'confirmed') {
      const manual = await db.prepare("SELECT 1 AS ok FROM ticket_actions WHERE ticket_id=? AND action='confirmed'").bind(t.id).first();
      if (!manual) return jsonOk({ message: 'تم تأكيد الصيانة بالفعل' });
    }
    if (t.status !== 'pending_confirmation') return jsonFail(400, 'الطلب ليس في انتظار التأكيد حالياً');
    const body = await readJson();
    const action = body?.action;
    if (action === 'confirm') {
      await db.batch([
        db.prepare("UPDATE tickets SET status='confirmed', confirmed_at=datetime('now'), rejection_reason=NULL WHERE id=?").bind(t.id),
        db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)').bind(t.id, 'confirmed', 'مقدم الطلب', 'تم تأكيد اتمام الصيانة'),
      ]);
      await notifyRole(db, 'manager', '✅ تم تأكيد الصيانة', `${t.code} — اكتمل الطلب`, `/?page=ticket&id=${t.id}`, 'confirmed');
      await notifyRole(db, 'technician', '✅ تم تأكيد الصيانة', `${t.code} — اكتمل الطلب`, `/?page=ticket&id=${t.id}`, 'confirmed');
    } else if (action === 'reject') {
      const reason = String(body?.reason || '').trim().slice(0, 1000);
      if (!reason) return jsonFail(400, 'يرجى ذكر سبب الاعتراض');
      await db.batch([
        db.prepare("UPDATE tickets SET status='in_progress', rejection_reason=? WHERE id=?").bind(reason, t.id),
        db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)').bind(t.id, 'rejected', 'مقدم الطلب', `اعتراض: ${reason}`),
      ]);
      await notifyRole(db, 'manager', '↩️ اعتراض على الصيانة', `${t.code} — ${reason}`, `/?page=ticket&id=${t.id}`, 'rejected');
      await notifyRole(db, 'technician', '↩️ اعتراض على الصيانة', `${t.code} — ${reason}`, `/?page=ticket&id=${t.id}`, 'rejected');
    } else {
      return jsonFail(400, 'إجراء غير صالح');
    }
    return jsonOk();
  }

  if (method === 'GET' && (m = /^\/api\/public\/tickets\/track\/([^/]+)$/.exec(pathname))) {
    await autoConfirmStaleTickets(db);
    const code = decodeURIComponent(m[1]);
    const t = await db.prepare(`
      SELECT t.code, t.status, t.created_at, t.symptoms, t.maintenance_type, t.general_cause,
             b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name, e.asset_code
      FROM tickets t LEFT JOIN branches b ON b.id = t.branch_id LEFT JOIN equipment e ON e.id = t.equipment_id
      WHERE t.code = ?
    `).bind(code).first();
    if (!t) return jsonFail(404, 'الطلب غير موجود');
    return jsonOk({ ticket: t });
  }

  /* ---------- Create Ticket & My Tickets ---------- */
  if (method === 'POST' && pathname === '/api/tickets') {
    const deny = requireAuth(); if (deny) return deny;
    if (!checkRateWindow(ticketHits, String(user.id), 30, 600000)) {
      return jsonFail(429, 'بلاغات كثيرة في وقت قصير — حاول بعد قليل');
    }
    if (!user.profile_complete) return jsonFail(400, 'أكمل بياناتك الشخصية أولاً');
    const b = await readJson();
    const symptoms = String(b?.symptoms || '').trim().slice(0, 1000);
    if (!symptoms) return jsonFail(400, 'وصف العطل مطلوب');

    let e = null;
    let branchId = null;
    let generalCause = null;
    if (b.token) {
      e = await db.prepare('SELECT * FROM equipment WHERE qr_token = ?').bind(String(b.token)).first();
      if (e) branchId = e.branch_id;
    } else if (b.equipment_id) {
      e = await db.prepare('SELECT * FROM equipment WHERE id = ?').bind(b.equipment_id).first();
      if (e) branchId = e.branch_id;
    } else {
      generalCause = String(b.general_cause || '').trim();
      if (!generalCause) return jsonFail(400, 'اختر سبب المشكلة العامة');
      branchId = b.branch_id || null;
      if (!branchId || !(await db.prepare('SELECT 1 AS ok FROM branches WHERE id=?').bind(branchId).first())) {
        return jsonFail(400, 'اختر الفرع');
      }
      const words = symptoms.split(/\s+/).filter(Boolean);
      if (words.length > 50) return jsonFail(400, 'شرح المشكلة العامة لا يتعدى 50 كلمة');
    }
    if (!e && !generalCause) return jsonFail(404, 'المعدة غير موجودة — امسح QR أو اختر المعدة من القائمة');
    if (e && symptoms.length > 100) return jsonFail(400, 'وصف العطل 100 حرف كحد أقصى');

    if (e && e.branch_id == null) {
      const requested = b.branch_id;
      if (!requested || !(await db.prepare('SELECT 1 AS ok FROM branches WHERE id=?').bind(requested).first())) {
        return jsonFail(400, 'هذه المعدة عامة — اختر الفرع');
      }
      branchId = Number(requested);
    }
    if (!branchId || !(await db.prepare('SELECT 1 AS ok FROM branches WHERE id=?').bind(branchId).first())) {
      return jsonFail(400, 'اختر الفرع');
    }

    const code = await generateTicketCode(db);
    const cToken = randomHex(24);
    const rKey = randomHex(18);
    const requesterName = user.full_name || user.name;
    const maintenanceType = ['دورية', 'طارئة'].includes(b.maintenance_type) ? b.maintenance_type : 'دورية';

    const ins = await db.prepare(`
      INSERT INTO tickets (code, branch_id, equipment_id, requester_name, requester_role, requester_phone,
        maintenance_type, symptoms, general_cause, confirm_token, requester_key, requester_user_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      code, branchId, e ? e.id : null, requesterName, user.job_title || user.role, user.phone || '',
      maintenanceType, symptoms, generalCause, cToken, rKey, user.id
    ).run();

    const id = Number(ins.meta && ins.meta.last_row_id);
    await db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
      .bind(id, 'new', requesterName, generalCause ? `مشكلة عامة — ${generalCause}` : 'تم إنشاء البلاغ')
      .run();

    const subject = e ? e.name : `مشكلة عامة (${generalCause})`;
    const link = `/?page=ticket&id=${id}`;
    await notifyRole(db, 'manager', '🔧 بلاغ صيانة جديد', `${code} — ${subject} — ${symptoms}`, link, 'new');
    await notifyRole(db, 'technician', '🔧 بلاغ صيانة جديد', `${code} — ${subject} — ${symptoms}`, link, 'new');
    await notifyUsers(db, [user.id], '✅ تم إرسال بلاغك', `${code} — سيصلك تنبيه عند تحديث حالته`, '/?page=my-tickets', 'confirmed');

    const brRow = await db.prepare('SELECT name FROM branches WHERE id=?').bind(branchId).first();
    const branchName = (brRow && brRow.name) || 'فرع غير محدد';

    let pushSent = 0;
    const pushPromise = notifyPushAll(db, env, '🔧 بلاغ صيانة جديد', `${code} — ${branchName}`, link, {
      roles: ['manager', 'technician', 'supervisor'], branchId,
    });
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(pushPromise);
    } else {
      const pr = await pushPromise;
      pushSent = pr.sent;
    }

    const createdTicket = await fullTicket(db, id, true);
    const shareText = createdTicket ? buildWhatsappMessage(createdTicket, 'new', baseUrl) : '';

    return jsonOk({
      id,
      code,
      confirmToken: cToken,
      requesterKey: rKey,
      trackUrl: `${baseUrl}/t/track?code=${encodeURIComponent(code)}`,
      confirmUrl: `${baseUrl}/t/confirm?token=${cToken}`,
      notified: false,
      pushSent,
      whatsappShareText: shareText,
    });
  }

  if (method === 'GET' && pathname === '/api/my-tickets') {
    const deny = requireAuth(); if (deny) return deny;
    await autoConfirmStaleTickets(db);
    const { results } = await db.prepare(`
      SELECT t.id, t.code, t.status, t.symptoms, t.created_at, t.resolution_note, t.rejection_reason,
             t.confirm_token, t.general_cause, b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name
      FROM tickets t JOIN branches b ON b.id=t.branch_id LEFT JOIN equipment e ON e.id=t.equipment_id
      WHERE t.requester_user_id = ? ORDER BY t.id DESC
    `).bind(user.id).all();
    return jsonOk({ tickets: results || [] });
  }

  /* ---------- Dashboard & Maintenance OEE Stats ---------- */
  if (method === 'GET' && pathname === '/api/dashboard') {
    const deny = requireRole('manager', 'ops_manager', 'ops_supervisor'); if (deny) return deny;
    await autoConfirmStaleTickets(db);
    const byStatus = (await db.prepare(`
      SELECT CASE
        WHEN status IN ('new','assigned','in_progress') THEN 'new'
        WHEN status IN ('pending_confirmation','confirmed') THEN 'confirmed'
        ELSE status END AS status,
        COUNT(*) AS n FROM tickets GROUP BY 1
    `).all()).results || [];
    const byBranch = (await db.prepare(`
      SELECT b.name AS branch, COUNT(t.id) AS n FROM branches b
      LEFT JOIN tickets t ON t.branch_id = b.id GROUP BY b.id ORDER BY n DESC
    `).all()).results || [];
    const recent = (await db.prepare(`
      SELECT t.id, t.code, t.status, t.symptoms, t.created_at, b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name
      FROM tickets t JOIN branches b ON b.id=t.branch_id LEFT JOIN equipment e ON e.id=t.equipment_id
      ORDER BY t.id DESC LIMIT 6
    `).all()).results || [];
    const purchasePending = user.role === 'ops_supervisor' ? [] : (await db.prepare(`
      SELECT pr.id, pr.name, pr.qty, pr.status, pr.part_no,
             t.code AS ticket_code, COALESCE(b.name, 'مخزن') AS branch_name
      FROM purchase_requests pr
      LEFT JOIN tickets t ON t.id = pr.ticket_id
      LEFT JOIN branches b ON b.id = t.branch_id
      WHERE pr.status IN ('pending', 'approved')
      ORDER BY CASE pr.status WHEN 'pending' THEN 0 ELSE 1 END, pr.id DESC
    `).all()).results || [];

    const brC = await db.prepare('SELECT COUNT(*) AS n FROM branches').first();
    const eqC = await db.prepare('SELECT COUNT(*) AS n FROM equipment').first();
    const opC = await db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE status NOT IN ('confirmed')").first();
    const alC = await db.prepare('SELECT COUNT(*) AS n FROM tickets').first();

    return jsonOk({
      byStatus,
      byBranch,
      recent,
      purchasePending,
      totals: {
        branches: Number(brC?.n) || 0,
        equipment: Number(eqC?.n) || 0,
        open: Number(opC?.n) || 0,
        all: Number(alC?.n) || 0,
        purchasePending: purchasePending.length,
      },
    });
  }

  if (method === 'GET' && pathname === '/api/stats/maintenance') {
    const deny = requireRole('manager', 'ops_manager'); if (deny) return deny;
    await autoConfirmStaleTickets(db);
    const plannedHours = Math.max(1, Number(await getSetting(db, 'oee_planned_hours', '15')) || 15);
    const daysPerMonth = Math.max(1, Number(await getSetting(db, 'oee_days_per_month', '30')) || 30);
    const brC = await db.prepare('SELECT COUNT(*) AS n FROM branches').first();
    const branchCount = Math.max(1, Number(brC?.n) || 1);

    const { results: rows = [] } = await db.prepare(`
      SELECT t.id, t.code, t.branch_id, t.equipment_id, t.maintenance_type, t.status,
             t.created_at, t.closed_at, t.confirmed_at,
             b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name
      FROM tickets t JOIN branches b ON b.id=t.branch_id LEFT JOIN equipment e ON e.id=t.equipment_id
      WHERE t.status NOT IN ('false_alarm', 'new', 'assigned', 'in_progress', 'awaiting_part')
      ORDER BY t.created_at
    `).all();

    const parseDbTime = (s) => (s ? Date.parse(String(s).replace(' ', 'T') + 'Z') : null);
    const monthMap = new Map();
    const byEquipment = new Map();
    const byBranch = new Map();
    const lastByEquipment = new Map();
    let totalDowntime = 0, closedCount = 0, repeats = 0, urgent = 0;

    for (const r of rows) {
      const created = parseDbTime(r.created_at);
      const key = String(r.created_at).slice(0, 7);
      const end = parseDbTime(r.closed_at) || parseDbTime(r.confirmed_at);
      const hours = end && created ? Math.max(0, (end - created) / 3600000) : 0;
      if (end) { totalDowntime += hours; closedCount++; }

      if (!monthMap.has(key)) monthMap.set(key, { key, downtime: 0, tickets: 0, urgent: 0, closed: 0, repeats: 0 });
      const moObj = monthMap.get(key);
      moObj.tickets++;
      moObj.downtime += hours;
      if (end) moObj.closed++;
      if (r.maintenance_type === 'طارئة') { urgent++; moObj.urgent++; }

      if (r.equipment_id) {
        const prev = lastByEquipment.get(r.equipment_id);
        if (prev && created && (created - prev) <= 14 * 86400000) { repeats++; moObj.repeats++; }
        lastByEquipment.set(r.equipment_id, created);
      }

      const eqKey = r.equipment_id || `general-${r.branch_id}`;
      if (!byEquipment.has(eqKey)) byEquipment.set(eqKey, { equipment: r.equipment_name, branch: r.branch_name, downtime: 0, tickets: 0 });
      const eq = byEquipment.get(eqKey); eq.tickets++; eq.downtime += hours;

      if (!byBranch.has(r.branch_id)) byBranch.set(r.branch_id, { branch: r.branch_name, downtime: 0, tickets: 0 });
      const br = byBranch.get(r.branch_id); br.tickets++; br.downtime += hours;
    }

    const n = rows.length || 1;
    const plannedMonth = plannedHours * daysPerMonth * branchCount;
    const months = [...monthMap.values()].sort((a, b) => a.key.localeCompare(b.key)).map((mo) => {
      const [y, mn] = mo.key.split('-').map(Number);
      const a = Math.max(0, Math.min(1, (plannedMonth - mo.downtime) / plannedMonth));
      const p = mo.tickets ? Math.max(0, 1 - (mo.urgent / mo.tickets)) : 1;
      const q = mo.tickets ? Math.max(0, 1 - (mo.repeats / mo.tickets)) : 1;
      return {
        ...mo,
        label: `${AR_MONTHS[mn - 1]} ${y}`,
        availability: +(a * 100).toFixed(1),
        performance: +(p * 100).toFixed(1),
        quality: +(q * 100).toFixed(1),
        oee: +(a * p * q * 100).toFixed(1),
      };
    });

    const A = Math.max(0, Math.min(1, (plannedMonth - totalDowntime) / plannedMonth));
    const P = Math.max(0, 1 - urgent / n);
    const Q = Math.max(0, 1 - repeats / n);
    const avgOee = months.length ? +(months.reduce((s, x) => s + x.oee, 0) / months.length).toFixed(1) : 0;

    return jsonOk({
      months,
      totals: {
        tickets: rows.length, closed: closedCount, urgent, repeats,
        downtimeHours: +totalDowntime.toFixed(1),
        mttrHours: closedCount ? +(totalDowntime / closedCount).toFixed(1) : 0,
        mtbfHours: closedCount ? +Math.max(0, (plannedMonth - totalDowntime) / closedCount).toFixed(1) : 0,
        availability: +(A * 100).toFixed(1), performance: +(P * 100).toFixed(1),
        quality: +(Q * 100).toFixed(1), oee: +(A * P * Q * 100).toFixed(1), avgOee,
      },
      byEquipment: [...byEquipment.values()].map((x) => ({ ...x, downtime: +x.downtime.toFixed(1) })).sort((a, b) => b.downtime - a.downtime),
      byBranch: [...byBranch.values()].map((x) => ({ ...x, downtime: +x.downtime.toFixed(1) })).sort((a, b) => b.downtime - a.downtime),
      params: { plannedHoursPerDay: plannedHours, daysPerMonth, branchCount },
      excluded: ['false_alarm', 'new', 'assigned', 'in_progress', 'awaiting_part'],
    });
  }

  /* ---------- Tickets Management ---------- */
  const checkTransition = (t, next, override = false) => {
    if (!t) return { ok: false, code: 404, msg: 'الطلب غير موجود' };
    if (!VALID_TICKET_STATUSES.has(next)) return { ok: false, code: 400, msg: 'حالة الطلب غير صالحة' };
    if (!override && !(ALLOWED_TRANSITIONS[t.status] || []).includes(next)) {
      return { ok: false, code: 400, msg: `تغيير الحالة من «${t.status}» إلى «${next}» غير مسموح` };
    }
    return { ok: true };
  };

  if (method === 'GET' && pathname === '/api/tickets') {
    const deny = requireRole('manager', 'technician', 'supervisor', 'ops_manager', 'ops_supervisor'); if (deny) return deny;
    await autoConfirmStaleTickets(db);
    const status = reqUrl.searchParams.get('status');
    const branch = reqUrl.searchParams.get('branch');
    const mine = reqUrl.searchParams.get('mine');
    const month = reqUrl.searchParams.get('month');
    const year = reqUrl.searchParams.get('year');

    if (['technician', 'supervisor', 'ops_manager', 'ops_supervisor'].includes(user.role) && ['confirmed', 'false_alarm'].includes(status)) {
      return jsonFail(403, 'غير مسموح لك بعرض هذه الحالة');
    }
    const where = [];
    const args = [];
    if (['technician', 'supervisor', 'ops_manager', 'ops_supervisor'].includes(user.role)) where.push("t.status NOT IN ('confirmed','false_alarm')");
    if (status === 'new') where.push("t.status IN ('new','assigned','in_progress')");
    else if (status === 'confirmed') where.push("t.status IN ('pending_confirmation','confirmed')");
    else if (status && status !== 'all') { where.push('t.status = ?'); args.push(status); }
    if (branch && branch !== 'all') { where.push('t.branch_id = ?'); args.push(branch); }
    if (mine === '1') { where.push('t.assigned_to = ?'); args.push(user.id); }
    if (month && month !== 'all') { where.push('CAST(substr(t.created_at, 6, 2) AS INTEGER) = ?'); args.push(Number(month)); }
    if (year && year !== 'all') { where.push('substr(t.created_at, 1, 4) = ?'); args.push(String(year)); }

    const sql = `
      SELECT t.id, t.code, t.status, t.maintenance_type, t.symptoms, t.created_at,
             b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name, e.asset_code,
             u.name AS technician_name
      FROM tickets t JOIN branches b ON b.id=t.branch_id LEFT JOIN equipment e ON e.id=t.equipment_id
      LEFT JOIN users u ON u.id=t.assigned_to
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY CASE t.status WHEN 'new' THEN 0 WHEN 'assigned' THEN 0 WHEN 'in_progress' THEN 0 WHEN 'awaiting_part' THEN 1 WHEN 'pending_confirmation' THEN 2 WHEN 'confirmed' THEN 3 WHEN 'false_alarm' THEN 4 ELSE 5 END, t.id DESC
    `;
    const { results } = await db.prepare(sql).bind(...args).all();
    return jsonOk({ tickets: results || [] });
  }

  if (method === 'GET' && (m = /^\/api\/tickets\/(\d+)$/.exec(pathname))) {
    const deny = requireRole('manager', 'technician', 'supervisor', 'ops_manager', 'ops_supervisor'); if (deny) return deny;
    await autoConfirmStaleTickets(db);
    const t = await fullTicket(db, Number(m[1]), user.role === 'manager');
    if (!t) return jsonFail(404, 'الطلب غير موجود');
    return jsonOk({ ticket: t });
  }

  if (method === 'GET' && (m = /^\/api\/tickets\/(\d+)\/notify-text$/.exec(pathname))) {
    const deny = requireRole('manager', 'technician', 'supervisor'); if (deny) return deny;
    const t = await fullTicket(db, Number(m[1]), true);
    if (!t) return jsonFail(404, 'الطلب غير موجود');
    const kind = t.status === 'pending_confirmation' ? 'closed'
      : (t.status === 'awaiting_part' ? 'awaiting_part'
        : (t.status === 'false_alarm' ? 'false_alarm'
          : (t.status === 'confirmed' ? 'confirmed' : 'new')));
    return jsonOk({ text: buildWhatsappMessage(t, kind, baseUrl) });
  }

  if (method === 'POST' && (m = /^\/api\/tickets\/(\d+)\/assign$/.exec(pathname))) {
    const deny = requireRole('manager', 'technician', 'supervisor'); if (deny) return deny;
    const id = Number(m[1]);
    const t = await db.prepare('SELECT * FROM tickets WHERE id=?').bind(id).first();
    if (!t) return jsonFail(404, 'الطلب غير موجود');
    const body = await readJson();
    const uid = body?.assigned_to || user.id;
    const assignee = await db.prepare(
      "SELECT id, role, branch_id FROM users WHERE id=? AND active=1 AND role IN ('manager','technician','supervisor')"
    ).bind(uid).first();
    if (!assignee) return jsonFail(400, 'المستخدم المُسند إليه غير صالح');
    if (assignee.branch_id && t.branch_id && String(assignee.branch_id) !== String(t.branch_id) &&
        !['manager', 'supervisor'].includes(user.role)) {
      return jsonFail(400, 'لا يمكنك إسناد طلب لفرع آخر');
    }
    const isManager = user.role === 'manager';
    const tr = checkTransition(t, 'assigned', isManager);
    if (!tr.ok) return jsonFail(tr.code, tr.msg);
    const info = await db.prepare("UPDATE tickets SET status='assigned', assigned_to=?, assigned_at=datetime('now') WHERE id=? AND status=?")
      .bind(assignee.id, t.id, t.status).run();
    if (!Number(info.meta?.changes)) return jsonFail(409, 'تغيّرت حالة الطلب — أعد المحاولة');
    await db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
      .bind(t.id, 'assigned', user.name, isManager && t.status !== 'new' ? `إسناد حر من المدير (كان ${t.status})` : 'تم إسناد الطلب').run();
    return jsonOk();
  }

  if (method === 'PATCH' && (m = /^\/api\/tickets\/(\d+)\/manage$/.exec(pathname))) {
    const deny = requireRole('manager'); if (deny) return deny;
    const id = Number(m[1]);
    const t = await db.prepare('SELECT * FROM tickets WHERE id=?').bind(id).first();
    if (!t) return jsonFail(404, 'الطلب غير موجود');
    const b = await readJson();
    const hasStatus = Object.prototype.hasOwnProperty.call(b, 'status');
    const hasClear = b.clear_assigned === true;
    const hasAssignee = !hasClear && Object.prototype.hasOwnProperty.call(b, 'assigned_to') &&
      b.assigned_to !== null && b.assigned_to !== undefined && b.assigned_to !== '';
    if (!hasStatus && !hasAssignee && !hasClear) return jsonFail(400, 'لا يوجد تغيير مطلوب');

    const next = hasStatus ? b.status : t.status;
    const tr = checkTransition(t, next, true);
    if (!tr.ok) return jsonFail(tr.code, tr.msg);

    let assignee = null;
    if (hasAssignee) {
      assignee = await db.prepare(
        "SELECT id, name, role, branch_id FROM users WHERE id=? AND active=1 AND role IN ('manager','technician','supervisor')"
      ).bind(b.assigned_to).first();
      if (!assignee) return jsonFail(400, 'المستخدم المُسند إليه غير صالح');
    }

    const sets = [];
    const args = [];
    if (hasStatus) { sets.push('status=?'); args.push(next); }
    if (hasClear) { sets.push('assigned_to=NULL', 'assigned_at=NULL'); }
    if (hasAssignee) { sets.push('assigned_to=?', "assigned_at=datetime('now')"); args.push(assignee.id); }
    if (hasStatus && next === 'pending_confirmation' && !t.closed_at) sets.push("closed_at=datetime('now')");
    else if (hasStatus && next === 'confirmed' && !t.confirmed_at) sets.push("confirmed_at=datetime('now')");
    else if (hasStatus && t.status === 'confirmed') sets.push('confirmed_at=NULL');
    if (hasStatus && t.status === 'pending_confirmation' && !['pending_confirmation', 'confirmed'].includes(next)) {
      sets.push('closed_at=NULL');
    }

    const info = await db.prepare(`UPDATE tickets SET ${sets.join(', ')} WHERE id=? AND status=?`)
      .bind(...args, t.id, t.status).run();
    if (!Number(info.meta?.changes)) return jsonFail(409, 'تغيّرت حالة الطلب — أعد المحاولة');

    const notes = [];
    if (hasStatus && next !== t.status) notes.push(`تغيير الحالة: ${t.status} → ${next}`);
    if (hasAssignee) notes.push(`إسناد إلى: ${assignee.name}`);
    if (hasClear) notes.push('إلغاء الإسناد');
    const actionName = hasStatus && next === 'confirmed' ? 'confirmed' : 'managed';
    await db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
      .bind(t.id, actionName, user.name, notes.join(' — ') || 'تحديث من المدير').run();

    if (hasStatus && next === 'pending_confirmation' && t.status !== 'pending_confirmation' && t.requester_user_id) {
      await notifyUsers(db, [t.requester_user_id], '🛠️ تم تنفيذ الصيانة', `${t.code} — يرجى تأكيد اتمام الصيانة`,
        `/t/confirm?token=${t.confirm_token}`, 'pending_confirmation');
    }
    return jsonOk({ ticket: await fullTicket(db, t.id, true) });
  }

  if (method === 'POST' && (m = /^\/api\/tickets\/(\d+)\/start$/.exec(pathname))) {
    const deny = requireRole('manager', 'technician', 'supervisor'); if (deny) return deny;
    const t = await db.prepare('SELECT * FROM tickets WHERE id=?').bind(Number(m[1])).first();
    const tr = checkTransition(t, 'in_progress');
    if (!tr.ok) return jsonFail(tr.code, tr.msg);
    const info = await db.prepare("UPDATE tickets SET status='in_progress', assigned_to=COALESCE(assigned_to, ?) WHERE id=? AND status=?")
      .bind(user.id, t.id, t.status).run();
    if (!Number(info.meta?.changes)) return jsonFail(409, 'تغيّرت حالة الطلب — أعد المحاولة');
    await db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
      .bind(t.id, 'in_progress', user.name, 'بدأ تنفيذ الصيانة').run();
    return jsonOk();
  }

  if (method === 'POST' && (m = /^\/api\/tickets\/(\d+)\/close$/.exec(pathname))) {
    const deny = requireRole('manager', 'technician', 'supervisor'); if (deny) return deny;
    const t = await db.prepare('SELECT * FROM tickets WHERE id=?').bind(Number(m[1])).first();
    if (!t) return jsonFail(404, 'الطلب غير موجود');
    const body = await readJson();
    const note = String(body?.resolution_note || '').trim().slice(0, 1000);
    const parts = Array.isArray(body?.parts) ? body.parts : [];
    const cleanParts = [];
    for (const p of parts) {
      if (!p || typeof p !== 'object' || !String(p.name || '').trim()) continue;
      const qty = validQty(p.qty);
      if (qty === null) return jsonFail(400, 'الكمية غير صالحة');
      const partNo = String(p.part_no || '').trim();
      const partName = String(p.name).trim();
      const inStock = partNo
        ? await db.prepare('SELECT id FROM inventory WHERE part_code=? LIMIT 1').bind(partNo).first()
        : await db.prepare('SELECT id FROM inventory WHERE name=? LIMIT 1').bind(partName).first();
      if (!inStock) return jsonFail(400, 'اختر قطعة من المخزن.');
      cleanParts.push({ part_no: partNo, name: partName, qty, notes: String(p.notes || '') });
    }
    const tr = checkTransition(t, 'pending_confirmation');
    if (!tr.ok) return jsonFail(tr.code, tr.msg);

    const upd = await db.prepare(
      "UPDATE tickets SET status='pending_confirmation', resolution_note=?, closed_at=datetime('now') WHERE id=? AND status=?"
    ).bind(note, t.id, t.status).run();
    if (!Number(upd.meta?.changes)) return jsonFail(409, 'تغيّرت حالة الطلب — أعد المحاولة');

    const stmts = [
      db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
        .bind(t.id, 'closed', user.name, note || 'تم إغلاق العطل'),
      ...cleanParts.map((p) =>
        db.prepare('INSERT INTO spare_parts (ticket_id, part_no, name, qty, notes) VALUES (?,?,?,?,?)')
          .bind(t.id, p.part_no, p.name, p.qty, p.notes)),
    ];
    await db.batch(stmts);
    if (t.requester_user_id) {
      await notifyUsers(db, [t.requester_user_id], '🛠️ تم تنفيذ الصيانة', `${t.code} — يرجى تأكيد اتمام الصيانة`,
        `/t/confirm?token=${t.confirm_token}`, 'pending_confirmation');
    }
    return jsonOk();
  }

  if (method === 'POST' && (m = /^\/api\/tickets\/(\d+)\/reopen$/.exec(pathname))) {
    const deny = requireRole('manager', 'technician', 'supervisor'); if (deny) return deny;
    const t = await db.prepare('SELECT * FROM tickets WHERE id=?').bind(Number(m[1])).first();
    const tr = checkTransition(t, 'new');
    if (!tr.ok) return jsonFail(tr.code, tr.msg);
    const info = await db.prepare("UPDATE tickets SET status='new', confirmed_at=NULL, rejection_reason=NULL WHERE id=? AND status=?")
      .bind(t.id, t.status).run();
    if (!Number(info.meta?.changes)) return jsonFail(409, 'تغيّرت حالة الطلب — أعد المحاولة');
    await db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
      .bind(t.id, 'reopened', user.name, 'تمت إعادة فتح الطلب').run();
    return jsonOk();
  }

  if (method === 'DELETE' && (m = /^\/api\/tickets\/(\d+)$/.exec(pathname))) {
    const deny = requireRole('manager'); if (deny) return deny;
    const t = await db.prepare('SELECT id, code, status FROM tickets WHERE id=?').bind(Number(m[1])).first();
    if (!t) return jsonFail(404, 'الطلب غير موجود');
    if (!['new', 'assigned', 'in_progress'].includes(t.status)) {
      return jsonFail(400, 'يمكن حذف الطلبات تحت بند "جديد" فقط');
    }
    await db.batch([
      db.prepare('DELETE FROM purchase_requests WHERE ticket_id=?').bind(t.id),
      db.prepare('DELETE FROM spare_parts WHERE ticket_id=?').bind(t.id),
      db.prepare('DELETE FROM ticket_actions WHERE ticket_id=?').bind(t.id),
      db.prepare('DELETE FROM notifications WHERE link=?').bind(`/?page=ticket&id=${t.id}`),
      db.prepare('DELETE FROM tickets WHERE id=?').bind(t.id),
    ]);
    return jsonOk({ code: t.code });
  }

  if (method === 'POST' && (m = /^\/api\/tickets\/(\d+)\/request-part$/.exec(pathname))) {
    const deny = requireRole('manager', 'technician', 'supervisor'); if (deny) return deny;
    const t = await db.prepare('SELECT * FROM tickets WHERE id=?').bind(Number(m[1])).first();
    if (!t) return jsonFail(404, 'الطلب غير موجود');
    const b = await readJson();
    const name = String(b?.name || '').trim();
    if (!name) return jsonFail(400, 'اسم قطعة الغيار مطلوب');
    const qty = validQty(b?.qty ?? 1);
    if (qty === null) return jsonFail(400, 'الكمية غير صالحة');
    const tr = checkTransition(t, 'awaiting_part');
    if (!tr.ok) return jsonFail(tr.code, tr.msg);

    const upd = await db.prepare("UPDATE tickets SET status='awaiting_part' WHERE id=? AND status=?").bind(t.id, t.status).run();
    if (!Number(upd.meta?.changes)) return jsonFail(409, 'تغيّرت حالة الطلب — أعد المحاولة');

    await db.batch([
      db.prepare('INSERT INTO purchase_requests (ticket_id, part_no, name, qty, notes, requested_by) VALUES (?,?,?,?,?,?)')
        .bind(t.id, String(b?.part_no || '').trim(), name, qty, String(b?.notes || '').trim().slice(0, 1000), user.name),
      db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
        .bind(t.id, 'awaiting_part', user.name, `طلب قطعة غيار: ${name} (الكمية ${qty})`),
    ]);
    await notifyRole(db, 'manager', '🛒 طلب قطعة غيار — مطلوب موافقة', `${t.code} — ${name} (${qty}) — ${user.name}`, '/?page=purchases', 'awaiting_part');
    return jsonOk();
  }

  if (method === 'POST' && (m = /^\/api\/tickets\/(\d+)\/resume$/.exec(pathname))) {
    const deny = requireRole('manager', 'technician', 'supervisor'); if (deny) return deny;
    const t = await db.prepare('SELECT * FROM tickets WHERE id=?').bind(Number(m[1])).first();
    const tr = checkTransition(t, 'in_progress');
    if (!tr.ok) return jsonFail(tr.code, tr.msg);
    const info = await db.prepare("UPDATE tickets SET status='in_progress', closed_at=NULL WHERE id=? AND status=?").bind(t.id, t.status).run();
    if (!Number(info.meta?.changes)) return jsonFail(409, 'تغيّرت حالة الطلب — أعد المحاولة');
    await db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
      .bind(t.id, 'resumed', user.name, 'تم استئناف الصيانة بعد وصول القطعة').run();
    return jsonOk();
  }

  if (method === 'POST' && (m = /^\/api\/tickets\/(\d+)\/false-alarm$/.exec(pathname))) {
    const deny = requireRole('manager', 'technician', 'supervisor'); if (deny) return deny;
    const t = await db.prepare('SELECT * FROM tickets WHERE id=?').bind(Number(m[1])).first();
    const tr = checkTransition(t, 'false_alarm');
    if (!tr.ok) return jsonFail(tr.code, tr.msg);
    const body = await readJson();
    const note = String(body?.note || '').trim().slice(0, 1000);
    const info = await db.prepare("UPDATE tickets SET status='false_alarm', resolution_note=?, closed_at=datetime('now') WHERE id=? AND status=?")
      .bind(note, t.id, t.status).run();
    if (!Number(info.meta?.changes)) return jsonFail(409, 'تغيّرت حالة الطلب — أعد المحاولة');
    await db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
      .bind(t.id, 'false_alarm', user.name, note || 'البلاغ إشعار خاطيء').run();
    return jsonOk();
  }

  /* ---------- Purchase Requests ---------- */
  if (method === 'GET' && pathname === '/api/purchase-requests') {
    const deny = requireRole('manager', 'supervisor', 'ops_manager'); if (deny) return deny;
    const status = reqUrl.searchParams.get('status') || 'all';
    const where = status !== 'all' ? 'WHERE pr.status = ?' : '';
    const args = status !== 'all' ? [status] : [];
    const { results } = await db.prepare(`
      SELECT pr.*, t.code AS ticket_code, COALESCE(b.name, 'مخزن') AS branch_name,
             CASE WHEN t.id IS NULL THEN '-' ELSE COALESCE(e.name, 'مشكلة عامة') END AS equipment_name
      FROM purchase_requests pr
      LEFT JOIN tickets t ON t.id = pr.ticket_id
      LEFT JOIN branches b ON b.id = t.branch_id
      LEFT JOIN equipment e ON e.id = t.equipment_id
      ${where}
      ORDER BY CASE pr.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, pr.id DESC
    `).bind(...args).all();
    return jsonOk({ requests: results || [] });
  }

  if (method === 'GET' && pathname === '/api/purchase-requests/export.xls') {
    const deny = requireRole('manager'); if (deny) return deny;
    return Response.redirect(`${origin}/api/purchase-requests/export.xlsx`, 308);
  }

  if (method === 'GET' && pathname === '/api/purchase-requests/export.xlsx') {
    const deny = requireRole('manager'); if (deny) return deny;
    const { results } = await db.prepare(`
      SELECT pr.*, t.code AS ticket_code, COALESCE(b.name, 'مخزن') AS branch_name,
             CASE WHEN t.id IS NULL THEN '-' ELSE COALESCE(e.name, 'مشكلة عامة') END AS equipment_name
      FROM purchase_requests pr
      LEFT JOIN tickets t ON t.id = pr.ticket_id
      LEFT JOIN branches b ON b.id = t.branch_id
      LEFT JOIN equipment e ON e.id = t.equipment_id
      WHERE pr.status IN ('approved', 'purchased') ORDER BY pr.id
    `).all();
    const rows = (results || []).map((r) => [r.branch_name, r.equipment_name, r.name, Number(r.qty) || 0, r.notes || '']);
    const buf = buildTableXlsx({
      sheetName: 'طلبات الشراء',
      headers: ['الفرع', 'المعدة', 'اسم القطعة', 'الكمية', 'ملاحظات'],
      widths: [18, 24, 24, 10, 36],
      rows,
      centerCols: [4],
    });
    return new Response(buf, {
      status: 200,
      headers: withSecHeaders({
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="purchase-requests.xlsx"',
      }),
    });
  }

  if (method === 'POST' && pathname === '/api/purchase-requests') {
    const deny = requireRole('manager', 'supervisor'); if (deny) return deny;
    const b = await readJson();
    const item = await db.prepare('SELECT * FROM inventory WHERE id=?').bind(b?.inventory_id).first();
    if (!item) return jsonFail(404, 'الصنف غير موجود في المخزن');
    const qty = validQty(b?.qty);
    if (qty === null) return jsonFail(400, 'أدخل كمية صحيحة');
    const actor = user.full_name || user.name;
    const r = await db.prepare(
      'INSERT INTO purchase_requests (ticket_id, part_no, name, qty, notes, requested_by) VALUES (NULL, ?, ?, ?, ?, ?)'
    ).bind(item.part_code || '', item.name, qty, String(b?.notes || '').trim(), actor).run();
    await notifyRole(db, 'manager', '🛒 طلب صنف من المخزن — مطلوب موافقة', `${item.name} (${qty}) — ${actor}`, '/?page=purchases', 'awaiting_part');
    return jsonOk({ id: Number(r.meta?.last_row_id) });
  }

  if (method === 'POST' && (m = /^\/api\/purchase-requests\/(\d+)\/approve$/.exec(pathname))) {
    const deny = requireRole('manager'); if (deny) return deny;
    const pr = await db.prepare('SELECT id, status FROM purchase_requests WHERE id=?').bind(Number(m[1])).first();
    if (!pr) return jsonFail(404, 'طلب الشراء غير موجود');
    if (pr.status !== 'pending') return jsonFail(400, 'طلب الشراء ليس بانتظار الموافقة');
    const info = await db.prepare("UPDATE purchase_requests SET status='approved', approved_at=datetime('now') WHERE id=? AND status='pending'").bind(pr.id).run();
    if (!Number(info.meta?.changes)) return jsonFail(409, 'تغيّرت حالة الطلب — أعد المحاولة');
    return jsonOk();
  }

  if (method === 'POST' && (m = /^\/api\/purchase-requests\/(\d+)\/purchase$/.exec(pathname))) {
    const deny = requireRole('manager'); if (deny) return deny;
    const pr = await db.prepare('SELECT id, status FROM purchase_requests WHERE id=?').bind(Number(m[1])).first();
    if (!pr) return jsonFail(404, 'طلب الشراء غير موجود');
    if (pr.status !== 'approved') return jsonFail(400, 'طلب الشراء ليس معتمداً');
    const info = await db.prepare("UPDATE purchase_requests SET status='purchased', purchased_at=datetime('now') WHERE id=? AND status='approved'").bind(pr.id).run();
    if (!Number(info.meta?.changes)) return jsonFail(409, 'تغيّرت حالة الطلب — أعد المحاولة');
    return jsonOk();
  }

  /* ---------- Maintenance Inventory & Expenses Manager Exports ---------- */
  if (method === 'GET' && pathname === '/api/inventory') {
    const deny = requireRole('manager', 'technician', 'supervisor'); if (deny) return deny;
    const branch = reqUrl.searchParams.get('branch') || 'all';
    const where = branch === 'all' ? '' : (branch === 'general' ? 'WHERE i.branch_id IS NULL' : 'WHERE i.branch_id = ?');
    const args = (where && branch !== 'general') ? [branch] : [];
    const { results } = await db.prepare(`
      SELECT i.*, b.name AS branch_name FROM inventory i LEFT JOIN branches b ON b.id=i.branch_id
      ${where} ORDER BY i.name
    `).bind(...args).all();
    return jsonOk({ items: results || [], units: INVENTORY_UNITS });
  }

  if (method === 'POST' && pathname === '/api/inventory') {
    const deny = requireRole('manager', 'supervisor'); if (deny) return deny;
    const b = await readJson();
    const name = String(b?.name || '').trim();
    if (!name) return jsonFail(400, 'اسم القطعة مطلوب');
    const qty = Number(b?.quantity);
    if (!Number.isFinite(qty) || qty < 0) return jsonFail(400, 'الكمية غير صالحة');
    const unit = INVENTORY_UNITS.includes(b?.unit) ? b.unit : 'عدد';
    const branchId = (b?.branch_id && b.branch_id !== 'general') ? b.branch_id : null;
    if (branchId && !(await db.prepare('SELECT 1 AS ok FROM branches WHERE id=?').bind(branchId).first())) {
      return jsonFail(400, 'الفرع غير موجود');
    }
    const r = await db.prepare('INSERT INTO inventory (name, part_code, unit, quantity, description, branch_id) VALUES (?,?,?,?,?,?)')
      .bind(name, String(b?.part_code || '').trim(), unit, qty, String(b?.description || '').trim(), branchId).run();
    return jsonOk({ id: Number(r.meta?.last_row_id) });
  }

  if (method === 'PUT' && (m = /^\/api\/inventory\/(\d+)$/.exec(pathname))) {
    const deny = requireRole('manager'); if (deny) return deny;
    const id = Number(m[1]);
    if (!(await db.prepare('SELECT 1 AS ok FROM inventory WHERE id=?').bind(id).first())) {
      return jsonFail(404, 'الصنف غير موجود في المخزن');
    }
    const b = await readJson();
    const name = String(b?.name || '').trim();
    if (!name) return jsonFail(400, 'اسم القطعة مطلوب');
    const qty = Number(b?.quantity);
    if (!Number.isFinite(qty) || qty < 0) return jsonFail(400, 'الكمية غير صالحة');
    const unit = INVENTORY_UNITS.includes(b?.unit) ? b.unit : 'عدد';
    const branchId = (b?.branch_id && b.branch_id !== 'general') ? b.branch_id : null;
    if (branchId && !(await db.prepare('SELECT 1 AS ok FROM branches WHERE id=?').bind(branchId).first())) {
      return jsonFail(400, 'الفرع غير موجود');
    }
    await db.prepare("UPDATE inventory SET name=?, part_code=?, unit=?, quantity=?, description=?, branch_id=?, updated_at=datetime('now') WHERE id=?")
      .bind(name, String(b?.part_code || '').trim(), unit, qty, String(b?.description || '').trim(), branchId, id).run();
    return jsonOk();
  }

  if (method === 'DELETE' && (m = /^\/api\/inventory\/(\d+)$/.exec(pathname))) {
    const deny = requireRole('manager'); if (deny) return deny;
    await db.prepare('DELETE FROM inventory WHERE id=?').bind(Number(m[1])).run();
    return jsonOk();
  }

  if (method === 'POST' && (m = /^\/api\/inventory\/(\d+)\/issue$/.exec(pathname))) {
    const deny = requireRole('manager', 'supervisor', 'technician'); if (deny) return deny;
    const id = Number(m[1]);
    const b = await readJson();
    const qty = validQty(b?.qty);
    if (qty === null) return jsonFail(400, 'أدخل كمية صحيحة');
    const item = await db.prepare('SELECT * FROM inventory WHERE id=?').bind(id).first();
    if (!item) return jsonFail(404, 'الصنف غير موجود في المخزن');
    const branchId = b?.branch_id;
    if (branchId === undefined || branchId === null || branchId === '' ||
        !(await db.prepare('SELECT 1 AS ok FROM branches WHERE id=?').bind(branchId).first())) {
      return jsonFail(400, 'الفرع غير موجود');
    }
    if (Number(item.quantity) < qty) return jsonFail(400, 'الرصيد غير كافٍ');

    let ticket = null;
    if (b?.ticket_id !== undefined && b?.ticket_id !== null && b?.ticket_id !== '') {
      ticket = await db.prepare('SELECT id FROM tickets WHERE id=?').bind(b.ticket_id).first();
      if (!ticket) return jsonFail(400, 'الطلب غير موجود');
    }

    const issuedBy = user.full_name || user.name;
    const notes = String(b?.notes || '').trim().slice(0, 1000);
    const upd = await db.prepare("UPDATE inventory SET quantity = quantity - ?, updated_at=datetime('now') WHERE id=? AND quantity >= ?")
      .bind(qty, item.id, qty).run();
    if (!Number(upd.meta?.changes)) return jsonFail(400, 'الرصيد غير كافٍ');

    const ins = await db.prepare('INSERT INTO inventory_issues (inventory_id, qty, branch_id, issued_by, notes) VALUES (?,?,?,?,?)')
      .bind(item.id, qty, branchId, issuedBy, notes || null).run();
    const issueId = Number(ins.meta?.last_row_id);

    if (ticket) {
      await db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
        .bind(ticket.id, 'issued', issuedBy, `صرف ${qty} ${item.unit || ''} من ${item.name}${notes ? ` — ${notes}` : ''}`.trim()).run();
    }
    const fresh = await db.prepare('SELECT quantity FROM inventory WHERE id=?').bind(item.id).first();
    return jsonOk({ issueId, quantity: fresh ? fresh.quantity : null });
  }

  if (method === 'GET' && pathname === '/api/inventory/issues') {
    const deny = requireRole('manager', 'supervisor'); if (deny) return deny;
    const item = reqUrl.searchParams.get('item');
    const month = reqUrl.searchParams.get('month');
    const year = reqUrl.searchParams.get('year');
    const where = [];
    const args = [];
    if (item !== null && item !== '') { where.push('ii.inventory_id = ?'); args.push(item); }
    if (month !== null && month !== '' && month !== 'all') {
      const mo = Number(month);
      if (!Number.isInteger(mo) || mo < 1 || mo > 12) return jsonFail(400, 'الشهر غير صالح');
      where.push('CAST(substr(ii.created_at, 6, 2) AS INTEGER) = ?'); args.push(mo);
    }
    if (year !== null && year !== '' && year !== 'all') {
      if (!/^\d{4}$/.test(String(year))) return jsonFail(400, 'السنة غير صالحة');
      where.push('substr(ii.created_at, 1, 4) = ?'); args.push(String(year));
    }
    if (reqUrl.searchParams.get('current_month') === '1') {
      where.push("substr(ii.created_at, 1, 7) = strftime('%Y-%m','now')");
    }
    const { results } = await db.prepare(`
      SELECT ii.id, ii.inventory_id, ii.qty, ii.branch_id, ii.issued_by, ii.notes,
             ii.returned_qty, ii.created_at,
             i.name AS item_name, i.part_code, b.name AS branch_name
      FROM inventory_issues ii
      JOIN inventory i ON i.id = ii.inventory_id
      JOIN branches b ON b.id = ii.branch_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY ii.id DESC LIMIT 200
    `).bind(...args).all();
    return jsonOk({ issues: results || [] });
  }

  if (method === 'POST' && (m = /^\/api\/inventory\/issues\/(\d+)\/return$/.exec(pathname))) {
    const deny = requireRole('manager', 'supervisor'); if (deny) return deny;
    const issue = await db.prepare('SELECT * FROM inventory_issues WHERE id=?').bind(Number(m[1])).first();
    if (!issue) return jsonFail(404, 'عملية الصرف غير موجودة');
    const ymRow = await db.prepare("SELECT strftime('%Y-%m','now') AS ym").first();
    if (String(issue.created_at).slice(0, 7) !== ymRow.ym) {
      return jsonFail(400, 'لا يمكن إرجاع مصروف من شهر سابق.');
    }
    const b = await readJson();
    const qty = validQty(b?.qty);
    if (qty === null) return jsonFail(400, 'أدخل كمية صحيحة');
    const available = Number(issue.qty) - Number(issue.returned_qty || 0);
    if (qty > available) return jsonFail(400, 'الكمية المرتجعة أكبر من المصروف');

    const upd = await db.prepare('UPDATE inventory_issues SET returned_qty = returned_qty + ? WHERE id=? AND returned_qty + ? <= qty')
      .bind(qty, issue.id, qty).run();
    if (!Number(upd.meta?.changes)) return jsonFail(400, 'الكمية المرتجعة أكبر من المصروف');

    const returnedBy = user.full_name || user.name;
    await db.prepare("UPDATE inventory SET quantity = quantity + ?, updated_at=datetime('now') WHERE id=?")
      .bind(qty, issue.inventory_id).run();
    const rec = await db.prepare('INSERT INTO inventory_returns (issue_id, qty, returned_by) VALUES (?,?,?)')
      .bind(issue.id, qty, returnedBy).run();
    const freshIssue = await db.prepare('SELECT returned_qty FROM inventory_issues WHERE id=?').bind(issue.id).first();
    const freshItem = await db.prepare('SELECT quantity FROM inventory WHERE id=?').bind(issue.inventory_id).first();
    return jsonOk({
      returnId: Number(rec.meta?.last_row_id),
      returned_qty: freshIssue.returned_qty,
      quantity: freshItem.quantity,
    });
  }

  const approveCountStmt = (id, value, by) => {
    if (value === null) {
      return db.prepare("UPDATE inventory SET counted_quantity=NULL, counted_at=datetime('now'), counted_by=?, updated_at=datetime('now') WHERE id=?")
        .bind(by, id);
    }
    return db.prepare("UPDATE inventory SET previous_quantity=quantity, quantity=?, counted_quantity=?, counted_at=datetime('now'), counted_by=?, updated_at=datetime('now') WHERE id=?")
      .bind(value, value, by, id);
  };

  if (method === 'POST' && (m = /^\/api\/inventory\/(\d+)\/count$/.exec(pathname))) {
    const deny = requireRole('manager', 'supervisor'); if (deny) return deny;
    const b = await readJson();
    const raw = b?.counted_quantity;
    const value = (raw === '' || raw === null || raw === undefined) ? null : Number(raw);
    if (value !== null && (!Number.isFinite(value) || value < 0)) return jsonFail(400, 'العدد المجرود غير صالح');
    const info = await approveCountStmt(Number(m[1]), value, user.full_name || user.name).run();
    if (!Number(info.meta?.changes)) return jsonFail(404, 'الصنف غير موجود في المخزن');
    return jsonOk();
  }

  if (method === 'POST' && pathname === '/api/inventory/count-batch') {
    const deny = requireRole('manager', 'supervisor'); if (deny) return deny;
    const b = await readJson();
    const counts = Array.isArray(b?.counts) ? b.counts : [];
    const by = user.full_name || user.name;
    const stmts = [];
    for (const c of counts) {
      if (!c || typeof c !== 'object' || c.id === undefined || c.id === null) continue;
      const value = (c.counted_quantity === '' || c.counted_quantity === null || c.counted_quantity === undefined) ? null : Number(c.counted_quantity);
      if (value !== null && (!Number.isFinite(value) || value < 0)) continue;
      stmts.push(approveCountStmt(c.id, value, by));
    }
    let updated = 0;
    if (stmts.length) {
      const batchRes = await db.batch(stmts);
      for (const r of batchRes) if (Number(r.meta?.changes)) updated++;
    }
    return jsonOk({ updated });
  }

  const getCountReviewRows = async () => {
    const { results } = await db.prepare(`
      SELECT i.id, i.name, i.part_code, i.unit, i.quantity, i.counted_quantity, i.counted_at, i.counted_by,
             COALESCE(i.previous_quantity, i.quantity) AS before_quantity,
             COALESCE(b.name, 'عام') AS branch_name
      FROM inventory i LEFT JOIN branches b ON b.id = i.branch_id
      WHERE i.counted_quantity IS NOT NULL
      ORDER BY i.name, i.id
    `).all();
    return results || [];
  };

  if (method === 'GET' && pathname === '/api/inventory/count-review') {
    const deny = requireRole('expenses_manager'); if (deny) return deny;
    return jsonOk({ items: await getCountReviewRows(), units: INVENTORY_UNITS });
  }

  if (method === 'GET' && (pathname === '/api/inventory/count-review/export.xlsx' || pathname === '/api/inventory/count-export.xlsx')) {
    const deny = requireRole('expenses_manager'); if (deny) return deny;
    const rows = (await getCountReviewRows()).map((r) => [
      r.branch_name, r.part_code || '', r.name, r.unit,
      Number(r.before_quantity) || 0, Number(r.counted_quantity) || 0,
      Number(r.counted_quantity) - Number(r.before_quantity),
      r.counted_at || '', r.counted_by || '',
    ]);
    const buf = buildTableXlsx({
      sheetName: 'شيت الجرد المعتمد',
      headers: ['الفرع', 'كود القطعة', 'اسم القطعة', 'الوحدة', 'الرصيد قبل الجرد', 'الرصيد المعتمد بعد الجرد', 'الفرق', 'تاريخ الاعتماد', 'اعتمد بواسطة'],
      widths: [24, 16, 28, 12, 18, 24, 12, 20, 20],
      rows,
    });
    return new Response(buf, {
      status: 200,
      headers: withSecHeaders({
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="count-review.xlsx"',
      }),
    });
  }

  if (method === 'GET' && (pathname === '/api/inventory/expenses/export.xlsx' || pathname === '/api/inventory/issues/export.xlsx')) {
    const deny = requireRole('expenses_manager'); if (deny) return deny;
    const { results } = await db.prepare(`
      SELECT i.name AS item_name, COALESCE(i.part_code, '') AS part_code,
             ii.qty, COALESCE(b.name, 'غير محدد') AS branch_name, ii.created_at, ii.issued_by
      FROM inventory_issues ii
      JOIN inventory i ON i.id = ii.inventory_id
      LEFT JOIN branches b ON b.id = ii.branch_id
      ORDER BY ii.id
    `).all();
    const rows = (results || []).map((r) => [
      r.item_name, r.part_code, Number(r.qty) || 0, r.branch_name, r.created_at || '', r.issued_by || '',
    ]);
    const buf = buildTableXlsx({
      sheetName: 'تقرير المصروفات',
      headers: ['اسم القطعة', 'كود القطعة', 'عدد المصروف', 'الفرع المصروف له', 'التاريخ', 'من قام بالصرف'],
      widths: [28, 18, 14, 26, 20, 22],
      rows,
    });
    return new Response(buf, {
      status: 200,
      headers: withSecHeaders({
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="expenses-report.xlsx"',
      }),
    });
  }

  /* ---------- Branches ---------- */
  if (method === 'GET' && pathname === '/api/branches') {
    const deny = requireAuth(); if (deny) return deny;
    const { results } = await db.prepare(`
      SELECT b.*, (SELECT COUNT(*) FROM equipment e WHERE e.branch_id=b.id) AS equipment_count
      FROM branches b ORDER BY b.id
    `).all();
    return jsonOk({ branches: results || [] });
  }

  if (method === 'POST' && pathname === '/api/branches') {
    const deny = requireRole('manager'); if (deny) return deny;
    const b = await readJson();
    const name = String(b?.name || '').trim().slice(0, 200);
    if (!name) return jsonFail(400, 'اسم الفرع مطلوب');
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = await nextBranchCode(db);
      try {
        const r = await db.prepare('INSERT INTO branches (name, code, address) VALUES (?,?,?)')
          .bind(name, code, String(b?.address || '').trim()).run();
        return jsonOk({ id: Number(r.meta?.last_row_id), code });
      } catch (e) {
        if (!/UNIQUE/i.test(String(e && e.message))) throw e;
      }
    }
    return jsonFail(500, 'تعذر توليد كود الفرع — أعد المحاولة');
  }

  if (method === 'PUT' && (m = /^\/api\/branches\/(\d+)$/.exec(pathname))) {
    const deny = requireRole('manager'); if (deny) return deny;
    const id = Number(m[1]);
    const existing = await db.prepare('SELECT code FROM branches WHERE id=?').bind(id).first();
    if (!existing) return jsonFail(404, 'الفرع غير موجود');
    const b = await readJson();
    const name = String(b?.name || '').trim().slice(0, 200);
    if (!name) return jsonFail(400, 'اسم الفرع مطلوب');
    await db.prepare('UPDATE branches SET name=?, address=? WHERE id=?').bind(name, String(b?.address || '').trim(), id).run();
    return jsonOk({ code: existing.code });
  }

  if (method === 'DELETE' && (m = /^\/api\/branches\/(\d+)$/.exec(pathname))) {
    const deny = requireRole('manager'); if (deny) return deny;
    const id = Number(m[1]);
    const tCount = await db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE branch_id=?').bind(id).first();
    if (Number(tCount?.n)) return jsonFail(400, 'لا يمكن حذف فرع له طلبات صيانة');
    if (await db.prepare('SELECT 1 AS ok FROM inventory_issues WHERE branch_id=?').bind(id).first()) {
      return jsonFail(400, 'لا يمكن حذف فرع له سجلات صرف من المخزن');
    }
    const detachRes = await db.prepare('UPDATE equipment SET branch_id=NULL, branch_deleted=1 WHERE branch_id=?').bind(id).run();
    await db.prepare('DELETE FROM branches WHERE id=?').bind(id).run();
    return jsonOk({ kept_equipment: Number(detachRes.meta?.changes) || 0 });
  }

  /* ---------- Equipment ---------- */
  const resolveEquipmentBranch = async (raw, missingStatus = 404) => {
    if (raw === 'general' || raw === null || raw === undefined || raw === '') return { ok: true, id: null };
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) return { ok: false, code: 400, msg: 'الفرع غير صالح' };
    if (!(await db.prepare('SELECT 1 AS ok FROM branches WHERE id=?').bind(id).first())) {
      return { ok: false, code: missingStatus, msg: 'الفرع غير موجود' };
    }
    return { ok: true, id };
  };

  if (method === 'GET' && pathname === '/api/equipment') {
    const deny = requireAuth(); if (deny) return deny;
    const branch = reqUrl.searchParams.get('branch');
    let where = '';
    let args = [];
    if (branch && branch !== 'all') {
      if (branch === 'general') where = 'WHERE e.branch_id IS NULL AND e.branch_deleted = 0';
      else if (branch === 'na') where = 'WHERE e.branch_deleted = 1';
      else { where = 'WHERE e.branch_id = ?'; args = [branch]; }
    }
    const { results } = await db.prepare(`
      SELECT e.*, CASE WHEN e.branch_deleted = 1 THEN 'N/A' ELSE COALESCE(b.name, 'عام') END AS branch_name
      FROM equipment e LEFT JOIN branches b ON b.id = e.branch_id
      ${where} ORDER BY CASE WHEN b.name IS NULL THEN 1 ELSE 0 END, e.branch_deleted, b.name, e.name
    `).bind(...args).all();
    return jsonOk({ equipment: results || [] });
  }

  if (method === 'POST' && pathname === '/api/equipment') {
    const deny = requireRole('manager'); if (deny) return deny;
    const b = await readJson();
    const br = await resolveEquipmentBranch(b?.branch_id, 400);
    if (!br.ok) return jsonFail(br.code, br.msg);
    if (!String(b?.name || '').trim()) return jsonFail(400, 'اسم المعدة مطلوب');
    const asset_code = await nextAssetCode(db, br.id);
    const r = await db.prepare(
      'INSERT INTO equipment (branch_id, name, model, serial, asset_code, location, qr_token) VALUES (?,?,?,?,?,?,?)'
    ).bind(br.id, String(b.name).trim().slice(0, 200), String(b?.model || ''), String(b?.serial || ''),
      asset_code, String(b?.location || ''), randomHex(24)).run();
    return jsonOk({ id: Number(r.meta?.last_row_id), asset_code });
  }

  if (method === 'GET' && pathname === '/api/equipment/template.csv') {
    const deny = requireAuth(); if (deny) return deny;
    const header = ['اسم المعدة', 'الموديل', 'الرقم التسلسلي', 'كود الأصل (يُولَّد تلقائياً)', 'الموقع داخل الفرع'];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [header.map(esc).join(',')];
    for (let i = 0; i < 10; i++) lines.push(header.map(() => esc('')).join(','));
    return new Response('\uFEFF' + lines.join('\r\n'), {
      status: 200,
      headers: withSecHeaders({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="equipment-template.csv"',
      }),
    });
  }

  if (method === 'GET' && pathname === '/api/equipment/export.xlsx') {
    const deny = requireRole('manager'); if (deny) return deny;
    const { results } = await db.prepare(`
      SELECT e.id, e.branch_id, e.name, e.model, e.serial, e.asset_code, e.location, e.branch_deleted,
             CASE WHEN e.branch_deleted = 1 THEN 'N/A' ELSE b.name END AS branch_name
      FROM equipment e LEFT JOIN branches b ON b.id = e.branch_id
      ORDER BY CASE WHEN b.name IS NULL THEN 1 ELSE 0 END, e.branch_deleted, b.name, e.name
    `).all();
    const groups = [];
    const byKey = new Map();
    for (const r of (results || [])) {
      const key = r.branch_deleted ? 'na' : (r.branch_id == null ? 'none' : `b${r.branch_id}`);
      if (!byKey.has(key)) {
        const g = { key, label: r.branch_name || 'عام / بدون فرع', rows: [] };
        byKey.set(key, g);
        groups.push(g);
      }
      byKey.get(key).rows.push(r);
    }
    const buf = buildEquipmentGroupsXlsx(
      groups,
      ['كود الأصل', 'اسم المعدة', 'الموديل', 'الرقم التسلسلي', 'الموقع'],
      [20, 26, 20, 20, 28]
    );
    return new Response(buf, {
      status: 200,
      headers: withSecHeaders({
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="equipment.xlsx"',
      }),
    });
  }

  if (method === 'POST' && pathname === '/api/equipment/bulk') {
    const deny = requireRole('manager'); if (deny) return deny;
    const body = await readJson();
    if (Object.prototype.hasOwnProperty.call(body, 'items') && !Array.isArray(body.items)) {
      return jsonFail(400, 'items يجب أن يكون مصفوفة');
    }
    const br = await resolveEquipmentBranch(body?.branch_id, 404);
    if (!br.ok) return jsonFail(br.code, br.msg);

    const cleanItems = [];
    if (Array.isArray(body?.items)) {
      if (!body.items.length) return jsonFail(400, 'أضف معدة واحدة على الأقل');
      if (body.items.length > 200) return jsonFail(400, 'الحد الأقصى 200 معدة في الدفعة الواحدة');
      for (const it of body.items) {
        if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
        const nm = String(it.name ?? '').trim();
        if (!nm || nm.length > 200) return jsonFail(400, 'اسم المعدة مطلوب لكل صف (200 حرف كحد أقصى)');
        cleanItems.push({
          name: nm,
          model: String(it.model ?? '').trim(),
          serial: String(it.serial ?? '').trim(),
          location: String(it.location ?? '').trim(),
        });
      }
      if (!cleanItems.length) return jsonFail(400, 'أضف معدة واحدة على الأقل');
    } else {
      const rows = Array.isArray(body?.rows) ? body.rows : [];
      if (rows.length > 200) return jsonFail(400, 'الحد الأقصى 200 معدة في الدفعة الواحدة');
      for (const r of rows) {
        if (!Array.isArray(r) || !String(r[0] || '').trim()) continue;
        cleanItems.push({
          name: String(r[0]).trim().slice(0, 200),
          model: String(r[1] || ''),
          serial: String(r[2] || ''),
          location: String(r[4] || ''),
        });
      }
    }

    const codes = [];
    for (const one of cleanItems) {
      const code = await nextAssetCode(db, br.id);
      await db.prepare(
        'INSERT INTO equipment (branch_id, name, model, serial, asset_code, location, qr_token) VALUES (?,?,?,?,?,?,?)'
      ).bind(br.id, one.name, one.model, one.serial, code, one.location, randomHex(24)).run();
      codes.push(code);
    }
    return jsonOk({ created: codes.length, codes, added: codes.length });
  }

  if (method === 'PUT' && (m = /^\/api\/equipment\/(\d+)$/.exec(pathname))) {
    const deny = requireRole('manager'); if (deny) return deny;
    const id = Number(m[1]);
    const existing = await db.prepare('SELECT id, asset_code, branch_id, branch_deleted FROM equipment WHERE id=?').bind(id).first();
    if (!existing) return jsonFail(404, 'المعدة غير موجودة');
    const b = await readJson();
    const keepBranch = !('branch_id' in b);
    let branchId = existing.branch_id;
    if (!keepBranch) {
      const br = await resolveEquipmentBranch(b.branch_id, 400);
      if (!br.ok) return jsonFail(br.code, br.msg);
      branchId = br.id;
    }
    const name = String(b?.name || '').trim();
    if (!name) return jsonFail(400, 'اسم المعدة مطلوب');
    const branchDeleted = keepBranch ? existing.branch_deleted : (branchId === null && existing.branch_deleted ? 1 : 0);
    const assetCode = existing.asset_code ? existing.asset_code : await nextAssetCode(db, branchId);
    await db.prepare(
      'UPDATE equipment SET branch_id=?, branch_deleted=?, name=?, model=?, serial=?, asset_code=?, location=? WHERE id=?'
    ).bind(branchId, branchDeleted, name.slice(0, 200), String(b?.model || ''), String(b?.serial || ''),
      assetCode, String(b?.location || ''), id).run();
    return jsonOk({ asset_code: assetCode });
  }

  if (method === 'DELETE' && (m = /^\/api\/equipment\/(\d+)$/.exec(pathname))) {
    const deny = requireRole('manager'); if (deny) return deny;
    const id = Number(m[1]);
    const tCount = await db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE equipment_id=?').bind(id).first();
    if (Number(tCount?.n)) return jsonFail(400, 'لا يمكن حذف معدة لها طلبات صيانة');
    await db.prepare('DELETE FROM equipment WHERE id=?').bind(id).run();
    return jsonOk();
  }

  if (method === 'GET' && (m = /^\/api\/equipment\/(\d+)\/qr\.png$/.exec(pathname))) {
    const deny = requireRole('manager'); if (deny) return deny;
    const e = await db.prepare('SELECT * FROM equipment WHERE id=?').bind(Number(m[1])).first();
    if (!e) return jsonFail(404, 'المعدة غير موجودة');
    const url = `${baseUrl}/t/new?e=${e.qr_token}`;
    const png = generateQrPng(url, { width: 600, margin: 2, errorCorrectionLevel: 'H' });
    return new Response(png, {
      status: 200,
      headers: withSecHeaders({ 'Content-Type': 'image/png' }),
    });
  }

  /* ---------- Users ---------- */
  if (method === 'GET' && pathname === '/api/users') {
    const deny = requireRole('manager', 'ops_manager', 'ops_supervisor'); if (deny) return deny;
    const { results } = await db.prepare(`
      SELECT u.id, u.name, u.username, u.role, u.branch_id, u.active, b.name AS branch_name
      FROM users u LEFT JOIN branches b ON b.id=u.branch_id ORDER BY u.id
    `).all();
    return jsonOk({ users: (results || []).filter((u) => canManageRole(user, u.role)) });
  }

  if (method === 'GET' && pathname === '/api/users/assignable') {
    const deny = requireRole('manager', 'supervisor'); if (deny) return deny;
    const { results } = await db.prepare(`
      SELECT id, name, role, full_name FROM users
      WHERE active = 1 AND role IN ('technician','supervisor','manager')
      ORDER BY role, name
    `).all();
    return jsonOk({ users: results || [] });
  }

  if (method === 'POST' && pathname === '/api/users') {
    const deny = requireRole('manager', 'ops_manager', 'ops_supervisor'); if (deny) return deny;
    const b = await readJson();
    if (!b?.name || !b?.username || !b?.pin || !b?.role) return jsonFail(400, 'كل الحقول مطلوبة');
    if (!canManageRole(user, b.role)) return jsonFail(403, 'ليست لديك صلاحية');
    const pv = validPinValue(b.pin, env);
    if (!pv.ok) return jsonFail(400, pv.error);
    if (!ROLES.includes(b.role)) return jsonFail(400, 'دور غير صالح');
    const uName = String(b.name).trim();
    const uUser = String(b.username).trim();
    if (!uName || !uUser || uName.length > 200 || uUser.length > 100) return jsonFail(400, 'الاسم واسم المستخدم مطلوبان');
    const uBranch = b.branch_id || null;
    if (uBranch !== null && !(await db.prepare('SELECT 1 AS ok FROM branches WHERE id=?').bind(uBranch).first())) {
      return jsonFail(400, 'الفرع غير موجود');
    }
    try {
      const pinHash = await hashPin(pv.pin);
      const r = await db.prepare('INSERT INTO users (name, username, pin_hash, role, branch_id) VALUES (?,?,?,?,?)')
        .bind(uName, uUser, pinHash, b.role, uBranch).run();
      return jsonOk({ id: Number(r.meta?.last_row_id), whatsapp_group: defaultGroupForRole(b.role) });
    } catch (_) {
      return jsonFail(400, 'اسم المستخدم مستخدم بالفعل');
    }
  }

  if (method === 'PUT' && (m = /^\/api\/users\/(\d+)$/.exec(pathname))) {
    const deny = requireRole('manager', 'ops_manager', 'ops_supervisor'); if (deny) return deny;
    const id = Number(m[1]);
    const target = await db.prepare('SELECT * FROM users WHERE id=?').bind(id).first();
    if (!target) return jsonFail(404, 'المستخدم غير موجود');
    const b = await readJson();
    const role = b.role === undefined ? target.role : b.role;
    const active = b.active === undefined ? target.active : (b.active ? 1 : 0);
    if (!canManageRole(user, target.role) || !canManageRole(user, role)) return jsonFail(403, 'ليست لديك صلاحية');
    if (id === user.id && (role !== user.role || !active)) {
      return jsonFail(400, 'لا يمكنك تخفيض دورك أو تعطيل حسابك');
    }
    if (!ROLES.includes(role)) return jsonFail(400, 'دور غير صالح');
    const name = b.name === undefined ? target.name : String(b.name).trim();
    if (!name) return jsonFail(400, 'الاسم مطلوب');
    const branchId = b.branch_id === undefined ? target.branch_id : (b.branch_id || null);
    if (branchId !== null && branchId !== target.branch_id &&
        !(await db.prepare('SELECT 1 AS ok FROM branches WHERE id=?').bind(branchId).first())) {
      return jsonFail(400, 'الفرع غير موجود');
    }
    if (b.pin) {
      const pv = validPinValue(b.pin, env);
      if (!pv.ok) return jsonFail(400, pv.error);
      const pinHash = await hashPin(pv.pin);
      await db.prepare('UPDATE users SET name=?, role=?, branch_id=?, active=?, pin_hash=? WHERE id=?')
        .bind(name, role, branchId, active, pinHash, id).run();
      await destroyUserSessions(db, id, sess.sid);
    } else {
      await db.prepare('UPDATE users SET name=?, role=?, branch_id=?, active=? WHERE id=?')
        .bind(name, role, branchId, active, id).run();
    }
    if (!active) await destroyUserSessions(db, id);
    return jsonOk();
  }

  if (method === 'DELETE' && (m = /^\/api\/users\/(\d+)$/.exec(pathname))) {
    const deny = requireRole('manager', 'ops_manager', 'ops_supervisor'); if (deny) return deny;
    const id = Number(m[1]);
    if (!Number.isInteger(id) || id <= 0) return jsonFail(400, 'معرف المستخدم غير صالح');
    if (id === user.id) return jsonFail(400, 'لا يمكنك حذف نفسك');
    const tgt = await db.prepare('SELECT role FROM users WHERE id=?').bind(id).first();
    if (tgt && !canManageRole(user, tgt.role)) return jsonFail(403, 'ليست لديك صلاحية');
    const r = await db.prepare('DELETE FROM users WHERE id=?').bind(id).run();
    if (!Number(r.meta?.changes)) return jsonFail(404, 'المستخدم غير موجود');
    await destroyUserSessions(db, id);
    return jsonOk();
  }

  /* ---------- Settings, Network Info & Cloud WhatsApp Mode ---------- */
  if (method === 'GET' && pathname === '/api/network-info') {
    const deny = requireAuth(); if (deny) return deny;
    return jsonOk({ lanUrl: baseUrl });
  }

  const groupForUser = async (u) => {
    const rawGroup = await getSetting(db, 'whatsapp_group', '');
    if (!isUnconfiguredGroup(rawGroup)) return rawGroup;
    return defaultGroupForRole(u.role) || '';
  };

  if (method === 'GET' && pathname === '/api/settings') {
    const deny = requireAuth(); if (deny) return deny;
    const { results } = await db.prepare('SELECT key, value FROM settings').all();
    const isExpenses = !WHATSAPP_ROLES.includes(user.role); // no WhatsApp: expenses/ops
    const settings = Object.fromEntries(
      (results || [])
        .filter((r) => !String(r.key || '').startsWith('github_'))
        .filter((r) => !isExpenses || !r.key.startsWith('whatsapp_'))
        .map((r) => [r.key, r.value])
    );
    settings.base_url = baseUrl;
    const payload = {
      settings,
      network: { port: 443, httpsEnabled: true, httpsPort: 443, lanHost: reqUrl.hostname },
    };
    if (!isExpenses) {
      const grp = await groupForUser(user);
      if (grp) settings.whatsapp_group = grp;
      else delete settings.whatsapp_group;
      payload.whatsapp = cloudWaStatus(user, grp);
    }
    return jsonOk(payload);
  }

  if (method === 'PUT' && pathname === '/api/settings') {
    const deny = requireRole('manager'); if (deny) return deny;
    const body = await readJson();
    const entries = Object.entries(body || {});
    for (const [k, v] of entries) {
      const s = String(v);
      if (!SETTINGS_KEYS.has(k)) return jsonFail(400, `مفتاح إعداد غير معروف: ${k}`);
      if (s.length > 500) return jsonFail(400, 'قيمة الإعداد طويلة جداً');
      if (k === 'base_url') {
        try {
          const u = new URL(s);
          if (!['http:', 'https:'].includes(u.protocol)) throw new Error('protocol');
        } catch (_) { return jsonFail(400, 'base_url يجب أن يكون رابط http/https صالحاً'); }
      }
      if (k === 'whatsapp_group' && s.length > 200) return jsonFail(400, 'اسم المجموعة طويل جداً');
      if (k.startsWith('oee_')) {
        const num = Number(s);
        if (!Number.isFinite(num) || num <= 0 || num > 100000) return jsonFail(400, `قيمة ${k} غير صالحة`);
      }
    }
    for (const [k, v] of entries) await setSettingValue(db, k, v);
    return jsonOk({ whatsapp: cloudWaStatus(user, await groupForUser(user)) });
  }

  if (method === 'GET' && pathname === '/api/whatsapp/status') {
    const deny = requireRole(...WHATSAPP_ROLES); if (deny) return deny;
    return jsonOk(cloudWaStatus(user, await groupForUser(user)));
  }

  if (method === 'GET' && pathname === '/api/whatsapp/qr.png') {
    const deny = requireRole(...WHATSAPP_ROLES); if (deny) return deny;
    return jsonFail(404, 'النسخة السحابية تعمل بالإرسال الفوري بنقرة واحدة عبر واتساب + إشعارات الجهاز (Web Push)');
  }

  if (method === 'POST' && pathname === '/api/whatsapp/reconnect') {
    const deny = requireRole(...WHATSAPP_ROLES); if (deny) return deny;
    return jsonOk({
      reconnected: false,
      userId: user.id,
      note: 'النسخة السحابية لا تتطلب ربط متصفح واتساب — استخدم زر «📲 إرسال عبر واتساب» من تفاصيل البلاغ أو إشعارات الجهاز (Web Push)',
    });
  }

  if (method === 'POST' && pathname === '/api/whatsapp/test') {
    const deny = requireRole(...WHATSAPP_ROLES); if (deny) return deny;
    return jsonOk({
      sent: false,
      queued: false,
      reason: 'cloud_one_click',
      message: 'في الاستضافة السحابية المجانية: افتح أي بلاغ واضغط «📋 نص الإشعار» ← «📲 إرسال عبر واتساب» للإرسال بضغطة واحدة، وفعّل «🔔 إشعارات الجهاز» للتنبيهات التلقائية.',
    });
  }

  if (method === 'POST' && pathname === '/api/github-sync/trigger') {
    const ts = String(request.headers.get('X-Sync-Timestamp') || '');
    const sig = String(request.headers.get('X-Sync-Signature') || '');
    const nowSec = Math.floor(Date.now() / 1000);
    const tsNum = Number(ts);
    if (!ts || !sig || !Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > 300) {
      return jsonFail(401, 'توقيع المزامنة غير صالح');
    }
    const expected = nodeCrypto.createHmac('sha256', secret).update(`gh-sync:${ts}`).digest('hex');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !nodeCrypto.timingSafeEqual(a, b)) {
      return jsonFail(401, 'توقيع المزامنة غير صالح');
    }
    const result = await maybeSyncD1ToGitHub(env, { reason: 'cli-trigger', minIntervalMs: 0, force: true });
    return jsonOk({ sync: result });
  }

  if (method === 'GET' && pathname === '/api/github-sync/status') {
    const deny = requireRole('manager'); if (deny) return deny;
    return jsonOk({
      configured: !!String(env.GITHUB_TOKEN || '').trim(),
      repo: String(env.GITHUB_REPO || DEFAULT_GITHUB_REPO).trim(),
      lastSyncMs: Number(await getSetting(db, 'github_last_sync_ms', '0')) || 0,
      lastHash: await getSetting(db, 'github_last_hash', ''),
      pending: (await getSetting(db, 'github_pending', '0')) === '1',
      lastError: await getSetting(db, 'github_last_error', ''),
    });
  }

  if (method === 'POST' && pathname === '/api/github-sync/now') {
    const deny = requireRole('manager'); if (deny) return deny;
    const result = await maybeSyncD1ToGitHub(env, { reason: 'manual-admin', minIntervalMs: 0, force: true });
    return jsonOk({ sync: result });
  }

  if (method === 'GET' && pathname === '/api/setup-qr.png') {
    const deny = requireRole('manager'); if (deny) return deny;
    const png = generateQrPng(baseUrl, { width: 360, margin: 2, errorCorrectionLevel: 'M' });
    return new Response(png, { status: 200, headers: withSecHeaders({ 'Content-Type': 'image/png' }) });
  }

  return jsonFail(404, 'المسار غير موجود');
}

const SPA_ROUTES = new Set(['/', '/requester', '/t/new', '/t/confirm', '/t/track']);
const NON_DATA_WRITE_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/logout',
  '/api/notifications/read',
  '/api/push/subscribe',
  '/api/push/unsubscribe',
  '/api/whatsapp/test',
  '/api/whatsapp/reconnect',
  '/api/github-sync/now',
  '/api/github-sync/trigger',
]);

export default {
  async fetch(request, env, ctx) {
    try {
      const reqUrl = new URL(request.url);
      if (reqUrl.pathname.startsWith('/api/')) {
        const res = await handleApi(request, env, ctx, reqUrl);
        const method = request.method.toUpperCase();
        if (
          res.status === 200 &&
          ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
          !NON_DATA_WRITE_PATHS.has(reqUrl.pathname) &&
          env.GITHUB_TOKEN
        ) {
          // Only flag the change here (1 cheap query). The 15-minute Cron does the actual GitHub push
          // in its own invocation, keeping user requests within Cloudflare Free-tier D1/CPU limits.
          const flag = markGithubPending(env.DB).catch(() => {});
          if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(flag);
          else await flag;
        }
        return res;
      }
      if (reqUrl.pathname === '/setup') {
        const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>نظام الصيانة</title></head><body style="font-family:Tahoma,sans-serif;text-align:center;padding:32px"><h2>🔒 الموقع يعمل بشهادة HTTPS رسمية وموثوقة تلقائياً</h2><p>لا تحتاج الموبايلات إلى تثبيت أي شهادة أمان على هذه النسخة السحابية.</p><p><a href="/" style="display:inline-block;padding:12px 24px;background:#1d4ed8;color:#fff;border-radius:10px;text-decoration:none;font-weight:bold">فتح نظام الصيانة</a></p></body></html>`;
        return new Response(html, {
          status: 200,
          headers: withSecHeaders({ 'Content-Type': 'text/html; charset=utf-8' }, false),
        });
      }

      if (env.ASSETS) {
        if (SPA_ROUTES.has(reqUrl.pathname)) {
          // Request '/' (not '/index.html') so Cloudflare Static Assets returns 200 HTML
          // instead of a 307 canonical redirect to '/' that would strip /t/new?e=<qr_token>!
          let res = await env.ASSETS.fetch(new Request(new URL('/', reqUrl.origin), { method: 'GET' }));
          if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get('Location');
            if (loc) res = await env.ASSETS.fetch(new Request(new URL(loc, reqUrl.origin), { method: 'GET' }));
          }
          const headers = new Headers(res.headers);
          for (const [k, v] of Object.entries(BASE_SECURITY_HEADERS)) headers.set(k, v);
          return new Response(res.body, { status: 200, headers });
        }
        const assetRes = await env.ASSETS.fetch(request);
        const headers = new Headers(assetRes.headers);
        for (const [k, v] of Object.entries(BASE_SECURITY_HEADERS)) headers.set(k, v);
        return new Response(assetRes.body, { status: assetRes.status, headers });
      }

      return new Response('Static assets binding not configured', { status: 500 });
    } catch (err) {
      console.error('[Worker Error]', err && err.stack ? err.stack : err);
      return jsonFail(500, 'حدث خطأ في السيرفر');
    }
  },

  async scheduled(event, env, ctx) {
    const task = (async () => {
      const confirmed = await autoConfirmStaleTickets(env.DB);
      await env.DB.prepare('DELETE FROM sessions WHERE expires <= ?').bind(Date.now()).run();
      try { await gdBackup.maybeBackupD1ToDrive(env); } catch (_) {}
      if (!env.GITHUB_TOKEN) return;
      if (confirmed > 0) await markGithubPending(env.DB);
      const pendingRow = await env.DB.prepare("SELECT value FROM settings WHERE key = 'github_pending'").first();
      const lastRow = await env.DB.prepare("SELECT value FROM settings WHERE key = 'github_last_sync_ms'").first();
      const pending = pendingRow && String(pendingRow.value) === '1';
      const stale = Date.now() - (Number(lastRow && lastRow.value) || 0) > 24 * 3600 * 1000;
      if (pending || stale) {
        await maybeSyncD1ToGitHub(env, { reason: pending ? 'data-changed' : 'daily-check', minIntervalMs: 0 });
      }
    })();
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task);
    else await task;
  },
};
