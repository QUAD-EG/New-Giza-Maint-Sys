'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');
const config = require('./config');
const { db, getSetting } = require('./db');

// S23: جلسة واتساب مستقلة لكل مستخدم. لا يوجد عميل مشترك بعد الآن.
// كل حساب يربط رقمه هو، ويرسل من جلسته هو إلى جروب دوره.
const QUEUE_MAX = 200;
const QUEUE_TTL_MS = 24 * 60 * 60 * 1000;
const CONFIRM_TOKEN_RE = /(\/t\/confirm\?token=)[0-9a-zA-Z]+/g;
const EVENT_LOG_MAX = 24;
const LEGACY_USER_ID = 1; // جلسة المدير القديمة تُستعمل كما هي (لا حذف ولا نقل ملفات)

function sanitizeQueueText(text) { return String(text || '').replace(CONFIRM_TOKEN_RE, '$1'); }
function normalizeQueue(input) {
  if (!Array.isArray(input)) return [];
  const now = Date.now();
  const out = [];
  for (const x of input) {
    const raw = typeof x === 'string' ? x : (x && x.text);
    const text = sanitizeQueueText(raw);
    const ts = Number(x && x.ts) || now;
    if (!text || now - ts > QUEUE_TTL_MS) continue;
    if (out.some((e) => e.text === text)) continue;
    out.push({ text, ts });
  }
  return out.slice(-QUEUE_MAX);
}

/* ---------------- هوية الجلسة لكل مستخدم ---------------- */

function uid(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

// المدير يحتفظ بـ clientId القديم حتى تبقى الجلسة المقترنة بالهاتف صالحة.
// باقي المستخدمين لكل واحد clientId خاص.
function clientIdForUser(userId) {
  const id = uid(userId);
  if (id === LEGACY_USER_ID) return config.demo ? 'maint-demo' : 'maint-system';
  return 'maint-user-' + id;
}

// dataPath الخاص بـ LocalAuth: القديم للمدير، ومجلد مستقل لكل مستخدم آخر.
function sessionPathForUser(userId) {
  const id = uid(userId);
  if (id === LEGACY_USER_ID) return config.whatsapp.sessionPath;
  return config.whatsapp.sessionPath + '-user-' + id;
}

function sessionDirForUser(userId) {
  return path.join(sessionPathForUser(userId), 'session-' + clientIdForUser(userId));
}

function queueFileForUser(userId) {
  const id = uid(userId) || LEGACY_USER_ID;
  const dir = path.join(__dirname, '..', 'data');
  if (id === LEGACY_USER_ID) return path.join(dir, 'wa-queue.json');
  return path.join(dir, 'wa-queue-user-' + id + '.json');
}

function qrFileForUser(userId) {
  const id = uid(userId) || LEGACY_USER_ID;
  if (id === LEGACY_USER_ID) return config.qrPath;
  const ext = path.extname(config.qrPath) || '.png';
  return config.qrPath.slice(0, config.qrPath.length - ext.length) + '-user-' + id + ext;
}

function lockFileOf(s) {
  const dir = (s.client && s.client.authStrategy && s.client.authStrategy.userDataDir) || sessionDirForUser(s.userId);
  return path.join(dir, 'lockfile');
}

function profileLocksOf(s) {
  const dir = (s.client && s.client.authStrategy && s.client.authStrategy.userDataDir) || sessionDirForUser(s.userId);
  return ['lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket'].map((name) => path.join(dir, name));
}

function lockExists(filePath) {
  try { fs.lstatSync(filePath); return true; } catch (_) { return false; }
}

const sessions = new Map();

function blankSession(id) {
  return {
    userId: id,
    role: '',
    enabled: false,
    connected: false,
    qrReady: false,
    groupName: '',
    groupId: null,
    cachedGroupName: null,
    lastError: null,
    lastProbe: null,
    lastCode: null,
    qrGeneratedAt: null,
    qrFingerprint: null,
    lastAuthAt: null,
    lastScanAt: null,
    lastReadyAt: null,
    timeline: [],
    queue: [],
    initializing: false,
    reconnecting: false,
    client: null,
    reconnectAttempts: 0,
    reconnectTimer: null,
    flushTimer: null,
    qrRefreshTimer: null,
    initChain: Promise.resolve(),
    qrFile: qrFileForUser(id),
    queueFile: queueFileForUser(id),
  };
}

function getSession(userId, role) {
  const id = uid(userId);
  if (!id) return null;
  const key = String(id);
  let s = sessions.get(key);
  if (!s) {
    s = blankSession(id);
    try { s.queue = normalizeQueue(JSON.parse(fs.readFileSync(s.queueFile, 'utf8'))); } catch (_) {}
    sessions.set(key, s);
  }
  if (role && config.roles.includes(role) && role !== config.expensesManagerRole) s.role = role;
  return s;
}

function getClient(userId) {
  const s = getSession(userId);
  return s ? s.client : null;
}

function log(...args) { console.log('[واتساب]', ...args); }

// كل تهيئة/إعادة تهيئة لمستخدم تمر عبر سلسلته هو — لا تؤثر على باقي المستخدمين.
function runSerialized(s, task) {
  const result = s.initChain.then(task, task);
  s.initChain = result.catch(() => {});
  return result;
}

function computeReconnectDelay(attempt, maxMs) {
  const cap = Number(maxMs) > 0 ? Number(maxMs) : 300000;
  const step = Math.min(Math.max(Number(attempt) || 1, 1) - 1, 6);
  const raw = Math.min(cap, 10000 * Math.pow(2, step));
  return Math.max(1000, Math.floor(raw * (0.8 + Math.random() * 0.2)));
}

function resetReconnect(s) {
  s.reconnectAttempts = 0;
  if (s.reconnectTimer) { clearTimeout(s.reconnectTimer); s.reconnectTimer = null; }
}

function scheduleReconnect(s, reason) {
  if (s.reconnecting || !s.enabled || s.connected || s.reconnectTimer) return;
  if (s.qrReady && s.qrGeneratedAt && Date.now() - Date.parse(s.qrGeneratedAt) < 15000) return;
  s.reconnectAttempts += 1;
  const delay = computeReconnectDelay(s.reconnectAttempts, config.whatsapp.reconnectMaxMs);
  recordEvent(s, 'reconnect-scheduled', `رقم ${s.reconnectAttempts} بعد ${Math.round(delay / 1000)} ثانية` + (reason ? ` — ${reason}` : ''));
  s.reconnectTimer = setTimeout(() => {
    s.reconnectTimer = null;
    if (!s.connected && s.enabled) initForUser(s.userId, s.role).catch(() => {});
  }, delay);
  if (s.reconnectTimer.unref) s.reconnectTimer.unref();
}

function stopQrRefreshTimer(s) {
  if (s.qrRefreshTimer) { clearInterval(s.qrRefreshTimer); s.qrRefreshTimer = null; }
}

function startQrRefreshTimer(client, s) {
  stopQrRefreshTimer(s);
  s.qrRefreshTimer = setInterval(async () => {
    if (!client || s.client !== client || !s.qrReady || s.connected || s.reconnecting) {
      stopQrRefreshTimer(s);
      return;
    }
    try {
      const page = client.pupPage;
      if (page && typeof page.isClosed === 'function' && !page.isClosed()) {
        await page.evaluate(() => {
          try { window.require('WAWebCmd').Cmd.refreshQR(); } catch (_) {}
        });
      }
    } catch (_) { /* الصفحة أُغلقت */ }
  }, 20000);
  if (s.qrRefreshTimer.unref) s.qrRefreshTimer.unref();
}

function stopFlushTimer(s) {
  if (s.flushTimer) { clearInterval(s.flushTimer); s.flushTimer = null; }
}

function startFlushTimer(s) {
  stopFlushTimer(s);
  s.flushTimer = setInterval(() => { flush(s).catch(() => {}); }, 30000);
  if (s.flushTimer.unref) s.flushTimer.unref();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- دورة حياة العميل (لكل مستخدم) ---------------- */

async function waitForBrowserExit(proc, timeoutMs) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  const done = await Promise.race([exited.then(() => true), sleep(timeoutMs).then(() => false)]);
  if (!done) {
    try { proc.kill(); } catch (_) {}
    await Promise.race([exited, sleep(2000)]);
  }
}

async function clearProfileLock(s) {
  const locks = profileLocksOf(s);
  for (let i = 0; i < 20 && locks.some(lockExists); i++) await sleep(100);
  for (const lock of locks) {
    try {
      if (lockExists(lock)) { fs.unlinkSync(lock); log('أزلت قفل متصفح ميت: ' + lock); }
    } catch (e) { log('تعذر إزالة قفل المتصفح:', e.message); }
  }
}

function clearStaleLockBeforeLaunch(s) {
  for (const lock of profileLocksOf(s)) {
    try {
      if (lockExists(lock)) { fs.unlinkSync(lock); log('أزلت قفل متصفح قديم قبل التهيئة: ' + lock); }
    } catch (e) { log('تعذر إزالة قفل المتصفح:', e.message); }
  }
}

async function cleanupClient(s) {
  stopFlushTimer(s);
  const old = s.client;
  s.client = null; // افصله عن الحالة قبل الانتظار حتى لا تعدّل أحداثه القديمة الحالة الجديدة
  if (!old) return;
  const proc = old.pupBrowser && typeof old.pupBrowser.process === 'function' ? old.pupBrowser.process() : null;
  try { await old.destroy(); } catch (e) { log('تعذر إغلاق المتصفح القديم:', e.message); }
  await waitForBrowserExit(proc, 3000);
  await clearProfileLock({ ...s, client: old });
}

async function probePage(label, s) {
  const page = s.client && s.client.pupPage;
  if (!page) return null;
  const info = { label, at: new Date().toISOString() };
  try { info.url = page.url(); } catch (_) {}
  try { info.title = await page.title(); } catch (_) {}
  try { info.version = await page.evaluate(() => (window.Debug && window.Debug.VERSION) || null); } catch (_) {}
  try {
    info.socket = await page.evaluate(() => {
      const model = window.require && window.require('WAWebSocketModel');
      return (model && model.Socket && model.Socket.state) || null;
    });
  } catch (_) {}
  try {
    info.body = await page.evaluate(() => document.body ? document.body.innerText.slice(0, 240).replace(/\s+/g, ' ') : '');
  } catch (_) {}
  s.lastProbe = info;
  log('تشخيص الصفحة [' + label + ']:', JSON.stringify(info));
  return info;
}

function saveQueue(s) {
  s.queue = normalizeQueue(s.queue);
  try { fs.writeFileSync(s.queueFile, JSON.stringify(s.queue, null, 2)); } catch (_) {}
}

function recordEvent(s, name, detail) {
  const entry = { name, at: new Date().toISOString() };
  if (detail !== undefined && detail !== null && detail !== '') entry.detail = String(detail).slice(0, 200);
  s.timeline.push(entry);
  if (s.timeline.length > EVENT_LOG_MAX) s.timeline.shift();
  log('[' + entry.at + '] مستخدم ' + s.userId + ': ' + name + (entry.detail ? ' — ' + entry.detail : ''));
  return entry;
}

function invalidateQr(s, reason) {
  stopQrRefreshTimer(s);
  s.qrReady = false;
  s.qrGeneratedAt = null;
  s.qrFingerprint = null;
  try { if (fs.existsSync(s.qrFile)) fs.unlinkSync(s.qrFile); } catch (_) {}
  recordEvent(s, 'qr-invalidated', reason);
}

function fingerprintOf(qr) {
  return crypto.createHash('sha256').update(String(qr)).digest('hex').slice(0, 16);
}

async function writeQrFile(qr, s) {
  const tmp = s.qrFile + '.' + process.pid + '.tmp';
  try {
    await QRCode.toFile(tmp, String(qr), { width: 480, margin: 1 });
    fs.copyFileSync(tmp, s.qrFile);
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
  }
}

async function recordQr(qr, client, s) {
  const session = s || getSession(LEGACY_USER_ID);
  if (client && session.client !== client) return false;
  const fp = fingerprintOf(qr);
  try { await writeQrFile(qr, session); }
  catch (e) { recordEvent(session, 'qr-write-error', e.message); return false; }
  session.qrGeneratedAt = new Date().toISOString();
  session.qrFingerprint = fp;
  session.qrReady = true;
  session.initializing = false;
  session.lastError = null;
  recordEvent(session, 'qr', 'بصمة الكود ' + fp);
  return true;
}

function noteAuthEvent(name, client, detail, viaQr, s) {
  const session = s || getSession(LEGACY_USER_ID);
  if (client && session.client !== client) return false;
  const at = new Date().toISOString();
  if (name === 'authenticated') {
    session.lastAuthAt = at;
    if (viaQr) session.lastScanAt = at;
  }
  if (name === 'ready') session.lastReadyAt = at;
  recordEvent(session, name, (detail ? detail + ' — ' : '') +
    (name === 'authenticated' ? (viaQr ? 'عبر مسح QR' : 'من جلسة محفوظة') : ''));
  return true;
}

function qrMetaForUser(userId) {
  const s = getSession(userId);
  if (!s) return { generatedAt: null, ageMs: null, fingerprint: null, fileExists: false };
  const gen = s.qrGeneratedAt ? Date.parse(s.qrGeneratedAt) : 0;
  return {
    userId: s.userId,
    generatedAt: s.qrGeneratedAt,
    ageMs: gen ? Math.max(0, Date.now() - gen) : null,
    fingerprint: s.qrFingerprint,
    fileExists: fs.existsSync(s.qrFile),
  };
}

/* ---------------- وجهة الإرسال ورسائل البلاغات ---------------- */

// تخصيص المدير (أي قيمة ليست واحدة من قيمنا الافتراضية) يُحترم للكل — وهو نفس
// منطق /api/settings. غيابه ⇒ الجروب الفعلي هو جروب دور المستخدم.
function groupNameForRole(role, userId) {
  const custom = String(getSetting('whatsapp_group', '') || '').trim();
  if (!config.isUnconfiguredGroup(custom)) return custom;
  const def = config.defaultGroupForRole(role);
  if (def) return def;
  if (String(uid(userId)) === String(LEGACY_USER_ID)) return config.defaultGroupForRole('manager');
  return '';
}

function buildMessage(t, kind) {
  const base = getSetting('base_url', config.baseUrl);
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
    `🕐 وقت الطلب: ${t.created_at.replace(' ', ' — ')}`,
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

function buildPurchaseMessage(t, part) {
  const base = getSetting('base_url', config.baseUrl);
  return [
    `🛒 *طلب قطعة غيار — مطلوب موافقة مدير الصيانة*`,
    '',
    `🎫 البلاغ: ${t.code}`,
    `📍 الفرع: ${t.branch_name || '-'}`,
    `🖥️ المعدة: ${t.general_cause ? 'مشكلة عامة — ' + t.general_cause : (t.equipment_name || '-')}${t.asset_code ? ` (${t.asset_code})` : ''}`,
    `📝 سبب الطلب: ${t.symptoms || '-'}`,
    '',
    `🔩 القطعة: ${part.name}${part.part_no ? ` — كود ${part.part_no}` : ''}`,
    `🔢 الكمية: ${part.qty || 1}`,
    ...(part.notes ? [`📌 ملاحظات: ${part.notes}`] : []),
    `👤 مطلوب بواسطة: ${part.requested_by || '-'}`,
    '',
    `🔗 التذكرة: ${base}/t/track?code=${encodeURIComponent(t.code)}`,
  ].join('\n');
}

async function ensureGroup(s, role) {
  const name = groupNameForRole(role || s.role, s.userId);
  s.groupName = name;
  if (!name) { s.lastError = 'لا يوجد جروب واتساب لهذا الدور'; return null; }
  if (name.endsWith('@g.us')) { s.groupId = name; s.cachedGroupName = name; return name; }
  if (s.groupId && s.cachedGroupName === name) return s.groupId;

  const chats = await s.client.getChats();
  const chat = chats.find((c) => c.isGroup && c.name === name);
  if (!chat) {
    s.lastError = `لم يتم العثور على مجموعة باسم: ${name}`;
    log('تحذير:', s.lastError);
    return null;
  }
  s.groupId = chat.id._serialized;
  s.cachedGroupName = name;
  log('تم ربط المجموعة للمستخدم ' + s.userId + ':', name);
  return s.groupId;
}

async function deliver(s, text, role) {
  if (!s.client || !s.connected) { enqueue(s, text); return false; }
  try {
    const gid = await ensureGroup(s, role);
    if (!gid) { enqueue(s, text); return false; }
    await s.client.sendMessage(gid, text);
    log('تم إرسال إشعار من جلسة المستخدم ' + s.userId);
    return true;
  } catch (err) {
    s.lastError = err.message;
    enqueue(s, text);
    log('فشل الإرسال، تمت إضافته للقائمة:', err.message);
    return false;
  }
}

function enqueue(s, text) {
  const clean = sanitizeQueueText(text);
  if (!clean || s.queue.some((x) => x.text === clean)) return;
  s.queue.push({ text: clean, ts: Date.now() });
  saveQueue(s);
}

async function flush(s) {
  if (!s.connected || !s.queue.length) return;
  s.queue = normalizeQueue(s.queue);
  saveQueue(s);
  const pending = [...s.queue];
  for (const item of pending) {
    const ok = await deliver(s, item.text, s.role);
    if (!ok) break;
    s.queue = s.queue.filter((x) => x !== item);
    saveQueue(s);
  }
}

// إرسال من جلسة مستخدم واحد إلى جروب دوره — نص ثابت بلا بيانات تذاكر.
async function notifyUser(userId, text, role) {
  const s = getSession(userId, role);
  if (!s) return { sent: false, queued: false, reason: 'invalid_user' };
  const body = String(text || '').trim().slice(0, 300);
  if (!body) return { sent: false, queued: false, reason: 'empty' };
  if (!s.connected || !s.client) return { sent: false, queued: false, reason: 'disconnected' };
  const sent = await deliver(s, body, role);
  // deliver تُدخل النص في الطابور عند تعذّر الإرسال المباشر — لا ندّعي الإرسال، بل نعلن الجدولة.
  return sent ? { sent: true, queued: false } : { sent: false, queued: true };
}

async function notifyText(text) { return notifyUser(LEGACY_USER_ID, text, 'manager'); }

// إشعار مرتبط ببلاغ: كل مستلم يرسل من جلسته هو إلى جروب دوره هو.
function notify(ticketId, kind, part, recipients) {
  // أي خطأ متزامن (قاعدة بيانات/بناء رسالة) يتحوّل إلى false بدل أن يُفشل المسار بعد تغيير الحالة
  try { return notifyInner(ticketId, kind, part, recipients); }
  catch (err) { log('تعذر تجهيز إشعار البلاغ:', err && err.message ? err.message : err); return Promise.resolve(false); }
}
function notifyInner(ticketId, kind, part, recipients) {
  if (!config.whatsapp.enabled) return Promise.resolve(false);
  const t = db.prepare(`
    SELECT t.*, b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name, e.asset_code, e.location,
           u.name AS technician_name
    FROM tickets t
    JOIN branches b ON b.id = t.branch_id
    LEFT JOIN equipment e ON e.id = t.equipment_id
    LEFT JOIN users u ON u.id = t.assigned_to
    WHERE t.id = ?
  `).get(ticketId);
  if (!t) return Promise.resolve(false);
  const text = kind === 'purchase' ? buildPurchaseMessage(t, part || {}) : buildMessage(t, kind);
  const list = (Array.isArray(recipients) ? recipients : [])
    .filter((r) => r && uid(r.id) && config.roles.includes(r.role) && r.role !== config.expensesManagerRole);
  if (!list.length) return Promise.resolve(false);
  return Promise.all(list.map((r) => deliver(getSession(r.id, r.role), text, r.role)))
    .then((results) => results.some(Boolean));
}

/* ---------------- تهيئة/إعادة تهيئة لكل مستخدم على حدة ---------------- */

async function initNow(s, internal = false) {
  if (!config.whatsapp.enabled) {
    s.enabled = false;
    log('الأتمتة معطلة من الإعدادات (WHATSAPP_ENABLED / WHATSAPP_ENABLED_IN_DEMO = false) — مستخدم ' + s.userId);
    return;
  }
  if (!internal && (s.connected || s.initializing || s.reconnecting)) return;
  s.initializing = true;
  s.enabled = true;
  invalidateQr(s, 'بدء تهيئة جديدة');

  let wa;
  try { wa = require('whatsapp-web.js'); }
  catch (err) {
    s.lastError = 'مكتبة whatsapp-web.js غير مثبتة: ' + err.message;
    log(s.lastError);
    s.initializing = false;
    scheduleReconnect(s, 'المكتبة غير مثبتة');
    return;
  }

  log('بدء تشغيل بوت الواتساب للمستخدم ' + s.userId + '...');
  log('المهلة: ' + (config.whatsapp.authTimeoutMs / 1000) + ' ثانية — الجلسة: ' + sessionDirForUser(s.userId));

  const puppeteer = {
    headless: true,
    timeout: 90000,
    protocolTimeout: 180000,
    args: [
      '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
      '--no-first-run', '--disable-gpu', '--disable-default-apps',
      '--disable-extensions', '--no-default-browser-check',
    ],
  };
  let chrome = config.whatsapp.chromePath;
  const fallbacks = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
  ];
  if (!chrome || !fs.existsSync(chrome)) chrome = fallbacks.find((p) => fs.existsSync(p)) || '';
  if (chrome) { puppeteer.executablePath = chrome; }
  else log('تحذير: لم يتم العثور على Chrome/Edge — سيستخدم المتصفح المرفق مع puppeteer إن وُجد');

  try {
    clearStaleLockBeforeLaunch(s);
    const { Client, LocalAuth } = wa;
    const options = {
      authStrategy: new LocalAuth({ clientId: clientIdForUser(s.userId), dataPath: sessionPathForUser(s.userId) }),
      puppeteer,
      authTimeoutMs: config.whatsapp.authTimeoutMs,
    };
    // كود الاقتران برقم الهاتف خاص بحساب المدير (الإعداد القديم) — باقي الحسابات تمسح QR الخاص بها.
    if (config.whatsapp.phoneNumber && s.userId === LEGACY_USER_ID) {
      options.pairWithPhoneNumber = { phoneNumber: config.whatsapp.phoneNumber, showNotification: true };
      log('كود الاقتران مفعّل للمدير للرقم: +' + config.whatsapp.phoneNumber);
    }

    const client = new Client(options);
    s.client = client;

    client.on('qr', async (qr) => {
      const saved = await recordQr(qr, client, s);
      if (!saved) return;
      startQrRefreshTimer(client, s);
      try {
        const ascii = await QRCode.toString(qr, { type: 'terminal', small: true });
        log('امسح كود الواتساب بالهاتف للمستخدم ' + s.userId + ':\n' + ascii);
      } catch (_) {}
    });

    const onPairingCode = (code) => {
      s.initializing = false;
      s.lastCode = String(code || '');
      invalidateQr(s, 'كود الاقتران بدل QR');
      recordEvent(s, 'pairing-code', s.lastCode);
      log('كود الاقتران: ' + s.lastCode);
    };
    client.on('code', onPairingCode);
    client.on('code_received', onPairingCode);

    client.on('authenticated', () => {
      const viaQr = !!s.qrGeneratedAt && s.qrReady;
      noteAuthEvent('authenticated', client, 'تمت المصادقة — جاري مزامنة المحادثات', viaQr, s);
      if (viaQr) invalidateQr(s, 'تم مسح الكود بنجاح');
      probePage('authenticated', s).catch(() => {});
    });

    client.on('ready', () => {
      noteAuthEvent('ready', client, 'تم الاتصال', false, s);
      s.connected = true;
      s.initializing = false;
      s.qrReady = false;
      s.lastError = null;
      s.lastProbe = null;
      s.lastCode = null;
      invalidateQr(s, 'الاتصال جاهز');
      resetReconnect(s);
      startFlushTimer(s);
      log('تم الاتصال — البوت جاهز للمستخدم ' + s.userId);
      flush(s).catch(() => {});
    });

    client.on('error', (err) => {
      s.lastError = 'خطأ في البوت: ' + (err && err.message ? err.message : String(err));
      recordEvent(s, 'error', s.lastError);
    });

    client.on('disconnected', (reason) => {
      s.connected = false;
      s.initializing = false;
      s.groupId = null;
      s.cachedGroupName = null;
      s.lastError = 'انقطع الاتصال: ' + reason;
      recordEvent(s, 'disconnected', reason);
      invalidateQr(s, 'انقطاع الاتصال');
      cleanupClient(s).catch(() => {});
      scheduleReconnect(s, 'انقطاع:' + reason);
    });

    client.on('auth_failure', async (msg) => {
      s.connected = false;
      s.initializing = false;
      s.lastError = 'فشل المصادقة: ' + msg;
      recordEvent(s, 'auth_failure', msg);
      invalidateQr(s, 'فشل المصادقة — كود جديد مطلوب');
      await probePage('auth_failure', s);
      cleanupClient(s).catch(() => {});
      scheduleReconnect(s, 'فشل المصادقة');
    });

    await client.initialize();
    log('تم تهيئة المتصفح — في انتظار الربط أو جاهزية واتساب للمستخدم ' + s.userId);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    s.lastError = msg;
    recordEvent(s, 'init-error', msg);
    await probePage('فشل التهيئة', s);
    s.initializing = false;
    await cleanupClient(s);
    scheduleReconnect(s, 'فشل التهيئة');
  }
}

async function initForUser(userId, role, internal = false) {
  const s = getSession(userId, role);
  if (!s) return;
  return runSerialized(s, () => initNow(s, internal));
}

// عند إقلاع السيرفر: جلسة لكل حساب نشط مسموح له بالواتساب.
async function init() {
  if (!config.whatsapp.enabled) {
    getSession(LEGACY_USER_ID, 'manager').enabled = false;
    log('الأتمتة معطلة من الإعدادات — لا تُقلّ أي جلسة واتساب');
    return;
  }
  let rows = [];
  try { rows = db.prepare('SELECT id, role FROM users WHERE active=1 ORDER BY id').all(); } catch (_) {}
  for (const r of rows) {
    if (!config.roles.includes(r.role) || r.role === config.expensesManagerRole) continue;
    try { await initForUser(r.id, r.role); }
    catch (e) { log('تعذر تهيئة جلسة المستخدم ' + r.id + ': ' + e.message); }
  }
}

async function reconnectUser(userId, role) {
  const s = getSession(userId, role);
  if (!s) return { reconnected: false, userId: null, note: 'مستخدم غير صالح' };
  s.lastError = null;
  recordEvent(s, 'reconnect-requested');
  if (!config.whatsapp.enabled) {
    s.enabled = false;
    return { reconnected: false, userId: s.userId, note: 'البوت متوقف من الإعدادات — أعد تشغيل السيرفر بعد تفعيل WHATSAPP_ENABLED_IN_DEMO=true' };
  }
  return runSerialized(s, async () => {
    s.reconnecting = true;
    try {
      resetReconnect(s);
      invalidateQr(s, 'إعادة الاتصال — الكود القديم مُبطل');
      s.connected = false;
      s.initializing = false;
      s.groupId = null;
      s.lastCode = null;
      const old = s.client;
      if (old && typeof old.removeAllListeners === 'function') {
        try { old.removeAllListeners(); } catch (_) {}
      }
      await cleanupClient(s); // هذه الجلسة فقط — لا لمس لأي مستخدم آخر
    } finally {
      s.reconnecting = false;
    }
    await initNow(s, true);
    return { reconnected: true, userId: s.userId, note: 'تمت إعادة تهيئة جلسة هذا المستخدم' };
  });
}

async function reconnect() { return reconnectUser(LEGACY_USER_ID, 'manager'); }

/* ---------------- القراءة الآمنة للحالة ---------------- */

function statusForUser(userId, role) {
  const s = getSession(userId, role);
  if (!s) return {
    userId: null, enabled: false, connected: false, initializing: false, qrReady: false,
    groupName: '', queued: 0, groupId: null, lastError: null, lastProbe: null, lastCode: null,
    qrGeneratedAt: null, qrAgeMs: null, qrFingerprint: null, lastAuthAt: null, lastScanAt: null,
    lastReadyAt: null, timeline: [], reconnectAttempts: 0, sessionPath: '', clientId: '',
  };
  const meta = qrMetaForUser(s.userId);
  return {
    userId: s.userId,
    clientId: clientIdForUser(s.userId),
    enabled: s.enabled,
    connected: s.connected,
    initializing: s.initializing,
    qrReady: s.qrReady,
    groupName: groupNameForRole(s.role, s.userId),
    queued: s.queue.length,
    groupId: s.groupId,
    lastError: s.lastError,
    lastProbe: s.lastProbe,
    lastCode: s.lastCode,
    qrGeneratedAt: s.qrGeneratedAt,
    qrAgeMs: meta.ageMs,
    qrFingerprint: s.qrFingerprint,
    lastAuthAt: s.lastAuthAt,
    lastScanAt: s.lastScanAt,
    lastReadyAt: s.lastReadyAt,
    timeline: s.timeline.slice(-12),
    reconnectAttempts: s.reconnectAttempts,
    sessionPath: sessionPathForUser(s.userId),
  };
}

function status() { return statusForUser(LEGACY_USER_ID, 'manager'); }

function qrForUser(userId) {
  const s = getSession(userId);
  if (!s || !s.qrReady || !s.qrGeneratedAt) return null;
  return fs.existsSync(s.qrFile) ? s.qrFile : null;
}
function qrFile() { return qrForUser(LEGACY_USER_ID); }
function qrMeta() { return qrMetaForUser(LEGACY_USER_ID); }

// إيقاف جلسة مستخدم عند تعطيله/تغيير دوره/حذفه: آمن، متكرر بلا ضرر، ولا يرمي استثناءً.
function stopUser(userId) {
  try {
    const id = uid(userId);
    if (!id) return;
    const key = String(id);
    const s = sessions.get(key);
    if (!s) return;
    // جلسة المدير القديمة (clientId = maint-system) تُستعمل كما هي ولا تُغلق هنا،
    // إلا إذا كان عميل المستخدم قد أُنشئ بـ clientId خاص به فعلاً.
    if (id === LEGACY_USER_ID) {
      const strategy = s.client && s.client.options && s.client.options.authStrategy;
      const cid = strategy && strategy.clientId;
      if (!cid || cid === clientIdForUser(LEGACY_USER_ID)) return;
    }
    // أوقف المؤقتات أولاً حتى لا تُعيد التهيئة أو تحدّث QR بعد الإغلاق
    stopFlushTimer(s);
    stopQrRefreshTimer(s);
    if (s.reconnectTimer) { clearTimeout(s.reconnectTimer); s.reconnectTimer = null; }
    s.enabled = false;
    s.connected = false;
    s.initializing = false;
    s.reconnecting = false;
    s.qrReady = false;
    s.queue = [];
    const client = s.client;
    s.client = null;
    sessions.delete(key);
    if (!client) return;
    try {
      if (typeof client.removeAllListeners === 'function') client.removeAllListeners();
      if (typeof client.destroy === 'function') {
        const p = client.destroy();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (_) { /* إغلاق آمن */ }
  } catch (_) { /* لا يُفشل تحديث المستخدم بسبب واتساب */ }
}

// تهيئة جلسة المدير القديمة عند تحميل الوحدة (نفس سلوك طابور wa-queue.json سابقاً)
getSession(LEGACY_USER_ID, 'manager');

module.exports = {
  init, initForUser, reconnect, reconnectUser, getClient, getSession, sessions, stopUser,
  notify, notifyUser, notifyText, status, statusForUser, qrFile, qrForUser, qrMeta, qrMetaForUser,
  recordQr, noteAuthEvent, buildMessage, buildPurchaseMessage,
  clientIdForUser, sessionPathForUser, sessionDirForUser,
  qrFileForUser, queueFileForUser, groupNameForRole, uid,
  profileLocksOf, lockExists, clearStaleLockBeforeLaunch,
  sanitizeQueueText, normalizeQueue, computeReconnectDelay, QUEUE_MAX, QUEUE_TTL_MS,
};
