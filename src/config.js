'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { httpsSettingsFromEnv, resolveCookieSecure } = require('./https');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const dataDir = path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });

const isDemo = String(process.env.DEMO || '') === '1';
const defaultPort = isDemo ? 3001 : 3000;
const envFlag = (name) => /^(1|true)$/i.test(String(process.env[name] || ''));
// حدود آمنة للمهلة/إعادة المحاولة حتى لا يعلق البوت أو يدخل حلقة إعادة تشغيل سريعة
const envInt = (name, fallback, min, max) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, Math.floor(n))) : fallback;
};

// S8: لا سر جلسة ثابت في أي بيئة. إن لم يُضبط، نولّد سراً عشوائياً ونحذّر.
let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  sessionSecret = crypto.randomBytes(32).toString('hex');
  console.warn('[أمان] SESSION_SECRET غير مضبوط — تم توليد سر عشوائي. سيتم إبطال الجلسات عند كل إعادة تشغيل.');
}
if (!isDemo && sessionSecret.length < 32) {
  console.warn('[أمان] SESSION_SECRET قصير — يُنصح بـ 32 حرفاً عشوائياً على الأقل.');
}

const baseUrl = (process.env.BASE_URL || `http://localhost:${process.env.PORT || defaultPort}`).replace(/\/$/, '');

// الجروب الافتراضي حسب الدور (S22): يُستخدم عند التهيئة الأولى / غياب القيمة المخصّصة فقط.
// القيمة المخصّصة التي يحدّدها المدير من الإعدادات تبقى كما هي ولا يُلمسها هذا الجدول.
const ROLE_DEFAULT_GROUPS = {
  manager: 'جروب صيانه الجولف 🛠️🧰',
  technician: 'جروب صيانه الجولف 🛠️🧰',
  supervisor: 'جروب صيانه الجولف 🛠️🧰',
  requester: '🆘️ Maintenance',
  expenses_manager: null, // ليس له واتساب أصلاً — لا كارت ولا مجموعة
  ops_manager: null,
  ops_supervisor: null,
};

function defaultGroupForRole(role) {
  return Object.prototype.hasOwnProperty.call(ROLE_DEFAULT_GROUPS, role) ? ROLE_DEFAULT_GROUPS[role] : null;
}

// القيم التي تعني «لم يُخصّص جروب بعد»: فارغة، أو القديمة، أو إحدى قيمنا الافتراضية.
// أي قيمة أخرى يُدخلها المدير هي تخصيص محترم ويُعرض كما هو لكل الأدوار.
function isUnconfiguredGroup(value) {
  const v = String(value === null || value === undefined ? '' : value).trim();
  return v === '' || v === 'صيانة المطاعم' ||
    v === ROLE_DEFAULT_GROUPS.manager || v === ROLE_DEFAULT_GROUPS.requester;
}

const port = Number(process.env.PORT || defaultPort);
// HTTPS اختياري (HTTPS_PFX أو HTTPS_CERT+HTTPS_KEY). انظر src/https.js وREADME قسم «تشغيل HTTPS».
const https = httpsSettingsFromEnv(process.env, path.join(__dirname, '..'), port);

const config = {
  demo: isDemo,
  port,
  // الاستماع على كل الواجهات افتراضياً ليعمل النظام على الشبكة المحلية (LAN). HOST=127.0.0.1 للاستخدام المحلي فقط.
  host: String(process.env.HOST || '').trim() || '0.0.0.0',
  https,
  // الأدوار المعتمدة — القيد الفعلي (CHECK) في src/db.js؛ تُستخدم هنا ولتحقق API المستخدمين
  roles: ['manager', 'technician', 'supervisor', 'requester', 'expenses_manager', 'ops_manager', 'ops_supervisor'],
  expensesManagerRole: 'expenses_manager',
  sessionSecret,
  // S7: الكوOKIE آمنة فقط عند HTTPS (أو عند ضبط COOKIE_SECURE صراحة) حتى لا تنكسر التجربة المحلية
  cookieSecure: resolveCookieSecure(process.env.COOKIE_SECURE, baseUrl, https.enabled),
  baseUrl,
  // S5: DB_PATH يسمح باختبارات معزولة تماماً عن قاعدة التشغيل
  dbPath: process.env.DB_PATH
    ? path.resolve(String(process.env.DB_PATH))
    : path.join(dataDir, isDemo ? 'demo.db' : 'maintenance.db'),
  // S18: مسار QR قابل للتجاوز عشان اختبارات معزولة ما تلمسش ملف QR الحي
  qrPath: process.env.WHATSAPP_QR_PATH
    ? path.resolve(String(process.env.WHATSAPP_QR_PATH))
    : path.join(dataDir, isDemo ? 'whatsapp-demo-qr.png' : 'whatsapp-qr.png'),
  // S2: PIN المدير التجريبي ثابت وموثّق (1234) ومستقل تماماً عن ADMIN_PIN الإنتاجي.
  // DEMO_ADMIN_PIN يسمح بتجاوز صريح داخل التجريبية فقط؛ الإنتاج يظل يستخدم ADMIN_PIN.
  adminPin: isDemo
    ? (process.env.DEMO_ADMIN_PIN || '1234')
    : (process.env.ADMIN_PIN || '1234'),
  createDefaultAdmin: isDemo || envFlag('CREATE_DEFAULT_ADMIN') || !!process.env.ADMIN_PIN,
  allowDefaultAdminPin: isDemo || envFlag('ALLOW_DEFAULT_ADMIN_PIN'),
  whatsapp: {
    // الوضع التجريبي يظل متوقفاً افتراضياً؛ يمكن تشغيله صراحةً بـ WHATSAPP_ENABLED_IN_DEMO=true
    enabled: isDemo
      ? envFlag('WHATSAPP_ENABLED_IN_DEMO')
      : String(process.env.WHATSAPP_ENABLED || 'true').toLowerCase() === 'true',
    // الافتراضي لفريق الصيانة (مدير/مشرف/فني). مقدم الطلب له جروبه الخاص عبر defaultGroupForRole.
    groupName: process.env.WHATSAPP_GROUP_NAME || defaultGroupForRole('manager'),
    chromePath: process.env.CHROME_PATH || '',
    sessionPath: process.env.WHATSAPP_SESSION_PATH
      ? path.resolve(String(process.env.WHATSAPP_SESSION_PATH))
      : path.join(dataDir, isDemo ? 'wa-demo-session' : 'wa-session'),
    authTimeoutMs: envInt('WHATSAPP_AUTH_TIMEOUT_MS', 60000, 10000, 300000),
    reconnectMaxMs: envInt('WHATSAPP_RECONNECT_MAX_MS', 300000, 10000, 3600000),
    // إن ضُبط رقم الهاتف (صيغة دولية بلا +) يُستخدم كود الاقتران بدل مسح QR
    phoneNumber: String(process.env.WHATSAPP_PAIRING_PHONE || '').replace(/[^\d]/g, ''),
  },
  vapid: {
    publicKey: process.env.VAPID_PUBLIC_KEY || '',
    privateKey: process.env.VAPID_PRIVATE_KEY || '',
    subject: process.env.VAPID_SUBJECT || 'mailto:admin@localhost',
  },
  // نسخ احتياطي يومي للقاعدة (src/backup.js). في الوضع التجريبي معطّل إلا إذا فُعّل صراحةً.
  backup: {
    enabled: isDemo ? envFlag('BACKUP_ENABLED') : String(process.env.BACKUP_ENABLED || 'true').toLowerCase() === 'true',
    dir: process.env.BACKUP_DIR ? path.resolve(String(process.env.BACKUP_DIR)) : path.join(dataDir, 'backups'),
    keepDays: envInt('BACKUP_KEEP_DAYS', 30, 1, 3650),
  },
};

// دوال المساعدة مُرفقة على الكائن نفسه حتى لا نكسر أي `require('./config')` قائم.
config.defaultGroupForRole = defaultGroupForRole;
config.isUnconfiguredGroup = isUnconfiguredGroup;

module.exports = config;
