'use strict';

/* اختبارات وحدة للطبقات الأساسية — node tests/unit.test.js */
const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

// S5: قاعدة وحدة مستقلة تماماً عن demo.db حتى لا يتعارض التشغيل مع e2e
const UNIT_DB = path.join(os.tmpdir(), `maint-unit-${process.pid}.db`);
process.env.DB_PATH = UNIT_DB;
process.env.DEMO = '1';
process.env.WHATSAPP_ENABLED = 'false';
// في وضع DEMO يقرأ config.js هذا المتغير بدلاً من WHATSAPP_ENABLED — نثبّته محلياً
// حتى يعمل الاختبار بالأمر الموثّق بدون أي تجاوز خارجي (لا نلمس .env ولا الكود الحقيقي).
process.env.WHATSAPP_ENABLED_IN_DEMO = 'false';
// S20: عزل ملف QR عن الملف الحي للسيرفرات 3000/3001 أثناء اختبار تجدد الكود.
const UNIT_QR = path.join(os.tmpdir(), `maint-unit-qr-${process.pid}.png`);
process.env.WHATSAPP_QR_PATH = UNIT_QR;
// Isolate WhatsApp session dirs from the live data/ folder (reconnect test would otherwise touch wa-demo-session-user-2).
process.env.WHATSAPP_SESSION_PATH = path.join(os.tmpdir(), `maint-unit-wa-session-${process.pid}`);
const bcrypt = require('bcryptjs');

const Database = require('../src/sqlite');
const config = require('../src/config');
const { db, token, ticketCode, getSetting, setSettingValue } = require('../src/db');
const { autoConfirmStaleTickets } = require('../src/autoconfirm');
const { runBackup, backupFileName } = require('../src/backup');
const whatsapp = require('../src/whatsapp');
const { LoginGuard } = require('../src/login-guard');
const vm = require('vm');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' | ' + e.message); }
}
function section(name) { console.log('\n=== ' + name + ' ==='); }

console.log('=== اختبارات الوحدة ===');

t('S5: قاعدة الوحدة معزولة عن demo.db وعن قاعدة التشغيل', () => {
  assert.equal(config.dbPath, UNIT_DB);
  assert.ok(!config.dbPath.endsWith('demo.db'));
  assert.equal(config.demo, true);
});

t('كل الجداول المطلوبة موجودة', () => {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const n of ['branches', 'equipment', 'users', 'tickets', 'ticket_actions', 'spare_parts', 'settings', 'inventory_issues', 'inventory_returns'])
    assert.ok(names.includes(n), n);
});

t('سجل صرف المخزن: الجدول بكل أعمدته المطلوبة', () => {
  const cols = db.prepare('PRAGMA table_info(inventory_issues)').all().map((c) => c.name);
  for (const c of ['id', 'inventory_id', 'qty', 'branch_id', 'issued_by', 'notes', 'returned_qty', 'created_at'])
    assert.ok(cols.includes(c), c);
});

t('سجل المرتجعات: الجدول بكل أعمدته المطلوبة', () => {
  const cols = db.prepare('PRAGMA table_info(inventory_returns)').all().map((c) => c.name);
  for (const c of ['id', 'issue_id', 'qty', 'returned_by', 'created_at'])
    assert.ok(cols.includes(c), c);
});

t('دور expenses_manager مقبول في قيد users.role ومُعرَّف في الإعدادات', () => {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get().sql;
  assert.ok(sql.includes("'expenses_manager'"), 'CHECK يجب أن يشمل الدور الجديد');
  assert.ok(config.roles.includes('expenses_manager'));
  const id = Number(db.prepare(`INSERT INTO users (name, username, pin_hash, role) VALUES (?,?,?,?)`)
    .run('مدير المصروفات', 'unit_expenses', bcrypt.hashSync('777777', 10), 'expenses_manager').lastInsertRowid);
  assert.equal(db.prepare('SELECT role FROM users WHERE id=?').get(id).role, 'expenses_manager');
  assert.throws(() => db.prepare(`INSERT INTO users (name, username, pin_hash, role) VALUES (?,?,?,?)`)
    .run('دور غلط', 'unit_bad', bcrypt.hashSync('777777', 10), 'boss'));
});

t('ترقية قاعدة بيانات قديمة تُضيف الدور الجديد إلى قيد users.role', () => {
  const { execFileSync } = require('child_process');
  const file = path.join(os.tmpdir(), `maint-role-upgrade-${process.pid}.db`);
  const old = new Database(file);
  old.exec(`CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE,
    pin_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('manager','technician','supervisor','requester')),
    branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
    full_name TEXT, phone TEXT, job_title TEXT,
    profile_complete INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  old.close();
  try {
    const snippet = `
      process.env.DB_PATH = ${JSON.stringify(file)};
      process.env.DEMO = '1';
      const { db } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'db.js'))});
      const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get().sql;
      process.stdout.write(JSON.stringify({ ok: sql.includes("'expenses_manager'") }));
      db.close();
    `;
    const v = JSON.parse(execFileSync(process.execPath, ['-e', snippet], { encoding: 'utf8' }));
    assert.equal(v.ok, true, 'القيد القديم يُرقّى ولا يرفض الدور الجديد');
  } finally {
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
  }
});

t('كود الفرع المولّد: أكبر لاحقة BR-% + 1 بثلاث خانات، والترقية تملأ الفارغ فقط وبشكل متكرر', () => {
  const { execFileSync } = require('child_process');
  const file = path.join(os.tmpdir(), `maint-branch-code-${process.pid}.db`);
  const dbJs = JSON.stringify(path.join(__dirname, '..', 'src', 'db.js'));
  const run = (body) => JSON.parse(execFileSync(process.execPath, ['-e', `
    process.env.DB_PATH = ${JSON.stringify(file)};
    process.env.DEMO = '1';
    const m = require(${dbJs});
    ${body}
    m.db.close();
  `], { encoding: 'utf8' }));
  try {
    // تهيئة: فروع قديمة (كود مخصّص، فارغ، NULL، BR-007) ثم إعادة الفتح لتشغيل الترقية
    run(`
      const ins = m.db.prepare('INSERT INTO branches (name, code) VALUES (?, ?)');
      ins.run('قديم مخصص', 'CAI-01'); ins.run('فارغ', ''); ins.run('نل', null); ins.run('سبعة', 'BR-007');
      process.stdout.write('{}');
    `);
    const v = run(`
      const rows = m.db.prepare('SELECT name, code FROM branches ORDER BY id').all();
      process.stdout.write(JSON.stringify({ rows, next: m.nextBranchCode() }));
    `);
    assert.equal(v.rows[0].code, 'CAI-01', 'الكود الحالي لا يُمسّ');
    assert.equal(v.rows[3].code, 'BR-007');
    assert.match(v.rows[1].code, /^BR-\d{3}$/); assert.match(v.rows[2].code, /^BR-\d{3}$/);
    assert.equal(new Set(v.rows.map((r) => r.code)).size, 4, 'كل الأكواد فريدة');
    assert.equal(v.next, 'BR-' + String(Math.max(...v.rows.map((r) => Number((/^BR-(\d+)$/.exec(r.code) || [0, 0])[1]))) + 1).padStart(3, '0'));
    // idempotent: إعادة التشغيل لا تغيّر شيئاً
    const again = run(`process.stdout.write(JSON.stringify(m.db.prepare('SELECT code FROM branches ORDER BY id').all()));`);
    assert.deepEqual(again.map((r) => r.code), v.rows.map((r) => r.code));
  } finally {
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
  }
});

t('LAN: السيرفر يستمع على 0.0.0.0 افتراضياً', () => {
  const { execFileSync } = require('child_process');
  const v = JSON.parse(execFileSync(process.execPath, ['-e', `
    process.env.HOST = '';
    process.stdout.write(JSON.stringify({ host: require(${JSON.stringify(path.join(__dirname, '..', 'src', 'config.js'))}).host }));
  `], { encoding: 'utf8' }));
  assert.equal(v.host, '0.0.0.0');
});

t('التوكنات عشوائية وفريدة', () => {
  const a = token(), b = token();
  assert.notEqual(a, b);
  assert.equal(a.length, 48);
});

t('رقم الطلب بالصيغة الصحيحة (S4: ست خانات عشوائية)', () => {
  assert.match(ticketCode(), /^MT-\d{8}-[0-9A-F]{6}$/);
});

t('S8/S2: سر الجلسة ليس القيمة الثابتة القديمة، وضبط المدير الآمن في التجريبية', () => {
  assert.ok(config.sessionSecret && config.sessionSecret.length >= 32);
  assert.notEqual(config.sessionSecret, 'dev-secret-change-me-please-12345');
  assert.equal(config.demo, true);
  assert.equal(config.createDefaultAdmin, true);
  assert.equal(config.allowDefaultAdminPin, true);
});

t('S2: الوضع الحقيقي يمنع المدير الافتراضي وPIN 1234 افتراضياً', () => {
  const { execFileSync } = require('child_process');
  const snippet = `
    process.env.DEMO = '0';
    // config.js يستدعي dotenv داخلياً ويعيد قراءة .env — نضبط قيم صريحة فارغة/ false
    // حتى يظل الاختبار معزولاً عن متغيرات .env الخاصة بنشر الإنتاج.
    process.env.ALLOW_DEFAULT_ADMIN_PIN = 'false';
    process.env.CREATE_DEFAULT_ADMIN = 'false';
    process.env.ADMIN_PIN = '';
    const c = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'config.js'))});
    process.stdout.write(JSON.stringify({ demo: c.demo, create: c.createDefaultAdmin, allow: c.allowDefaultAdminPin }));
  `;
  const v = JSON.parse(execFileSync(process.execPath, ['-e', snippet], { encoding: 'utf8' }));
  assert.equal(v.demo, false);
  assert.equal(v.create, false, 'لا إنشاء حساب admin تلقائي في الإنتاج');
  assert.equal(v.allow, false, 'PIN 1234 ممنوع في الإنتاج');
});

t('S2: PIN المدير التجريبي 1234 مستقل عن ADMIN_PIN الإنتاجي', () => {
  const { execFileSync } = require('child_process');
  const cfg = path.join(__dirname, '..', 'src', 'config.js');
  const read = (demo, adminPin, demoPin) => {
    const snippet = `
      process.env.DEMO = '${demo}';
      process.env.ADMIN_PIN = ${JSON.stringify(adminPin)};
      process.env.DEMO_ADMIN_PIN = ${JSON.stringify(demoPin || '')};
      const c = require(${JSON.stringify(cfg)});
      process.stdout.write(JSON.stringify({ demo: c.demo, adminPin: c.adminPin }));
    `;
    return JSON.parse(execFileSync(process.execPath, ['-e', snippet], { encoding: 'utf8' }));
  };
  const demo = read('1', 'Admin@2026', '');
  assert.equal(demo.demo, true);
  assert.equal(demo.adminPin, '1234', 'ADMIN_PIN الإنتاجي لا ينتقل إلى التجريبية');
  const prod = read('0', 'Admin@2026', '');
  assert.equal(prod.demo, false);
  assert.equal(prod.adminPin, 'Admin@2026', 'الإنتاج يحتفظ بالسياسة القوية');
  const override = read('1', 'Admin@2026', '7654321');
  assert.equal(override.adminPin, '7654321', 'DEMO_ADMIN_PIN يتجاوز PIN التجريبية الافتراضي');
});

t('N1: IPان مختلفان لا يقفلان الحساب عالمياً والقفل مركّب', () => {
  const g = new LoginGuard();
  try {
    const now = Date.now();
    const a = g.keys('10.0.0.1', 'admin');
    const b = g.keys('10.0.0.2', 'ADMIN');
    const c = g.keys('10.0.0.3', 'admin');
    assert.equal(a.user, b.user, 'نفس الاسم بحالتَي حرف');
    for (let i = 0; i < 5; i++) g.record(a.pair, now);
    for (let i = 0; i < 5; i++) g.record(b.pair, now);
    assert.equal(g.isBlocked(a.pair, now), true);
    assert.equal(g.isBlocked(b.pair, now), true);
    assert.equal(g.isBlocked(c.pair, now), false, 'IP ثالث لا يُقفل');
    assert.equal(g.isBlocked(a.user, now), false, 'اسم المستخدم لا يُقفل عالمياً');
  } finally { g.stop(); }
});

t('N1: محاولات متفرقة خارج نافذة الدقيقة لا تقفل، وخمس خلالها تقفل', () => {
  const g = new LoginGuard();
  try {
    const t0 = Date.now();
    const k = g.keys('10.0.0.9', 'admin');
    for (let i = 0; i < 5; i++) g.record(k.ip, t0 + i * 6 * 60 * 1000);
    assert.equal(g.isBlocked(k.ip, t0 + 24 * 60 * 1000), false, 'محاولات متباعدة لا تُقفل');
    for (let i = 0; i < 5; i++) g.record(k.pair, t0 + 60000 + i * 1000);
    assert.equal(g.isBlocked(k.pair, t0 + 65000), true, 'خمس محاولات خلال دقيقة تُقفل');
  } finally { g.stop(); }
});

t('N1: تنظيف الإدخالات القديمة وسقف حجم الخريطة', () => {
  const g = new LoginGuard({ ttl: 1000, max: 10 });
  try {
    const now = Date.now();
    for (let i = 0; i < 12; i++) g.record('pair:ip' + i + '|u', now);
    assert.ok(g.map.size <= 10, 'السقف مطبّق');
    g.record('old:key', now);
    const removed = g.prune(now + 1001);
    assert.ok(removed > 0, 'القديم أُزيل');
    assert.equal(g.map.size, 0);
  } finally { g.stop(); }
});

t('N1: نجاح عابر لا يمحو العدّاد التراكمي المنفصل', () => {
  const g = new LoginGuard();
  try {
    const k = g.keys('1.2.3.4', 'tech');
    g.record(k.ip); g.record(k.pair); g.record(k.user);
    const before = g.map.get(k.user).total;
    g.clear(k.ip); g.clear(k.pair);
    assert.equal(g.map.get(k.user).total, before, 'total بقي بعد النجاح');
    assert.equal(g.isBlocked(k.pair), false);
  } finally { g.stop(); }
});

t('S17: تنظيف طابور الواتساب من رموز التأكيد وتقييده بالعدد والعمر', () => {
  const cleaned = whatsapp.sanitizeQueueText('رابط /t/confirm?token=abcdef123456 نهاية');
  assert.ok(cleaned.includes('/t/confirm?token='));
  assert.ok(!cleaned.includes('abcdef123456'));
  const items = [];
  for (let i = 0; i < 250; i++) items.push({ text: 'msg-' + i, ts: Date.now() });
  items.push({ text: 'expired', ts: Date.now() - 25 * 3600 * 1000 });
  const q = whatsapp.normalizeQueue(items);
  assert.equal(q.length, whatsapp.QUEUE_MAX);
  assert.ok(!q.some((x) => x.text === 'expired'));
});

t('قراءة/كتابة الإعدادات', () => {
  setSettingValue('unit_test_key', 'قيمة_test');
  assert.equal(getSetting('unit_test_key'), 'قيمة_test');
  assert.equal(getSetting('missing_key', 'افتراضي'), 'افتراضي');
});

section('الجروب الافتراضي حسب الدور (S22)');
t('defaultGroupForRole: خريطة الأدوار بالقيم الجديدة', () => {
  assert.equal(typeof config.defaultGroupForRole, 'function');
  for (const role of ['manager', 'supervisor', 'technician'])
    assert.equal(config.defaultGroupForRole(role), 'جروب صيانه الجولف 🛠️🧰', role);
  assert.equal(config.defaultGroupForRole('requester'), '🆘️ Maintenance');
  assert.equal(config.defaultGroupForRole('expenses_manager'), null);
  assert.equal(config.defaultGroupForRole('unknown_role'), null);
});
t('التهيئة الأولى تستخدم جروب الفريق، والقيمة القديمة تُعتبر غير مخصّصة', () => {
  assert.equal(config.whatsapp.groupName, 'جروب صيانه الجولف 🛠️🧰');
  assert.equal(getSetting('whatsapp_group'), config.defaultGroupForRole('manager'));
  for (const v of ['', 'صيانة المطاعم', 'جروب صيانه الجولف 🛠️🧰', '🆘️ Maintenance', '  '])
    assert.equal(config.isUnconfiguredGroup(v), true, v);
  assert.equal(config.isUnconfiguredGroup('جروب مخصص من المدير'), false);
  assert.equal(config.isUnconfiguredGroup(null), true);
});
t('إنشاء مستخدم بأي دور يُعطي الجروب الافتراضي الصحيح (وإدارة المصروفات بلا جروب)', () => {
  const expected = {
    manager: 'جروب صيانه الجولف 🛠️🧰', supervisor: 'جروب صيانه الجولف 🛠️🧰',
    technician: 'جروب صيانه الجولف 🛠️🧰', requester: '🆘️ Maintenance',
    expenses_manager: null,
  };
  const roles = Object.keys(expected);
  roles.forEach((role, i) => {
    const id = Number(db.prepare('INSERT INTO users (name, username, pin_hash, role) VALUES (?,?,?,?)')
      .run('مستخدم اختبار', 'unit_group_' + i, bcrypt.hashSync('123456', 10), role).lastInsertRowid);
    const stored = db.prepare('SELECT role FROM users WHERE id=?').get(id).role;
    assert.equal(config.defaultGroupForRole(stored), expected[role], role);
  });
  const srv = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  assert.ok(srv.includes('whatsapp_group: config.defaultGroupForRole(b.role)'), 'استجابة إنشاء المستخدم تحمل جروب الدور');
});
t('تخصيص المدير محترم: القيمة المخصّصة لا تُستبدل بالافتراضي', () => {
  const custom = 'جروب مخصص من المدير';
  setSettingValue('whatsapp_group', custom);
  assert.equal(getSetting('whatsapp_group'), custom);
  assert.equal(config.isUnconfiguredGroup(getSetting('whatsapp_group')), false);
  setSettingValue('whatsapp_group', config.defaultGroupForRole('manager')); // إرجاع كما كان
  const srv = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  assert.ok(srv.includes('if (config.isUnconfiguredGroup(rawGroup))'), 'الافتراضي يُستخدم فقط عند غياب التخصيص');
  assert.ok(srv.includes('settings.whatsapp_group = rawGroup'), 'القيمة المخصّصة تُعرض كما هي');
  assert.ok(srv.includes("app.put('/api/settings', requireRole('manager')"), 'PUT /api/settings للمدير فقط');
});
t('مقدم الطلب لا يرى جروب المدير، وإدارة المصروفات بلا حقل جروب', () => {
  assert.notEqual(config.defaultGroupForRole('requester'), config.defaultGroupForRole('manager'));
  const srv = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  assert.ok(srv.includes("config.defaultGroupForRole(req.session.user.role)"), 'الجروب يُحسب من دور الطالب');
  assert.ok(srv.includes("else delete settings.whatsapp_group"), 'إدارة المصروفات بلا حقل جروب');
});
t('Web Push: endpoint يقبل خدمات الدفع المعروفة فقط (منع SSRF)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  const start = src.indexOf('function validPushEndpoint(endpoint) {');
  const fn = src.slice(start, src.indexOf('\n}', start) + 2);
  const validPushEndpoint = vm.runInNewContext('(' + fn + ')', { URL });
  assert.equal(validPushEndpoint('https://fcm.googleapis.com/fcm/send/abc'), true);
  assert.equal(validPushEndpoint('https://intranet.example.com/x'), false);
});
t('تجهيز الموبايلات: isLoopbackHost يرفض عناوين الحاسوب المحلي فقط', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  const start = src.indexOf('function isLoopbackHost(h) {');
  const fn = src.slice(start, src.indexOf('\n}', start) + 2);
  const isLoopbackHost = vm.runInNewContext('(' + fn + ')');
  for (const h of ['localhost', 'app.localhost', '127.0.0.1', '127.1.2.3', '::1', '[::1]']) assert.equal(isLoopbackHost(h), true, h);
  for (const h of ['192.168.1.20', '10.0.0.5', 'maint.example.com', '']) assert.equal(isLoopbackHost(h), false, h);
});
t('إغلاق العطل: قطعة غير موجودة في المخزن تُرفض (خادم) ومنتقي كل صف مربوط بالتحقق (واجهة)', () => {
  const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  assert.ok(srvSrc.includes("if (!inStock) return fail(res, 400, 'اختر قطعة من المخزن.');"), 'الخادم يرفض قطعة غير موجودة بـ400');
  const appSrcLocal = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.ok(appSrcLocal.includes("attachPartPicker(div.querySelector('[data-part-picker]')"), 'صف القطعة يربط المنتقي بالحاوية التي يقرأها الإغلاق');
});

t('تشفير الرقم السري يعمل', () => {
  const hash = bcrypt.hashSync('1234', 10);
  assert.ok(bcrypt.compareSync('1234', hash));
  assert.ok(!bcrypt.compareSync('0000', hash));
});

t('رسالة الواتساب تحتوي كل بيانات البلاغ', () => {
  const msg = whatsapp.buildMessage({
    code: 'MT-20261123-0001', branch_name: 'كافيه النخيل', equipment_name: 'ماكينة قهوة',
    asset_code: 'AST-1', location: 'البار', maintenance_type: 'طارئة',
    created_at: '2026-11-23 10:30:00', requester_name: 'أحمد', requester_role: 'مسؤول',
    symptoms: 'لا تبرد الماكينة', fault_description: 'تسريب بسيط', confirm_token: 'tok123',
  }, 'new');
  for (const part of ['MT-20261123-0001', 'كافيه النخيل', 'ماكينة قهوة', 'لا تبرد الماكينة', '/t/track?code=', '🕐 وقت الطلب'])
    assert.ok(msg.includes(part), part);
});

t('رسالة الإغلاق تتضمن رابط التأكيد والإجراءات', () => {
  const msg = whatsapp.buildMessage({
    code: 'MT-X', branch_name: 'فرع', equipment_name: 'معدة', asset_code: '', location: '',
    maintenance_type: 'دورية', created_at: '2026-11-23 10:00:00', requester_name: 'م',
    symptoms: 'عطل', confirm_token: 'abc', resolution_note: 'تم الإصلاح', technician_name: 'فني',
  }, 'closed');
  assert.ok(msg.includes('/t/confirm?token=abc'));
  assert.ok(msg.includes('تم الإصلاح'));
  assert.ok(msg.includes('فني'));
});

t('رسالة طلب قطعة الغيار تحتوي البيانات والموافقة', () => {
  const msg = whatsapp.buildPurchaseMessage(
    { code: 'MT-1', branch_name: 'فرع', equipment_name: 'معدة', symptoms: 'عطل' },
    { name: 'ثرموستات', part_no: 'P1', qty: 2, notes: 'عاجل', requested_by: 'فني' },
  );
  for (const part of ['MT-1', 'ثرموستات', 'P1', 'الكمية', 'عاجل', 'موافقة', 'فني'])
    assert.ok(msg.includes(part), part);
});

t('حالة البوت عندما يكون معطلاً', () => {
  const s = whatsapp.status();
  assert.equal(s.enabled, false);
  assert.equal(s.connected, false);
  assert.ok(typeof s.groupName === 'string');
});

t('معاملة قاعدة البيانات تتراجع عند الخطأ (rollback)', () => {
  const file = path.join(os.tmpdir(), `maint-unit-${Date.now()}.db`);
  const tmp = new Database(file);
  tmp.exec('CREATE TABLE probe (id INTEGER PRIMARY KEY, v TEXT)');
  try {
    tmp.transaction(() => {
      tmp.prepare('INSERT INTO probe (v) VALUES (?)').run('داخل المعاملة');
      throw new Error('force rollback');
    })();
  } catch (_) {}
  assert.equal(tmp.prepare('SELECT COUNT(*) AS n FROM probe').get().n, 0);
  tmp.prepare('INSERT INTO probe (v) VALUES (?)').run('بعد التراجع');
  assert.equal(tmp.prepare('SELECT COUNT(*) AS n FROM probe').get().n, 1);
  tmp.close();
  fs.rmSync(file, { force: true });
});

/* التأكيد التلقائي الهادئ بعد 4 ساعات — قاعدة اختبار مستقلة تماماً */
t('تحويل هادئ إلى مكتمل بعد 4 ساعات بلا إشعارات ولا سجل إجراءات', () => {
  const file = path.join(os.tmpdir(), `maint-autoconfirm-${Date.now()}.db`);
  const adb = new Database(file);
  adb.exec(`
    CREATE TABLE tickets (
      id INTEGER PRIMARY KEY, code TEXT, status TEXT,
      closed_at TEXT, confirmed_at TEXT
    );
    CREATE TABLE ticket_actions (
      id INTEGER PRIMARY KEY, ticket_id INTEGER, action TEXT
    );
    CREATE TABLE notifications (
      id INTEGER PRIMARY KEY, user_id INTEGER, title TEXT
    );
  `);
  try {
    const ins = adb.prepare("INSERT INTO tickets (code, status, closed_at) VALUES (?, 'new', NULL)");
    const addAction = adb.prepare('INSERT INTO ticket_actions (ticket_id, action) VALUES (?,?)');
    const addNotification = adb.prepare('INSERT INTO notifications (user_id, title) VALUES (?,?)');
    // كل بلاغ يُنشأ ثم يُغلق (بانتظار التأكيد + إجراء «closed» + إشعار للصاحب)
    for (const code of ['OLD-5H', 'RECENT-1H']) {
      ins.run(code);
      const id = adb.prepare('SELECT id FROM tickets WHERE code=?').get(code).id;
      addAction.run(id, 'new');
      addNotification.run(1, 'تم إرسال بلاغك');
      adb.prepare("UPDATE tickets SET status='pending_confirmation', closed_at=datetime('now') WHERE id=?").run(id);
      addAction.run(id, 'closed');
      addNotification.run(1, 'تم تنفيذ الصيانة');
    }
    // نُعيد تاريخ الإغلاق: قديم 5 ساعات، وآخر عمره ساعة واحدة
    adb.prepare("UPDATE tickets SET closed_at=datetime('now','-5 hours') WHERE code='OLD-5H'").run();
    adb.prepare("UPDATE tickets SET closed_at=datetime('now','-1 hours') WHERE code='RECENT-1H'").run();

    const beforeActions = adb.prepare('SELECT COUNT(*) AS n FROM ticket_actions').get().n;
    const beforeNotifications = adb.prepare('SELECT COUNT(*) AS n FROM notifications').get().n;

    const changed = autoConfirmStaleTickets(adb, 4);
    assert.equal(changed, 1, 'بلاغ واحد فقط هو المستحق للتحويل');

    const old = adb.prepare("SELECT * FROM tickets WHERE code='OLD-5H'").get();
    assert.equal(old.status, 'confirmed');
    assert.ok(old.confirmed_at, 'confirmed_at يجب أن يُملأ');

    const recent = adb.prepare("SELECT * FROM tickets WHERE code='RECENT-1H'").get();
    assert.equal(recent.status, 'pending_confirmation', 'بلاغ عمره ساعة لا يتغير');
    assert.equal(recent.confirmed_at, null);

    assert.equal(adb.prepare('SELECT COUNT(*) AS n FROM ticket_actions').get().n, beforeActions, 'صفر صفوف إجراءات جديدة');
    assert.equal(adb.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, beforeNotifications, 'صفر إشعارات جديدة');

    // منع التكرار: تشغيل المهمة مرتين لا يغيّر أي شيء
    assert.equal(autoConfirmStaleTickets(adb, 4), 0, 'التحويل لا يتكرر');
    assert.equal(adb.prepare("SELECT status FROM tickets WHERE code='OLD-5H'").get().status, 'confirmed');
    assert.equal(adb.prepare('SELECT COUNT(*) AS n FROM ticket_actions').get().n, beforeActions);
    assert.equal(adb.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, beforeNotifications);
  } finally {
    adb.close();
    fs.rmSync(file, { force: true });
  }
});

/* ---------- منتقي قطع المخزن: دوال مساعدة من public/app.js ---------- */
section('منتقي قطع المخزن (وحدة)');
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
function partHelpers(cache) {
  const from = appSrc.indexOf('function normalizePartText(');
  const to = appSrc.indexOf('// يربط حقل بحث بالاقتراحات');
  if (from < 0 || to < 0) throw new Error('لم أجد دوال منتقي القطع في public/app.js');
  const sandbox = { inventoryCache: cache, console };
  vm.runInNewContext(appSrc.slice(from, to) + '\nthis.api = { normalizePartText, partMatches, availableParts, searchParts, partLabel };', sandbox);
  return sandbox.api;
}
const P = partHelpers([
  { id: 1, name: 'ثرموستات ماكينة قهوة', part_code: 'TH-240', description: 'لماكينة القهوة', branch_id: null },
  { id: 2, name: 'حزام ناقل', part_code: 'BELT-9', description: '', branch_id: 1 },
  { id: 3, name: 'Thermo fuse', part_code: 'TF-10', description: '', branch_id: 2 },
]);

t('تطبيع البحث يتجاهل حالة الحروف والتشكيل والتطويل', () => {
  assert.equal(P.normalizePartText('  الثيرموستات  '), 'الثيرموستات');
  assert.equal(P.normalizePartText('TH-240'), 'th-240');
  assert.equal(P.normalizePartText('أإآ'), 'ااا');
});
t('البحث بالعربية يطابق اسم الصنف (ثيرمو ← ثرموستات)', () => {
  const r = P.searchParts('ثيرمو', null);
  assert.equal(r.length, 1, JSON.stringify(r.map((x) => x.name)));
  assert.equal(r[0].part_code, 'TH-240');
});
t('البحث بالإنجليزي والكود', () => {
  assert.ok(P.searchParts('thermo', 2).some((x) => x.part_code === 'TF-10'));
  assert.ok(P.searchParts('th-240', null).some((x) => x.part_code === 'TH-240'));
});
t('عرض الخيار يجمع الاسم والكود', () => {
  assert.equal(P.partLabel(P.searchParts('حزام', 1)[0]), 'حزام ناقل — BELT-9');
});
t('الأصناف العامة تظهر لكل الفروع', () => {
  assert.ok(P.availableParts(2).some((x) => x.part_code === 'TH-240'));
});
t('صنف الفرع يظهر لفرعه فقط ولا يظهر لفرع آخر', () => {
  assert.ok(P.availableParts(1).some((x) => x.part_code === 'BELT-9'));
  assert.ok(!P.availableParts(2).some((x) => x.part_code === 'BELT-9'));
});
t('لا نتائج ⇒ رسالة "لا توجد قطع مطابقة في المخزن" موجودة في الواجهة', () => {
  assert.equal(P.searchParts('غير موجود اطلاقا', 1).length, 0);
  assert.ok(appSrc.includes('لا توجد قطع مطابقة في المخزن.'));
});
t('منع النص الحر: التحقق يطلب اختيار قطعة من المخزن', () => {
  assert.ok(appSrc.includes("error: 'اختر قطعة من المخزن.'"));
});
t('checkbox القطعة الجديدة: الاسم مطلوب والكود اختياري', () => {
  assert.ok(appSrc.includes("error: 'اسم القطعة الجديدة مطلوب.'"));
  assert.ok(appSrc.includes('data-new-part-toggle'));
  assert.ok(appSrc.includes('قطعة جديدة (غير موجودة في المخزن)'));
});

t('S6: Service Worker يقيّد رابط الإشعار بنفس الأصل', () => {
  const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  assert.ok(sw.includes('u.origin === self.location.origin'));
  assert.ok(sw.includes('safe = u.pathname + u.search + u.hash'));
  assert.ok(sw.includes('client.navigate(safe)'));
  assert.ok(sw.includes('openWindow(safe)'));
  assert.ok(!sw.includes('client.navigate(url)'));
  assert.ok(!sw.includes('openWindow(url)'));
});

section('S18: مرونة اتصال الواتساب');
t('تراجع إعادة المحاولة أُسّي ومحدود بسقف آمن', () => {
  const d1 = whatsapp.computeReconnectDelay(1, 300000);
  const d3 = whatsapp.computeReconnectDelay(3, 300000);
  const d10 = whatsapp.computeReconnectDelay(10, 300000);
  assert.ok(d1 >= 8000 && d1 <= 10000, 'المحاولة الأولى: ' + d1);
  assert.ok(d3 >= 32000 && d3 <= 40000, 'المحاولة الثالثة: ' + d3);
  assert.ok(d10 >= 240000 && d10 <= 300000, 'المحاولة العاشرة: ' + d10);
  assert.ok(whatsapp.computeReconnectDelay(99, 15000) <= 15000, 'احترام السقف المضبوط');
});
t('إعدادات المهلة/الجلسة/الاقتران آمنة ومتاحة', () => {
  assert.ok(config.whatsapp.authTimeoutMs >= 10000);
  assert.ok(config.whatsapp.reconnectMaxMs >= 10000);
  assert.equal(typeof config.whatsapp.sessionPath, 'string');
  assert.equal(typeof config.whatsapp.phoneNumber, 'string');
  assert.equal(config.whatsapp.enabled, false, 'demo + WHATSAPP_ENABLED=false ⇒ متوقف');
});
t('حالة البوت تعرض التشخيص وعدد محاولات إعادة الاتصال', () => {
  const s = whatsapp.status();
  assert.equal(typeof s.reconnectAttempts, 'number');
  assert.ok('lastProbe' in s);
  assert.equal(typeof s.sessionPath, 'string');
});
t('S18b: مستمع كود الاقتران على الحدث code الذي يُصدره whatsapp-web.js', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'whatsapp.js'), 'utf8');
  const Events = require('../node_modules/whatsapp-web.js/src/util/Constants').Events;
  assert.equal(Events.CODE_RECEIVED, 'code', 'اسم الحدث في الإصدار المثبّت');
  assert.ok(src.includes("on('code', onPairingCode)"), 'يجب الاستماع إلى code');
  assert.ok(src.includes('s.lastCode'), 'الكود يُخزَّن في حالة الجلسة');
  assert.ok('lastCode' in whatsapp.status(), 'الكود يظهر في /api/whatsapp/status');
});

section('S20: تجدد رمز QR وتشخيص المسح');
const QR_DB = UNIT_DB + '-qr';
t('S20: كل qr event يعيد كتابة الصورة ويحدّث البصمة والطابع الزمني', () => {
  const { execFileSync } = require('child_process');
  const snippet = `
    process.env.DB_PATH = ${JSON.stringify(QR_DB)};
    process.env.DEMO = '1';
    process.env.WHATSAPP_ENABLED = 'false';
    process.env.WHATSAPP_ENABLED_IN_DEMO = 'false';
    process.env.WHATSAPP_QR_PATH = ${JSON.stringify(UNIT_QR)};
    const wa = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'whatsapp.js'))});
    (async () => {
      const out = [];
      for (const code of ['CODE_ONE', 'CODE_TWO']) {
        const ok = await wa.recordQr(code);
        const meta = wa.qrMeta();
        out.push({ ok, ...meta, file: !!wa.qrFile(), qrReady: wa.status().qrReady,
          timeline: wa.status().timeline.filter((e) => e.name === 'qr').length });
        await new Promise((r) => setTimeout(r, 30));
      }
      const ignored = await wa.recordQr('FROM_OLD_CLIENT', { fake: true });
      out.push({ ignored, meta: wa.qrMeta() });
      process.stdout.write(JSON.stringify(out));
    })().catch((e) => { process.stdout.write(JSON.stringify({ error: String(e) })); });
  `;
  const raw = execFileSync(process.execPath, ['-e', snippet], { encoding: 'utf8' });
  const out = JSON.parse(raw.trim().split(/\r?\n/).filter(Boolean).pop());
  assert.ok(!out.error, out.error || '');
  const [a, b, stale] = out;
  assert.equal(a.ok, true); assert.equal(b.ok, true);
  assert.notEqual(a.fingerprint, b.fingerprint, 'الكود الجديد بصمة مختلفة');
  assert.ok(Date.parse(b.generatedAt) >= Date.parse(a.generatedAt), 'الطابع الزمني لا يرجع للخلف');
  assert.equal(a.file, true); assert.equal(b.file, true);
  assert.equal(a.qrReady, true); assert.equal(b.qrReady, true);
  assert.equal(b.timeline, 2, 'حدثان qr في السجل');
  assert.equal(stale.ignored, false, 'حدث من عميل قديم لا يلمس الكود الحالي');
  assert.equal(stale.meta.fingerprint, b.fingerprint, 'البصمة لم تتغير بالحدث القديم');
  const png = fs.readFileSync(UNIT_QR);
  assert.equal(png.subarray(1, 4).toString(), 'PNG', 'الملف صورة PNG صالحة');
  assert.ok(whatsapp.qrMeta().ageMs === null, 'لا كود في عملية الاختبار الرئيسية');
});
t('S20: authenticated عبر QR يسجّل المسح، واستعادة الجلسة لا تُحسب مسحاً', () => {
  const { execFileSync } = require('child_process');
  const snippet = `
    process.env.DB_PATH = ${JSON.stringify(QR_DB)};
    process.env.DEMO = '1';
    process.env.WHATSAPP_ENABLED = 'false';
    process.env.WHATSAPP_ENABLED_IN_DEMO = 'false';
    process.env.WHATSAPP_QR_PATH = ${JSON.stringify(UNIT_QR)};
    const wa = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'whatsapp.js'))});
    const restored = wa.noteAuthEvent('authenticated', null, 'اختبار', false);
    const before = wa.status().lastScanAt;
    const scanned = wa.noteAuthEvent('authenticated', null, 'اختبار', true);
    const after = wa.status();
    process.stdout.write(JSON.stringify({ restored, before, scanned, after }));
  `;
  const raw = execFileSync(process.execPath, ['-e', snippet], { encoding: 'utf8' });
  const out = JSON.parse(raw.trim().split(/\r?\n/).filter(Boolean).pop());
  assert.equal(out.restored, true);
  assert.equal(out.before, null, 'جلسة محفوظة ⇒ لا مسح');
  assert.equal(out.scanned, true);
  assert.ok(out.after.lastScanAt, 'المسح موثّق بطابع زمني');
  assert.ok(out.after.timeline.some((e) => e.name === 'authenticated' && e.detail.includes('عبر مسح QR')));
});
t('S20: واجهة QR تستخدم cache-buster وتجديداً تلقائياً وإرشادات الهاتف', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const srv = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');
  assert.ok(app.includes("/api/whatsapp/qr.png?t=' + Date.now()"), 'cache-buster على رابط الصورة');
  assert.ok(app.includes("cache: 'no-store'"), 'منع كاش المتصفح');
  assert.ok(app.includes("setInterval(() => { loadWaQrImage(ov)"), 'تجديد تلقائي داخل المودال');
  assert.ok(app.includes('wa-qr-refresh'), 'زر تحديث الرمز');
  assert.ok(app.includes('امسح الكود فوراً'), 'تنبيه العدّاد');
  assert.ok(app.includes('لو الهاتف بيقول'), 'إرشادات شبكة الهاتف داخل الواجهة');
  assert.ok(app.includes('web.whatsapp.com'), 'خطوة فحص خوادم واتساب من الهاتف');
  assert.ok(srv.includes('no-store, no-cache, must-revalidate'), 'السيرفر يمنع كاش صورة QR');
  assert.ok(css.includes('.wa-qr-network'), 'تنسيق قسم شبكة الهاتف');
  const wa = fs.readFileSync(path.join(__dirname, '..', 'src', 'whatsapp.js'), 'utf8');
  assert.ok(wa.includes('recordQr(qr, client, s)'), 'كل حدث qr يعيد كتابة ملف جلسة المستخدم');
  assert.ok(wa.includes('startQrRefreshTimer(client, s)'), 'تجديد قسري للكود أثناء الانتظار');
  assert.ok(wa.includes('Date.now() - Date.parse(s.qrGeneratedAt) < 15000'), 'منع reconnect أثناء نافذة المسح');
});

section('زر اختبار جروب الواتساب');
t('رسالة الاختبار: البوت غير متصل ⇒ لا ادعاء إرسال ولا إضافة للطابور', () => {
  const { execFileSync } = require('child_process');
  const snippet = `
    process.env.DB_PATH = ${JSON.stringify(UNIT_DB)};
    process.env.DEMO = '1';
    process.env.WHATSAPP_ENABLED = 'false';
    process.env.WHATSAPP_ENABLED_IN_DEMO = 'false';
    process.env.WHATSAPP_QR_PATH = ${JSON.stringify(UNIT_QR)};
    const wa = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'whatsapp.js'))});
    const before = wa.status().queued;
    wa.notifyText('اختبار').then(function (r) {
      process.stdout.write(JSON.stringify({ r: r, before: before, after: wa.status().queued }));
    }).catch(function (e) { process.stdout.write(JSON.stringify({ error: String(e) })); });
  `;
  const raw = execFileSync(process.execPath, ['-e', snippet], { encoding: 'utf8' });
  const out = JSON.parse(raw.trim().split(/\r?\n/).filter(Boolean).pop());
  assert.ok(!out.error, out.error || '');
  assert.equal(out.r.sent, false);
  assert.equal(out.r.reason, 'disconnected');
  assert.equal(out.after, out.before, 'لم تُضف رسالة وهمية للطابور');
});
t('السيرفر: مسارات الواتساب للأدوار الأربعة، والإعدادات للقراءة فقط لغير المدير', () => {
  const srv = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  assert.ok(srv.includes("const WHATSAPP_ROLES = ['manager', 'technician', 'supervisor', 'requester']"));
  for (const route of [
    "app.post('/api/whatsapp/test', requireRole(...WHATSAPP_ROLES)",
    "app.get('/api/whatsapp/status', requireRole(...WHATSAPP_ROLES)",
    "app.get('/api/whatsapp/qr.png', requireRole(...WHATSAPP_ROLES)",
    "app.post('/api/whatsapp/reconnect', requireRole(...WHATSAPP_ROLES)",
  ]) assert.ok(srv.includes(route), route);
  for (const route of [
    "app.get('/api/settings', requireAuth",
    "app.put('/api/settings', requireRole('manager')",
    "app.post('/api/me/change-pin', requireAuth",
    "app.put('/api/me/change-pin', requireAuth",
  ]) assert.ok(srv.includes(route), route);
  assert.ok(srv.includes('if (EXPENSES_MANAGER_ALLOW.has'), 'قائمة بيضاء إدارة المصروفات ما زالت مطبّقة');
  const WA_ROLES = ['manager', 'technician', 'supervisor', 'requester'];
  assert.ok(!WA_ROLES.includes('expenses_manager'));
  assert.ok(srv.includes('whatsapp.notifyUser('), 'زر الاختبار يرسل من جلسة المستخدم الحالي');
  assert.ok(srv.includes('group_not_configured') && srv.includes('bot_disconnected'));
  assert.ok(srv.includes('message: \'تم إرسال رسالة الاختبار\''));
  assert.ok(srv.includes('message: \'لم يُهيّأ جروب واتساب\''));
  assert.ok(srv.indexOf("setSettingValue('whatsapp_group'") === -1, 'لا يكتب الإعدادات');
  const wa = fs.readFileSync(path.join(__dirname, '..', 'src', 'whatsapp.js'), 'utf8');
  assert.ok(wa.includes('async function notifyText(text)'));
  assert.ok(wa.includes('return sent ? { sent: true, queued: false } : { sent: false, queued: true }'));
});
t('الواجهة: كارت الواتساب وزر الاختبار للأدوار الأربعة، ومخفيان عن إدارة المصروفات', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');
  assert.ok(app.includes("ico('🧪', 'إرسال رسالة اختبار')"));
  assert.ok(app.includes('class="btn ghost small" data-act="wa-test"'));
  assert.ok(app.includes('id="waTestResult"'));
  assert.ok(app.includes("case 'wa-test':"));
  assert.ok(app.includes('el.disabled = true') && app.includes('el.disabled = false'));
  assert.ok(app.includes('تم إرسال رسالة الاختبار ✅'));
  assert.ok(app.includes('كل ضغطة ناجحة ترسل رسالة واحدة فقط'));
  assert.ok(css.includes('.wa-test-row') && css.includes('.btn-ico'));
  // زر الاختبار وQR داخل الكارت لكل حساب غير إدارة المصروفات (المدير يحتفظ بترتيبه القديم)
  assert.ok(app.includes("const extras = me && me.role !== 'manager'"), 'زر الاختبار داخل كارت غير المدير');
  assert.ok(app.includes("if (me && me.role !== 'manager') buttons.push("), 'زر QR متاح دائماً لغير المدير');
  assert.ok(app.includes('function renderSharedSettings(seq)'), 'صفحة إعدادات مشتركة للفني/المشرف/مقدم الطلب');
  assert.ok(app.includes("if (me.role !== 'manager') return renderSharedSettings(seq);"));
  const settings = app.slice(app.indexOf('async function renderSettings'), app.indexOf('function openChangePinModal'));
  const guard = settings.slice(0, settings.indexOf('const d = await api('));
  assert.ok(guard.includes("if (me.role === 'expenses_manager')"));
  assert.ok(guard.indexOf("if (me.role === 'expenses_manager')") < guard.indexOf('return renderSharedSettings'),
    'حاجز إدارة المصروفات قبل أي استدعاء واتساب');
  assert.ok(!guard.includes('fetchWaStatus') && !guard.includes('waCardHtml'),
    'لا واتساب قبل حاجز إدارة المصروفات');
  assert.ok(guard.includes('change-pin'), 'تغيير PIN متاح لإدارة المصروفات');
  // الراوتر: الإعدادات مفتوحة للأدوار الأربعة وإدارة المصروفات تبقى على صفحتها المختصرة
  const allowed = app.slice(app.indexOf('const allowed = {'), app.indexOf('const target = allowed.includes'));
  for (const role of ['manager', 'technician', 'supervisor', 'requester']) {
    const at = allowed.indexOf(role + ':');
    assert.ok(at !== -1 && allowed.slice(at, allowed.indexOf('\n', at)).includes("'settings'"),
      role + ' يسمح بـ ?page=settings');
  }
  const emAt = allowed.indexOf('expenses_manager:');
  assert.ok(emAt !== -1 && allowed.slice(emAt, allowed.indexOf('\n', emAt)).includes("'settings'"),
    'expenses_manager يظل على صفحة الإعدادات المختصرة');
  const menu = app.slice(app.indexOf('function menuFor'), app.indexOf('function shell'));
  for (const role of ['technician', 'supervisor']) {
    const at = menu.indexOf("if (role === '" + role + "')");
    const block = menu.slice(at, menu.indexOf('if (role === ', at + 10));
    assert.ok(block.includes("['settings', '⚙️', 'الإعدادات']"), 'قائمة ' + role + ' فيها الإعدادات');
  }
  assert.ok(menu.includes("['new-request', '➕', 'بلاغ جديد'], ['settings', '⚙️', 'الإعدادات']"),
    'قائمة مقدم الطلب فيها الإعدادات');
});

/* ---------- S23: عزل جلسات الواتساب لكل مستخدم (mocks فقط — بلا إرسال حقيقي) ---------- */
section('S23: جلسات واتساب مستقلة لكل مستخدم');

function fakeWhatsappWeb() {
  class LocalAuth {
    constructor(o) { Object.assign(this, o); this.userDataDir = path.join(o.dataPath, 'session-' + o.clientId); }
  }
  class Client {
    constructor(o) { this.options = o; this.authStrategy = o.authStrategy; this.handlers = {}; this.destroyed = false; this.pupPage = null; }
    on(name, fn) { if (!this.handlers[name]) this.handlers[name] = []; this.handlers[name].push(fn); return this; }
    removeAllListeners() { this.handlers = {}; }
    async initialize() { return true; }
    async destroy() { this.destroyed = true; }
    async getChats() { return []; }
    async sendMessage() { throw new Error('إرسال حقيقي محظور في الاختبار'); }
  }
  return { Client, LocalAuth };
}

t('S23: clientId/sessionPath/QR/طابور مختلفون لكل مستخدم', () => {
  const a = whatsapp.statusForUser(1, 'manager');
  const b = whatsapp.statusForUser(2, 'technician');
  assert.equal(a.userId, 1);
  assert.equal(b.userId, 2);
  assert.notEqual(a.clientId, b.clientId);
  assert.equal(b.clientId, 'maint-user-2');
  assert.notEqual(a.sessionPath, b.sessionPath);
  assert.ok(b.sessionPath.endsWith('-user-2'), b.sessionPath);
  assert.notEqual(whatsapp.qrFileForUser(1), whatsapp.qrFileForUser(2));
  assert.notEqual(whatsapp.queueFileForUser(1), whatsapp.queueFileForUser(2));
  assert.equal(whatsapp.getSession(1) === whatsapp.getSession(2), false, 'خريطة الجلسات مفصولة');
});

t('S23: الجلسة القديمة للمدير (id=1) محفوظة كما هي', () => {
  const s = whatsapp.statusForUser(1, 'manager');
  assert.equal(s.sessionPath, config.whatsapp.sessionPath);
  assert.equal(s.clientId, config.demo ? 'maint-demo' : 'maint-system');
  assert.equal(whatsapp.qrFileForUser(1), config.qrPath);
  assert.equal(whatsapp.queueFileForUser(1), path.join(__dirname, '..', 'data', 'wa-queue.json'));
});

t('S23: وجهة الإرسال الفعلية حسب الدور، والتخصيص محترم', () => {
  setSettingValue('whatsapp_group', config.defaultGroupForRole('manager'));
  assert.equal(whatsapp.groupNameForRole('manager', 1), 'جروب صيانه الجولف 🛠️🧰');
  assert.equal(whatsapp.groupNameForRole('supervisor', 3), 'جروب صيانه الجولف 🛠️🧰');
  assert.equal(whatsapp.groupNameForRole('technician', 2), 'جروب صيانه الجولف 🛠️🧰');
  assert.equal(whatsapp.groupNameForRole('requester', 4), '🆘️ Maintenance');
  setSettingValue('whatsapp_group', 'جروب مخصص من المدير');
  assert.equal(whatsapp.groupNameForRole('requester', 4), 'جروب مخصص من المدير', 'تخصيص المدير يُحترم');
  setSettingValue('whatsapp_group', config.defaultGroupForRole('manager'));
});

t('S23: السيرفر يمنع expenses_manager من مسارات الواتساب الأربعة', () => {
  const srv = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  assert.ok(srv.includes('const WHATSAPP_ROLES = [\'manager\', \'technician\', \'supervisor\', \'requester\']'));
  assert.ok(srv.includes('app.get(\'/api/whatsapp/status\', requireRole(...WHATSAPP_ROLES)'));
  assert.ok(srv.includes('app.get(\'/api/whatsapp/qr.png\', requireRole(...WHATSAPP_ROLES)'));
  assert.ok(srv.includes('app.post(\'/api/whatsapp/reconnect\', requireRole(...WHATSAPP_ROLES)'));
  assert.ok(srv.includes('app.post(\'/api/whatsapp/test\', requireRole(...WHATSAPP_ROLES)'));
  assert.ok(srv.includes('whatsapp.statusForUser(req.session.user.id, req.session.user.role)'));
  assert.ok(srv.includes('whatsapp.qrForUser(req.session.user.id)'));
  assert.ok(srv.includes('whatsapp.reconnectUser(req.session.user.id, req.session.user.role)'));
  assert.ok(srv.includes('whatsapp.notifyUser(req.session.user.id'));
  assert.ok(!srv.includes('whatsapp.statusForUser(req.body'), 'لا userId من الـ body');
});

t('حذف الفرع يُبقي معداته بفرع N/A بدل حذفها', () => {
  const code = 'UT-DEL-' + process.pid;
  const br = db.prepare('INSERT INTO branches (name, code) VALUES (?, ?)').run('فرع اختبار حذف', code);
  const branchId = Number(br.lastInsertRowid);
  const eq = db.prepare('INSERT INTO equipment (branch_id, name, asset_code, qr_token) VALUES (?,?,?,?)')
    .run(branchId, 'معدة اختبار', code + '-EQ', token());
  const eqId = Number(eq.lastInsertRowid);
  // نفس منطق DELETE /api/branches/:id: فصل المعدات أولاً ثم حذف الفرع
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE equipment SET branch_id=NULL, branch_deleted=1 WHERE branch_id=?').run(branchId);
    db.prepare('DELETE FROM branches WHERE id=?').run(branchId);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
  const row = db.prepare('SELECT branch_id, branch_deleted FROM equipment WHERE id=?').get(eqId);
  assert.ok(row, 'المعدة بقيت بعد حذف الفرع');
  assert.equal(row.branch_id, null, 'branch_id صار NULL');
  assert.equal(row.branch_deleted, 1, 'branch_deleted = 1 (يظهر N/A)');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM branches WHERE id=?').get(branchId).n, 0, 'الفرع حُذف');
  db.prepare('DELETE FROM equipment WHERE id=?').run(eqId);
});

async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' | ' + e.message); }
}

(async function () {
  await ta('S23: رسالة اختبار تخرج من جلسة كل دور إلى جروبه (عميل وهمي)', async function () {
    const chats = [
      { isGroup: true, name: 'جروب صيانه الجولف 🛠️🧰', id: { _serialized: 'gid-team' } },
      { isGroup: true, name: '🆘️ Maintenance', id: { _serialized: 'gid-req' } },
    ];
    for (const row of [[1, 'manager', 'gid-team'], [2, 'requester', 'gid-req'], [3, 'technician', 'gid-team'], [4, 'supervisor', 'gid-team']]) {
      const id = row[0], role = row[1], expected = row[2];
      const s = whatsapp.getSession(id, role);
      const sent = [];
      s.client = {
        getChats: async function () { return chats; },
        sendMessage: async function (gid, text) { sent.push({ gid: gid, text: text }); return 'ok'; },
      };
      s.connected = true;
      s.groupId = null;
      s.cachedGroupName = null;
      s.lastError = null;
      const res = await whatsapp.notifyUser(id, '🧪 رسالة اختبار وهمية', role);
      assert.equal(res.sent, true, role + ' sent');
      assert.equal(sent.length, 1, role + ' عدد الإرسالات');
      assert.equal(sent[0].gid, expected, role + ' وجهة الجروب');
      assert.ok(!sent[0].text.includes('/t/confirm?token='), 'بلا رابط تأكيد');
      s.connected = false;
      s.client = null;
    }
  });

  await ta('S23: reconnect مستخدم واحد لا يقطع جلسة مستخدم آخر', async function () {
    const file = require.resolve('whatsapp-web.js');
    const previous = require.cache[file];
    require.cache[file] = { id: file, filename: file, loaded: true, exports: fakeWhatsappWeb() };
    const wasEnabled = config.whatsapp.enabled;
    config.whatsapp.enabled = true;
    let replacement = null;
    try {
      const s1 = whatsapp.getSession(1, 'manager');
      const s2 = whatsapp.getSession(2, 'technician');
      const c1 = { removeAllListeners: function () {}, destroy: async function () { c1.destroyed = true; } };
      const c2 = { removeAllListeners: function () {},
        authStrategy: { userDataDir: path.join(os.tmpdir(), 'maint-fake-session-2-' + process.pid) },
        destroy: async function () { c2.destroyed = true; } };
      s1.client = c1; s1.connected = true;
      s2.client = c2; s2.connected = true;
      const res = await whatsapp.reconnectUser(2, 'technician');
      assert.equal(res.userId, 2);
      assert.equal(c2.destroyed, true, 'جلسة 2 أُغلقت');
      assert.equal(c1.destroyed, undefined, 'جلسة المدير لم تُلغَ');
      assert.equal(whatsapp.getClient(1), c1, 'عميل المدير لم يُستبدل');
      assert.equal(whatsapp.statusForUser(1).connected, true, 'حالة المدير بقيت متصلة');
      replacement = whatsapp.getClient(2);
      assert.ok(replacement && replacement !== c2, 'عميل 2 استُبدل بعميل جديد');
      assert.equal(whatsapp.statusForUser(2).connected, false, 'جلسة 2 تنتظر الربط');
    } finally {
      if (replacement) { try { await replacement.destroy(); } catch (_) {} }
      config.whatsapp.enabled = wasEnabled;
      if (previous) require.cache[file] = previous;
      else delete require.cache[file];
    }
  });

  section('HTTPS الاختياري على الشبكة الداخلية');
  const httpsMod = require('../src/https');
  t('التحويل إلى HTTPS: المضيف بدون المنفذ + منفذ HTTPS + المسار والاستعلام كما هما', () => {
    assert.equal(httpsMod.redirectTarget('192.168.1.50:3000', 3443, '/t/new?e=abc'), 'https://192.168.1.50:3443/t/new?e=abc');
    assert.equal(httpsMod.redirectTarget('maint.local', 3443, '/'), 'https://maint.local:3443/');
    assert.equal(httpsMod.redirectTarget('[::1]:3000', 3443, '/x?y=1'), 'https://[::1]:3443/x?y=1');
  });
  t('التحويل يرفض ترويسة Host ناقصة أو غير صالحة', () => {
    assert.equal(httpsMod.redirectTarget(undefined, 3443, '/'), null);
    assert.equal(httpsMod.redirectTarget('', 3443, '/'), null);
    assert.equal(httpsMod.redirectTarget('evil host:3000', 3443, '/'), null);
    assert.equal(httpsMod.redirectTarget('192.168.1.50:3000', 3443, 'http://x/'), null);
  });
  t('cookieSecure تصبح true عند ضبط HTTPS، و COOKIE_SECURE الصريح له الأولوية', () => {
    assert.equal(httpsMod.resolveCookieSecure(undefined, 'http://192.168.1.50:3000', true), true, 'HTTPS مضبوط');
    assert.equal(httpsMod.resolveCookieSecure(undefined, 'http://192.168.1.50:3000', false), false, 'HTTP بلا HTTPS');
    assert.equal(httpsMod.resolveCookieSecure(undefined, 'https://192.168.1.50:3443', false), true, 'BASE_URL https');
    assert.equal(httpsMod.resolveCookieSecure('false', 'https://x:3443', true), false, 'COOKIE_SECURE=false يتجاوز');
    assert.equal(httpsMod.resolveCookieSecure('true', 'http://x:3000', false), true, 'COOKIE_SECURE=true يتجاوز');
  });
  t('إعدادات HTTPS من البيئة: معطّلة افتراضياً، والمنفذ الافتراضي 3443، وتعارضات تُبلَّغ', () => {
    const dir = path.join(os.tmpdir(), 'maint-https-unit-nonexistent');
    const off = httpsMod.httpsSettingsFromEnv({}, dir, 3000);
    assert.equal(off.enabled, false);
    const on = httpsMod.httpsSettingsFromEnv({ HTTPS_PFX: 'data/certs/server.pfx' }, dir, 3000);
    assert.equal(on.enabled, true);
    assert.equal(on.port, 3443);
    assert.equal(on.error, '');
    assert.equal(on.pfx, path.resolve(dir, 'data/certs/server.pfx'));
    assert.ok(httpsMod.httpsSettingsFromEnv({ HTTPS_PFX: 'a.pfx', HTTPS_CERT: 'c', HTTPS_KEY: 'k' }, dir, 3000).error);
    assert.ok(httpsMod.httpsSettingsFromEnv({ HTTPS_CERT: 'c' }, dir, 3000).error);
    assert.ok(httpsMod.httpsSettingsFromEnv({ HTTPS_PFX: 'a.pfx', HTTPS_PORT: '3000' }, dir, 3000).error);
    assert.ok(httpsMod.httpsSettingsFromEnv({ HTTPS_PFX: 'a.pfx', HTTPS_PORT: 'abc' }, dir, 3000).error);
  });
  t('HSTS غير مضافة في أي مكان من السيرفر، والتحويل يعتمد على وحدة HTTPS', () => {
    const srv = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
    assert.ok(!srv.includes('Strict-Transport-Security'), 'لا HSTS');
    assert.ok(srv.includes("require('./https')"), 'وحدة HTTPS مستخدمة');
  });

  section('HTTPS التلقائي');
  const auto = require('../src/autocert');
  const nic = (address, extra = {}) => ({ address, family: 'IPv4', internal: false, ...extra });
  t('العنوان الأساسي: SERVER_IP إن صح، ثم أول خاص 10/172.16/192.168، ثم أول عنوان', () => {
    assert.equal(auto.pickPrimaryIPv4(['192.168.1.20', '10.0.0.5'], '172.16.9.9').ip, '172.16.9.9');
    assert.equal(auto.pickPrimaryIPv4(['8.8.8.8', '10.0.0.5'], '').ip, '10.0.0.5');
    assert.equal(auto.pickPrimaryIPv4(['203.0.113.5', '192.168.1.20'], 'not-ip').ip, '192.168.1.20');
    assert.equal(auto.pickPrimaryIPv4(['8.8.8.8'], '').ip, '8.8.8.8');
    assert.equal(auto.pickPrimaryIPv4([], '').ip, '');
  });
  t('قائمة LAN: تستبعد الداخلية و127.x و169.254.x والمكرر، وتقبل IPv4 بصيغة 4 الرقمية', () => {
    const list = auto.lanIPv4List([
      { address: '127.0.0.1', family: 'IPv4', internal: true },
      nic('169.254.10.10'), nic('192.168.1.20'), nic('192.168.1.20'),
      { address: '10.1.1.1', family: 4, internal: false }, { address: 'fe80::1', family: 'IPv6', internal: false },
    ]);
    assert.deepEqual(list, ['192.168.1.20', '10.1.1.1']);
  });
  t('base_url: كل الفروع (فارغ، IP صحيح، IP قديم، http، منفذ خاطئ، DNS حقيقي، demo، وضع HTTP)', () => {
    const base = { primaryIp: '192.168.1.10', httpsOn: true, httpsPort: 3443, plainPort: 3000, localIps: ['127.0.0.1', '192.168.1.10'], hostname: 'SRV-PC' };
    assert.equal(auto.decideBaseUrl({ ...base, current: '' }), 'https://192.168.1.10:3443');
    assert.equal(auto.decideBaseUrl({ ...base, current: 'https://192.168.1.10:3443' }), null, 'صحيح يبقى');
    assert.equal(auto.decideBaseUrl({ ...base, current: 'https://192.168.1.10:3443/' }), null, 'الشرطة المائلة لا تغيّر');
    assert.equal(auto.decideBaseUrl({ ...base, current: 'http://192.168.1.10:3000' }), 'https://192.168.1.10:3443', 'http يُصحح');
    assert.equal(auto.decideBaseUrl({ ...base, current: 'https://192.168.1.10:3000' }), 'https://192.168.1.10:3443', 'منفذ خاطئ');
    assert.equal(auto.decideBaseUrl({ ...base, current: 'https://192.168.1.99:3443' }), 'https://192.168.1.10:3443', 'IP ليس لهذا الجهاز');
    assert.equal(auto.decideBaseUrl({ ...base, current: 'http://localhost:3000' }), 'https://192.168.1.10:3443', 'localhost بروتوكول خاطئ');
    assert.equal(auto.decideBaseUrl({ ...base, current: 'https://SRV-PC:3443' }), null, 'اسم الجهاز صحيح');
    assert.equal(auto.decideBaseUrl({ ...base, current: 'https://maint.example.com' }), null, 'اسم DNS حقيقي لا يُغيَّر');
    assert.equal(auto.decideBaseUrl({ ...base, current: 'not a url' }), 'https://192.168.1.10:3443', 'رابط غير صالح');
    assert.equal(auto.decideBaseUrl({ ...base, demo: true, current: '' }), null, 'demo لا يُلمس');
    assert.equal(auto.decideBaseUrl({ ...base, httpsOn: false, current: 'https://192.168.1.10:3443' }), 'http://192.168.1.10:3000', 'وضع HTTP');
    assert.equal(auto.decideBaseUrl({ ...base, httpsOn: false, current: 'http://192.168.1.10:3000' }), null, 'وضع HTTP صحيح');
    assert.equal(auto.decideBaseUrl({ ...base, httpsOn: false, current: 'https://localhost:3443' }), 'http://192.168.1.10:3000', 'localhost https بعد إيقاف HTTPS');
    assert.equal(auto.decideBaseUrl({ ...base, httpsOn: false, current: 'https://maint.example.com:3443' }), null, 'DNS لا يُمس');
    assert.equal(auto.decideBaseUrl({ ...base, primaryIp: '', current: '' }), null, 'بلا عنوان أساسي');
  });
  t('تجديد شهادة الخادم: يغطي كل IP وdns المطلوب، ويعيد الإصدار فقط عند نقص أو انتهاء قريب', () => {
    const now = Date.parse('2026-12-03T00:00:00Z');
    const later = now + 400 * 86400000;
    const san = 'DNS:localhost, IP Address:127.0.0.1, IP Address:192.168.1.10, DNS:srv-pc';
    const wantIps = ['127.0.0.1', '192.168.1.10'];
    const wantDns = ['localhost', 'srv-pc'];
    assert.equal(auto.decideServerCertRenewal({ subjectAltName: san, validToMs: later, wantIps, wantDns, nowMs: now }).regen, false, 'كل شيء مغطى');
    const newIp = auto.decideServerCertRenewal({ subjectAltName: san, validToMs: later, wantIps: [...wantIps, '10.99.0.7'], wantDns, nowMs: now });
    assert.equal(newIp.regen, true);
    assert.ok(newIp.reasons.some((r) => r.includes('10.99.0.7')));
    assert.equal(auto.decideServerCertRenewal({ subjectAltName: san, validToMs: now + 10 * 86400000, wantIps, wantDns, nowMs: now }).regen, true, 'ينتهي خلال 30 يوماً');
    assert.equal(auto.decideServerCertRenewal({ subjectAltName: san, validToMs: now + 31 * 86400000, wantIps, wantDns, nowMs: now }).regen, false, '31 يوماً تكفي');
    assert.equal(auto.decideServerCertRenewal({ subjectAltName: '', validToMs: later, wantIps, wantDns, nowMs: now }).regen, true, 'لا شهادة');
    assert.equal(auto.decideServerCertRenewal({ subjectAltName: san, validToMs: NaN, wantIps, wantDns, nowMs: now }).regen, true, 'تاريخ غير معروف');
  });
  t('HTTPS التلقائي اختياري: الافتراضي إيقاف، ويُفعَّل فقط بـ AUTO_HTTPS=true، والصريح يفوز', () => {
    assert.equal(auto.autoHttpsWanted({ env: {}, demo: false, explicitEnabled: false }).wanted, false, 'الافتراضي OFF');
    assert.equal(auto.autoHttpsWanted({ env: {}, demo: true, explicitEnabled: false }).wanted, false);
    assert.equal(auto.autoHttpsWanted({ env: {}, demo: false, explicitEnabled: true }).wanted, false, 'الصريح يفوز');
    assert.equal(auto.autoHttpsWanted({ env: { AUTO_HTTPS: 'false' }, demo: false, explicitEnabled: false }).wanted, false);
    assert.equal(auto.autoHttpsWanted({ env: { AUTO_HTTPS: 'true' }, demo: false, explicitEnabled: false }).wanted, true);
    assert.equal(auto.autoHttpsWanted({ env: { AUTO_HTTPS: '1' }, demo: false, explicitEnabled: false }).wanted, true);
  });
  t('الوضع التجريبي لا يُنشئ شهادات ولا يغيّر الإعداد (resolve يرجع الإعداد الصريح كما هو)', () => {
    const explicit = httpsMod.httpsSettingsFromEnv({}, path.join(os.tmpdir(), 'x'), 3000);
    const r = auto.resolveAutoHttps({ env: {}, projectDir: os.tmpdir(), demo: true, plainPort: 3000, explicit, lanEntries: [], log: { log() {}, warn() {} } });
    assert.equal(r.https.enabled, false);
    assert.equal(r.info.active, false);
    assert.equal(r.info.reason, 'demo');
  });
  t('/setup يرجع 200 HTML بلا سكربت أو معالجات inline، و/t/new القديم يبقى 301', () => {
    const handler = httpsMod.createHttpHandler({ httpsPort: 3443, caBuffer: Buffer.from('x'), plainPort: 3000 });
    const run = (url, method = 'GET') => {
      const out = { status: 0, headers: {}, body: '' };
      const res = {
        writeHead(code, hdrs) { out.status = code; out.headers = hdrs || {}; },
        end(b) { out.body = b === undefined ? '' : String(b); },
      };
      handler({ method, url, headers: { host: '192.168.1.50:3000' } }, res);
      return out;
    };
    const page = run('/setup');
    assert.equal(page.status, 200);
    assert.ok(/text\/html/.test(page.headers['Content-Type']));
    assert.ok(!/<script/i.test(page.body), 'بلا سكربت');
    assert.ok(!/\son[a-z]+\s*=/i.test(page.body), 'بلا معالجات inline');
    assert.ok(page.body.includes('https://192.168.1.50:3443/'), 'زر فتح البرنامج');
    assert.ok(page.body.includes('http://192.168.1.50:3000/ca.cer'), 'زر الشهادة');
    const old = run('/t/new?e=abc');
    assert.equal(old.status, 301);
    assert.equal(old.headers.Location, 'https://192.168.1.50:3443/t/new?e=abc');
    assert.equal(run('/ca.cer').status, 200);
  });
  t('سكربتات PowerShell ثابتة وتستخدم متغيرات البيئة لا التعويض النصي', () => {
    for (const s of [auto.CA_SCRIPT, auto.ISSUE_SCRIPT]) {
      assert.ok(/^[\x00-\x7f]*$/.test(s), 'ASCII فقط');
      assert.ok(s.includes('$env:MAINT_'), 'القيم من البيئة');
    }
    assert.ok(auto.ISSUE_SCRIPT.includes('-Signer'));
    assert.ok(auto.ISSUE_SCRIPT.includes('Remove-Item'), 'تنظيف المخزن');
  });

  section('النسخ الاحتياطي اليومي (src/backup.js)');
  const BK_DIR = path.join(os.tmpdir(), `maint-bk-unit-${process.pid}`);
  const BK_OUT = path.join(BK_DIR, 'backups');
  fs.mkdirSync(BK_DIR, { recursive: true });
  const bkDb = new Database(path.join(BK_DIR, 'src.db'));
  bkDb.exec('CREATE TABLE bk_probe (id INTEGER PRIMARY KEY, v TEXT)');
  bkDb.exec("INSERT INTO bk_probe (v) VALUES ('a'), ('b')");
  const bkNow = new Date(2026, 11, 5, 12, 0, 0);
  t('اسم النسخة بتاريخ محلي: maintenance-YYYY-MM-DD.db', () => {
    assert.equal(backupFileName(bkNow), 'maintenance-2026-12-05.db');
  });
  t('runBackup ينشئ نسخة تُفتح وفيها نفس الصفوف', () => {
    const r = runBackup(bkDb, BK_OUT, 30, bkNow);
    assert.equal(r.skipped, false);
    assert.ok(fs.existsSync(r.file));
    const copy = new Database(r.file);
    try { assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM bk_probe').get().n, 2); }
    finally { copy.close(); }
  });
  t('نسخة اليوم نفسه تُتخطى في الاستدعاء الثاني', () => {
    assert.equal(runBackup(bkDb, BK_OUT, 30, bkNow).skipped, true);
  });
  t('حذف النسخ القديمة المطابقة فقط (notes.txt يبقى)', () => {
    fs.writeFileSync(path.join(BK_OUT, 'maintenance-2020-01-01.db'), 'old');
    fs.writeFileSync(path.join(BK_OUT, 'notes.txt'), 'keep');
    const r = runBackup(bkDb, BK_OUT, 30, new Date(2026, 11, 6, 12, 0, 0));
    assert.equal(r.skipped, false);
    assert.deepEqual(r.deleted, ['maintenance-2020-01-01.db']);
    assert.ok(fs.existsSync(path.join(BK_OUT, 'notes.txt')));
    assert.ok(fs.existsSync(path.join(BK_OUT, 'maintenance-2026-12-05.db')));
  });
  bkDb.close();
  fs.rmSync(BK_DIR, { recursive: true, force: true });

  section('توافق السحابة ولينكس (Linux Chromium Locks & Cloud Packager)');
  t('تنظيف أقفال Chromium يشمل lockfile وأقفال لينكس SingletonLock/Socket/Cookie', () => {
    const tmpLockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-wa-locks-'));
    try {
      const fakeSession = { userId: 99, client: { authStrategy: { userDataDir: tmpLockDir } } };
      const locks = whatsapp.profileLocksOf(fakeSession);
      assert.equal(locks.length, 4);
      for (const p of locks) fs.writeFileSync(p, 'stale');
      whatsapp.clearStaleLockBeforeLaunch(fakeSession);
      for (const p of locks) assert.equal(whatsapp.lockExists(p), false, path.basename(p) + ' removed');
    } finally {
      fs.rmSync(tmpLockDir, { recursive: true, force: true });
    }
  });
  t('src/cloud-setup.sh موجود وبصيغة أسطر LF صالحة لـ bash على لينكس', () => {
    const sh = fs.readFileSync(path.join(__dirname, '..', 'src', 'cloud-setup.sh'), 'utf8');
    assert.ok(sh.startsWith('#!/usr/bin/env bash\n'), 'ترويسة bash LF');
    assert.ok(!sh.includes('\r\n'), 'بلا CRLF');
    assert.ok(sh.includes('maint-system.service') && sh.includes('TRUST_PROXY'), 'خدمة systemd و TRUST_PROXY');
  });

  console.log('\nالنتيجة: ' + pass + ' نجح / ' + fail + ' فشل');
  try { db.close(); } catch (_) {}
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(UNIT_DB + suffix, { force: true });
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(QR_DB + suffix, { force: true });
  fs.rmSync(UNIT_QR, { force: true });
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(UNIT_QR.slice(0, -4) + '-user-2.png' + suffix, { force: true });
  if (fail) process.exitCode = 1;
})().catch(function (e) { console.error(e); process.exitCode = 1; });
