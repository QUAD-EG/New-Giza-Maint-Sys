'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const https = require('https');
const express = require('express');
const session = require('express-session');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const webpush = require('web-push');
const config = require('./config');
const ROLES = config.roles; // قائمة الأدوار المعتمدة (تشمل expenses_manager)
const { db, token, ticketCode, nextBranchCode, getSetting, setSettingValue, fullTicket, notifyUsers, notifyRole } = require('./db');
const { startAutoConfirmScheduler } = require('./autoconfirm');
const { startBackups } = require('./backup');
const { LoginGuard } = require('./login-guard');
const whatsapp = require('./whatsapp');
const httpsTools = require('./https');
const autocert = require('./autocert');

const app = express();
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// HTTPS تلقائي (ما لم تُضبط HTTPS_PFX/HTTPS_CERT صراحةً): يُحسم قبل إعداد كوكي الجلسة.
{
  const autoHttps = autocert.resolveAutoHttps({
    env: process.env, projectDir: path.join(__dirname, '..'), demo: config.demo,
    plainPort: config.port, explicit: config.https,
  });
  config.https = autoHttps.https;
  config.autoHttps = autoHttps.info;
  config.cookieSecure = httpsTools.resolveCookieSecure(process.env.COOKIE_SECURE, config.baseUrl, config.https.enabled);
}

// Express 4 لا يمرّر الـ rejected promises من المسارات async إلى معالج الأخطاء،
// وأي استثناء SQLite غير معالج قد يُنهّي العملية تحت Node الحديث.
process.on('unhandledRejection', (reason) => {
  console.error('[حرج] unhandledRejection:', reason && reason.stack ? reason.stack : reason);
});
process.on('uncaughtException', (err) => {
  console.error('[حرج] uncaughtException:', err && err.stack ? err.stack : err);
});

app.disable('x-powered-by');

// خلف وكيل عكسي فقط (nginx/Caddy): TRUST_PROXY=1 (أو true/عنوان). الافتراضي: لا ثقة بـ X-Forwarded-For،
// فلا يستطيع عميل في الشبكة تزوير IP ليتحايل على قفل محاولات الدخول.
{
  const tp = String(process.env.TRUST_PROXY || '').trim();
  if (tp) app.set('trust proxy', /^\d+$/.test(tp) ? Number(tp) : (/^true$/i.test(tp) ? true : tp));
}

// S21: ترويسات أمان صريحة بدون الاعتماد على helmet
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: mediastream:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'");
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  // لا HSTS: الشبكة الداخلية تستخدم شهادة CA خاصة (انظر README — قسم HTTPS)
  // ردود الـ API تحوي بيانات خاصة بالمستخدم: لا تخزين مؤقت في المتصفح/الوسطاء
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});

// حد معدّل بسيط للمسارات العامة (بلا دخول) لمنع تخمين أكواد البلاغات/الرموز — لكل IP في الذاكرة
const PUBLIC_RATE_MAX = 240;           // طلب/دقيقة لكل IP
const publicHits = new Map();
const publicRateTimer = setInterval(() => publicHits.clear(), 60 * 1000);
if (publicRateTimer.unref) publicRateTimer.unref();
app.use('/api/public', (req, res, next) => {
  const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  const n = (publicHits.get(ip) || 0) + 1;
  publicHits.set(ip, n);
  if (n > PUBLIC_RATE_MAX) return res.status(429).json({ ok: false, error: 'طلبات كثيرة — حاول بعد قليل' });
  next();
});

// حد إنشاء البلاغات لكل مستخدم مسجّل: 30 بلاغاً / 10 دقائق (نافذة ثابتة في الذاكرة، مثل الحد العام)
const TICKET_RATE_MAX = 30;
const ticketHits = new Map();
const ticketRateTimer = setInterval(() => ticketHits.clear(), 10 * 60 * 1000);
if (ticketRateTimer.unref) ticketRateTimer.unref();
function ticketRate(req, res, next) {
  const uid = String(req.session && req.session.user ? req.session.user.id : (req.ip || 'unknown'));
  const n = (ticketHits.get(uid) || 0) + 1;
  ticketHits.set(uid, n);
  if (n > TICKET_RATE_MAX) return res.status(429).json({ ok: false, error: 'بلاغات كثيرة في وقت قصير — حاول بعد قليل' });
  next();
}

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(cookieParser());

// S16: تخزين الجلسات في SQLite بدل MemoryStore (same database, مع تنظيف للمنتهية)
class SQLiteSessionStore extends session.Store {
  constructor(database) {
    super();
    this.db = database;
    this.db.exec(`CREATE TABLE IF NOT EXISTS sessions (
      sid  TEXT PRIMARY KEY,
      sess TEXT NOT NULL,
      expires INTEGER NOT NULL
    )`);
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires)');
    const cleanup = () => {
      try { this.db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now()); } catch (_) {}
    };
    cleanup();
    this.timer = setInterval(cleanup, 60 * 60 * 1000);
    if (this.timer.unref) this.timer.unref();
  }
  _exp(sess) {
    return (sess && sess.cookie && sess.cookie.expires) ? new Date(sess.cookie.expires).getTime() : Date.now() + 12 * 3600 * 1000;
  }
  get(sid, cb) {
    try {
      const row = this.db.prepare('SELECT sess, expires FROM sessions WHERE sid=?').get(sid);
      if (!row) return cb(null, null);
      if (row.expires <= Date.now()) { this.destroy(sid, () => cb(null, null)); return; }
      cb(null, JSON.parse(row.sess));
    } catch (err) { cb(err); }
  }
  set(sid, sess, cb) {
    try {
      this.db.prepare(`INSERT INTO sessions (sid, sess, expires) VALUES (?,?,?)
        ON CONFLICT(sid) DO UPDATE SET sess=excluded.sess, expires=excluded.expires`)
        .run(sid, JSON.stringify(sess), this._exp(sess));
      cb(null);
    } catch (err) { cb(err); }
  }
  destroy(sid, cb) {
    try { this.db.prepare('DELETE FROM sessions WHERE sid=?').run(sid); cb(null); } catch (err) { cb(err); }
  }
  touch(sid, sess, cb) {
    try { this.db.prepare('UPDATE sessions SET expires=? WHERE sid=?').run(this._exp(sess), sid); cb(null); } catch (err) { cb(err); }
  }
}

const REMEMBER_MS = 90 * 24 * 60 * 60 * 1000; // "تذكّر الجهاز" عند الدخول

app.use(session({
  name: 'maint.sid',                       // S7: اسم مخصص
  secret: config.sessionSecret,
  store: new SQLiteSessionStore(db),
  resave: false,
  rolling: false,                          // S7
  saveUninitialized: false,
  cookie: {
    maxAge: 1000 * 60 * 60 * 12,
    httpOnly: true,
    secure: config.cookieSecure,           // S7
    sameSite: 'strict',                    // S15
  },
}));

// S15/S7: فحص Origin/Referer على الطلبات التي تغيّر حالةً ما دام هناك كوOKIE جلسة.
// غياب الترويسة يُرفض الآن — عملاء API من المتوقع أن يرسلوا Origin صريحاً.
function sameSiteRequest(req) {
  const host = req.headers.host; // يشمل المنفذ (مثلاً 192.168.1.50:3443 عند HTTPS)
  const check = (value) => {
    try {
      const u = new URL(value);
      return u.host === host || u.host === new URL(config.baseUrl).host;
    } catch (_) { return false; }
  };
  if (req.headers.origin) return check(req.headers.origin);
  if (req.headers.referer) return check(req.headers.referer);
  return false;
}
app.use((req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  if (!req.headers.cookie) return next(); // مسارات عامة بلا جلسة
  if (!sameSiteRequest(req)) return fail(res, 403, 'طلب من مصدر غير مسموح');
  next();
});

function ok(res, data) { res.json({ ok: true, ...(data || {}) }); }
function fail(res, code, msg) { res.status(code).json({ ok: false, error: msg }); }

/* ---------------- مساعدات أمان مشتركة ---------------- */

// S3/N1: حارس الدخول — قفل مركّب IP+اسم، بتنظيف دوري وسقف ذاكرة
const loginGuard = new LoginGuard();

// S5: آلة حالات صارمة على السيرفر
// الحالات المعروفة فقط — أي قيمة أخرى تُرفض حتى للمدير (لا حقن/قيم عشوائية)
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
// override = true للمدير فقط: يتجاوز ترتيب الحالات، لكن يظل ملتماً بالقائمة البيضاء
function assertTransition(t, next, res, override = false) {
  if (!t) { fail(res, 404, 'الطلب غير موجود'); return false; }
  if (!VALID_TICKET_STATUSES.has(next)) {
    fail(res, 400, 'حالة الطلب غير صالحة');
    return false;
  }
  if (!override && !(ALLOWED_TRANSITIONS[t.status] || []).includes(next)) {
    fail(res, 400, `تغيير الحالة من «${t.status}» إلى «${next}» غير مسموح`);
    return false;
  }
  return true;
}
function applyTransition(t, next, setClause, args, res, override = false) {
  if (!assertTransition(t, next, res, override)) return false;
  const info = db.prepare(`UPDATE tickets SET status=?, ${setClause} WHERE id=? AND status=?`)
    .run(next, ...args, t.id, t.status);
  if (!Number(info.changes)) { fail(res, 409, 'تغيّرت حالة الطلب — أعد المحاولة'); return false; }
  return true;
}

// S18: كميات صحيحة ومحدودة
function validQty(raw, { integer = true, max = 100000 } = {}) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > max || (integer && !Number.isInteger(n))) return null;
  return n;
}
// S2: سياسة رقم سري واحدة لكل المسارات (6–128، ورفض الافتراضي 1234 في الإنتاج)
function validPin(raw, res) {
  const pin = String(raw ?? '');
  // استثناء موثّق: 1234 مسموح به صراحةً في التجريبية أو بعلم ALLOW_DEFAULT_ADMIN_PIN للاختبار
  if (pin === '1234' && (config.demo || config.allowDefaultAdminPin)) return pin;
  if (!config.demo && !config.allowDefaultAdminPin && pin === '1234') {
    if (res) fail(res, 400, 'الرقم السري الافتراضي 1234 ممنوع في الوضع الحقيقي');
    return null;
  }
  if (pin.length < 6 || pin.length > 128) {
    if (res) fail(res, 400, 'الرقم السري يجب أن يكون بين 6 و128 حرفاً');
    return null;
  }
  return pin;
}

// S10: مفاتيح الإعدادات المسموحة فقط
const SETTINGS_KEYS = new Set(['base_url', 'whatsapp_group', 'oee_planned_hours', 'oee_days_per_month']);
function validSetting(key, value, res) {
  const v = String(value);
  if (!SETTINGS_KEYS.has(key)) { fail(res, 400, `مفتاح إعداد غير معروف: ${key}`); return false; }
  if (v.length > 500) { fail(res, 400, 'قيمة الإعداد طويلة جداً'); return false; }
  if (key === 'base_url') {
    try {
      const u = new URL(v);
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error('protocol');
    } catch (_) { fail(res, 400, 'base_url يجب أن يكون رابط http/https صالحاً'); return false; }
  }
  if (key === 'whatsapp_group' && v.length > 200) { fail(res, 400, 'اسم المجموعة طويل جداً'); return false; }
  if (key.startsWith('oee_')) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || n > 100000) { fail(res, 400, `قيمة ${key} غير صالحة`); return false; }
  }
  return true;
}

// S14: Endpoint اشتراك Push يجب أن يكون HTTPS ومضيفاً عاماً
function validPushEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  let u;
  try { u = new URL(endpoint); } catch (_) { return false; }
  if (u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  if (['localhost', '0.0.0.0', '::1'].includes(h)) return false;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h) || h.startsWith('[')) return false;
  // قائمة مضيفين لخدمات الدفع المعروفة فقط (منع SSRF نحو شبكة داخلية أو مضيف عشوائي)
  return ['.googleapis.com', '.push.services.mozilla.com', '.notify.windows.com', '.push.apple.com']
    .some((s) => h.endsWith(s));
}

// S1: الجلسة ليست مصدر الحقيقة — نقرأ المستخدم من قاعدة البيانات في كل طلب،
// فتعطيل الحساب أو تغيير دوره أو حذفه يسري فوراً بدل انتظار انتهاء الجلسة.
function refreshSessionUser(req) {
  const sess = req.session;
  if (!sess || !sess.user) return null;
  const fresh = db.prepare(`SELECT id, name, role, branch_id, active, full_name, phone, job_title, profile_complete
    FROM users WHERE id=?`).get(sess.user.id);
  if (!fresh || !Number(fresh.active)) {
    try { sess.destroy(() => {}); } catch (_) {}
    return null;
  }
  Object.assign(sess.user, {
    id: fresh.id, name: fresh.name, role: fresh.role, branch_id: fresh.branch_id,
    full_name: fresh.full_name, phone: fresh.phone, job_title: fresh.job_title,
    profile_complete: !!fresh.profile_complete,
  });
  return sess.user;
}

// S1: إبطال كل جلسات المستخدم (عدا الجلسة الحالية اختيارياً) عند تغيير الرقم السري أو حذف الحساب
function destroyUserSessions(userId, exceptSid) {
  const rows = db.prepare('SELECT sid, sess FROM sessions').all();
  const del = db.prepare('DELETE FROM sessions WHERE sid=?');
  let n = 0;
  for (const r of rows) {
    if (exceptSid && r.sid === exceptSid) continue;
    try {
      const parsed = JSON.parse(r.sess);
      if (parsed && parsed.user && String(parsed.user.id) === String(userId)) {
        del.run(r.sid); n++;
      }
    } catch (_) { /* جلسة تالفة — تُترك للتنظيف الدوري */ }
  }
  return n;
}

function requireAuth(req, res, next) {
  if (!refreshSessionUser(req)) return fail(res, 401, 'تسجيل الدخول مطلوب أولاً');
  next();
}
function requireRole(...roles) {
  return (req, res, next) => {
    const user = refreshSessionUser(req);
    if (!user) return fail(res, 401, 'تسجيل الدخول مطلوب');
    if (!roles.includes(user.role)) return fail(res, 403, 'ليست لديك صلاحية');
    next();
  };
}

// الأدوار المسموحة بكارت الواتساب: كل الحسابات عدا «إدارة المصروفات».
// القائمة البيضاء أدناه تمنع expenses_manager أيضاً؛ تكرارها هنا دفاع في العمق.
const WHATSAPP_ROLES = ['manager'];

// S23: كل مسار يعرض حالة جلسة المستخدم الحالي فقط — لا حالة مشتركة ولا جلسة غيره.
// مسار الجلسة المحلي لا يُرسل لغير المدير (تقليل تسريب مسارات السيرفر).
function waStatusFor(req) {
  const st = whatsapp.statusForUser(req.session.user.id, req.session.user.role);
  if (req.session.user.role === 'manager') return st;
  const { sessionPath, ...view } = st;
  return view;
}

// مستلمو إشعار البلاغ: كل واحد يرسل من جلسته هو إلى جروب دوره هو.
function waRecipients(roles, extraUserId, extraRole) {
  const out = new Map();
  const rows = db.prepare('SELECT id, role FROM users WHERE active = 1').all();
  for (const u of rows) {
    if (roles.includes(u.role)) out.set(String(u.id), { id: u.id, role: u.role });
  }
  if (extraUserId && WHATSAPP_ROLES.includes(extraRole)) {
    out.set(String(extraUserId), { id: extraUserId, role: extraRole });
  }
  return [...out.values()];
}

// دور «إدارة المصروفات» محصور في القائمة البياضة أدناه — أي مسار /api/* آخر يُرفض
// صراحةً بـ 403 حتى لو كان مفتوحاً لأدوار أخرى أو كان مساراً عاماً (منع تخمين Endpoint).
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
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  const user = refreshSessionUser(req);
  if (!user || user.role !== 'expenses_manager') return next();
  if (EXPENSES_MANAGER_ALLOW.has(`${req.method} ${req.path}`)) return next();
  return fail(res, 403, 'ليست لديك صلاحية');
});

/* ---------------- إشعارات Web Push ---------------- */
if (config.vapid.publicKey && config.vapid.privateKey) {
  // F2: قيمة VAPID خاطئة لا يجب أن تمنع السيرفر من القلاع — حذّر وعطّل Push بدل الإجهاض.
  try {
    webpush.setVapidDetails(config.vapid.subject, config.vapid.publicKey, config.vapid.privateKey);
  } catch (err) {
    config.vapid.publicKey = '';
    config.vapid.privateKey = '';
    console.warn('[تحذير] مفاتيح VAPID غير صالحة — إشعارات Web Push معطّلة:',
      err && err.message ? err.message : String(err));
  }
}

// S9: إرسال إشعار فوري للأدوار المعنية في الفرع فقط، بأقل قدر من البيانات
async function notifyPushAll(title, body, url, opts = {}) {
  if (!config.vapid.publicKey || !config.vapid.privateKey) return { sent: 0, failed: 0 };
  const roles = Array.isArray(opts.roles) && opts.roles.length ? opts.roles : ['manager', 'technician', 'supervisor'];
  const branchId = opts.branchId;
  const subs = db.prepare(`
    SELECT ps.id, ps.endpoint, ps.subscription, u.role, u.branch_id
    FROM push_subscriptions ps JOIN users u ON u.id = ps.user_id WHERE u.active = 1
  `).all().filter((s) => roles.includes(s.role) &&
    (branchId == null || s.role === 'manager' || s.branch_id == null || String(s.branch_id) === String(branchId)));
  if (!subs.length) return { sent: 0, failed: 0 };
  const payload = JSON.stringify({ title, body, url: url || '/', tag: 'maint-' + Date.now() });
  const tasks = subs.map(async (s) => {
    try {
      const subscription = JSON.parse(s.subscription);
      await webpush.sendNotification(subscription, payload, { TTL: 60 * 60 * 48 });
      return true;
    } catch (err) {
      const status = err && err.statusCode;
      if (status === 404 || status === 410) {
        db.prepare('DELETE FROM push_subscriptions WHERE id=?').run(s.id);
      }
      console.warn('Web Push فشل:', status || (err && err.message));
      return false;
    }
  });
  const results = await Promise.allSettled(tasks);
  const sent = results.filter((r) => r.status === 'fulfilled' && r.value === true).length;
  return { sent, failed: results.length - sent };
}

/* ---------------- المصادقة ---------------- */
// Express 4 لا يلتقط رفض الـ promise في المسارات async — نمرّره لمعالج الأخطاء بدل أن يعلق الطلب.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

app.post('/api/auth/login', wrap(async (req, res) => {
  const { username, pin } = req.body || {};
  if (!username || !pin) return fail(res, 400, 'اسم المستخدم والرقم السري مطلوبان');
  const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  const uname = String(username).trim();
  const keys = loginGuard.keys(ip, uname);
  // N1: القفل على (IP + اسم) أو على مستوى IP فقط — لا قفل عالمي للحساب من IPs مختلفة
  if (loginGuard.isBlocked(keys.ip) || loginGuard.isBlocked(keys.pair))
    return fail(res, 429, 'محاولات دخول كثيرة — حاول بعد 15 دقيقة');

  const u = db.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?) AND active = 1').get(uname);
  // S3: مقارنة غير متزامنة وتأخير ثابت/متصاعد عند الفشل حتى لا يتميّز المستخدم غير الموجود
  const valid = !!u && await bcrypt.compare(String(pin), u.pin_hash);
  if (!valid) {
    [keys.ip, keys.pair, keys.user].forEach((k) => loginGuard.record(k));
    console.warn('[أمان] محاولة دخول فاشلة:', JSON.stringify({ ip, username: uname, at: new Date().toISOString() }));
    await new Promise((r) => setTimeout(r, loginGuard.delayFor(keys.user)));
    return fail(res, 401, 'بيانات الدخول غير صحيحة');
  }
  loginGuard.clear(keys.ip);
  loginGuard.clear(keys.pair);
  // N1: لا نُمحى العدّاد التراكمي لاسم المستخدم عند نجاح عابر (يُستخدم للتأخير فقط)
  // S7: تجديد معرّف الجلسة بعد نجاح الدخول قبل كتابة بيانات المستخدم (منع session fixation)
  req.session.regenerate((err) => {
    if (err) return fail(res, 500, 'تعذر بدء الجلسة');
    const remember = req.body.remember === true || req.body.remember === 'on' || req.body.remember === '1';
    if (remember) req.session.cookie.maxAge = REMEMBER_MS;
    req.session.user = {
      id: u.id, name: u.name, username: u.username, role: u.role, branch_id: u.branch_id,
      full_name: u.full_name, phone: u.phone, job_title: u.job_title,
      profile_complete: !!u.profile_complete,
    };
    ok(res, { user: req.session.user });
  });
}));

// S2: تغيير الرقم السري من داخل النظام (الواجهة تحتاج زرار — يُذكر في التقرير)
// POST هو المسار الأصلي؛ PUT متاح أيضاً كاسم مستعار لتوافق عقد دور مدير المصروفات.
const changePinHandler = wrap(async (req, res) => {
  const current = String(req.body?.current_pin || '');
  const next = validPin(req.body?.new_pin, res);
  if (next === null) return;
  const u = db.prepare('SELECT pin_hash FROM users WHERE id=?').get(req.session.user.id);
  if (!u || !await bcrypt.compare(current, u.pin_hash)) return fail(res, 401, 'الرقم السري الحالي غير صحيح');
  db.prepare('UPDATE users SET pin_hash=? WHERE id=?').run(bcrypt.hashSync(next, 10), req.session.user.id);
  // S1: باقي أجهزة المستخدم تفقد صلاحيتها فور تغيير الرقم السري
  destroyUserSessions(req.session.user.id, req.sessionID);
  ok(res);
});
app.post('/api/me/change-pin', requireAuth, changePinHandler);
app.put('/api/me/change-pin', requireAuth, changePinHandler);
app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => ok(res));
});
app.get('/api/auth/me', (req, res) => ok(res, { user: refreshSessionUser(req) || null, demo: config.demo }));

// بيانات شخصية تُدخل مرة واحدة ولا يمكن تغييرها
app.post('/api/me/profile', requireAuth, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.session.user.id);
  if (u.profile_complete) return fail(res, 400, 'البيانات الشخصية محفوظة ولا يمكن تغييرها');
  const full_name = String(req.body?.full_name || '').trim();
  const phone = String(req.body?.phone || '').trim();
  const job_title = String(req.body?.job_title || '').trim();
  if (!full_name || !phone) return fail(res, 400, 'الاسم الكامل ورقم الهاتف مطلوبان');
  db.prepare('UPDATE users SET full_name=?, phone=?, job_title=?, profile_complete=1, name=? WHERE id=?')
    .run(full_name, phone, job_title, full_name, u.id);
  const fresh = db.prepare('SELECT * FROM users WHERE id=?').get(u.id);
  Object.assign(req.session.user, {
    name: fresh.name, full_name: fresh.full_name, phone: fresh.phone,
    job_title: fresh.job_title, profile_complete: true,
  });
  ok(res, { user: req.session.user });
});

/* ---------------- التنبيهات داخل النظام ---------------- */
app.get('/api/notifications', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT id, title, body, link, type, read_at, created_at FROM notifications
    WHERE user_id = ? ORDER BY id DESC LIMIT 60
  `).all(req.session.user.id);
  const unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND read_at IS NULL').get(req.session.user.id).n;
  ok(res, { notifications: rows, unread });
});
app.post('/api/notifications/read', requireAuth, (req, res) => {
  db.prepare('UPDATE notifications SET read_at=datetime(\'now\') WHERE user_id=? AND read_at IS NULL').run(req.session.user.id);
  ok(res);
});

/* ---------------- إشعارات الجهاز (Web Push) ---------------- */
app.get('/api/push/vapid-public-key', requireAuth, (req, res) => {
  if (!config.vapid.publicKey) return fail(res, 500, 'مفاتيح Web Push غير مضبوطة في الإعدادات');
  ok(res, { publicKey: config.vapid.publicKey });
});

app.post('/api/push/subscribe', requireAuth, (req, res) => {
  const sub = (req.body && req.body.subscription) ? req.body.subscription : req.body;
  const endpoint = sub && typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
  // S14: منع SSRF — HTTPS فقط، بدون مضيف داخلي، وحدود طول
  if (!validPushEndpoint(endpoint) || !sub.keys || typeof sub.keys.p256dh !== 'string' ||
      typeof sub.keys.auth !== 'string' || sub.keys.p256dh.length > 512 || sub.keys.auth.length > 512)
    return fail(res, 400, 'بيانات الاشتراك غير صالحة');
  db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, subscription)
              VALUES (?, ?, ?)
              ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, subscription=excluded.subscription`)
    .run(req.session.user.id, endpoint, JSON.stringify({
      endpoint,
      keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
      expirationTime: sub.expirationTime || null,
    }));
  ok(res, { subscribed: true });
});

app.post('/api/push/unsubscribe', requireAuth, (req, res) => {
  const endpoint = String((req.body && req.body.endpoint) || '').trim();
  if (endpoint) db.prepare('DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?').run(endpoint, req.session.user.id);
  else db.prepare('DELETE FROM push_subscriptions WHERE user_id=?').run(req.session.user.id);
  ok(res, { subscribed: false });
});

/* ---------------- مسارات عامة (بدون دخول) ---------------- */
app.get('/api/public/branches', (req, res) => {
  ok(res, { branches: db.prepare('SELECT id, name FROM branches ORDER BY name').all() });
});

// S13: لا نكشف المخزن الكامل — الحقول اللازمة للعرض فقط، وبدون الرقم التسلسلي
app.get('/api/public/equipment', (req, res) => {
  const branch = req.query.branch;
  let rows;
  if (branch === 'general') {
    rows = db.prepare('SELECT id, branch_id, name, asset_code FROM equipment WHERE branch_id IS NULL AND branch_deleted = 0 ORDER BY name').all();
  } else if (branch && branch !== 'all') {
    rows = db.prepare('SELECT id, branch_id, name, asset_code FROM equipment WHERE branch_id = ? ORDER BY name').all(branch);
  } else {
    rows = db.prepare('SELECT id, branch_id, name, asset_code FROM equipment ORDER BY name').all();
  }
  ok(res, { equipment: rows });
});

app.get('/api/public/equipment/:token', (req, res) => {
  const e = db.prepare(`
    SELECT e.id, e.name, e.asset_code, e.location, b.id AS branch_id,
           CASE WHEN e.branch_deleted = 1 THEN 'N/A' ELSE COALESCE(b.name, 'عام') END AS branch_name
    FROM equipment e LEFT JOIN branches b ON b.id = e.branch_id WHERE e.qr_token = ?
  `).get(req.params.token);
  if (!e) return fail(res, 404, 'المعدة غير موجودة — تأكد من صحة الملصق');
  ok(res, { equipment: e });
});

app.post('/api/tickets', requireAuth, ticketRate, async (req, res) => {
  try {
  const u = req.session.user;
  if (!u.profile_complete) return fail(res, 400, 'أكمل بياناتك الشخصية أولاً');
  const b = req.body || {};
  const symptoms = String(b.symptoms || '').trim().slice(0, 1000);
  if (!symptoms) return fail(res, 400, 'وصف العطل مطلوب');

  let e = null;
  let branchId = null;
  let generalCause = null;
  if (b.token) {
    e = db.prepare('SELECT * FROM equipment WHERE qr_token = ?').get(String(b.token));
    if (e) branchId = e.branch_id;
  } else if (b.equipment_id) {
    e = db.prepare('SELECT * FROM equipment WHERE id = ?').get(b.equipment_id);
    if (e) branchId = e.branch_id;
  } else {
    // مشكلة عامة: سبب المشكلة وشرحها إلزاميان
    generalCause = String(b.general_cause || '').trim();
    if (!generalCause) return fail(res, 400, 'اختر سبب المشكلة العامة');
    branchId = b.branch_id || null;
    if (!branchId || !db.prepare('SELECT 1 FROM branches WHERE id=?').get(branchId))
      return fail(res, 400, 'اختر الفرع');
    const words = symptoms.split(/\s+/).filter(Boolean);
    if (words.length > 50) return fail(res, 400, 'شرح المشكلة العامة لا يتعدى 50 كلمة');
  }
  if (!e && !generalCause) return fail(res, 404, 'المعدة غير موجودة — امسح QR أو اختر المعدة من القائمة');
  if (e && symptoms.length > 100) return fail(res, 400, 'وصف العطل 100 حرف كحد أقصى');

  // المعدة العامة ليس لها فرع، و t.branch_id NOT NULL — لا نُمرّر null لقاعدة البيانات.
  if (e && e.branch_id == null) {
    const requested = b.branch_id;
    if (!requested || !db.prepare('SELECT 1 FROM branches WHERE id=?').get(requested))
      return fail(res, 400, 'هذه المعدة عامة — اختر الفرع');
    branchId = Number(requested);
  }
  if (!branchId || !db.prepare('SELECT 1 FROM branches WHERE id=?').get(branchId))
    return fail(res, 400, 'اختر الفرع');

  const code = ticketCode();
  const cToken = token();
  const rKey = token(18);
  const requesterName = u.full_name || u.name;
  // S19: نوع الصيانة يأتي من الطلب (الحقل موجود في الواجهة ومُختبر — الافتراضي «دورية» عند غيابه)
  const maintenanceType = ['دورية', 'طارئة'].includes(b.maintenance_type) ? b.maintenance_type : 'دورية';
  const info = db.prepare(`
    INSERT INTO tickets (code, branch_id, equipment_id, requester_name, requester_role, requester_phone,
      maintenance_type, symptoms, general_cause, confirm_token, requester_key, requester_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    code, branchId, e ? e.id : null, requesterName, u.job_title || u.role, u.phone || '',
    maintenanceType, symptoms, generalCause, cToken, rKey, u.id
  );
  const id = Number(info.lastInsertRowid);
  db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
    .run(id, 'new', requesterName, generalCause ? `مشكلة عامة — ${generalCause}` : 'تم إنشاء البلاغ');

  const subject = e ? e.name : `مشكلة عامة (${generalCause})`;
  const link = `/?page=ticket&id=${id}`;
  notifyRole('manager', '🔧 بلاغ صيانة جديد', `${code} — ${subject} — ${symptoms}`, link, 'new');
  notifyRole('technician', '🔧 بلاغ صيانة جديد', `${code} — ${subject} — ${symptoms}`, link, 'new');
  notifyUsers([u.id], '✅ تم إرسال بلاغك', `${code} — سيصلك تنبيه عند تحديث حالته`, `/?page=my-tickets`, 'confirmed');

  const base = getSetting('base_url', config.baseUrl);
  const notified = await whatsapp.notify(id, 'new', null,
    waRecipients(['manager', 'technician', 'supervisor'], u.id, u.role)).catch(() => false);

  // S9: إشعار فوري موجّه لأدوار الفرع المعني فقط، بدون نص الأعراض
  const branchName = db.prepare('SELECT name FROM branches WHERE id=?').get(branchId)?.name || 'فرع غير محدد';
  const push = await notifyPushAll('🔧 بلاغ صيانة جديد', `${code} — ${branchName}`, `/?page=ticket&id=${id}`,
    { roles: ['manager', 'technician', 'supervisor'], branchId });

  ok(res, {
    code, confirmToken: cToken, requesterKey: rKey,
    trackUrl: `${base}/t/track?code=${encodeURIComponent(code)}`,
    confirmUrl: `${base}/t/confirm?token=${cToken}`,
    notified: !!notified,
    pushSent: push.sent,
  });
  } catch (err) {
    console.error('[حرج] تعذر إنشاء البلاغ:', err && err.stack ? err.stack : err);
    if (!res.headersSent) return fail(res, 500, 'تعذر إنشاء البلاغ');
  }
});

app.get('/api/my-tickets', requireAuth, (req, res) => {
  const tickets = db.prepare(`
    SELECT t.id, t.code, t.status, t.symptoms, t.created_at, t.resolution_note, t.rejection_reason,
           t.confirm_token, t.general_cause, b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name
    FROM tickets t JOIN branches b ON b.id=t.branch_id LEFT JOIN equipment e ON e.id=t.equipment_id
    WHERE t.requester_user_id = ? ORDER BY t.id DESC
  `).all(req.session.user.id);
  ok(res, { tickets });
});

// S1: المفتاح العشوائي فقط — لا بحث برقم الهاتف، ولا إرجاع لرمز التأكيد من مسار عام
app.get('/api/public/my-tickets', (req, res) => {
  // المفتاح يُفضَّل في الترويسة X-Requester-Key؛ يبقى ?key= للعملاء القدامى المخزّنين مؤقتاً
  const key = String(req.get('X-Requester-Key') || req.query.key || '').trim();
  if (!/^[0-9a-f]{36}$/i.test(key)) return fail(res, 400, 'مفتاح الطلبات غير صالح');
  const rows = db.prepare(`
      SELECT t.id, t.code, t.status, t.symptoms, t.maintenance_type, t.created_at, t.resolution_note,
             t.rejection_reason, t.general_cause, b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name, e.asset_code
      FROM tickets t JOIN branches b ON b.id=t.branch_id LEFT JOIN equipment e ON e.id=t.equipment_id
      WHERE t.requester_key = ? ORDER BY t.id DESC
    `).all(key);
  ok(res, { tickets: rows });
});

app.get('/api/public/tickets/confirm/:token', (req, res) => {
  const t = db.prepare(`
    SELECT t.code, t.symptoms, t.maintenance_type, t.status, t.created_at, t.resolution_note, t.general_cause,
           b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name, e.asset_code
    FROM tickets t LEFT JOIN branches b ON b.id = t.branch_id LEFT JOIN equipment e ON e.id = t.equipment_id
    WHERE t.confirm_token = ?
  `).get(req.params.token);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  ok(res, { ticket: t });
});

app.post('/api/public/tickets/confirm/:token', (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE confirm_token = ?').get(req.params.token);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  // البلاغ الذي تحوّل هادئاً بعد 4 ساعات لا يكون له صف تأكيد يدوي؛
  // ضغط رابط التأكيد بعده لا يُنتج خطأً ولا يُرجع الحالة للخلف.
  if (t.status === 'confirmed') {
    const manualConfirm = db.prepare("SELECT 1 FROM ticket_actions WHERE ticket_id=? AND action='confirmed'").get(t.id);
    if (!manualConfirm) return ok(res, { message: 'تم تأكيد الصيانة بالفعل' });
  }
  if (t.status !== 'pending_confirmation') return fail(res, 400, 'الطلب ليس في انتظار التأكيد حالياً');

  const action = req.body?.action;
  if (action === 'confirm') {
    db.prepare(`UPDATE tickets SET status='confirmed', confirmed_at=datetime('now'), rejection_reason=NULL WHERE id=?`).run(t.id);
    db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
      .run(t.id, 'confirmed', 'مقدم الطلب', 'تم تأكيد اتمام الصيانة');
    notifyRole('manager', '✅ تم تأكيد الصيانة', `${t.code} — اكتمل الطلب`, `/?page=ticket&id=${t.id}`, 'confirmed');
    notifyRole('technician', '✅ تم تأكيد الصيانة', `${t.code} — اكتمل الطلب`, `/?page=ticket&id=${t.id}`, 'confirmed');
    const requester = t.requester_user_id
      ? db.prepare('SELECT id, role FROM users WHERE id=?').get(t.requester_user_id) : null;
    whatsapp.notify(t.id, 'confirmed', null,
      waRecipients(['manager', 'technician'], requester && requester.id, requester && requester.role)).catch(() => {});
  } else if (action === 'reject') {
    const reason = String(req.body?.reason || '').trim().slice(0, 1000);
    if (!reason) return fail(res, 400, 'يرجى ذكر سبب الاعتراض');
    db.prepare(`UPDATE tickets SET status='in_progress', rejection_reason=? WHERE id=?`).run(reason, t.id);
    db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
      .run(t.id, 'rejected', 'مقدم الطلب', `اعتراض: ${reason}`);
    notifyRole('manager', '↩️ اعتراض على الصيانة', `${t.code} — ${reason}`, `/?page=ticket&id=${t.id}`, 'rejected');
    notifyRole('technician', '↩️ اعتراض على الصيانة', `${t.code} — ${reason}`, `/?page=ticket&id=${t.id}`, 'rejected');
    const requester = t.requester_user_id
      ? db.prepare('SELECT id, role FROM users WHERE id=?').get(t.requester_user_id) : null;
    whatsapp.notify(t.id, 'rejected', null,
      waRecipients(['manager', 'technician'], requester && requester.id, requester && requester.role)).catch(() => {});
  } else return fail(res, 400, 'إجراء غير صالح');
  ok(res);
});

app.get('/api/public/tickets/track/:code', (req, res) => {
  // S4: لا نُرجع ملاحظة الحل في المسار العام — الكود وحده لا يكفي للسماح بقراءتها
  const t = db.prepare(`
    SELECT t.code, t.status, t.created_at, t.symptoms, t.maintenance_type, t.general_cause,
           b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name, e.asset_code
    FROM tickets t LEFT JOIN branches b ON b.id = t.branch_id LEFT JOIN equipment e ON e.id = t.equipment_id
    WHERE t.code = ?
  `).get(req.params.code);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  ok(res, { ticket: t });
});

/* ---------------- لوحة التحكم ---------------- */
app.get('/api/dashboard', requireRole('manager', 'ops_manager', 'ops_supervisor'), (req, res) => {
  const byStatus = db.prepare(`
    SELECT CASE
      WHEN status IN ('new','assigned','in_progress') THEN 'new'
      WHEN status IN ('pending_confirmation','confirmed') THEN 'confirmed'
      ELSE status END AS status,
      COUNT(*) AS n FROM tickets GROUP BY 1
  `).all();
  const byBranch = db.prepare(`
    SELECT b.name AS branch, COUNT(t.id) AS n FROM branches b
    LEFT JOIN tickets t ON t.branch_id = b.id GROUP BY b.id ORDER BY n DESC
  `).all();
  const recent = db.prepare(`
    SELECT t.id, t.code, t.status, t.symptoms, t.created_at, b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name
    FROM tickets t JOIN branches b ON b.id=t.branch_id LEFT JOIN equipment e ON e.id=t.equipment_id
    ORDER BY t.id DESC LIMIT 6
  `).all();
  const purchasePending = req.session.user.role === 'ops_supervisor' ? [] : db.prepare(`
    SELECT pr.id, pr.name, pr.qty, pr.status, pr.part_no,
           t.code AS ticket_code, COALESCE(b.name, 'مخزن') AS branch_name
    FROM purchase_requests pr
    LEFT JOIN tickets t ON t.id = pr.ticket_id
    LEFT JOIN branches b ON b.id = t.branch_id
    WHERE pr.status IN ('pending', 'approved')
    ORDER BY CASE pr.status WHEN 'pending' THEN 0 ELSE 1 END, pr.id DESC
  `).all();
  const totals = {
    branches: db.prepare('SELECT COUNT(*) AS n FROM branches').get().n,
    equipment: db.prepare('SELECT COUNT(*) AS n FROM equipment').get().n,
    open: db.prepare(`SELECT COUNT(*) AS n FROM tickets WHERE status NOT IN ('confirmed')`).get().n,
    all: db.prepare('SELECT COUNT(*) AS n FROM tickets').get().n,
    purchasePending: purchasePending.length,
  };
  ok(res, { byStatus, byBranch, recent, purchasePending, totals });
});

/* ---------------- إحصائيات الصيانة: Downtime و OEE ---------------- */
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const parseDbTime = (s) => s ? Date.parse(String(s).replace(' ', 'T') + 'Z') : null;

app.get('/api/stats/maintenance', requireRole('manager', 'ops_manager'), (req, res) => {
  const plannedHours = Math.max(1, Number(getSetting('oee_planned_hours', 15)) || 15);
  const daysPerMonth = Math.max(1, Number(getSetting('oee_days_per_month', 30)) || 30);
  const branchCount = Math.max(1, db.prepare('SELECT COUNT(*) AS n FROM branches').get().n);

  const rows = db.prepare(`
    SELECT t.id, t.code, t.branch_id, t.equipment_id, t.maintenance_type, t.status,
           t.created_at, t.closed_at, t.confirmed_at,
           b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name
    FROM tickets t JOIN branches b ON b.id=t.branch_id LEFT JOIN equipment e ON e.id=t.equipment_id
    WHERE t.status NOT IN ('false_alarm', 'new', 'assigned', 'in_progress', 'awaiting_part')
    ORDER BY t.created_at
  `).all();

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
    const m = monthMap.get(key);
    m.tickets++;
    m.downtime += hours;
    if (end) m.closed++;
    if (r.maintenance_type === 'طارئة') { urgent++; m.urgent++; }

    // تكرار العطل: بلاغ جديد على نفس المعدة خلال 14 يوماً
    if (r.equipment_id) {
      const prev = lastByEquipment.get(r.equipment_id);
      if (prev && created && (created - prev) <= 14 * 86400000) { repeats++; m.repeats++; }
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
  const months = [...monthMap.values()].sort((a, b) => a.key.localeCompare(b.key)).map((m) => {
    const [y, mo] = m.key.split('-').map(Number);
    const a = Math.max(0, Math.min(1, (plannedMonth - m.downtime) / plannedMonth));
    const p = m.tickets ? Math.max(0, 1 - (m.urgent / m.tickets)) : 1;
    const q = m.tickets ? Math.max(0, 1 - (m.repeats / m.tickets)) : 1;
    return {
      ...m,
      label: `${AR_MONTHS[mo - 1]} ${y}`,
      availability: +(a * 100).toFixed(1),
      performance: +(p * 100).toFixed(1),
      quality: +(q * 100).toFixed(1),
      oee: +(a * p * q * 100).toFixed(1),
    };
  });

  const A = Math.max(0, Math.min(1, (plannedMonth - totalDowntime) / plannedMonth));
  const P = Math.max(0, 1 - urgent / n);
  const Q = Math.max(0, 1 - repeats / n);
  const avgOee = months.length ? +(months.reduce((s, m) => s + m.oee, 0) / months.length).toFixed(1) : 0;

  ok(res, {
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
});

/* ---------------- التذاكر ---------------- */
app.get('/api/tickets', requireRole('manager', 'technician', 'supervisor', 'ops_manager', 'ops_supervisor'), (req, res) => {
  const { status, branch, mine, month, year } = req.query;
  const role = req.session.user.role;
  if (['technician', 'supervisor', 'ops_manager', 'ops_supervisor'].includes(role) && ['confirmed', 'false_alarm'].includes(status))
    return fail(res, 403, 'غير مسموح لك بعرض هذه الحالة');
  const where = []; const args = [];
  // S6: المنع لا يتجاوز فلتر status=all — استبعاد صريح في الاستعلام
  if (['technician', 'supervisor', 'ops_manager', 'ops_supervisor'].includes(role)) where.push("t.status NOT IN ('confirmed','false_alarm')");
  if (status === 'new') { where.push("t.status IN ('new','assigned','in_progress')"); }
  else if (status === 'confirmed') { where.push("t.status IN ('pending_confirmation','confirmed')"); }
  else if (status && status !== 'all') { where.push('t.status = ?'); args.push(status); }
  if (branch && branch !== 'all') { where.push('t.branch_id = ?'); args.push(branch); }
  if (mine === '1') { where.push('t.assigned_to = ?'); args.push(req.session.user.id); }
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
  ok(res, { tickets: db.prepare(sql).all(...args) });
});

app.get('/api/tickets/:id', requireRole('manager', 'technician', 'supervisor', 'ops_manager', 'ops_supervisor'), (req, res) => {
  // F1: بيانات التأكيد/المتابعة/هاتف مقدم الطلب للمدير فقط.
  const t = fullTicket(req.params.id, req.session.user.role === 'manager');
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  ok(res, { ticket: t });
});

app.get('/api/tickets/:id/notify-text', requireRole('manager', 'technician', 'supervisor'), (req, res) => {
  const t = fullTicket(req.params.id);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  ok(res, { text: whatsapp.buildMessage(t, 'new') });
});

app.post('/api/tickets/:id/assign', requireRole('manager', 'technician', 'supervisor'), (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(req.params.id);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  const uid = req.body?.assigned_to || req.session.user.id;
  // S12: لا إسناد لمستخدم غير موجود/غير نشط/ليس فنياً أو مشرفاً أو مديراً
  const assignee = db.prepare(`SELECT id, role, branch_id FROM users WHERE id=? AND active=1
    AND role IN ('manager','technician','supervisor')`).get(uid);
  if (!assignee) return fail(res, 400, 'المستخدم المُسند إليه غير صالح');
  if (assignee.branch_id && t.branch_id && String(assignee.branch_id) !== String(t.branch_id) &&
      !['manager', 'supervisor'].includes(req.session.user.role))
    return fail(res, 400, 'لا يمكنك إسناد طلب لفرع آخر');
  // S5: انتقال حالة محقق + تحديث مشروط بالحالة الحالية.
  // المدير وحده يتجاوز الترتيب (S12 تظل سارية: المستخدم مؤهل و active).
  const isManager = req.session.user.role === 'manager';
  if (!applyTransition(t, 'assigned', 'assigned_to=?, assigned_at=datetime(\'now\')', [assignee.id], res, isManager)) return;
  db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
    .run(t.id, 'assigned', req.session.user.name,
      isManager && t.status !== 'new' ? `إسناد حر من المدير (كان ${t.status})` : 'تم إسناد الطلب');
  ok(res);
});

// إدارة حرة للمدير فقط: تغيير الحالة وإعادة الإسناد في أي وقت، مع قيود أمان صارمة
app.patch('/api/tickets/:id/manage', requireRole('manager'), (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(req.params.id);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  const b = req.body || {};
  const hasStatus = Object.prototype.hasOwnProperty.call(b, 'status');
  // S4: العميل يرسل clear_assigned=true لاستبعاد الإسناد (assigned_to:null وحده لا يكفي)
  const hasClear = b.clear_assigned === true;
  const hasAssignee = !hasClear && Object.prototype.hasOwnProperty.call(b, 'assigned_to') &&
    b.assigned_to !== null && b.assigned_to !== undefined && b.assigned_to !== '';
  if (!hasStatus && !hasAssignee && !hasClear) return fail(res, 400, 'لا يوجد تغيير مطلوب');

  const next = hasStatus ? b.status : t.status;
  // القائمة البيضاء تمنع القيم العشوائية حتى للمدير
  if (!assertTransition(t, next, res, true)) return;

  let assignee = null;
  if (hasAssignee) {
    // S12: موجود ونشط و.role مؤهلة — نفس تحقق الإسناد العادي
    assignee = db.prepare(`SELECT id, name, role, branch_id FROM users WHERE id=? AND active=1
      AND role IN ('manager','technician','supervisor')`).get(b.assigned_to);
    if (!assignee) return fail(res, 400, 'المستخدم المُسند إليه غير صالح');
  }

  const sets = []; const args = [];
  if (hasStatus) { sets.push('status=?'); args.push(next); }
  if (hasClear) { sets.push('assigned_to=NULL'); sets.push('assigned_at=NULL'); }
  if (hasAssignee) {
    sets.push('assigned_to=?'); args.push(assignee.id);
    sets.push("assigned_at=datetime('now')");
  }
  // الحفاظ على منطق الأتمتة: المؤقت لا يحوّل إلا ما كان pending_confirmation
  if (hasStatus && next === 'pending_confirmation') {
    if (!t.closed_at) sets.push("closed_at=datetime('now')");
  } else if (hasStatus && next === 'confirmed') {
    if (!t.confirmed_at) sets.push("confirmed_at=datetime('now')");
  } else if (hasStatus && t.status === 'confirmed') {
    sets.push('confirmed_at=NULL');
  }
  if (hasStatus && t.status === 'pending_confirmation' && !['pending_confirmation', 'confirmed'].includes(next)) {
    sets.push('closed_at=NULL'); // خروج من بانتظار التأكيد ⇒ لا تحويل تلقائي لاحقاً
  }
  const info = db.prepare(`UPDATE tickets SET ${sets.join(', ')} WHERE id=? AND status=?`)
    .run(...args, t.id, t.status);
  if (!Number(info.changes)) return fail(res, 409, 'تغيّرت حالة الطلب — أعد المحاولة');

  const notes = [];
  if (hasStatus && next !== t.status) notes.push(`تغيير الحالة: ${t.status} → ${next}`);
  if (hasAssignee) notes.push(`إسناد إلى: ${assignee.name}`);
  if (hasClear) notes.push('إلغاء الإسناد');
  const actionName = hasStatus && next === 'confirmed' ? 'confirmed' : 'managed';
  db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
    .run(t.id, actionName, req.session.user.name, notes.join(' — ') || 'تحديث من المدير');

  if (hasStatus && next === 'pending_confirmation' && t.status !== 'pending_confirmation' && t.requester_user_id) {
    notifyUsers([t.requester_user_id], '🛠️ تم تنفيذ الصيانة', `${t.code} — يرجى تأكيد اتمام الصيانة`,
      `/t/confirm?token=${t.confirm_token}`, 'pending_confirmation');
  }
  const fresh = fullTicket(t.id);
  ok(res, { ticket: fresh });
});

app.post('/api/tickets/:id/start', requireRole('manager', 'technician', 'supervisor'), (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(req.params.id);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  if (!applyTransition(t, 'in_progress', 'assigned_to=COALESCE(assigned_to, ?)', [req.session.user.id], res)) return;
  db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
    .run(t.id, 'in_progress', req.session.user.name, 'بدأ تنفيذ الصيانة');
  ok(res);
});

app.post('/api/tickets/:id/close', requireRole('manager', 'technician', 'supervisor'), (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(req.params.id);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  const note = String(req.body?.resolution_note || '').trim().slice(0, 1000);
  const parts = Array.isArray(req.body?.parts) ? req.body.parts : [];
  const cleanParts = [];
  for (const p of parts) {
    if (!p || typeof p !== 'object' || !String(p.name || '').trim()) continue;
    const qty = validQty(p.qty);
    if (qty === null) return fail(res, 400, 'الكمية غير صالحة');
    // القطعة يجب أن تطابق صنفًا موجودًا في المخزن: بالكود إن أُرسل، وإلا بالاسم المطابق تمامًا
    const partNo = String(p.part_no || '').trim();
    const partName = String(p.name).trim();
    const inStock = partNo
      ? db.prepare('SELECT id FROM inventory WHERE part_code=? LIMIT 1').get(partNo)
      : db.prepare('SELECT id FROM inventory WHERE name=? LIMIT 1').get(partName);
    if (!inStock) return fail(res, 400, 'اختر قطعة من المخزن.');
    cleanParts.push({ part_no: partNo, name: partName, qty, notes: String(p.notes || '') });
  }
  if (!assertTransition(t, 'pending_confirmation', res)) return;
  const tx = db.transaction(() => {
    const info = db.prepare(`UPDATE tickets SET status='pending_confirmation', resolution_note=?, closed_at=datetime('now') WHERE id=? AND status=?`)
      .run(note, t.id, t.status);
    if (!Number(info.changes)) throw new Error('status conflict');
    db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
      .run(t.id, 'closed', req.session.user.name, note || 'تم إغلاق العطل');
    const ins = db.prepare('INSERT INTO spare_parts (ticket_id, part_no, name, qty, notes) VALUES (?,?,?,?,?)');
    for (const p of cleanParts) ins.run(t.id, p.part_no, p.name, p.qty, p.notes);
  });
  try { tx(); }
  catch (_) { return fail(res, 409, 'تغيّرت حالة الطلب — أعد المحاولة'); }
  if (t.requester_user_id) notifyUsers([t.requester_user_id], '🛠️ تم تنفيذ الصيانة', `${t.code} — يرجى تأكيد اتمام الصيانة`, `/t/confirm?token=${t.confirm_token}`, 'pending_confirmation');
  const requester = t.requester_user_id
    ? db.prepare('SELECT id, role FROM users WHERE id=?').get(t.requester_user_id) : null;
  whatsapp.notify(t.id, 'closed', null,
    waRecipients(['manager', 'technician', 'supervisor'], requester && requester.id, requester && requester.role)).catch(() => {});
  ok(res);
});

app.post('/api/tickets/:id/reopen', requireRole('manager', 'technician', 'supervisor'), (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(req.params.id);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  if (!applyTransition(t, 'new', 'confirmed_at=NULL, rejection_reason=NULL', [], res)) return;
  db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
    .run(t.id, 'reopened', req.session.user.name, 'تمت إعادة فتح الطلب');
  ok(res);
});

// حذف الطلب: مدير الصيانة فقط، وللطلبات التي ما زالت تحت بند "جديد" فقط
app.delete('/api/tickets/:id', requireRole('manager'), (req, res) => {
  const t = db.prepare('SELECT id, code, status FROM tickets WHERE id=?').get(req.params.id);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  if (!['new', 'assigned', 'in_progress'].includes(t.status))
    return fail(res, 400, 'يمكن حذف الطلبات تحت بند "جديد" فقط');
  db.transaction(() => {
    db.prepare('DELETE FROM purchase_requests WHERE ticket_id=?').run(t.id);
    db.prepare('DELETE FROM spare_parts WHERE ticket_id=?').run(t.id);
    db.prepare('DELETE FROM ticket_actions WHERE ticket_id=?').run(t.id);
    db.prepare('DELETE FROM notifications WHERE link=?').run(`/?page=ticket&id=${t.id}`);
    db.prepare('DELETE FROM tickets WHERE id=?').run(t.id);
  })();
  ok(res, { code: t.code });
});

app.post('/api/tickets/:id/request-part', requireRole('manager', 'technician', 'supervisor'), wrap(async (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(req.params.id);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return fail(res, 400, 'اسم قطعة الغيار مطلوب');
  const qty = validQty(b.qty ?? 1);
  if (qty === null) return fail(res, 400, 'الكمية غير صالحة');
  const part = {
    part_no: String(b.part_no || '').trim(), name,
    qty, notes: String(b.notes || '').trim().slice(0, 1000),
    requested_by: req.session.user.name,
  };
  if (!assertTransition(t, 'awaiting_part', res)) return;
  const tx = db.transaction(() => {
    db.prepare(`INSERT INTO purchase_requests (ticket_id, part_no, name, qty, notes, requested_by)
                VALUES (?,?,?,?,?,?)`)
      .run(t.id, part.part_no, part.name, part.qty, part.notes, part.requested_by);
    const info = db.prepare(`UPDATE tickets SET status='awaiting_part' WHERE id=? AND status=?`).run(t.id, t.status);
    if (!Number(info.changes)) throw new Error('status conflict');
    db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
      .run(t.id, 'awaiting_part', req.session.user.name, `طلب قطعة غيار: ${part.name} (الكمية ${part.qty})`);
  });
  try { tx(); } catch (_) { return fail(res, 409, 'تغيّرت حالة الطلب — أعد المحاولة'); }
  notifyRole('manager', '🛒 طلب قطعة غيار — مطلوب موافقة', `${t.code} — ${part.name} (${part.qty}) — ${req.session.user.name}`, '/?page=purchases', 'awaiting_part');
  await whatsapp.notify(t.id, 'purchase', part, waRecipients(['manager', 'supervisor'])).catch(() => {});
  ok(res);
}));

app.post('/api/tickets/:id/resume', requireRole('manager', 'technician', 'supervisor'), (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(req.params.id);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  // U2: العودة إلى «قيد التنفيذ» مع نفس الفني — لا نلمس assigned_to، ولا نرجع إلى «جديد»
  if (!applyTransition(t, 'in_progress', 'closed_at=NULL', [], res)) return;
  db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
    .run(t.id, 'resumed', req.session.user.name, 'تم استئناف الصيانة بعد وصول القطعة');
  ok(res);
});

app.post('/api/tickets/:id/false-alarm', requireRole('manager', 'technician', 'supervisor'), wrap(async (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(req.params.id);
  if (!t) return fail(res, 404, 'الطلب غير موجود');
  const note = String(req.body?.note || '').trim().slice(0, 1000);
  if (!applyTransition(t, 'false_alarm', 'resolution_note=?, closed_at=datetime(\'now\')', [note], res)) return;
  db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
    .run(t.id, 'false_alarm', req.session.user.name, note || 'البلاغ إشعار خاطيء');
  const requester = t.requester_user_id
    ? db.prepare('SELECT id, role FROM users WHERE id=?').get(t.requester_user_id) : null;
  await whatsapp.notify(t.id, 'false_alarm', null,
    waRecipients(['manager', 'technician'], requester && requester.id, requester && requester.role)).catch(() => {});
  ok(res);
}));

/* ---------------- طلبات الشراء ---------------- */
app.get('/api/purchase-requests', requireRole('manager', 'supervisor', 'ops_manager'), (req, res) => {
  const status = req.query.status || 'all';
  const where = status !== 'all' ? 'WHERE pr.status = ?' : '';
  const args = status !== 'all' ? [status] : [];
  ok(res, { requests: db.prepare(`
    SELECT pr.*, t.code AS ticket_code, COALESCE(b.name, 'مخزن') AS branch_name, CASE WHEN t.id IS NULL THEN '-' ELSE COALESCE(e.name, 'مشكلة عامة') END AS equipment_name
    FROM purchase_requests pr
    LEFT JOIN tickets t ON t.id = pr.ticket_id
    LEFT JOIN branches b ON b.id = t.branch_id
    LEFT JOIN equipment e ON e.id = t.equipment_id
    ${where}
    ORDER BY CASE pr.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, pr.id DESC
  `).all(...args) });
});

// تصدير شيت طلبات الشراء المعتمدة فقط إلى XLSX حقيقي (Office Open XML / ZIP)
//exceljs مكتبة JavaScript خالصة تنتج ملفاً يفتحه الإكسيل مباشرة بدون تحذير
const ExcelJS = require('exceljs');

const PURCHASE_HEADERS = ['الفرع', 'المعدة', 'اسم القطعة', 'الكمية', 'ملاحظات'];
const PURCHASE_WIDTHS = [18, 24, 24, 10, 36];

function purchaseExportRows() {
  return db.prepare(`
    SELECT pr.*, t.code AS ticket_code, COALESCE(b.name, 'مخزن') AS branch_name, CASE WHEN t.id IS NULL THEN '-' ELSE COALESCE(e.name, 'مشكلة عامة') END AS equipment_name
    FROM purchase_requests pr
    LEFT JOIN tickets t ON t.id = pr.ticket_id
    LEFT JOIN branches b ON b.id = t.branch_id
    LEFT JOIN equipment e ON e.id = t.equipment_id
    WHERE pr.status IN ('approved', 'purchased') ORDER BY pr.id
  `).all().map((r) => [r.branch_name, r.equipment_name, r.name, Number(r.qty) || 0, r.notes]);
}

async function buildPurchaseXlsx(headers, rows) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'نظام الصيانة';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet('طلبات الشراء', { views: [{ rightToLeft: true }] });

  PURCHASE_WIDTHS.forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
  sheet.addRow(headers);
  for (const row of rows) sheet.addRow(row);

  // حدود سوداء: عريضة للإطار الخارجي، رفيعة لشبكة الخلايا الداخلية
  const line = (style) => ({ style, color: { argb: 'FF000000' } });
  const lastRow = rows.length + 1;
  const lastCol = headers.length;

  sheet.eachRow((row, rowNumber) => {
    const isHeader = rowNumber === 1;
    row.height = isHeader ? 28 : 22;
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.border = {
        top: line(rowNumber === 1 ? 'thick' : 'thin'),
        left: line(colNumber === 1 ? 'thick' : 'thin'),
        bottom: line(rowNumber === lastRow ? 'thick' : 'thin'),
        right: line(colNumber === lastCol ? 'thick' : 'thin'),
      };
      cell.font = { name: 'Tahoma', size: 11, bold: isHeader, color: { argb: 'FF000000' } };
      cell.alignment = { vertical: 'middle', horizontal: isHeader ? 'center' : 'right', wrapText: true };
      if (isHeader) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } };
      } else if (colNumber === 4) {
        cell.numFmt = '0.##';
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      }
    });
  });

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

app.get('/api/purchase-requests/export.xlsx', requireRole('manager'), async (req, res) => {
  try {
    const buffer = await buildPurchaseXlsx(PURCHASE_HEADERS, purchaseExportRows());
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="purchase-requests.xlsx"');
    res.send(buffer);
  } catch (err) {
    console.error('XLSX export error:', err);
    if (!res.headersSent) fail(res, 500, 'تعذر إنشاء ملف Excel');
  }
});

// المسار القديم يحوّل إلى الملف الجديد حتى لا تنكسر الروابط القديمة
app.get('/api/purchase-requests/export.xls', requireRole('manager'), (req, res) => {
  res.redirect(308, '/api/purchase-requests/export.xlsx');
});

// طلب صنف مباشرة من مخزن الصيانة (مدير أو مشرف فني فقط)
app.post('/api/purchase-requests', requireRole('manager', 'supervisor'), (req, res) => {
  const b = req.body || {};
  const item = db.prepare('SELECT * FROM inventory WHERE id=?').get(b.inventory_id);
  if (!item) return fail(res, 404, 'الصنف غير موجود في المخزن');
  const qty = validQty(b.qty);
  if (qty === null) return fail(res, 400, 'أدخل كمية صحيحة');
  const u = req.session.user;
  const r = db.prepare(`INSERT INTO purchase_requests (ticket_id, part_no, name, qty, notes, requested_by)
                        VALUES (NULL, ?, ?, ?, ?, ?)`)
    .run(item.part_code || '', item.name, qty, String(b.notes || '').trim(), u.full_name || u.name);
  notifyRole('manager', '🛒 طلب صنف من المخزن — مطلوب موافقة', `${item.name} (${qty}) — ${u.full_name || u.name}`, '/?page=purchases', 'awaiting_part');
  ok(res, { id: r.lastInsertRowid });
});

// S11: تحقق من الوجود وترتيب الحالات (pending → approved → purchased)
app.post('/api/purchase-requests/:id/approve', requireRole('manager'), (req, res) => {
  const pr = db.prepare('SELECT id, status FROM purchase_requests WHERE id=?').get(req.params.id);
  if (!pr) return fail(res, 404, 'طلب الشراء غير موجود');
  if (pr.status !== 'pending') return fail(res, 400, 'طلب الشراء ليس بانتظار الموافقة');
  const info = db.prepare(`UPDATE purchase_requests SET status='approved', approved_at=datetime('now') WHERE id=? AND status='pending'`).run(pr.id);
  if (!Number(info.changes)) return fail(res, 409, 'تغيّرت حالة الطلب — أعد المحاولة');
  ok(res);
});
app.post('/api/purchase-requests/:id/purchase', requireRole('manager'), (req, res) => {
  const pr = db.prepare('SELECT id, status FROM purchase_requests WHERE id=?').get(req.params.id);
  if (!pr) return fail(res, 404, 'طلب الشراء غير موجود');
  if (pr.status !== 'approved') return fail(res, 400, 'طلب الشراء ليس معتمداً');
  const info = db.prepare(`UPDATE purchase_requests SET status='purchased', purchased_at=datetime('now') WHERE id=? AND status='approved'`).run(pr.id);
  if (!Number(info.changes)) return fail(res, 409, 'تغيّرت حالة الطلب — أعد المحاولة');
  ok(res);
});

/* ---------------- مخزن الصيانة ---------------- */
const INVENTORY_UNITS = ['عدد', 'كيلو', 'علبة', 'كرتونة'];

app.get('/api/inventory', requireRole('manager', 'technician', 'supervisor'), (req, res) => {
  const branch = req.query.branch || 'all';
  const where = branch === 'all' ? '' : (branch === 'general' ? 'WHERE i.branch_id IS NULL' : 'WHERE i.branch_id = ?');
  const args = (where && branch !== 'general') ? [branch] : [];
  ok(res, { items: db.prepare(`
    SELECT i.*, b.name AS branch_name FROM inventory i LEFT JOIN branches b ON b.id=i.branch_id
    ${where} ORDER BY i.name
  `).all(...args), units: INVENTORY_UNITS });
});

app.post('/api/inventory', requireRole('manager', 'supervisor'), (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return fail(res, 400, 'اسم القطعة مطلوب');
  const qty = Number(b.quantity);
  if (!Number.isFinite(qty) || qty < 0) return fail(res, 400, 'الكمية غير صالحة');
  const unit = INVENTORY_UNITS.includes(b.unit) ? b.unit : 'عدد';
  const branchId = (b.branch_id && b.branch_id !== 'general') ? b.branch_id : null;
  if (branchId && !db.prepare('SELECT 1 FROM branches WHERE id=?').get(branchId)) return fail(res, 400, 'الفرع غير موجود');
  const r = db.prepare('INSERT INTO inventory (name, part_code, unit, quantity, description, branch_id) VALUES (?,?,?,?,?,?)')
    .run(name, String(b.part_code || '').trim(), unit, qty, String(b.description || '').trim(), branchId);
  ok(res, { id: r.lastInsertRowid });
});

// S22: تعديل الصنف (بما فيه الكمية) للمدير فقط — المشرف والفني لا يملكان تعديل/حذف المخزن
app.put('/api/inventory/:id', requireRole('manager'), (req, res) => {
  const b = req.body || {};
  if (!db.prepare('SELECT 1 FROM inventory WHERE id=?').get(req.params.id))
    return fail(res, 404, 'الصنف غير موجود في المخزن');
  const name = String(b.name || '').trim();
  if (!name) return fail(res, 400, 'اسم القطعة مطلوب');
  const qty = Number(b.quantity);
  if (!Number.isFinite(qty) || qty < 0) return fail(res, 400, 'الكمية غير صالحة');
  const unit = INVENTORY_UNITS.includes(b.unit) ? b.unit : 'عدد';
  const branchId = (b.branch_id && b.branch_id !== 'general') ? b.branch_id : null;
  if (branchId && !db.prepare('SELECT 1 FROM branches WHERE id=?').get(branchId))
    return fail(res, 400, 'الفرع غير موجود');
  db.prepare(`UPDATE inventory SET name=?, part_code=?, unit=?, quantity=?, description=?, branch_id=?, updated_at=datetime('now') WHERE id=?`)
    .run(name, String(b.part_code || '').trim(), unit, qty, String(b.description || '').trim(), branchId, req.params.id);
  ok(res);
});

app.delete('/api/inventory/:id', requireRole('manager'), (req, res) => {
  db.prepare('DELETE FROM inventory WHERE id=?').run(req.params.id);
  ok(res);
});

// صرف فعلي من المخزن: مدير أو مشرف فني أو فني (الثلاثة يستخدمون القطع أثناء الصيانة)
app.post('/api/inventory/:id/issue', requireRole('manager', 'supervisor', 'technician'), (req, res) => {
  const b = req.body || {};
  const qty = validQty(b.qty);
  if (qty === null) return fail(res, 400, 'أدخل كمية صحيحة');
  const item = db.prepare('SELECT * FROM inventory WHERE id=?').get(req.params.id);
  if (!item) return fail(res, 404, 'الصنف غير موجود في المخزن');
  const branchId = b.branch_id;
  if (branchId === undefined || branchId === null || branchId === '' ||
      !db.prepare('SELECT 1 FROM branches WHERE id=?').get(branchId))
    return fail(res, 400, 'الفرع غير موجود');
  if (Number(item.quantity) < qty) return fail(res, 400, 'الرصيد غير كافٍ');

  // ربط اختياري ببلاغ صيانة: يُضاف إجراء في سجل التذكرة
  let ticket = null;
  if (b.ticket_id !== undefined && b.ticket_id !== null && b.ticket_id !== '') {
    ticket = db.prepare('SELECT id FROM tickets WHERE id=?').get(b.ticket_id);
    if (!ticket) return fail(res, 400, 'الطلب غير موجود');
  }
  const u = req.session.user;
  const issuedBy = u.full_name || u.name;
  const notes = String(b.notes || '').trim().slice(0, 1000);
  const tx = db.transaction(() => {
    // الشرط quantity >= ? هو الحصن الحقيقي ضد الصرف المزدوج/المتزامن
    const info = db.prepare(`UPDATE inventory SET quantity = quantity - ?, updated_at=datetime('now') WHERE id=? AND quantity >= ?`)
      .run(qty, item.id, qty);
    if (!Number(info.changes)) throw new Error('INSUFFICIENT');
    const r = db.prepare(`INSERT INTO inventory_issues (inventory_id, qty, branch_id, issued_by, notes)
                          VALUES (?,?,?,?,?)`)
      .run(item.id, qty, branchId, issuedBy, notes || null);
    if (ticket) {
      db.prepare('INSERT INTO ticket_actions (ticket_id, action, actor, note) VALUES (?,?,?,?)')
        .run(ticket.id, 'issued', issuedBy,
          `صرف ${qty} ${item.unit || ''} من ${item.name}${notes ? ` — ${notes}` : ''}`.trim());
    }
    return Number(r.lastInsertRowid);
  });
  let issueId;
  try { issueId = tx(); }
  catch (err) {
    if (err && err.message === 'INSUFFICIENT') return fail(res, 400, 'الرصيد غير كافٍ');
    return fail(res, 500, 'تعذر تسجيل الصرف — أعد المحاولة');
  }
  const fresh = db.prepare('SELECT quantity FROM inventory WHERE id=?').get(item.id);
  ok(res, { issueId, quantity: fresh ? fresh.quantity : null });
});

// سجل الصرف للعرض في الواجهة (مدير أو مشرف فقط) — مع تبديل الشهور والسنين
app.get('/api/inventory/issues', requireRole('manager', 'supervisor'), (req, res) => {
  const { item, month, year } = req.query;
  const where = []; const args = [];
  if (item !== undefined && item !== '') { where.push('ii.inventory_id = ?'); args.push(item); }
  if (month !== undefined && month !== '' && month !== 'all') {
    const m = Number(month);
    if (!Number.isInteger(m) || m < 1 || m > 12) return fail(res, 400, 'الشهر غير صالح');
    where.push('CAST(substr(ii.created_at, 6, 2) AS INTEGER) = ?'); args.push(m);
  }
  if (year !== undefined && year !== '' && year !== 'all') {
    if (!/^\d{4}$/.test(String(year))) return fail(res, 400, 'السنة غير صالحة');
    where.push('substr(ii.created_at, 1, 4) = ?'); args.push(String(year));
  }
  // current_month=1: قيد صريح لمصروفات الشهر الحالي فقط (يستخدمه مودال المرتجع)
  if (String(req.query.current_month) === '1') {
    where.push("substr(ii.created_at, 1, 7) = strftime('%Y-%m','now')");
  }
  ok(res, { issues: db.prepare(`
    SELECT ii.id, ii.inventory_id, ii.qty, ii.branch_id, ii.issued_by, ii.notes,
           ii.returned_qty, ii.created_at,
           i.name AS item_name, i.part_code, b.name AS branch_name
    FROM inventory_issues ii
    JOIN inventory i ON i.id = ii.inventory_id
    JOIN branches b ON b.id = ii.branch_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY ii.id DESC LIMIT 200
  `).all(...args) });
});

// مرتجع من أمر صرف: مدير أو مشرف فقط — يزيد الرصيد ويسجّل في inventory_returns
app.post('/api/inventory/issues/:id/return', requireRole('manager', 'supervisor'), (req, res) => {
  const issue = db.prepare('SELECT * FROM inventory_issues WHERE id=?').get(req.params.id);
  if (!issue) return fail(res, 404, 'عملية الصرف غير موجودة');
  // قاعدة المرتجع: مصروف الشهر الحالي فقط — مصروف الشهر السابق لا يُرتجع
  const currentMonth = db.prepare("SELECT strftime('%Y-%m','now') AS ym").get().ym;
  if (String(issue.created_at).slice(0, 7) !== currentMonth)
    return fail(res, 400, 'لا يمكن إرجاع مصروف من شهر سابق.');
  const qty = validQty(req.body?.qty);
  if (qty === null) return fail(res, 400, 'أدخل كمية صحيحة');
  const available = Number(issue.qty) - Number(issue.returned_qty || 0);
  if (qty > available) return fail(res, 400, 'الكمية المرتجعة أكبر من المصروف');
  const u = req.session.user;
  const returnedBy = u.full_name || u.name;
  const tx = db.transaction(() => {
    // الشرط في UPDATE هو الحصن ضد المرتجع المزدوج/المتزامن
    const info = db.prepare(`UPDATE inventory_issues SET returned_qty = returned_qty + ?
      WHERE id=? AND returned_qty + ? <= qty`).run(qty, issue.id, qty);
    if (!Number(info.changes)) throw new Error('OVER_RETURN');
    const r = db.prepare(`UPDATE inventory SET quantity = quantity + ?, updated_at=datetime('now') WHERE id=?`)
      .run(qty, issue.inventory_id);
    if (!Number(r.changes)) throw new Error('ITEM_MISSING');
    const rec = db.prepare(`INSERT INTO inventory_returns (issue_id, qty, returned_by) VALUES (?,?,?)`)
      .run(issue.id, qty, returnedBy);
    return Number(rec.lastInsertRowid);
  });
  let returnId;
  try { returnId = tx(); }
  catch (err) {
    if (err && err.message === 'OVER_RETURN') return fail(res, 400, 'الكمية المرتجعة أكبر من المصروف');
    return fail(res, 500, 'تعذر تسجيل المرتجع — أعد المحاولة');
  }
  const freshIssue = db.prepare('SELECT returned_qty FROM inventory_issues WHERE id=?').get(issue.id);
  const freshItem = db.prepare('SELECT quantity FROM inventory WHERE id=?').get(issue.inventory_id);
  ok(res, { returnId, returned_qty: freshIssue.returned_qty, quantity: freshItem.quantity });
});

// اعتماد العدد المجرود بعد المراجعة (مدير أو مشرف فني فقط)
// عمود الرصيد قبل الاعتماد: يُضاف مرة واحدة عند الإقلاع إن لم يكن موجوداً (لتقرير الجرد: قبل/بعد)
if (!db.prepare('PRAGMA table_info(inventory)').all().some((c) => c.name === 'previous_quantity')) {
  db.exec('ALTER TABLE inventory ADD COLUMN previous_quantity REAL');
}

// اعتماد العدد المجرود: يصبح هو الرصيد في النظام (quantity)، ويُحفظ الرصيد القديم في previous_quantity.
// قيمة فارغة = مسح العدد المجرود فقط دون تغيير الرصيد.
function approveCount(id, value, by) {
  if (value === null) {
    return db.prepare(`UPDATE inventory SET counted_quantity=NULL, counted_at=datetime('now'), counted_by=?, updated_at=datetime('now') WHERE id=?`).run(by, id);
  }
  return db.prepare(`UPDATE inventory SET previous_quantity=quantity, quantity=?, counted_quantity=?, counted_at=datetime('now'), counted_by=?, updated_at=datetime('now') WHERE id=?`)
    .run(value, value, by, id);
}

app.post('/api/inventory/:id/count', requireRole('manager', 'supervisor'), (req, res) => {
  const raw = req.body?.counted_quantity;
  const value = (raw === '' || raw === null || raw === undefined) ? null : Number(raw);
  if (value !== null && (!Number.isFinite(value) || value < 0)) return fail(res, 400, 'العدد المجرود غير صالح');
  const u = req.session.user;
  const info = approveCount(req.params.id, value, u.full_name || u.name);
  if (!Number(info.changes)) return fail(res, 404, 'الصنف غير موجود في المخزن');
  ok(res);
});

app.post('/api/inventory/count-batch', requireRole('manager', 'supervisor'), (req, res) => {
  const counts = Array.isArray(req.body?.counts) ? req.body.counts : [];
  const u = req.session.user;
  let n = 0;
  db.transaction(() => {
    for (const c of counts) {
      if (!c || typeof c !== 'object' || c.id === undefined || c.id === null) continue;
      const value = (c.counted_quantity === '' || c.counted_quantity === null || c.counted_quantity === undefined) ? null : Number(c.counted_quantity);
      if (value !== null && (!Number.isFinite(value) || value < 0)) continue;
      const info = approveCount(c.id, value, u.full_name || u.name);
      if (Number(info.changes)) n++;
    }
  })();
  ok(res, { updated: n });
});

/* ---------------- دور إدارة المصروفات: جرد معتمد + تقرير المصروفات ---------------- */
// قراءة الجرد المعتمد فقط (الصفوف التي لها عدد مجرود معتمد) — لا تعديل ولا جرد جديد.
function countReviewRows() {
  return db.prepare(`
    SELECT i.id, i.name, i.part_code, i.unit, i.quantity, i.counted_quantity, i.counted_at, i.counted_by,
           COALESCE(i.previous_quantity, i.quantity) AS before_quantity,
           COALESCE(b.name, 'عام') AS branch_name
    FROM inventory i LEFT JOIN branches b ON b.id = i.branch_id
    WHERE i.counted_quantity IS NOT NULL
    ORDER BY i.name, i.id
  `).all();
}

app.get('/api/inventory/count-review', requireRole('expenses_manager'), (req, res) => {
  ok(res, { items: countReviewRows(), units: INVENTORY_UNITS });
});

// كل صف في inventory_issues = صف مستقل في التقرير (لا تجميع ولا DISTINCT على اسم القطعة).
// تكرار نفس القطعة لفروع مختلفة يظهر كصفين منفصلين.
function expenseReportRows() {
  return db.prepare(`
    SELECT i.name AS item_name, COALESCE(i.part_code, '') AS part_code,
           ii.qty, COALESCE(b.name, 'غير محدد') AS branch_name, ii.created_at, ii.issued_by
    FROM inventory_issues ii
    JOIN inventory i ON i.id = ii.inventory_id
    LEFT JOIN branches b ON b.id = ii.branch_id
    ORDER BY ii.id
  `).all().map((r) => [
    r.item_name, r.part_code, Number(r.qty) || 0, r.branch_name, r.created_at, r.issued_by,
  ]);
}

const COUNT_REVIEW_HEADERS = ['الفرع', 'كود القطعة', 'اسم القطعة', 'الوحدة', 'الرصيد قبل الجرد', 'الرصيد المعتمد بعد الجرد', 'الفرق', 'تاريخ الاعتماد', 'اعتمد بواسطة'];
const COUNT_REVIEW_WIDTHS = [24, 16, 28, 12, 18, 24, 12, 20, 20];
const EXPENSES_HEADERS = ['اسم القطعة', 'كود القطعة', 'عدد المصروف', 'الفرع المصروف له', 'التاريخ', 'من قام بالصرف'];
const EXPENSES_WIDTHS = [28, 18, 14, 26, 20, 22];

async function buildRoleXlsx(sheetName, headers, rows, widths) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'نظام الصيانة';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet(sheetName, { views: [{ rightToLeft: true }] });
  widths.forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
  sheet.addRow(headers);
  for (const row of rows) sheet.addRow(row);

  const line = (style) => ({ style, color: { argb: 'FF000000' } });
  const lastRow = rows.length + 1;
  const lastCol = headers.length;
  sheet.eachRow((row, rowNumber) => {
    const isHeader = rowNumber === 1;
    row.height = isHeader ? 28 : 22;
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.border = {
        top: line(rowNumber === 1 ? 'thick' : 'thin'),
        left: line(colNumber === 1 ? 'thick' : 'thin'),
        bottom: line(rowNumber === lastRow ? 'thick' : 'thin'),
        right: line(colNumber === lastCol ? 'thick' : 'thin'),
      };
      cell.font = { name: 'Tahoma', size: 11, bold: isHeader, color: { argb: 'FF000000' } };
      cell.alignment = { vertical: 'middle', horizontal: isHeader ? 'center' : 'right', wrapText: true };
      if (isHeader) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } };
    });
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

const countReviewExport = async (req, res) => {
  try {
    const rows = countReviewRows().map((r) => [
      r.branch_name, r.part_code || '', r.name, r.unit,
      Number(r.before_quantity) || 0, Number(r.counted_quantity) || 0,
      Number(r.counted_quantity) - Number(r.before_quantity),
      r.counted_at || '', r.counted_by || '',
    ]);
    const buffer = await buildRoleXlsx('شيت الجرد المعتمد', COUNT_REVIEW_HEADERS, rows, COUNT_REVIEW_WIDTHS);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="count-review.xlsx"');
    res.send(buffer);
  } catch (err) {
    console.error('Count review XLSX export error:', err);
    if (!res.headersSent) fail(res, 500, 'تعذر إنشاء ملف الجرد');
  }
};
// الاسم الأساسي + اسم بديل تستخدمه الواجهة (COUNT_EXPORT_URLS)
app.get('/api/inventory/count-review/export.xlsx', requireRole('expenses_manager'), countReviewExport);
app.get('/api/inventory/count-export.xlsx', requireRole('expenses_manager'), countReviewExport);

const expensesExport = async (req, res) => {
  try {
    const buffer = await buildRoleXlsx('تقرير المصروفات', EXPENSES_HEADERS, expenseReportRows(), EXPENSES_WIDTHS);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="expenses-report.xlsx"');
    res.send(buffer);
  } catch (err) {
    console.error('Expenses XLSX export error:', err);
    if (!res.headersSent) fail(res, 500, 'تعذر إنشاء ملف المصروفات');
  }
};
// الاسم الأساسي + اسم بديل تستخدمه الواجهة (ISSUES_EXPORT_URLS)
app.get('/api/inventory/expenses/export.xlsx', requireRole('expenses_manager'), expensesExport);
app.get('/api/inventory/issues/export.xlsx', requireRole('expenses_manager'), expensesExport);

/* ---------------- الفروع ---------------- */
app.get('/api/branches', requireAuth, (req, res) => {
  ok(res, { branches: db.prepare(`
    SELECT b.*, (SELECT COUNT(*) FROM equipment e WHERE e.branch_id=b.id) AS equipment_count
    FROM branches b ORDER BY b.id
  `).all() });
});
app.post('/api/branches', requireRole('manager'), (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 200);
  if (!name) return fail(res, 400, 'اسم الفرع مطلوب');
  // الكود يُولَّد من السيرفر (BR-001, BR-002, ...) وأي code في الطلب يُتجاهل.
  // التوليد والإدخال متزامنان؛ إعادة المحاولة تحمي من تصادم UNIQUE النادر.
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = nextBranchCode();
    try {
      const r = db.prepare('INSERT INTO branches (name, code, address) VALUES (?,?,?)')
        .run(name, code, String(req.body?.address || '').trim());
      return ok(res, { id: Number(r.lastInsertRowid), code });
    } catch (e) {
      if (!/UNIQUE/i.test(String(e && e.message))) throw e;
    }
  }
  return fail(res, 500, 'تعذر توليد كود الفرع — أعد المحاولة');
});
app.put('/api/branches/:id', requireRole('manager'), (req, res) => {
  if (!db.prepare('SELECT 1 FROM branches WHERE id=?').get(req.params.id))
    return fail(res, 404, 'الفرع غير موجود');
  const name = String(req.body?.name || '').trim().slice(0, 200);
  if (!name) return fail(res, 400, 'اسم الفرع مطلوب');
  const address = String(req.body?.address || '').trim();
  // الكود ثابت بعد الإنشاء (ملصقات QR وأكواد الأصول تعتمد عليه): code في الطلب يُتجاهل.
  db.prepare('UPDATE branches SET name=?, address=? WHERE id=?').run(name, address, req.params.id);
  ok(res, { code: db.prepare('SELECT code FROM branches WHERE id=?').get(req.params.id).code });
});
app.delete('/api/branches/:id', requireRole('manager'), (req, res) => {
  const n = db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE branch_id=?').get(req.params.id).n;
  if (n) return fail(res, 400, 'لا يمكن حذف فرع له طلبات صيانة');
  if (db.prepare('SELECT 1 FROM inventory_issues WHERE branch_id=?').get(req.params.id))
    return fail(res, 400, 'لا يمكن حذف فرع له سجلات صرف من المخزن');
  // Keep the branch's equipment: detach it first (so ON DELETE CASCADE has nothing to delete)
  // and flag it so it shows as "N/A" rather than general equipment.
  let kept = 0;
  db.exec('BEGIN');
  try {
    kept = Number(db.prepare('UPDATE equipment SET branch_id=NULL, branch_deleted=1 WHERE branch_id=?')
      .run(req.params.id).changes) || 0;
    db.prepare('DELETE FROM branches WHERE id=?').run(req.params.id);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    throw e;
  }
  ok(res, { kept_equipment: kept });
});

/* ---------------- المعدات ---------------- */
// 'general' / null / '' تعني معدة عامة بلا فرع — تُخزَّن branch_id = NULL.
// القيم الرقمية يجب أن تشير إلى فرع موجود. أخطاء التحقق تُكتب في res وتُرجَع undefined.
function equipmentBranchId(raw, res, missingStatus = 404) {
  if (raw === 'general' || raw === null || raw === undefined || raw === '') return null;
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) { fail(res, 400, 'الفرع غير صالح'); return undefined; }
  if (!db.prepare('SELECT 1 FROM branches WHERE id=?').get(id)) {
    fail(res, missingStatus, 'الفرع غير موجود');
    return undefined;
  }
  return id;
}

app.get('/api/equipment', requireAuth, (req, res) => {
  const branch = req.query.branch;
  let where = '';
  let args = [];
  if (branch && branch !== 'all') {
    if (branch === 'general') where = 'WHERE e.branch_id IS NULL AND e.branch_deleted = 0';
    else if (branch === 'na') where = 'WHERE e.branch_deleted = 1';
    else { where = 'WHERE e.branch_id = ?'; args = [branch]; }
  }
  ok(res, { equipment: db.prepare(`
    SELECT e.*, CASE WHEN e.branch_deleted = 1 THEN 'N/A' ELSE COALESCE(b.name, 'عام') END AS branch_name
    FROM equipment e
    LEFT JOIN branches b ON b.id = e.branch_id
    ${where} ORDER BY CASE WHEN b.name IS NULL THEN 1 ELSE 0 END, e.branch_deleted, b.name, e.name
  `).all(...args) });
});

app.post('/api/equipment', requireRole('manager'), (req, res) => {
  const b = req.body || {};
  const branchId = equipmentBranchId(b.branch_id, res, 400);
  if (branchId === undefined) return;
  if (!String(b.name || '').trim()) return fail(res, 400, 'اسم المعدة مطلوب');
  // كود الأصل يُولَّد من السيرفر دائماً؛ asset_code في الطلب يُتجاهل.
  const asset_code = nextAssetCode(branchId);
  const r = db.prepare(`
    INSERT INTO equipment (branch_id, name, model, serial, asset_code, location, qr_token)
    VALUES (?,?,?,?,?,?,?)
  `).run(branchId, String(b.name).trim().slice(0, 200), String(b.model || ''), String(b.serial || ''),
    asset_code, String(b.location || ''), token());
  ok(res, { id: Number(r.lastInsertRowid), asset_code });
});

app.get('/api/equipment/template.csv', requireAuth, (req, res) => {
  // عمود كود الأصل يُترك فارغاً — يُولَّد تلقائياً عند الاستيراد
  const header = ['اسم المعدة', 'الموديل', 'الرقم التسلسلي', 'كود الأصل (يُولَّد تلقائياً)', 'الموقع داخل الفرع'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [header.map(esc).join(',')];
  for (let i = 0; i < 10; i++) lines.push(header.map(() => esc('')).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="equipment-template.csv"');
  res.send('\uFEFF' + lines.join('\r\n'));
});

/* ---------------- تصدير المعدات إلى XLSX حقيقي ---------------- */
const EQUIPMENT_HEADERS = ['كود الأصل', 'اسم المعدة', 'الموديل', 'الرقم التسلسلي', 'الموقع'];
const EQUIPMENT_WIDTHS = [20, 26, 20, 20, 28];
const UNASSIGNED_BRANCH_LABEL = 'عام / بدون فرع';

function equipmentExportGroups() {
  const rows = db.prepare(`
    SELECT e.id, e.branch_id, e.name, e.model, e.serial, e.asset_code, e.location,
           e.branch_deleted,
           CASE WHEN e.branch_deleted = 1 THEN 'N/A' ELSE b.name END AS branch_name
    FROM equipment e LEFT JOIN branches b ON b.id = e.branch_id
    ORDER BY CASE WHEN b.name IS NULL THEN 1 ELSE 0 END, e.branch_deleted, b.name, e.name
  `).all();
  const groups = [];
  const byKey = new Map();
  for (const r of rows) {
    const key = r.branch_deleted ? 'na' : (r.branch_id == null ? 'none' : `b${r.branch_id}`);
    if (!byKey.has(key)) {
      const group = { key, label: r.branch_name || UNASSIGNED_BRANCH_LABEL, rows: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    byKey.get(key).rows.push(r);
  }
  return groups;
}

async function buildEquipmentXlsx(groups) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'نظام الصيانة';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet('المعدات', { views: [{ rightToLeft: true }] });
  EQUIPMENT_WIDTHS.forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
  const line = (style) => ({ style, color: { argb: 'FF000000' } });

  for (const group of groups) {
    // صف هيدر للفرع: مدموج، عريض، بخلفية مميزة
    const title = sheet.addRow([group.label]);
    title.height = 30;
    sheet.mergeCells(title.number, 1, title.number, EQUIPMENT_HEADERS.length);
    const titleCell = title.getCell(1);
    titleCell.font = { name: 'Tahoma', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
    titleCell.alignment = { vertical: 'middle', horizontal: 'center' };

    // صف عناوين الأعمدة لكل فرع على حدة
    const head = sheet.addRow(EQUIPMENT_HEADERS);
    head.height = 26;
    head.eachCell({ includeEmpty: true }, (cell) => {
      cell.font = { name: 'Tahoma', size: 11, bold: true, color: { argb: 'FF000000' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    });

    for (const r of group.rows) {
      const row = sheet.addRow([
        r.asset_code || '', r.name, r.model || '', r.serial || '', r.location || '',
      ]);
      row.height = 22;
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        cell.font = { name: 'Tahoma', size: 11, color: { argb: 'FF000000' } };
        cell.alignment = {
          vertical: 'middle', horizontal: colNumber === 1 ? 'left' : 'right', wrapText: true,
        };
      });
    }
  }

  // حدود سوداء على كامل الشيت: عريضة للإطار الخارجي، رفيعة للشبكة الداخلية
  const lastRow = sheet.rowCount;
  const lastCol = EQUIPMENT_HEADERS.length;
  sheet.eachRow((row, rowNumber) => {
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.border = {
        top: line(rowNumber === 1 ? 'thick' : 'thin'),
        left: line(colNumber === 1 ? 'thick' : 'thin'),
        bottom: line(rowNumber === lastRow ? 'thick' : 'thin'),
        right: line(colNumber === lastCol ? 'thick' : 'thin'),
      };
    });
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

app.get('/api/equipment/export.xlsx', requireRole('manager'), async (req, res) => {
  try {
    const buffer = await buildEquipmentXlsx(equipmentExportGroups());
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="equipment.xlsx"');
    res.send(buffer);
  } catch (err) {
    console.error('Equipment XLSX export error:', err);
    if (!res.headersSent) fail(res, 500, 'تعذر إنشاء ملف Excel');
  }
});

/* ---------------- الإدخال الجماعي للمعدات ---------------- */
const EQUIPMENT_BULK_LIMIT = 200;

// كود أصل فريد وقابل للتتبّع: AST-<كود الفرع أو B<رقم الفرع>>-<رقم متسلسل>
// بزيادة الرقم حسب أكبر كود موجود لنفس الفرع، مع فحص تكرار صريح.
function nextAssetCode(branchId) {
  const branch = branchId == null ? null : db.prepare('SELECT code FROM branches WHERE id=?').get(branchId);
  const fallback = branchId == null ? 'GEN' : `B${branchId}`;
  const raw = String(branch && branch.code ? branch.code : fallback)
    .trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || fallback;
  const prefix = `AST-${raw}-`;
  const used = new Set(db.prepare('SELECT asset_code FROM equipment WHERE asset_code LIKE ?')
    .all(prefix + '%').map((r) => String(r.asset_code || '')));
  let seq = 1;
  for (const code of used) {
    const match = code.slice(prefix.length).match(/^(\d+)$/);
    if (match) seq = Math.max(seq, Number(match[1]) + 1);
  }
  let code = prefix + String(seq).padStart(3, '0');
  while (used.has(code)) { seq++; code = prefix + String(seq).padStart(3, '0'); }
  return code;
}

function cleanBulkItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const name = String(item.name ?? '').trim();
  if (!name || name.length > 200) return null;
  return {
    name,
    model: String(item.model ?? '').trim(),
    serial: String(item.serial ?? '').trim(),
    location: String(item.location ?? '').trim(),
  };
}

app.post('/api/equipment/bulk', requireRole('manager'), (req, res) => {
  const body = req.body || {};
  // وجود مفتاح items يلزم أن يكون مصفوفة — حتى لو كان نصاً أو كائناً؛ لا سقوط لصيغة CSV هنا.
  if (Object.prototype.hasOwnProperty.call(body, 'items') && !Array.isArray(body.items))
    return fail(res, 400, 'items يجب أن يكون مصفوفة');
  const branchId = equipmentBranchId(body.branch_id, res);
  if (branchId === undefined) return;
  const ins = db.prepare(`
    INSERT INTO equipment (branch_id, name, model, serial, asset_code, location, qr_token)
    VALUES (?,?,?,?,?,?,?)
  `);

  // الصيغة الجديدة: { branch_id, items: [{ name, model, serial, location }, ...] }
  // كود الأصل يُولَّد هنا، ولا يُطلب من المستخدم إدخاله.
  if (Array.isArray(req.body?.items)) {
    const items = req.body.items;
    if (!items.length) return fail(res, 400, 'أضف معدة واحدة على الأقل');
    if (items.length > EQUIPMENT_BULK_LIMIT)
      return fail(res, 400, `الحد الأقصى ${EQUIPMENT_BULK_LIMIT} معدة في الدفعة الواحدة`);
    const clean = [];
    for (const item of items) {
      // العناصر غير الكائنية (null, نص, مصفوفة) تُتخطى كما في المسار القديم.
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const one = cleanBulkItem(item);
      if (!one) return fail(res, 400, 'اسم المعدة مطلوب لكل صف (200 حرف كحد أقصى)');
      clean.push(one);
    }
    if (!clean.length) return fail(res, 400, 'أضف معدة واحدة على الأقل');
    const codes = [];
    try {
      db.transaction(() => {
        for (const one of clean) {
          const code = nextAssetCode(branchId);
          ins.run(branchId, one.name, one.model, one.serial, code, one.location, token());
          codes.push(code);
        }
      })();
    } catch (err) {
      console.error('Equipment bulk import error:', err);
      return fail(res, 500, 'تعذر استيراد المعدات');
    }
    return ok(res, { created: codes.length, codes, added: codes.length });
  }

  // الصيغة القديمة (نص CSV من قالب Excel) تبقى مدعومة:
  // [[name, model, serial, asset_code, location], ...]
  // عمود كود الأصل (r[3]) يُتجاهل: الكود يُولَّد دائماً من السيرفر.
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (rows.length > EQUIPMENT_BULK_LIMIT)
    return fail(res, 400, `الحد الأقصى ${EQUIPMENT_BULK_LIMIT} معدة في الدفعة الواحدة`);
  let added = 0;
  const codes = [];
  db.transaction(() => {
    for (const r of rows) {
      if (!Array.isArray(r) || !String(r[0] || '').trim()) continue;
      const code = nextAssetCode(branchId);
      ins.run(branchId, String(r[0]).trim().slice(0, 200), String(r[1] || ''), String(r[2] || ''),
        code, String(r[4] || ''), token());
      codes.push(code);
      added++;
    }
  })();
  ok(res, { created: added, codes, added });
});

app.put('/api/equipment/:id', requireRole('manager'), (req, res) => {
  const b = req.body || {};
  const existing = db.prepare('SELECT id, asset_code, branch_id, branch_deleted FROM equipment WHERE id=?').get(req.params.id);
  if (!existing) return fail(res, 404, 'المعدة غير موجودة');
  // إن لم يُرسل branch_id إطلاقاً نُبقي الفرع الحالي وعلامة N/A كما هي.
  const keepBranch = !('branch_id' in b);
  const branchId = keepBranch ? existing.branch_id : equipmentBranchId(b.branch_id, res, 400);
  if (branchId === undefined) return;
  const name = String(b.name || '').trim();
  if (!name) return fail(res, 400, 'اسم المعدة مطلوب');
  // اختيار فرع حقيقي يزيل علامة N/A؛ بدون فرع تبقى المعدة N/A إن كانت كذلك (تعديل الاسم فقط لا يحوّلها إلى عامة).
  const branchDeleted = keepBranch ? existing.branch_deleted : (branchId === null && existing.branch_deleted ? 1 : 0);
  // كود الأصل ثابت (ملصقات QR المطبوعة تعتمد عليه) حتى لو تغيّر الفرع؛ asset_code في الطلب يُتجاهل.
  // استثناء: معدة قديمة بلا كود تأخذ كوداً مولّداً مرة واحدة.
  const assetCode = existing.asset_code ? existing.asset_code : nextAssetCode(branchId);
  db.prepare(`UPDATE equipment SET branch_id=?, branch_deleted=?, name=?, model=?, serial=?, asset_code=?, location=? WHERE id=?`)
    .run(branchId, branchDeleted, name.slice(0, 200), String(b.model || ''), String(b.serial || ''),
      assetCode, String(b.location || ''), existing.id);
  ok(res, { asset_code: assetCode });
});
app.delete('/api/equipment/:id', requireRole('manager'), (req, res) => {
  const n = db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE equipment_id=?').get(req.params.id).n;
  if (n) return fail(res, 400, 'لا يمكن حذف معدة لها طلبات صيانة');
  db.prepare('DELETE FROM equipment WHERE id=?').run(req.params.id);
  ok(res);
});

app.get('/api/equipment/:id/qr.png', requireRole('manager'), async (req, res) => {
  const e = db.prepare('SELECT * FROM equipment WHERE id=?').get(req.params.id);
  if (!e) return fail(res, 404, 'المعدة غير موجودة');
  const url = `${getSetting('base_url', config.baseUrl)}/t/new?e=${e.qr_token}`;
  try {
    const png = await QRCode.toBuffer(url, { width: 600, margin: 2, errorCorrectionLevel: 'H' });
    res.type('png').send(png);
  } catch (err) { console.error('[QR] فشل إنشاء رمز المعدة:', err); fail(res, 500, 'تعذر إنشاء رمز QR'); }
});

/* ---------------- المستخدمون ---------------- */
// مدير العمليات يدير هذه الأدوار فقط؛ المدير يدير الكل
const OPS_MANAGEABLE_ROLES = ['ops_manager', 'ops_supervisor', 'requester', 'expenses_manager'];
const canManageRole = (req, role) => req.session.user.role === 'manager'
  || (req.session.user.role === 'ops_supervisor' ? role === 'requester' : OPS_MANAGEABLE_ROLES.includes(role));
app.get('/api/users', requireRole('manager', 'ops_manager', 'ops_supervisor'), (req, res) => {
  ok(res, { users: db.prepare(`
    SELECT u.id, u.name, u.username, u.role, u.branch_id, u.active, b.name AS branch_name
    FROM users u LEFT JOIN branches b ON b.id=u.branch_id ORDER BY u.id
  `).all().filter((u) => canManageRole(req, u.role)) });
});

// S10: قائمة قابلة للإسناد للمشرف أيضاً — حقول غير حساسة فقط، بلا pin/هاتف/فرع
app.get('/api/users/assignable', requireRole('manager', 'supervisor'), (req, res) => {
  ok(res, { users: db.prepare(`
    SELECT id, name, role, full_name FROM users
    WHERE active = 1 AND role IN ('technician','supervisor','manager')
    ORDER BY role, name
  `).all() });
});
app.post('/api/users', requireRole('manager', 'ops_manager', 'ops_supervisor'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.username || !b.pin || !b.role) return fail(res, 400, 'كل الحقول مطلوبة');
  if (!canManageRole(req, b.role)) return fail(res, 403, 'ليست لديك صلاحية');
  const pin = validPin(b.pin, res);
  if (pin === null) return;
  if (!ROLES.includes(b.role)) return fail(res, 400, 'دور غير صالح');
  const uName = String(b.name).trim();
  const uUser = String(b.username).trim();
  if (!uName || !uUser || uName.length > 200 || uUser.length > 100) return fail(res, 400, 'الاسم واسم المستخدم مطلوبان');
  const uBranch = b.branch_id || null;
  if (uBranch !== null && !db.prepare('SELECT 1 FROM branches WHERE id=?').get(uBranch))
    return fail(res, 400, 'الفرع غير موجود');
  try {
    const r = db.prepare('INSERT INTO users (name, username, pin_hash, role, branch_id) VALUES (?,?,?,?,?)')
      .run(uName, uUser, bcrypt.hashSync(pin, 10), b.role, uBranch);
    // الجروب الافتراضي بحسب دور المستخدم الجديد (null لإدارة المصروفات — بلا واتساب).
    ok(res, { id: r.lastInsertRowid, whatsapp_group: config.defaultGroupForRole(b.role) });
  } catch (e) { fail(res, 400, 'اسم المستخدم مستخدم بالفعل'); }
});
app.put('/api/users/:id', requireRole('manager', 'ops_manager', 'ops_supervisor'), (req, res) => {
  const b = req.body || {};
  const target = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!target) return fail(res, 404, 'المستخدم غير موجود');
  // S20: احتفظ بالقيم الغائبة، وامنع تخفيض دور المدير الحالي أو تعطيله
  const role = b.role === undefined ? target.role : b.role;
  const active = b.active === undefined ? target.active : (b.active ? 1 : 0);
  if (!canManageRole(req, target.role) || !canManageRole(req, role)) return fail(res, 403, 'ليست لديك صلاحية');
  if (Number(req.params.id) === req.session.user.id && (role !== req.session.user.role || !active))
    return fail(res, 400, 'لا يمكنك تخفيض دورك أو تعطيل حسابك');
  if (!ROLES.includes(role)) return fail(res, 400, 'دور غير صالح');
  const name = b.name === undefined ? target.name : String(b.name).trim();
  if (!name) return fail(res, 400, 'الاسم مطلوب');
  const branchId = b.branch_id === undefined ? target.branch_id : (b.branch_id || null);
  if (branchId !== null && branchId !== target.branch_id && !db.prepare('SELECT 1 FROM branches WHERE id=?').get(branchId))
    return fail(res, 400, 'الفرع غير موجود');
  const pin = b.pin ? validPin(b.pin, res) : null;
  if (b.pin && pin === null) return;
  if (pin !== null) {
    db.prepare('UPDATE users SET name=?, role=?, branch_id=?, active=?, pin_hash=? WHERE id=?')
      .run(name, role, branchId, active, bcrypt.hashSync(pin, 10), req.params.id);
  } else {
    db.prepare('UPDATE users SET name=?, role=?, branch_id=?, active=? WHERE id=?')
      .run(name, role, branchId, active, req.params.id);
  }
  // S1: تغيير الرقم السري إبطال فوري لجلسات الجهاز الآخر؛ تغيير الدور/التعطيل يُقرآن من DB في كل طلب
  if (pin !== null) destroyUserSessions(target.id, req.sessionID);
  // إدارة المصروفات بلا واتساب، والمستخدم المعطّل لا يرسل — أغلق جلسته فوراً
  if (!WHATSAPP_ROLES.includes(role) || !active) whatsapp.stopUser(target.id);
  ok(res);
});
app.delete('/api/users/:id', requireRole('manager', 'ops_manager', 'ops_supervisor'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return fail(res, 400, 'معرف المستخدم غير صالح');
  if (id === req.session.user.id) return fail(res, 400, 'لا يمكنك حذف نفسك');
  const tgt = db.prepare('SELECT role FROM users WHERE id=?').get(id);
  if (tgt && !canManageRole(req, tgt.role)) return fail(res, 403, 'ليست لديك صلاحية');
  const r = db.prepare('DELETE FROM users WHERE id=?').run(id);
  if (!r.changes) return fail(res, 404, 'المستخدم غير موجود');
  destroyUserSessions(id);
  whatsapp.stopUser(id); // إغلاق جلسة واتساب للمستخدم المحذوف إن وُجدت
  ok(res);
});

/* ---------------- الإعدادات والواتساب ---------------- */
// عنوان الوصول من موبايل على نفس الشبكة: نختار أول IPv4 خاص غير داخلي من كروت الشبكة،
// مع تفضيل 192.168.x ثم 10.x ثم 172.16-31.x (غالباً هي شبكة الـ Wi-Fi المنزلية/المكتبية).
function lanIPv4() {
  const candidates = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const nic of (list || [])) {
      if (!nic || nic.internal || !(String(nic.family) === 'IPv4' || nic.family === 4)) continue;
      const ip = String(nic.address || '');
      if (/^127\./.test(ip) || /^169\.254\./.test(ip) || /^0\./.test(ip)) continue;
      const score = /^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1
        : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3;
      candidates.push({ ip, score });
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates.length ? candidates[0].ip : '';
}
// هل المضيف loopback (لا يصل إليه الموبايل)؟ يقبل [::1] بالأقواس أيضاً.
function isLoopbackHost(h) {
  const v = String(h || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return v === 'localhost' || v.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(v) || v === '::1';
}
// المضيف الذي يفتحه الموبايل: candidate إن لم يكن loopback، ثم مضيف base_url، ثم IP الشبكة، ثم localhost.
function lanHostFor(candidate) {
  const c = String(candidate || '').trim();
  if (c && !isLoopbackHost(c)) return c;
  try {
    const bh = new URL(getSetting('base_url', '')).hostname;
    if (bh && !isLoopbackHost(bh)) return bh;
  } catch (_) { /* base_url فارغ أو غير صالح */ }
  return lanIPv4() || 'localhost';
}
// endpoint خفيف: يرجع العنوان اللي لازم يُفتح على الموبايل (نفس الـ Wi-Fi)
app.get('/api/network-info', requireAuth, (req, res) => {
  const ip = lanIPv4();
  ok(res, { lanUrl: ip ? `http://${ip}:${config.port}` : '' });
});

// القراءة متاحة لكل حساب مسجّل (مدير/فني/مشرف/مقدم طلب/إدارة مصروفات) حتى تفتح صفحة الإعدادات.
// التعديل يظل حصراً للمدير أدناه. مدير المصروفات يرى الإعدادات العامة فقط بلا واتساب.
app.get('/api/settings', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const isExpenses = !WHATSAPP_ROLES.includes(req.session.user.role); // بلا واتساب: مصروفات/عمليات
  const settings = Object.fromEntries(rows
    .filter((r) => !isExpenses || !r.key.startsWith('whatsapp_'))
    .map((r) => [r.key, r.value]));
  // معلومات الشبكة للواجهة (بلا أسرار): المنفذ الحالي وحالة HTTPS — تُستخدم في كارت «تجهيز الموبايلات».
  const payload = {
    settings,
    network: { port: config.port, httpsEnabled: !!config.https.enabled, httpsPort: config.https.enabled ? config.https.port : null,
      lanHost: lanHostFor(httpsTools.hostOnly(req.headers.host)) },
  };
  if (!isExpenses) {
    // الافتراضي حسب الدور يُعرض فقط إلى حين يخصّص المدير قيمة من PUT /api/settings.
    // القيمة المخصّصة (أي نص ليس one of our defaults) تُعرض كما هي لكل الأدوار — لا نكتبها هنا أبداً.
    const rawGroup = getSetting('whatsapp_group', '');
    if (config.isUnconfiguredGroup(rawGroup)) {
      const roleGroup = config.defaultGroupForRole(req.session.user.role);
      if (roleGroup) settings.whatsapp_group = roleGroup;
      else delete settings.whatsapp_group;
    } else {
      settings.whatsapp_group = rawGroup;
    }
    payload.whatsapp = waStatusFor(req);
  }
  ok(res, payload);
});
app.put('/api/settings', requireRole('manager'), (req, res) => {
  const entries = Object.entries(req.body || {});
  for (const [k, v] of entries) if (!validSetting(k, v, res)) return;
  for (const [k, v] of entries) setSettingValue(k, v);
  ok(res, { whatsapp: waStatusFor(req) });
});
// اختبار جروب الواتساب: يرسل من جلسة المستخدم الحالي إلى جروب دوره، بلا userId في الطلب.
// متاح لكل الأدوار المسموحة بالواتساب (إدارة المصروفات محصورة بالقائمة البيضاء).
// لا يغيّر الإعدادات ولا يحذف شيئاً، ولا يدّعي وصول الرسالة إذا كان البوت غير متصل أو الجروب غير مهيّأ.
app.post('/api/whatsapp/test', requireRole(...WHATSAPP_ROLES), async (req, res) => {
  const st = waStatusFor(req);
  const group = String(st.groupName || '').trim();
  if (!group) return ok(res, { sent: false, queued: false, reason: 'group_not_configured', message: 'لم يُهيّأ جروب واتساب' });
  if (!st.connected) return ok(res, { sent: false, queued: false, reason: 'bot_disconnected', message: 'البوت غير متصل — امسح QR من كارت الواتساب' });
  try {
    // نص ثابت قصير بلا روابط تأكيد أو بيانات تذكرة — من جلسة هذا المستخدم فقط.
    const result = await whatsapp.notifyUser(req.session.user.id, '🧪 رسالة اختبار من نظام الصيانة — وصلت بنجاح', req.session.user.role);
    if (!result || (!result.sent && !result.queued)) {
      const reason = (result && result.reason) || 'send_failed';
      return ok(res, { sent: false, queued: false, reason, message: 'تعذر إرسال رسالة الاختبار — حاول مرة أخرى' });
    }
    if (result.queued) {
      return ok(res, { sent: false, queued: true, reason: 'queued',
        message: 'تمت جدولة رسالة الاختبار — ستُرسل تلقائياً عند عودة الاتصال' });
    }
    return ok(res, { sent: true, queued: false, message: 'تم إرسال رسالة الاختبار' });
  } catch (err) {
    console.error('[واتساب] فشل رسالة الاختبار:', err);
    return ok(res, { sent: false, queued: false, reason: 'send_error',
      message: 'تعذر إرسال رسالة الاختبار' });
  }
});
app.get('/api/whatsapp/status', requireRole(...WHATSAPP_ROLES), (req, res) => ok(res, waStatusFor(req)));
// QR يظل محمياً بجلسة (لا مسار عام) — تُمنع إدارة المصروفات صراحةً كما باقي مسارات الواتساب.
app.get('/api/whatsapp/qr.png', requireRole(...WHATSAPP_ROLES), (req, res) => {
  const f = whatsapp.qrForUser(req.session.user.id);
  if (!f) return fail(res, 404, 'لا يوجد كود حالياً — انتظر قليلاً أو حدّث الحالة');
  // الصورة تتجدد كل ~20 ثانية: لا تخزين مؤقت إطلاقاً، ولا عرض لنسخة قديمة من المتصفح.
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.set('Pragma', 'no-cache');
  const meta = whatsapp.qrMetaForUser(req.session.user.id);
  if (meta.generatedAt) res.set('X-QR-Generated-At', meta.generatedAt);
  if (meta.fingerprint) res.set('X-QR-Fingerprint', meta.fingerprint);
  // قد يُحذف الملف أو يُعاد كتابته بين قراءة الحالة وإرساله — لا نترك ENOENT يصل لمعالج الأخطاء globals
  if (!fs.existsSync(f)) return fail(res, 404, 'رمز QR غير جاهز بعد، حاول بعد لحظات');
  res.type('png').sendFile(f, (err) => {
    if (err && !res.headersSent && !res.writableEnded) fail(res, 404, 'رمز QR غير جاهز بعد، حاول بعد لحظات');
  });
});
app.post('/api/whatsapp/reconnect', requireRole(...WHATSAPP_ROLES), async (req, res) => {
  // F10: إعادة تهيئة حقيقية للبوت (تنظيف العميل ثم init) بدل رسالة توجيه فقط.
  try {
    ok(res, await whatsapp.reconnectUser(req.session.user.id, req.session.user.role));
  } catch (err) {
    ok(res, { reconnected: false, note: 'أعد تشغيل السيرفر من ملف الإقلاع لتحديث الاتصال' });
  }
});

// رمز QR لصفحة تجهيز الموبايل /setup — للمدير فقط. المنفذ من السيرفر، والمضيف من الواجهة بعد التحقق من صيغته.
app.get('/api/setup-qr.png', requireRole('manager'), wrap(async (req, res) => {
  const raw = String(req.query.h || req.hostname || '').trim();
  const host = /^[A-Za-z0-9.\-]{1,253}$/.test(raw) && !isLoopbackHost(raw) ? raw : lanHostFor('');
  const url = `http://${host}:${config.port}/setup`;
  try {
    const png = await QRCode.toBuffer(url, { width: 360, margin: 2, errorCorrectionLevel: 'M' });
    res.set('Cache-Control', 'no-store');
    res.type('png').send(png);
  } catch (err) { console.error('[QR] فشل إنشاء رمز الإعداد:', err); fail(res, 500, 'تعذر إنشاء رمز QR'); }
}));

// صفحة تجهيز الموبايل (على HTTP العادي). في وضع HTTPS يخدمها خادم التحويل أيضاً.
app.get('/setup', (req, res) => {
  const host = lanHostFor(httpsTools.hostOnly(req.headers.host));
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
  res.type('html').send(httpsTools.setupPageHtml({
    host, httpsOn: !!config.https.enabled, httpsPort: config.https.port, plainPort: config.port,
  }));
});

/* ---------------- ملفات الواجهة ---------------- */
app.use(express.static(PUBLIC_DIR, { index: false }));
app.get(['/', '/requester', '/t/new', '/t/confirm', '/t/track'], (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number(err && (err.status || err.statusCode)) || 500;
  const isClientError = status >= 400 && status < 500;
  let code = status;
  let msg = 'حدث خطأ في السيرفر';
  if (isClientError) {
    if ((err && err.type === 'entity.parse.failed') || (err instanceof SyntaxError && status === 400)) {
      code = 400;
      msg = 'صيغة الطلب غير صحيحة';
    } else if (err && err.type === 'entity.too.large') {
      code = 413;
      msg = 'حجم الطلب كبير جدًا';
    } else {
      msg = (err && err.message) ? String(err.message).slice(0, 300) : 'طلب غير صالح';
    }
    // أخطاء العميل: سطر واحد بلا stack
    console.warn('[طلب غير صالح]', req.method, req.originalUrl, code, err && err.message ? err.message : err);
  } else {
    // الأخطاء الحقيقية فقط هي التي تُسجّل كاملة
    console.error(err);
  }
  fail(res, code, msg);
});

// كل عناوين IPv4 المحلية للشبكة (تُعرض عند الإقلاع ليفتح الموبايل/الأجهزة الأخرى النظام)
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const nic of (list || [])) {
      if (!nic || nic.internal || !(String(nic.family) === 'IPv4' || nic.family === 4)) continue;
      const ip = String(nic.address || '');
      if (/^127\./.test(ip) || /^169\.254\./.test(ip) || /^0\./.test(ip)) continue;
      out.push(ip);
    }
  }
  return out;
}

// مسار API غير معروف يرجع JSON نظيفاً بدل صفحة HTML الافتراضية
app.use('/api', (req, res) => fail(res, 404, 'المسار غير موجود'));

// HTTPS: إعداد خاطئ أو شهادة غير صالحة = خروج برسالة واضحة، بلا رجوع صامت إلى HTTP.
function fatalStartup(message) {
  console.error(`[حرج] ${message}`);
  process.exit(1);
}
const httpsCfg = config.https;
let tlsOptions = null;
let caBuffer = null;
if (httpsCfg.enabled) {
  if (httpsCfg.error) fatalStartup(`إعداد HTTPS غير صالح — ${httpsCfg.error}`);
  try { tlsOptions = httpsTools.loadTlsOptions(httpsCfg); } catch (err) { fatalStartup(`HTTPS — ${err.message}`); }
  if (httpsCfg.caFile) {
    try { caBuffer = fs.readFileSync(httpsCfg.caFile); } catch (err) { fatalStartup(`تعذر قراءة ملف CA (${httpsCfg.caFile}): ${err.message}`); }
  }
}

// هل الرابط يحوي اسم نطاق DNS حقيقي (وليس IP أو localhost أو اسم الجهاز المحلي)؟
function isCustomDnsUrl(raw, hostname) {
  const s = String(raw || '').trim();
  if (!s) return false;
  let u;
  try { u = new URL(s); } catch (_) { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!h || autocert.isIPv4(h) || h.includes(':')) return false;
  const localName = String(hostname || '').toLowerCase();
  return h !== 'localhost' && h !== localName;
}

// base_url: الروابط في QR والتتبع يجب أن تشير إلى عنوان IP الحالي للسيرفر وبالبروتوكول والمنفذ الصحيحين.
// وضع demo لا يُلمس. اسم DNS يضبطه المالك عمداً لا يُغيَّر. وعند الترحيل للسحابة بضبط BASE_URL على نطاق DNS
// حقيقي بينما القاعدة تحوي عنوان LAN IP قديم، يُعتمد نطاق BASE_URL تلقائياً.
function applyBaseUrlAtStartup() {
  if (config.demo) return;
  const hostname = os.hostname();
  const current = getSetting('base_url', '');
  const envBase = String(process.env.BASE_URL || '').trim().replace(/\/$/, '');
  if (isCustomDnsUrl(envBase, hostname) && !isCustomDnsUrl(current, hostname)) {
    setSettingValue('base_url', envBase);
    config.baseUrl = envBase;
    console.log(`[إعداد] تم ضبط عنوان الموقع (base_url) من BASE_URL إلى ${envBase}`);
    return;
  }
  const decided = autocert.decideBaseUrl({
    current,
    primaryIp: (config.autoHttps && config.autoHttps.primaryIp) || '',
    httpsOn: httpsCfg.enabled,
    httpsPort: httpsCfg.port,
    plainPort: config.port,
    localIps: ['127.0.0.1', ...lanAddresses()],
    hostname,
    demo: config.demo,
  });
  if (decided) {
    setSettingValue('base_url', decided);
    console.log(`[إعداد] تم ضبط عنوان الموقع (base_url) تلقائياً إلى ${decided}`);
  }
  // الروابط تُبنى من قيمة الإعداد في قاعدة البيانات، فنجعل عنوان السيرفر المعروض والمستخدم في التحقق يطابقها.
  const effective = decided || getSetting('base_url', '');
  if (/^https?:\/\//i.test(String(effective))) config.baseUrl = String(effective).replace(/\/$/, '');
}
applyBaseUrlAtStartup();

// منفذ مشغول/صلاحيات: أنهِ العملية برسالة واضحة بدل أن يبقى معالج uncaughtException يبتلع الخطأ بلا خادم
function onListenError(label, port) {
  return (err) => {
    console.error(`[حرج] تعذر تشغيل ${label} على ${config.host}:${port} — ${err && err.code ? err.code : ''} ${err && err.message ? err.message : err}`);
    process.exit(1);
  };
}

function announceAndStart() {
  const httpsOn = httpsCfg.enabled;
  console.log(`\n✅ نظام الصيانة شغال على: ${config.baseUrl}`);
  if (httpsOn) console.log(`🔒 HTTPS يستمع على ${config.host}:${httpsCfg.port}`);
  console.log(httpsOn
    ? `🌐 HTTP يستمع على ${config.host}:${config.port} (تحويل تلقائي إلى HTTPS)`
    : `🌐 يستمع على ${config.host}:${config.port}`);
  const loopbackOnly = ['127.0.0.1', 'localhost', '::1'].includes(config.host);
  const lan = loopbackOnly ? [] : lanAddresses();
  if (lan.length) {
    console.log('📱 للدخول من أجهزة الشبكة المحلية (نفس الواي فاي):');
    for (const ip of lan) console.log(httpsOn ? `   https://${ip}:${httpsCfg.port}` : `   http://${ip}:${config.port}`);
    if (httpsOn && caBuffer) console.log(`📜 تنزيل شهادة CA للموبايل (مرة واحدة): http://${lan[0]}:${config.port}/ca.cer`);
    const configured = String(getSetting('base_url', config.baseUrl));
    if (/\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(configured)) {
      const suggested = httpsOn ? `https://${lan[0]}:${httpsCfg.port}` : `http://${lan[0]}:${config.port}`;
      console.warn(`[تنبيه] base_url الحالي (${configured}) لن يعمل من الموبايل — اضبط BASE_URL أو base_url من الإعدادات إلى ${suggested} ثم أعد طباعة ملصقات QR`);
    }
  }
  const primary = config.autoHttps && config.autoHttps.primaryIp;
  if (httpsOn && primary && !loopbackOnly) {
    console.log(`📲 صفحة تجهيز الموبايل (مرة واحدة لكل جهاز): http://${primary}:${config.port}/setup`);
  }
  if (config.autoHttps && config.autoHttps.active) {
    console.log(`🔐 HTTPS التلقائي مفعّل — مجلد الشهادات: ${config.autoHttps.certsDir}`);
  }
  console.log(`📁 قاعدة البيانات: ${config.dbPath}\n`);
  whatsapp.init().catch((err) => console.error('[واتساب] تعذر تهيئة الجلسات:', err && err.message ? err.message : err));

  // تحويل هادئ: كل بلاغ «بانتظار التأكيد» عمره 4 ساعات يصبح «مكتمل»
  // بدون إشعارات ولا سجل إجراءات. فحص فوري ثم كل دقيقة.
  startAutoConfirmScheduler(db);

  // نسخة احتياطية يومية للقاعدة (تُحفظ 30 يوماً افتراضياً) — انظر src/backup.js
  if (config.backup.enabled) startBackups(db, { dir: config.backup.dir, keepDays: config.backup.keepDays });
}

// ننتظر كل الخوادم المفعّلة (HTTPS + HTTP التحويل) قبل الإعلان وبدء الخدمات مرة واحدة
let listeningCount = 0;
const expectedListeners = httpsCfg.enabled ? 2 : 1;
function onListening() {
  listeningCount += 1;
  if (listeningCount === expectedListeners) announceAndStart();
}

if (httpsCfg.enabled) {
  const httpsServer = https.createServer(tlsOptions, app);
  httpsServer.on('error', onListenError('خادم HTTPS', httpsCfg.port));
  httpsServer.listen(httpsCfg.port, config.host, onListening);

  const redirectServer = http.createServer(httpsTools.createHttpHandler({ httpsPort: httpsCfg.port, caBuffer, plainPort: config.port, resolveHost: lanHostFor }));
  redirectServer.on('error', onListenError('خادم HTTP للتحويل', config.port));
  redirectServer.listen(config.port, config.host, onListening);
} else {
  const server = app.listen(config.port, config.host, onListening);
  server.on('error', onListenError('السيرفر', config.port));
}
