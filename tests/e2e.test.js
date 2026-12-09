'use strict';

/* اختبار شامل لكل وظائف النظام — يعمل من: node tests/e2e.test.js */
// عزل بيئة الاختبار عن .env الخاص بالنشر: الاختبار يعتمد على PIN الافتراضي 1234
// عند تهيئة قاعدة الاختبار، بينما قد يحمل .env الإنتاجي ADMIN_PIN قوياً.
// نضبط القيم قبل أي require لـ src/config أو src/db وقبل cleanData().
process.env.ADMIN_PIN = '1234';
process.env.CREATE_DEFAULT_ADMIN = 'true';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
// عزل قاعدة الوضع الحقيقي في ملف مؤقت: data/maintenance.db قد تكون مفتوحة من السيرفر الحي
// على المنفذ 3000، فلا يستطيع cleanData() إعادة تهيئتها ويبقى PIN المدير قوياً من .env.
const REAL_DB = path.join(os.tmpdir(), `maint-e2e-real-${process.pid}.db`);
const ExcelJS = require('exceljs');
const bcrypt = require('bcryptjs');
const Database = require('../src/sqlite');
// ثبّت سلوك الواتساب في وضع DEMO محلياً حتى يعمل الأمر الموثّق بلا تجاوز بيئي خارجي
process.env.WHATSAPP_ENABLED_IN_DEMO = 'false';
// عزل ملف QR عن السيرفرات الحية على 3000/3001: قد يُنشئ أحدها whatsapp-qr.png أثناء الاختبار،
// فيُخطئ اختبار «البوت متوقف ⇒ لا QR» ويجد ملفاً ليس من صنع سيرفر الاختبار.
process.env.WHATSAPP_QR_PATH = path.join(os.tmpdir(), `maint-e2e-qr-${process.pid}.png`);

const ROOT = path.join(__dirname, '..');
const NODE = path.join(ROOT, 'node-runtime', 'node.exe');
const DATA = path.join(ROOT, 'data');
// منفذ مستقل لكل عملية اختبار حتى لا يتصادم مع وكلاء/سيرفرات أخرى على 3000
const PORT0 = 3020 + (process.pid % 100);
const BASE0 = `http://127.0.0.1:${PORT0}`;
const PORT1 = PORT0 + 1;
const BASE1 = `http://127.0.0.1:${PORT1}`;

let passed = 0, failed = 0;
const failures = [];
function t(name, cond, extra) {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; failures.push(name + (extra !== undefined ? ' | ' + JSON.stringify(extra) : '')); console.log('  ✗ ' + name + (extra !== undefined ? ' | ' + JSON.stringify(extra) : '')); }
}
function section(name) { console.log('\n=== ' + name + ' ==='); }

class Client {
  constructor(base) { this.base = base; this.cookies = {}; }
  async req(method, url, body) {
    const headers = {};
    // S7: السيرفر يرفض تغيير الحالة بلا Origin — عميل الاختبار يرسله صراحةً
    headers.origin = this.base;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.cookie = cookie;
    const res = await fetch(this.base + url, {
      method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const kv = c.split(';')[0]; const i = kv.indexOf('=');
      if (i > 0) this.cookies[kv.slice(0, i)] = kv.slice(i + 1);
    }
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch (_) { json = text; }
    return { status: res.status, body: json, ct: res.headers.get('content-type') || '' };
  }
  async reqRaw(method, url) {
    const headers = {};
    const cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.cookie = cookie;
    const res = await fetch(this.base + url, { method, headers });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const kv = c.split(';')[0]; const i = kv.indexOf('=');
      if (i > 0) this.cookies[kv.slice(0, i)] = kv.slice(i + 1);
    }
    return {
      status: res.status,
      ct: res.headers.get('content-type') || '',
      cd: res.headers.get('content-disposition') || '',
      body: Buffer.from(await res.arrayBuffer()),
    };
  }
  get(u) { return this.req('GET', u); }
  getRaw(u) { return this.reqRaw('GET', u); }
  post(u, b) { return this.req('POST', u, b === undefined ? {} : b); }
  put(u, b) { return this.req('PUT', u, b); }
  patch(u, b) { return this.req('PATCH', u, b); }
  del(u) { return this.req('DELETE', u); }
}

async function exportedSheet(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb.getWorksheet(1);
}
function sheetText(sheet) {
  const values = [];
  sheet.eachRow((row) => row.eachCell({ includeEmpty: true }, (cell) => {
    if (cell.value !== null && cell.value !== undefined) values.push(String(cell.value));
  }));
  return values.join(' | ');
}

function startServer(env, port) {
  return new Promise((resolve, reject) => {
    const child = spawn(NODE, ['src/server.js'], {
      cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    child.stdout.on('data', (d) => { log += d.toString(); });
    child.stderr.on('data', (d) => { log += d.toString(); });
    const deadline = Date.now() + 20000;
    (async function check() {
      try { const r = await fetch(`http://127.0.0.1:${port}/api/auth/me`); if (r.ok) return resolve({ child, log: () => log }); } catch (_) {}
      if (Date.now() > deadline) return reject(new Error('Server startup timeout:\n' + log));
      setTimeout(check, 200);
    })();
  });
}
async function stopServer(h) {
  if (!h) return;
  h.child.kill();
  await new Promise((r) => { h.child.once('exit', r); setTimeout(r, 1500); });
}
function cleanData() {
  fs.mkdirSync(DATA, { recursive: true });
  for (const f of fs.readdirSync(DATA)) {
    if (f.endsWith('.db') || f.endsWith('.db-wal') || f.endsWith('.db-shm')) {
      try { fs.rmSync(path.join(DATA, f), { force: true }); } catch (_) {}
    }
  }
}

function runScript(script, env) {
  return new Promise((resolve, reject) => {
    const c = spawn(NODE, [script], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = ''; c.stdout.on('data', (d) => log += d); c.stderr.on('data', (d) => log += d);
    c.on('close', (code) => code === 0 ? resolve(log.toString()) : reject(new Error(log.toString())));
  });
}

(async function main() {
  cleanData();
  // عزل اختبار QR: ملف QR قديم من سيرفر حيّ على 3001 لا يجب أن يغيّر نتيجة
  // «البوت متوقف ⇒ لا QR» — ننقله جانباً ونعيده بعد انتهاء الاختبار.
  const QR_FILE = path.join(DATA, 'whatsapp-qr.png');
  const QR_BACKUP = path.join(DATA, `whatsapp-qr.png.${process.pid}.bak`);
  let qrMoved = false;
  try {
    if (fs.existsSync(QR_FILE) && !fs.existsSync(QR_BACKUP)) {
      fs.renameSync(QR_FILE, QR_BACKUP);
      qrMoved = true;
    }
  } catch (_) {}
  console.log('بدء الاختبار الشامل...');

  let real, admin, tech, reqstr, demo, qrRequesterKey, branch1Id;
  try {
    /* ---------- 1. التشغيل والصفحات ---------- */
    section('1. التشغيل والملفات الثابتة');
    // S2: الوضع الحقيقي يرفض PIN الافتراضي 1234 صراحةً؛ الاختبار يسمح به بشكل صريح
    real = await startServer({ DEMO: '0', PORT: String(PORT0), DB_PATH: REAL_DB, WHATSAPP_ENABLED: 'false',
      CREATE_DEFAULT_ADMIN: 'true', ALLOW_DEFAULT_ADMIN_PIN: 'true' }, PORT0);
    const anon = new Client(BASE0);
    let r = await anon.get('/api/auth/me');
    t('GET /api/auth/me يعمل بدون دخول', r.status === 200 && r.body.user === null);
    r = await anon.get('/');
    t('الصفحة الرئيسية تُقدَّم', r.status === 200 && r.body.includes('نظام الصيانة'));
    r = await anon.get('/app.js'); t('app.js يُقدَّم', r.status === 200 && r.body.length > 1000);
    r = await anon.get('/styles.css'); t('styles.css يُقدَّم', r.status === 200 && r.body.length > 500);
    r = await anon.req('GET', '/logo.png'); t('اللوجو يُقدَّم', r.status === 200 && r.ct.includes('image/png'));
    r = await anon.get('/manifest.json');
    t('manifest.json يُقدَّم باسم نيوجيزه ووضع standalone', r.status === 200 && r.body.name.includes('نيوجيزه') && r.body.display === 'standalone', r.body);
    r = await anon.get('/sw.js'); t('sw.js يُقدَّم ويعرض الإشعارات', r.status === 200 && r.body.includes('showNotification'));
    r = await anon.get('/t/new?e=xxx'); t('صفحة طلب QR عامة', r.status === 200 && r.body.includes('app.js'));
    const hdrRes = await fetch(BASE0 + '/');
    for (const [h, label] of [
      ['x-content-type-options', 'X-Content-Type-Options'],
      ['x-frame-options', 'X-Frame-Options'],
      ['referrer-policy', 'Referrer-Policy'],
      ['content-security-policy', 'Content-Security-Policy'],
    ]) t('S21: ترويسة ' + label + ' موجودة', !!hdrRes.headers.get(h), hdrRes.headers.get(h));

    /* ---------- 2. المصادقة ---------- */
    section('2. المصادقة');
    r = await anon.post('/api/auth/login', { username: 'admin', pin: 'wrong' });
    t('رقم سري غلط → 401', r.status === 401 && r.body.ok === false);
    r = await anon.post('/api/auth/login', { username: 'admin', pin: '' });
    t('حقول ناقصة → 400', r.status === 400);
    admin = new Client(BASE0);
    r = await admin.post('/api/auth/login', { username: 'ADMIN', pin: '1234' });
    t('دخول المدير (حالة أحرف مختلفة)', r.status === 200 && r.body.user.role === 'manager');
    r = await admin.get('/api/auth/me'); t('الجلسة محفوظة', r.body.user && r.body.user.username === 'admin');
    const loginRaw = await fetch(BASE0 + '/api/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', pin: '1234' }),
    });
    const cookies = loginRaw.headers.getSetCookie ? loginRaw.headers.getSetCookie() : [];
    t('S7: كوOKIE الجلسة باسم مخصص وHttpOnly وSameSite=Strict',
      cookies.some((c) => c.startsWith('maint.sid=') && /HttpOnly/i.test(c) && /SameSite=Strict/i.test(c)), cookies);

    section('2ب. إشعارات الجهاز (Web Push)');
    r = await anon.get('/api/push/vapid-public-key'); t('مفتاح VAPID يحتاج دخول → 401', r.status === 401);
    r = await admin.get('/api/push/vapid-public-key');
    t('مفتاح VAPID العام يُرجع', r.status === 200 && r.body.ok && /^[A-Za-z0-9_-]+$/.test(r.body.publicKey || ''), r.body);
    const fakeSub = { endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-' + Date.now(), keys: { p256dh: 'BN-test-key', auth: 'auth-test-key' }, expirationTime: null };
    r = await admin.post('/api/push/subscribe', { subscription: fakeSub });
    t('حفظ اشتراك الجهاز', r.status === 200 && r.body.subscribed === true, r.body);
    r = await admin.post('/api/push/subscribe', { ...fakeSub, keys: { p256dh: 'BN-updated', auth: 'auth-updated' } });
    t('تحديث الاشتراك نفسه بدون تكرار', r.status === 200 && r.body.subscribed === true, r.body);
    r = await admin.post('/api/push/subscribe', {}); t('اشتراك غير صالح → 400', r.status === 400);
    r = await admin.post('/api/push/subscribe', { subscription: {
      endpoint: BASE0 + '/evil', keys: { p256dh: 'a', auth: 'b' },
    } });
    t('S14: اشتراك Push على HTTP/مضيف داخلي → 400', r.status === 400);
    r = await admin.post('/api/push/unsubscribe', { endpoint: fakeSub.endpoint });
    t('حذف اشتراك الجهاز', r.status === 200 && r.body.subscribed === false, r.body);

    /* ---------- 3. الفروع ---------- */
    section('3. الفروع');
    r = await anon.get('/api/branches'); t('بدون دخول → 401', r.status === 401);
    r = await admin.post('/api/branches', { name: '' }); t('فرع باسم فاضي → 400', r.status === 400);
    r = await admin.post('/api/branches', { name: 'كافيه النخيل', code: 'C1', address: 'التحرير' });
    t('إضافة فرع 1', r.status === 200 && r.body.ok === true);
    branch1Id = r.body.id;
    t('كود الفرع يُولَّد من السيرفر ويتجاهل code الطلب (BR-001)', r.body.code === 'BR-001', r.body);
    r = await admin.post('/api/branches', { name: 'مطعم البيت', code: 'C2', address: 'المعادي' });
    t('إضافة فرع 2 بكود BR-002', r.status === 200 && r.body.code === 'BR-002', r.body);
    r = await admin.post('/api/branches', { name: 'تكرار', code: 'C1' });
    t('code مكرر في الطلب يُتجاهل ويُولَّد كود جديد BR-003', r.status === 200 && r.body.code === 'BR-003', r.body);
    await admin.del(`/api/branches/${r.body.id}`);
    r = await admin.get('/api/branches'); t('قائمة الفروع = 2', r.body.branches.length === 2);
    t('الأكواد المخزّنة مولّدة وليست من الطلب',
      r.body.branches[0].code === 'BR-001' && r.body.branches[1].code === 'BR-002', r.body.branches);
    r = await admin.post('/api/branches', { name: 'فرع بعد حذف الأحدث', code: '' });
    t('الرقم التالي = أكبر لاحقة موجودة + 1 (BR-003 بعد حذف المؤقت)', r.status === 200 && r.body.code === 'BR-003', r.body);
    await admin.del(`/api/branches/${r.body.id}`);
    r = await admin.put('/api/branches/2', { name: 'مطعم البيت الشامي', code: 'C2', address: 'المعادي' });
    t('تعديل فرع', r.status === 200);
    r = await admin.get('/api/branches'); t('الاسم اتعدّل', r.body.branches[1].name === 'مطعم البيت الشامي');
    r = await admin.put('/api/branches/2', { name: 'مطعم البيت الشامي', code: 'ZZZ-9', address: 'المعادي' });
    r = await admin.get('/api/branches'); t('الكود ثابت: PUT يتجاهل code', r.body.branches[1].code === 'BR-002', r.body.branches[1]);

    /* ---------- 4. المعدات و QR ---------- */
    section('4. المعدات وملصقات QR');
    r = await admin.post('/api/equipment', { name: 'ماكينة قهوة', branch_id: 1, model: 'CM-100', serial: 'S1', asset_code: 'AST-1', location: 'البار' });
    t('إضافة معدة', r.status === 200);
    t('كود الأصل يُولَّد من السيرفر ويتجاهل asset_code الطلب', r.body.asset_code === 'AST-BR001-001', r.body);
    r = await admin.post('/api/equipment', { name: 'ماكينة قهوة ثانية', branch_id: 1, asset_code: 'AST-1' });
    t('asset_code مكرر في الطلب لا يُسبّب خطأ ويُولَّد كود تالٍ', r.status === 200 && r.body.asset_code === 'AST-BR001-002', r.body);
    await admin.del(`/api/equipment/${r.body.id}`);
    r = await admin.post('/api/equipment/bulk', {
      branch_id: 2, rows: [['فرن', 'R-1', 'X1', 'AST-2', 'المطبخ'], ['', 'تخطى'], ['ثلاجة', 'F-1', 'X2', 'AST-3', 'المخزن']],
    });
    t('استيراد Excel (صف فاضي يتجاهل)', r.status === 200 && r.body.added === 2);
    t('الاستيراد القديم يُولّد الأكواد ويتجاهل عمود كود الأصل',
      Array.isArray(r.body.codes) && r.body.codes.join() === 'AST-BR002-001,AST-BR002-002', r.body);
    r = await admin.get('/api/equipment'); t('عدد المعدات = 3', r.body.equipment.length === 3);
    const eq = r.body.equipment[0]; const eqToken = eq.qr_token;
    const eqCode0 = eq.asset_code;
    r = await anon.get(`/api/equipment/${eqToken}/qr.png`).catch(() => null);
    r = await admin.req('GET', `/api/equipment/${eq.id}/qr.png`);
    t('QR PNG', r.status === 200 && r.ct.includes('image/png'));
    r = await admin.req('GET', '/api/equipment/template.csv');
    t('قالب Excel فارغ بالأعمدة الصحيحة', r.status === 200 && r.ct.includes('text/csv') && r.body.includes('اسم المعدة') && r.body.includes('الموقع داخل الفرع'));
    r = await admin.put(`/api/equipment/${eq.id}`, { branch_id: 1, name: 'ماكينة قهوة إسبريسو', model: 'CM-200', serial: 'S1', asset_code: 'AST-1', location: 'البار الرئيسي' });
    t('تعديل معدة', r.status === 200);
    r = await admin.put(`/api/equipment/${eq.id}`, { branch_id: 2, name: 'ماكينة قهوة إسبريسو', model: 'CM-200', serial: 'S1', asset_code: 'HACK-9', location: 'البار الرئيسي' });
    t('كود الأصل ثابت: PUT يتجاهل asset_code حتى لو تغيّر الفرع', r.status === 200 && r.body.asset_code === eqCode0, r.body);
    r = await admin.put(`/api/equipment/${eq.id}`, { branch_id: 1, name: 'ماكينة قهوة إسبريسو', model: 'CM-200', serial: 'S1', location: 'البار الرئيسي' });
    r = await anon.get('/api/public/equipment/' + eqToken);
    t('صفحة QR العامة ترجع بيانات المعدة', r.status === 200 && r.body.equipment.name === 'ماكينة قهوة إسبريسو');
    r = await anon.get('/api/public/equipment/not-a-real-token'); t('توكن غلط → 404', r.status === 404);
    r = await anon.get('/api/public/equipment/' + eqToken);
    t('S13: الملصق العام لا يكشف serial', r.body.equipment && r.body.equipment.serial === undefined, r.body.equipment);
    r = await anon.get('/api/public/equipment');
    t('S13: قائمة المعدات العامة مختصرة بلا serial/model/location',
      Array.isArray(r.body.equipment) && r.body.equipment.every((x) => x.serial === undefined && x.model === undefined && x.location === undefined), r.body.equipment && r.body.equipment[0]);

    /* ---------- 5. المستخدمون والصلاحيات ---------- */
    section('5. المستخدمون والصلاحيات');
    r = await admin.post('/api/users', { name: 'محمد فني', username: 'tech', pin: '111111', role: 'technician', branch_id: 1 });
    t('إضافة فني', r.status === 200);
    t('S22: الفني يحصل على جروب صيانه الجولف 🛠️🧰', r.status === 200 && r.body.whatsapp_group === 'جروب صيانه الجولف 🛠️🧰', r.body);
    r = await admin.post('/api/users', { name: 'سارة', username: 'reception', pin: '333333', role: 'requester', branch_id: 1 });
    t('إضافة مقدم طلب', r.status === 200);
    t('S22: مقدم الطلب يحصل على 🆘️ Maintenance لا جروب الفريق', r.status === 200 && r.body.whatsapp_group === '🆘️ Maintenance', r.body);
    r = await admin.post('/api/users', { name: 'مشرف فني', username: 'sup', pin: '888888', role: 'supervisor', branch_id: 1 });
    t('إضافة مشرف فني', r.status === 200);
    t('S22: المشرف يحصل على جروب صيانه الجولف 🛠️🧰', r.status === 200 && r.body.whatsapp_group === 'جروب صيانه الجولف 🛠️🧰', r.body);
    r = await admin.post('/api/users', { name: 'دور غلط', username: 'badrole', pin: '111111', role: 'boss' });
    t('دور غير صالح → 400', r.status === 400);
    r = await admin.post('/api/users', { name: 'pin قصير', username: 'shortpin', pin: '1', role: 'technician' });
    t('S2: PIN أقل من 6 أحرف → 400', r.status === 400, r.body);
    r = await admin.get('/api/users'); t('عدد المستخدمين = 4', r.body.users.length === 4);
    r = await admin.post('/api/users', { name: 'إدارة المصروفات', username: 'expenses', pin: '777777', role: 'expenses_manager', branch_id: 1 });
    t('إضافة مستخدم بالدور الجديد expenses_manager', r.status === 200, r.body);
    t('S22: إدارة المصروفات بلا جروب واتساب إطلاقاً', r.status === 200 && r.body.whatsapp_group === null, r.body);
    r = await admin.get('/api/users');
    t('الدور الجديد محفوظ في قائمة المستخدمين', r.body.users.some((u) => u.username === 'expenses' && u.role === 'expenses_manager'), r.body.users);
    r = await admin.post('/api/users', { name: 'تكرار', username: 'tech', pin: '111111', role: 'technician' });
    t('اسم مستخدم مكرر → 400', r.status === 400);

    tech = new Client(BASE0);
    r = await tech.post('/api/auth/login', { username: 'tech', pin: '111111' });
    t('دخول الفني', r.status === 200 && r.body.user.role === 'technician');
    r = await tech.get('/api/tickets'); t('الفني يقدر يشوف التذاكر', r.status === 200);
    r = await tech.get('/api/tickets?status=confirmed'); t('الفني ممنوع من فلتر تمت الصيانة → 403', r.status === 403);
    r = await tech.get('/api/tickets?status=false_alarm'); t('الفني ممنوع من فلتر إشعار خاطيء → 403', r.status === 403);
    r = await tech.get('/api/dashboard'); t('الفني ممنوع من لوحة التحكم → 403', r.status === 403);
    r = await tech.get('/api/users'); t('الفني ممنوع من المستخدمين → 403', r.status === 403);
    r = await tech.post('/api/branches', { name: 'ممنوع' }); t('الفني ممنوع من الفروع → 403', r.status === 403);
    r = await tech.get('/api/settings');
    t('الفني يفتح صفحة الإعدادات → 200 مع بيانات واتساب', r.status === 200 && !!r.body.settings && !!r.body.whatsapp, r.status);
    r = await tech.put('/api/settings', { base_url: 'http://evil.example' });
    t('الفني ممنوع من تعديل الإعدادات → 403', r.status === 403);

    reqstr = new Client(BASE0);
    r = await reqstr.post('/api/auth/login', { username: 'reception', pin: '333333' });
    t('دخول مقدم الطلب', r.status === 200);
    r = await reqstr.get('/api/settings');
    t('مقدم الطلب يفتح صفحة الإعدادات → 200 مع بيانات واتساب', r.status === 200 && !!r.body.settings && !!r.body.whatsapp, r.status);
    r = await reqstr.get('/api/tickets'); t('مقدم الطلب ممنوع من كل التذاكر → 403', r.status === 403);
    r = await reqstr.get('/api/dashboard'); t('مقدم الطلب ممنوع من لوحة التحكم → 403', r.status === 403);
    r = await reqstr.get('/api/tickets/1'); t('مقدم الطلب ممنوع من تفاصيل تذكرة → 403', r.status === 403);

    // S10: قائمة الإسناد متاحة للمشرف على جهازه دون الاعتماد على بيانات مدير محفوظة محلياً
    const supAssignable = new Client(BASE0);
    r = await supAssignable.post('/api/auth/login', { username: 'sup', pin: '888888' });
    t('S10: دخول المشرف', r.status === 200);
    r = await supAssignable.get('/api/settings');
    t('المشرف يفتح صفحة الإعدادات → 200 مع بيانات واتساب', r.status === 200 && !!r.body.settings && !!r.body.whatsapp, r.status);
    r = await supAssignable.put('/api/settings', { base_url: 'http://evil.example' });
    t('المشرف ممنوع من تعديل الإعدادات → 403', r.status === 403);
    r = await supAssignable.get('/api/users/assignable');
    t('S10: المشرف يجلب قائمة الإسناد', r.status === 200 && Array.isArray(r.body.users), r.body);
    t('S10: القائمة فيها المدير والفني والمشرف بأسماء فقط بلا بيانات حساسة',
      !!(r.body.users || []).some((u) => u.role === 'manager') &&
      !!(r.body.users || []).some((u) => u.role === 'technician') &&
      !!(r.body.users || []).some((u) => u.role === 'supervisor') &&
      r.body.users.every((u) => Object.keys(u).sort().join(',') === 'full_name,id,name,role'), r.body.users);
    r = await admin.get('/api/users/assignable');
    t('S10: المدير يجلب نفس القائمة', r.status === 200 && r.body.users.length === 3, r.body.users);
    r = await tech.get('/api/users/assignable');
    t('S10: الفني ممنوع من قائمة الإسناد → 403', r.status === 403, r.body);
    r = await reqstr.get('/api/users/assignable');
    t('S10: مقدم الطلب ممنوع من قائمة الإسناد → 403', r.status === 403, r.body);

    /* ---------- 6. دورة الطلب الكاملة ---------- */
    section('6. دورة الطلب الكاملة');
    r = await anon.post('/api/tickets', { token: eqToken, symptoms: 'عطل' });
    t('بلاغ بدون دخول → 401', r.status === 401);
    r = await admin.post('/api/tickets', { token: eqToken });
    t('بلاغ بلا أعراض → 400', r.status === 400);
    r = await admin.post('/api/tickets', { token: eqToken, symptoms: 'أ'.repeat(101) });
    t('وصف أكثر من 100 حرف → 400', r.status === 400);
    r = await admin.post('/api/tickets', { token: eqToken, symptoms: 'الماكينة لا تبرد وتصدر صوتا غريبا' });
    t('إنشاء بلاغ عبر QR', r.status === 200 && /^MT-\d{8}-[0-9A-F]{6}$/.test(r.body.code));
    t('إنشاء البلاغ يُرجع نتيجة Web Push', typeof r.body.pushSent === 'number', r.body.pushSent);
    const code = r.body.code, ctoken = r.body.confirmToken;
    qrRequesterKey = r.body.requesterKey;
    t('مفتاح متابعة مقدم الطلب مُرجع مع QR', !!qrRequesterKey);
    t('روابط التتبع والتأكيد موجودة', r.body.trackUrl.includes('/t/track?code=') && r.body.confirmUrl.includes('/t/confirm?token='));

    r = await admin.get('/api/tickets'); t('البلاغ في القائمة بحالة جديد', r.body.tickets[0].status === 'new');
    r = await admin.get('/api/tickets/1/notify-text');
    t('نص إشعار الواتساب جاهز (مسار احتياطي)', r.status === 200 && r.body.text.includes(code) && r.body.text.includes('الأعراض'));
    r = await admin.get('/api/tickets/1');
    t('تفاصيل البلاغ: إجراء واحد وبدون قطع غيار', r.body.ticket.actions.length === 1 && r.body.ticket.parts.length === 0);
    t('تفاصيل البلاغ: اسم الفرع والمعدة', r.body.ticket.branch_name === 'كافيه النخيل' && r.body.ticket.equipment_name === 'ماكينة قهوة إسبريسو');

    /* ---------- F1: بيانات مقدم الطلب الحساسة للمدير فقط ---------- */
    const privateFields = ['confirm_token', 'requester_key', 'requester_phone'];
    const hasAll = (ticket) => privateFields.every((k) => Object.prototype.hasOwnProperty.call(ticket || {}, k));
    const hasNone = (ticket) => privateFields.every((k) => !Object.prototype.hasOwnProperty.call(ticket || {}, k));
    const supPrivacy = new Client(BASE0);
    await supPrivacy.post('/api/auth/login', { username: 'sup', pin: '888888' });
    r = await admin.get('/api/tickets/1');
    t('F1: المدير يرى رمز التأكيد/مفتاح الطلب/هاتف مقدم الطلب', r.status === 200 && hasAll(r.body.ticket), r.body.ticket);
    r = await tech.get('/api/tickets/1');
    t('F1: الفني لا يرى رمز التأكيد/مفتاح الطلب/هاتف مقدم الطلب', r.status === 200 && hasNone(r.body.ticket), r.body.ticket);
    r = await supPrivacy.get('/api/tickets/1');
    t('F1: المشرف لا يرى رمز التأكيد/مفتاح الطلب/هاتف مقدم الطلب', r.status === 200 && hasNone(r.body.ticket), r.body.ticket);

    r = await tech.post('/api/tickets/1/assign', { assigned_to: 999999 });
    t('S12: إسناد لمستخدم غير موجود → 400', r.status === 400, r.body);
    const receptionId = (await admin.get('/api/users')).body.users.find((x) => x.username === 'reception').id;
    r = await tech.post('/api/tickets/1/assign', { assigned_to: receptionId });
    t('S12: إسناد لمقدم طلب (دور غير مسموح) → 400', r.status === 400, r.body);
    r = await tech.post('/api/tickets/1/assign', {}); t('إسناد البلاغ للفني', r.status === 200);
    r = await admin.get('/api/tickets/1'); t('الحالة بعد الإسناد', r.body.ticket.status === 'assigned');
    r = await tech.post('/api/tickets/1/start', {}); t('بدء التنفيذ', r.status === 200);
    r = await admin.get('/api/tickets/1'); t('الحالة قيد التنفيذ', r.body.ticket.status === 'in_progress');

    // الخادم يتحقق أن كل قطعة موجودة في المخزن — نُنشئ الصنف P1 أولاً ثم نحذفه بعد الإغلاق لئلا يتغير عدّ المخزن لاحقاً
    r = await admin.post('/api/inventory', { name: 'ثرموستات', part_code: 'P1', unit: 'عدد', quantity: 5, branch_id: 'general' });
    t('تحضير صنف P1 قبل إغلاق العطل', r.status === 200, r.body);
    const p1ItemId = r.body.id;
    r = await tech.post('/api/tickets/1/close', {
      resolution_note: 'تم تغيير الثرموستات',
      parts: [{ part_no: 'P1', name: 'ثرموستات', qty: 1, notes: '' }, { part_no: '', name: '', qty: 2 }],
    });
    t('إغلاق العطل مع قطع الغيار', r.status === 200);
    r = await admin.get('/api/tickets/1');
    t('الحالة بانتظار التأكيد + قطعة واحدة صحيحة', r.body.ticket.status === 'pending_confirmation' && r.body.ticket.parts.length === 1 && r.body.ticket.resolution_note === 'تم تغيير الثرموستات');
    r = await admin.del(`/api/inventory/${p1ItemId}`); t('حذف صنف P1 التجريبي بعد الإغلاق', r.status === 200);

    r = await anon.get('/api/public/tickets/confirm/' + ctoken);
    t('صفحة تأكيد العميل', r.status === 200 && r.body.ticket.status === 'pending_confirmation');
    r = await anon.post('/api/public/tickets/confirm/' + ctoken, { action: 'reject', reason: '' });
    t('اعتراض بلا سبب → 400', r.status === 400);
    r = await anon.post('/api/public/tickets/confirm/' + ctoken, { action: 'reject', reason: 'الماكينة لسه لا تبرد' });
    t('اعتراض العميل', r.status === 200);
    r = await admin.get('/api/tickets/1');
    t('الاعتراض يرجع الطلب للتنفيذ + حفظ السبب', r.body.ticket.status === 'in_progress' && r.body.ticket.rejection_reason === 'الماكينة لسه لا تبرد');
    r = await anon.post('/api/public/tickets/confirm/' + ctoken, { action: 'confirm' });
    t('تأكيد في وقت غلط → 400', r.status === 400);

    r = await tech.post('/api/tickets/1/close', { resolution_note: 'تم تنظيف المبخر', parts: [] });
    t('إغلاق ثانٍ بعد المعالجة', r.status === 200);
    r = await anon.post('/api/public/tickets/confirm/' + ctoken, { action: 'confirm' });
    t('تأكيد اتمام الصيانة', r.status === 200);
    r = await admin.get('/api/tickets/1');
    t('الحالة النهائية مكتمل ومؤكد', r.body.ticket.status === 'confirmed' && !!r.body.ticket.confirmed_at);
    r = await anon.post('/api/public/tickets/confirm/' + ctoken, { action: 'confirm' });
    t('تأكيد مرتين → 400', r.status === 400);
    r = await anon.get('/api/public/tickets/track/' + code);
    t('تتبع الطلب بالرقم', r.status === 200 && r.body.ticket.status === 'confirmed');
    t('S4: ملاحظة الحل غير مُرجعة في مسار التتبع العام', r.body.ticket && r.body.ticket.resolution_note === undefined, r.body.ticket);
    r = await anon.get('/api/public/tickets/track/WRONG'); t('تتبع رقم غلط → 404', r.status === 404);

    /* ---------- 6ه. إدارة حرة للمدير وحده ---------- */
    section('6ه. إدارة حالة/إسناد البلاغ للمدير فقط');
    const techId = (await admin.get('/api/users')).body.users.find((x) => x.username === 'tech').id;
    const supReal = new Client(BASE0);
    await supReal.post('/api/auth/login', { username: 'sup', pin: '888888' });
    r = await tech.patch('/api/tickets/1/manage', { status: 'in_progress' });
    t('الفني ممنوع من مسار الإدارة الحرة → 403', r.status === 403, r.body);
    r = await supReal.patch('/api/tickets/1/manage', { status: 'in_progress' });
    t('المشرف ممنوع من مسار الإدارة الحرة → 403', r.status === 403, r.body);
    r = await supReal.post('/api/tickets/1/close', { resolution_note: 'محاولة تخطي' });
    t('المشرف يظل مقيداً بآلة الحالات → 400', r.status === 400, r.body);
    r = await admin.patch('/api/tickets/1/manage', { status: 'hacked_status' });
    t('حالة خارج القائمة البيضاء → 400 حتى للمدير', r.status === 400, r.body);
    r = await admin.patch('/api/tickets/1/manage', { assigned_to: 999999 });
    t('إسناد لمستخدم غير مؤهل → 400 حتى للمدير', r.status === 400, r.body);

    r = await admin.patch('/api/tickets/1/manage', { status: 'in_progress', assigned_to: techId });
    t('المدير: confirmed → in_progress مع إعادة الإسناد',
      r.status === 200 && r.body.ticket.status === 'in_progress' && r.body.ticket.assigned_to === techId, r.body);
    t('المدير: تصفية confirmed_at عند مغادرة «مكتمل»', !r.body.ticket.confirmed_at, r.body.ticket && r.body.ticket.confirmed_at);
    const managerName = (await admin.get('/api/auth/me')).body.user.name;
    r = await admin.get('/api/tickets/1');
    t('سجل الإجراءات دوّن تغيير المدير باسمه',
      r.body.ticket.actions.some((a) => a.action === 'managed' && a.actor === managerName && a.note.includes('confirmed → in_progress')),
      r.body.ticket.actions.slice(-2));
    r = await admin.patch('/api/tickets/1/manage', { status: 'confirmed' });
    t('المدير: in_progress → confirmed في أي وقت', r.status === 200 && r.body.ticket.status === 'confirmed', r.body);
    r = await admin.post('/api/tickets/1/assign', { assigned_to: techId });
    t('المدير: إسناد حر من حالة confirmed', r.status === 200 && r.body.ok === true, r.body);
    r = await admin.get('/api/tickets/1');
    t('المدير: الإسناد الحر مسجّل باسمه',
      r.body.ticket.actions.some((a) => a.actor === managerName && String(a.note).includes('إسناد حر من المدير')),
      r.body.ticket.actions.slice(-2));

    // S4: خيار «بلا إسناد» في لوحة المدير
    r = await admin.patch('/api/tickets/1/manage', { clear_assigned: true });
    t('S4: clear_assigned يمسح الإسناد وتاريخه',
      r.status === 200 && r.body.ticket.assigned_to === null && !r.body.ticket.assigned_at, r.body.ticket);
    r = await admin.get('/api/tickets/1');
    t('S4: إجراء managed بملاحظة «إلغاء الإسناد»',
      r.body.ticket.actions.some((a) => a.action === 'managed' && String(a.note).includes('إلغاء الإسناد')),
      r.body.ticket.actions.slice(-2));

    r = await tech.post('/api/tickets/1/reopen', {}); t('إعادة فتح طلب مكتمل', r.status === 200);
    r = await admin.get('/api/tickets/1'); t('الحالة بعد إعادة الفتح', r.body.ticket.status === 'new');
    r = await tech.post('/api/tickets/1/close', { resolution_note: 'محاولة تخطي' });
    t('S5: إغلاق بلاغ «جديد» قبل بدء التنفيذ → 400', r.status === 400, r.body);

    /* ---------- 6أ. التنقل لصفحة البلاغ بالضغط على صف الجدول ---------- */
    section('6أ. واجهة: الضغط على صف البلاغ يفتح التفاصيل');
    // اختبار معالج النقر الحقيقي من app.js دون متصفح (يتحقق من selector التنقل ومن الأزرار داخل الصف)
    try {
      const vm = require('vm');
      const src = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
      const from = src.indexOf("document.addEventListener('click'");
      const to = src.indexOf("document.addEventListener('change'", from);
      if (from < 0 || to < 0) throw new Error('لم أجد معالج النقر في public/app.js');
      let clickHandler = null;
      const calls = { go: [], act: [] };
      const sandbox = {
        document: { addEventListener: (evt, fn) => { if (evt === 'click') clickHandler = fn; } },
        location: { origin: BASE0 }, URL,
        go: (p) => calls.go.push(p),
        handleAction: (a) => { calls.act.push(a); return Promise.resolve(); },
        notify: () => {}, console,
      };
      vm.runInNewContext(src.slice(from, to), sandbox);
      const row = {
        tagName: 'TR', dataset: {},
        getAttribute: (k) => (k === 'href' ? '/?page=ticket&id=1' : null),
        contains: (x) => x === row || !!x.__insideRow,
      };
      const td = { tagName: 'TD', closest: (sel) => (sel === '[data-nav]' ? row : null) };
      clickHandler({ target: td, preventDefault() {} });
      t('معالج النقر: صف [data-nav] يفتح رابط التفاصيل', calls.go[0] === '/?page=ticket&id=1', calls);
      const button = { tagName: 'BUTTON', dataset: { act: 'assign' }, __insideRow: true,
        closest: (sel) => (sel === '[data-act]' ? button : row) };
      clickHandler({ target: button, preventDefault() {} });
      t('زرار داخل الصف ينفذ إجرائه ولا يفتح التفاصيل مرتين',
        calls.act.includes('assign') && calls.go.length === 1, calls);
    } catch (err) {
      t('معالج نقر الصفوف في app.js', false, err.message);
    }

    // اختبار حي بالمتصفح: فني يضغط على صف بلاغ ويشوف زرارات التفاصيل
    let uiBrowser = null;
    try {
      const puppeteer = require('puppeteer');
      const executablePath = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        puppeteer.executablePath(),
      ].filter(Boolean).find((p) => fs.existsSync(p));
      if (!executablePath) throw new Error('لا يوجد Chrome/Edge محلي لتشغيل اختبار الواجهة');
      uiBrowser = await puppeteer.launch({ headless: true, executablePath,
        protocolTimeout: 180000, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
      const uiPage = await uiBrowser.newPage();
      const uiErrors = [];
      uiPage.on('pageerror', (err) => uiErrors.push(err.message));
      await uiPage.goto(BASE0 + '/', { waitUntil: 'domcontentloaded' });
      await uiPage.waitForSelector('[data-form="login"]');
      await uiPage.type('[data-form="login"] [name="username"]', 'tech');
      await uiPage.type('[data-form="login"] [name="pin"]', '111111');
      await uiPage.click('[data-form="login"] button[type="submit"]');
      // المستخدم المُنشأ حديثاً في الوضع الحقيقي لازم يكمل بياناته أولاً
      await uiPage.waitForFunction(() => !!document.querySelector('tr[data-nav]') ||
        !!document.querySelector('[data-form="profile"]'), { timeout: 10000 });
      if (await uiPage.$('[data-form="profile"]')) {
        await uiPage.type('[data-form="profile"] [name="full_name"]', 'محمد فني');
        await uiPage.type('[data-form="profile"] [name="phone"]', '01000000000');
        await uiPage.click('[data-form="profile"] button[type="submit"]');
      }
      await uiPage.waitForSelector('tr[data-nav]', { timeout: 10000 });
      const rowHref = await uiPage.$eval('tr[data-nav]', (el) => el.getAttribute('href'));
      t('الفني: صف البلاغ قابل للتنقل', /^\/\?page=ticket&id=\d+$/.test(rowHref), rowHref);
      await uiPage.click('tr[data-nav] td');
      await uiPage.waitForFunction(() => location.search.includes('page=ticket'), { timeout: 8000 });
      t('الفني: الضغط على صف البلاغ يفتح /?page=ticket&id=...',
        uiPage.url().includes('page=ticket&id='), uiPage.url());
      await uiPage.waitForSelector('[data-act="assign"], [data-act="start"]', { timeout: 8000 });
      const uiActs = await uiPage.$$eval('[data-act]', (els) => els.map((el) => el.dataset.act));
      t('الفني: زرار «استلام/إسناد» أو «بدء التنفيذ» ظاهر في التفاصيل',
        uiActs.includes('assign') || uiActs.includes('start'), uiActs);
      t('واجهة الفني بلا أخطاء JavaScript', uiErrors.length === 0, uiErrors);
    } catch (err) {
      t('اختبار المتصفح: فتح تفاصيل البلاغ بواجهة الفني', false, err.message);
    } finally {
      if (uiBrowser) await uiBrowser.close();
    }

    /* ---------- 6ب. طلب قطعة غيار + الشراء ---------- */
    section('6ب. طلبات قطع الغيار والشراء');
    r = await tech.post('/api/tickets/1/request-part', { name: '', qty: 1 });
    t('طلب قطعة بلا اسم → 400', r.status === 400);
    r = await tech.post('/api/tickets/1/request-part', { name: 'كمية غلط', qty: -3 });
    t('S18: كمية سالبة لقطعة الغيار → 400', r.status === 400, r.body);
    r = await tech.post('/api/tickets/1/request-part', { name: 'ثرموستات اختبار', part_no: 'P-77', qty: 2, notes: 'عاجل' });
    t('طلب قطعة غيار', r.status === 200);
    r = await admin.get('/api/tickets/1'); t('حالة البلاغ: يحتاج لقطعة غيار', r.body.ticket.status === 'awaiting_part');
    r = await admin.get('/api/purchase-requests');
    t('طلب الشراء أضيف بانتظار الموافقة', r.body.requests.length === 1 && r.body.requests[0].status === 'pending' && r.body.requests[0].name === 'ثرموستات اختبار');
    r = await reqstr.get('/api/purchase-requests'); t('مقدم الطلب ممنوع من طلبات الشراء → 403', r.status === 403);
    let ex = await admin.getRaw('/api/purchase-requests/export.xlsx');
    t('التصدير ملف XLSX بترويسة OOXML', ex.status === 200 && ex.ct.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') && !ex.ct.includes('json'), ex.ct);
    t('ترويسة التنزيل باسم purchase-requests.xlsx', ex.cd.includes('attachment') && ex.cd.includes('filename="purchase-requests.xlsx"'), ex.cd);
    const sig = [...ex.body.subarray(0, 4)];
    t('توقيع ZIP/PK في أول 4 بايتات', sig.join(',') === '80,75,3,4', sig);
    let sh = await exportedSheet(ex.body);
    t('رأس الشيت بالأعمدة الخمسة بالترتيب',
      JSON.stringify(sh.getRow(1).values.slice(1)) === JSON.stringify(['الفرع', 'المعدة', 'اسم القطعة', 'الكمية', 'ملاحظات']),
      sh.getRow(1).values);
    t('الطلب المعلّق مستبعد من التصدير', !sheetText(sh).includes('ثرموستات اختبار'));
    t('عدد الصفوف = رأس فقط قبل الاعتماد', sh.rowCount === 1, sh.rowCount);
    r = await admin.post('/api/purchase-requests/1/approve'); t('موافقة مدير الصيانة', r.status === 200);
    r = await admin.get('/api/purchase-requests?status=approved'); t('فلتر طلبات الشراء', r.body.requests.length === 1);
    ex = await admin.getRaw('/api/purchase-requests/export.xlsx');
    sh = await exportedSheet(ex.body);
    t('تصدير XLSX يشمل الطلب المعتمد', sheetText(sh).includes('ثرموستات اختبار'));
    t('صفوف الشيت: رأس + طلب واحد', sh.rowCount === 2, sh.rowCount);
    t('عمود الكمية رقمي وليس نصاً', typeof sh.getCell('D2').value === 'number' && sh.getCell('D2').value === 2, sh.getCell('D2').value);
    t('الأعمدة المحذوفة غير موجودة', ['رقم الطلب', 'كود البلاغ', 'كود القطعة', 'الحالة', 'تاريخ الطلب', 'مطلوب بواسطة'].every((col) => !sheetText(sh).includes(col)));
    const c11 = sh.getCell('A1'), c51 = sh.getCell('E1'), c12 = sh.getCell('A2'), c52 = sh.getCell('E2');
    t('حدود سوداء عريضة خارجية ورفيعة داخلية',
      c11.border.top.style === 'thick' && c11.border.left.style === 'thick' &&
      c51.border.top.style === 'thick' && c51.border.right.style === 'thick' &&
      c52.border.bottom.style === 'thick' && c52.border.right.style === 'thick' &&
      c11.border.bottom.style === 'thin' && c12.border.top.style === 'thin' &&
      c11.border.top.color.argb.includes('000000'),
      { a1: c11.border, a2: c12.border, e1: c51.border, e2: c52.border });
    t('رأس عريض بخلفية رمادية وخط عريض', c11.font.bold === true && /D9D9D9/i.test(c11.fill.fgColor.argb), { font: c11.font, fill: c11.fill });
    r = await admin.post('/api/purchase-requests/999999/approve');
    t('S11: موافقة على طلب شراء غير موجود → 404', r.status === 404, r.body);
    r = await admin.post('/api/purchase-requests/1/purchase'); t('تسجيل الشراء', r.status === 200);
    r = await admin.post('/api/purchase-requests/1/approve');
    t('S11: موافقة مكررة على طلب مشترى → 400', r.status === 400, r.body);
    r = await admin.post('/api/purchase-requests/1/purchase');
    t('S11: شراء مكرر → 400', r.status === 400, r.body);
    ex = await admin.getRaw('/api/purchase-requests/export.xlsx');
    sh = await exportedSheet(ex.body);
    t('المشترى يظهر في التصدير أيضاً', sheetText(sh).includes('ثرموستات اختبار'));
    const beforeResume = (await admin.get('/api/tickets/1')).body.ticket;
    t('U2: الحالة قبل الاستئناف awaiting_part', beforeResume.status === 'awaiting_part');
    r = await tech.post('/api/tickets/1/resume'); t('استئناف الصيانة بعد وصول القطعة', r.status === 200);
    r = await admin.get('/api/tickets/1');
    const afterResume = r.body.ticket;
    t('U2: awaiting_part → resume → in_progress (لا رجوع إلى new)', afterResume.status === 'in_progress', afterResume.status);
    t('U2: نفس الفني بعد الاستئناف',
      afterResume.assigned_to === beforeResume.assigned_to && afterResume.technician_name === beforeResume.technician_name,
      { before: beforeResume.technician_name, after: afterResume.technician_name });
    r = await tech.post('/api/tickets/1/false-alarm', { note: 'لا يوجد عطل فعلي' }); t('إغلاق كإشعار خاطيء', r.status === 200);
    r = await admin.get('/api/tickets/1'); t('حالة إشعار خاطيء', r.body.ticket.status === 'false_alarm');
    r = await tech.get('/api/tickets?status=all');
    t('S6: status=all لا يتجاوز حجب الحالات عن الفني',
      r.status === 200 && Array.isArray(r.body.tickets) && r.body.tickets.every((x) => !['confirmed', 'false_alarm'].includes(x.status)),
      r.body.tickets && r.body.tickets.map((x) => x.status));

    /* ---------- 7. الفلاتر والإحصائيات ---------- */
    section('7. الفلاتر ولوحة التحكم');
    r = await admin.get('/api/tickets?status=new'); t('فلتر جديد', r.body.tickets.length === 0);
    r = await admin.get('/api/tickets?status=false_alarm'); t('فلتر إشعار خاطيء', r.body.tickets.length === 1 && r.body.tickets[0].id === 1);
    r = await admin.get('/api/tickets?status=confirmed'); t('فلتر تمت الصيانة (بدون نتائج)', r.body.tickets.length === 0);
    r = await admin.get('/api/tickets?branch=2'); t('فلتر الفرع', r.body.tickets.length === 0);
    r = await admin.get('/api/tickets?mine=1'); t('فلتر طلباتي (الفني)', r.body.tickets.length >= 0);
    const nowD = new Date();
    const thisMonth = nowD.getMonth() + 1, thisYear = nowD.getFullYear();
    r = await admin.get(`/api/tickets?month=${thisMonth}&year=${thisYear}`);
    t('فلتر الشهر والسنة الحاليين يجد الطلب', r.body.tickets.some((x) => x.code === code));
    r = await admin.get(`/api/tickets?month=${thisMonth === 12 ? 1 : thisMonth + 1}&year=${thisYear}`);
    t('فلتر شهر آخر لا يجد الطلب', !r.body.tickets.some((x) => x.code === code));
    r = await admin.get(`/api/tickets?month=all&year=all`);
    t('كل الشهور والسنوات', r.body.tickets.some((x) => x.code === code));
    r = await admin.get('/api/dashboard');
    t('إحصائيات: 2 فرع / 3 معدات / 1 طلب', r.body.totals.branches === 2 && r.body.totals.equipment === 3 && r.body.totals.all === 1, r.body.totals);
    t('آخر البلاغات', r.body.recent.length === 1 && r.body.recent[0].code === code);
    t('المطلوب شرائها يستبعد الطلب المشترى', Array.isArray(r.body.purchasePending) && r.body.purchasePending.length === 0 && r.body.totals.purchasePending === 0, r.body.purchasePending);

    section('7ب. إحصائيات Downtime و OEE');
    r = await tech.get('/api/stats/maintenance'); t('الفني ممنوع من الإحصائيات → 403', r.status === 403);
    r = await admin.get('/api/stats/maintenance');
    t('صفحة الإحصائيات ترجع البيانات', r.status === 200 && Array.isArray(r.body.months) && !!r.body.totals && !!r.body.params);
    t('حساب OEE = A × P × Q', Math.abs(r.body.totals.oee - (r.body.totals.availability * r.body.totals.performance * r.body.totals.quality / 10000)) < 0.2, r.body.totals);
    t('معاملات الوقت المخطط موجودة', r.body.params.plannedHoursPerDay >= 1 && r.body.params.daysPerMonth >= 1);
    const excludedStatuses = ['false_alarm', 'new', 'assigned', 'in_progress', 'awaiting_part'];
    const allForStats = (await admin.get('/api/tickets')).body.tickets;
    const excludedCount = allForStats.filter((x) => excludedStatuses.includes(x.status)).length;
    t('جديد/قطعة غيار/إشعار خاطيء مستبعدة من الإحصائيات',
      r.body.totals.tickets === allForStats.length - excludedCount &&
      JSON.stringify(r.body.excluded) === JSON.stringify(excludedStatuses),
      { stats: r.body.totals.tickets, all: allForStats.length, excludedCount, excluded: r.body.excluded });

    /* ---------- 7ج. مخزن الصيانة ---------- */
    section('7ج. مخزن الصيانة');
    r = await reqstr.get('/api/inventory'); t('مقدم الطلب ممنوع من المخزن → 403', r.status === 403);
    r = await tech.get('/api/inventory'); t('الفني يقدر يعرض المخزن', r.status === 200 && Array.isArray(r.body.items));
    r = await admin.post('/api/inventory', { name: '', unit: 'عدد', quantity: 1 });
    t('قطعة بلا اسم → 400', r.status === 400);
    r = await admin.post('/api/inventory', { name: 'ثرموستات اختبار', unit: 'علبة', quantity: 5, description: 'لماكينة القهوة', branch_id: 'general' });
    t('إضافة قطعة عامة للمخزن', r.status === 200);
    const invId = r.body.id;
    r = await admin.get('/api/inventory');
    t('القطعة ظهرت بالوحدة والكمية والوصف',
      r.body.items.some((x) => x.id === invId && x.unit === 'علبة' && x.quantity === 5 && x.description === 'لماكينة القهوة' && x.branch_name === null));
    r = await admin.get('/api/inventory?branch=general'); t('فلتر عام', r.body.items.length === 1);
    r = await admin.get(`/api/inventory?branch=${branch1Id}`); t('فلتر الفرع', r.body.items.length === 0);
    r = await tech.post('/api/inventory', { name: 'ممنوع', quantity: 1 });
    t('الفني ممنوع من إضافة قطع → 403', r.status === 403);
    r = await admin.put(`/api/inventory/${invId}`, { name: 'ثرموستات معدل', unit: 'كرتونة', quantity: 2, description: 'تعديل', branch_id: 'general' });
    t('تعديل القطعة', r.status === 200);
    r = await admin.del(`/api/inventory/${invId}`); t('حذف القطعة', r.status === 200);
    r = await admin.get('/api/inventory'); t('القطعة المحذوفة اختفت', r.body.items.length === 0);

    /* ---------- 7د. صرف المخزن: الثلاثة أدوار يصرفون، والتعديل/الحذف للمدير ---------- */
    section('7د. صرف المخزن وتقييد التعديل/الحذف');
    r = await admin.post('/api/inventory', { name: 'صرف اختبار', unit: 'عدد', quantity: 10, branch_id: 'general' });
    t('تحضير صنف للصرف برصيد 10', r.status === 200, r.body);
    const issueItemId = r.body.id;

    r = await supReal.put(`/api/inventory/${issueItemId}`, { name: 'محاولة مشرف', unit: 'عدد', quantity: 99 });
    t('المشرف ممنوع من تعديل الصنف → 403', r.status === 403, r.body);
    r = await supReal.del(`/api/inventory/${issueItemId}`);
    t('المشرف ممنوع من حذف الصنف → 403', r.status === 403, r.body);
    r = await tech.put(`/api/inventory/${issueItemId}`, { name: 'محاولة فني', unit: 'عدد', quantity: 99 });
    t('الفني ممنوع من تعديل الصنف → 403', r.status === 403, r.body);
    r = await tech.del(`/api/inventory/${issueItemId}`);
    t('الفني ممنوع من حذف الصنف → 403', r.status === 403, r.body);

    r = await tech.post(`/api/inventory/${issueItemId}/issue`, { qty: 0, branch_id: branch1Id });
    t('S18: صرف كمية صفرية → 400', r.status === 400, r.body);
    r = await tech.post(`/api/inventory/${issueItemId}/issue`, { qty: 1.5, branch_id: branch1Id });
    t('S18: صرف كمية غير صحيحة (عشرية) → 400', r.status === 400, r.body);
    r = await tech.post(`/api/inventory/${issueItemId}/issue`, { qty: 1, branch_id: 999999 });
    t('صرف لفرع غير موجود → 400', r.status === 400, r.body);

    r = await tech.post(`/api/inventory/${issueItemId}/issue`, { qty: 3, branch_id: branch1Id, notes: 'صرف للصيانة' });
    t('الفني يصرف بنجاح (200) ويرجع الرصيد المتبقي 7', r.status === 200 && r.body.quantity === 7, r.body);
    r = await admin.get('/api/inventory');
    t('الرصيد الحقيقي بعد صرف الفني = 7', r.body.items.find((x) => x.id === issueItemId).quantity === 7);
    r = await supReal.post(`/api/inventory/${issueItemId}/issue`, { qty: 2, branch_id: branch1Id });
    t('المشرف يصرف بنجاح والرصيد 5', r.status === 200 && r.body.quantity === 5, r.body);
    r = await admin.post(`/api/inventory/${issueItemId}/issue`, { qty: 1, branch_id: branch1Id, ticket_id: 1 });
    t('المدير يصرف بنجاح مع ربط اختياري ببلاغ والرصيد 4', r.status === 200 && r.body.quantity === 4, r.body);

    r = await admin.get('/api/inventory/issues');
    t('سجل الصرف: ثلاث حركات بالكميات والفرع والملاحظة',
      r.status === 200 && r.body.issues.length === 3 &&
      r.body.issues.some((x) => x.qty === 3 && Number(x.branch_id) === branch1Id && x.notes === 'صرف للصيانة'), r.body);
    r = await admin.get(`/api/inventory/issues?item=${issueItemId}`);
    t('فلتر سجل الصرف حسب الصنف', r.status === 200 && r.body.issues.length === 3, r.body);
    r = await reqstr.get('/api/inventory/issues');
    t('مقدم الطلب ممنوع من سجل الصرف → 403', r.status === 403);
    r = await admin.get('/api/tickets/1');
    t('صرف المدير سجّل إجراء «issued» على البلاغ',
      r.body.ticket.actions.some((a) => a.action === 'issued' && String(a.note).includes('صرف 1')),
      r.body.ticket.actions.slice(-2));

    r = await tech.post(`/api/inventory/${issueItemId}/issue`, { qty: 5, branch_id: branch1Id });
    t('صرف أكتر من الرصيد → 400 برسالة «الرصيد غير كافٍ»',
      r.status === 400 && String(r.body.error).includes('الرصيد غير كافٍ'), r.body);
    r = await admin.get('/api/inventory');
    t('الرصيد ما اتغيّرش بعد الصرف المرفوض', r.body.items.find((x) => x.id === issueItemId).quantity === 4);
    r = await admin.get('/api/inventory/issues');
    t('مفيش حركة صرف جديدة بعد الفشل', r.body.issues.length === 3);

    r = await admin.del(`/api/inventory/${issueItemId}`);
    t('المدير يحذف صنف الاختبار', r.status === 200);

    /* ---------- 7ه. سجل المصروفات (شهر/سنة) والمرتجع ---------- */
    section('7ه. سجل الصرف بتبديل الشهور والمرتجع');
    r = await admin.post('/api/inventory', { name: 'صرف ومرتجع', unit: 'عدد', quantity: 20, branch_id: 'general' });
    t('تحضير صنف للمرتجع برصيد 20', r.status === 200, r.body);
    const retItemId = r.body.id;
    r = await admin.post(`/api/inventory/${retItemId}/issue`, { qty: 5, branch_id: branch1Id, notes: 'حركة الشهر الحالي' });
    t('صرف الشهر الحالي (5)', r.status === 200 && r.body.quantity === 15, r.body);
    const currentIssueId = r.body.issueId;
    r = await admin.post(`/api/inventory/${retItemId}/issue`, { qty: 4, branch_id: branch1Id, notes: 'حركة قديمة' });
    t('صرف ثانٍ (4)', r.status === 200 && r.body.quantity === 11, r.body);
    const oldIssueId = r.body.issueId;
    // الـ API يكتب دائماً created_at = now؛ نضبط السجل القديم مباشرة لاختبار الفلتر
    let directDb = new Database(REAL_DB);
    directDb.prepare("UPDATE inventory_issues SET created_at='2025-01-15 10:00:00' WHERE id=?").run(oldIssueId);
    directDb.close();

    const curMonth2 = new Date().getMonth() + 1, curYear2 = new Date().getFullYear();
    r = await admin.get(`/api/inventory/issues?month=${curMonth2}&year=${curYear2}`);
    t('فلتر الشهر/السنة الحاليين يرجع السجل المطابق فقط',
      r.status === 200 && r.body.issues.length === 1 && r.body.issues[0].id === currentIssueId, r.body.issues);
    r = await admin.get('/api/inventory/issues?month=1&year=2025');
    t('فلتر شهر/سنة قديم يرجع السجل المطابق فقط',
      r.status === 200 && r.body.issues.length === 1 && r.body.issues[0].id === oldIssueId, r.body.issues);
    r = await admin.get('/api/inventory/issues?month=2&year=2025');
    t('شهر بلا سجلات → قائمة فارغة', r.status === 200 && r.body.issues.length === 0, r.body.issues);
    r = await admin.get('/api/inventory/issues?month=all&year=all');
    t('month=all&year=all → كل السجلات', r.status === 200 && r.body.issues.length === 2, r.body.issues);
    r = await admin.get('/api/inventory/issues');
    t('بلا فلتر → كل السجلات', r.status === 200 && r.body.issues.length === 2, r.body.issues);
    const issueRow = r.body.issues.find((x) => x.id === currentIssueId);
    t('صف السجل فيه اسم الصنف والكمية والفرع واسم المُصدر والتاريخ والمرتجع والملاحظة',
      issueRow && ['item_name', 'qty', 'branch_name', 'issued_by', 'created_at', 'returned_qty', 'notes']
        .every((k) => Object.prototype.hasOwnProperty.call(issueRow, k)) &&
        issueRow.branch_name === 'كافيه النخيل' && issueRow.qty === 5 &&
        issueRow.returned_qty === 0 && issueRow.notes === 'حركة الشهر الحالي' &&
        typeof issueRow.issued_by === 'string' && issueRow.issued_by.length > 0, issueRow);
    r = await admin.get('/api/inventory/issues?month=13&year=2026');
    t('شهر غير صالح → 400', r.status === 400, r.body);
    r = await admin.get('/api/inventory/issues?month=1&year=20xx');
    t('سنة غير صالحة → 400', r.status === 400, r.body);
    r = await tech.get('/api/inventory/issues');
    t('الفني ممنوع من سجل الصرف → 403', r.status === 403, r.body);

    r = await tech.post(`/api/inventory/issues/${currentIssueId}/return`, { qty: 1 });
    t('الفني ممنوع من المرتجع → 403', r.status === 403, r.body);
    r = await admin.get('/api/inventory/issues?current_month=1');
    t('current_month=1 يرجع مصروفات الشهر الحالي فقط ويستبعد الشهر السابق',
      r.status === 200 && r.body.issues.length === 1 && r.body.issues[0].id === currentIssueId, r.body.issues);
    r = await admin.post(`/api/inventory/issues/${oldIssueId}/return`, { qty: 1 });
    t('مرتجع لمصروف من شهر سابق → 400 برسالة المنع',
      r.status === 400 && String(r.body.error).includes('لا يمكن إرجاع مصروف من شهر سابق.'), r.body);
    r = await admin.get('/api/inventory');
    t('الرصيد ما اتغيّرش بعد محاولة مرتجع الشهر السابق',
      r.body.items.find((x) => x.id === retItemId).quantity === 11);
    directDb = new Database(REAL_DB);
    const oldReturns = directDb.prepare('SELECT * FROM inventory_returns WHERE issue_id=?').all(oldIssueId);
    directDb.close();
    t('مفيش حركة مرتجع اتبعت لمصروف الشهر السابق', oldReturns.length === 0, oldReturns);
    r = await supReal.post(`/api/inventory/issues/${currentIssueId}/return`, { qty: 0 });
    t('S18: مرتجع كمية صفرية → 400', r.status === 400, r.body);
    r = await supReal.post(`/api/inventory/issues/${currentIssueId}/return`, { qty: 1.5 });
    t('S18: مرتجع كمية عشرية → 400', r.status === 400, r.body);
    r = await supReal.post(`/api/inventory/issues/${currentIssueId}/return`, { qty: 2 });
    t('مرتجع جزئي للمشرف → 200 والمرتجع 2 والرصيد 13',
      r.status === 200 && r.body.returned_qty === 2 && r.body.quantity === 13, r.body);
    r = await admin.get('/api/inventory');
    t('الرصيد الحقيقي بعد المرتجع = 13', r.body.items.find((x) => x.id === retItemId).quantity === 13);
    r = await admin.get(`/api/inventory/issues?item=${retItemId}`);
    t('returned_qty محفوظ في السجل', r.body.issues.find((x) => x.id === currentIssueId).returned_qty === 2);
    directDb = new Database(REAL_DB);
    const returnRows = directDb.prepare('SELECT * FROM inventory_returns WHERE issue_id=?').all(currentIssueId);
    directDb.close();
    t('حركة المرتجع سُجّلت في inventory_returns بالكمية واسم المُرجِع',
      returnRows.length === 1 && returnRows[0].qty === 2 && typeof returnRows[0].returned_by === 'string' && returnRows[0].returned_by.length > 0, returnRows);

    r = await admin.post(`/api/inventory/issues/${currentIssueId}/return`, { qty: 4 });
    t('مرتجع أكبر من المتبقي (3) → 400 برسالة واضحة',
      r.status === 400 && String(r.body.error).includes('الكمية المرتجعة أكبر من المصروف'), r.body);
    r = await admin.get('/api/inventory');
    t('الرصيد ما اتغيّرش بعد المرتجع المرفوض', r.body.items.find((x) => x.id === retItemId).quantity === 13);
    r = await admin.post(`/api/inventory/issues/${currentIssueId}/return`, { qty: 3 });
    t('استكمال المرتجع → 200 والمرتجع 5 والرصيد 16',
      r.status === 200 && r.body.returned_qty === 5 && r.body.quantity === 16, r.body);
    r = await admin.post(`/api/inventory/issues/${currentIssueId}/return`, { qty: 1 });
    t('مرتجع بعد استنفاد الكمية → 400 ومن غير تغيير',
      r.status === 400 && String(r.body.error).includes('الكمية المرتجعة أكبر من المصروف'), r.body);
    r = await supReal.post('/api/inventory/issues/999999/return', { qty: 1 });
    t('مرتجع لسجل غير موجود → 404', r.status === 404, r.body);
    r = await admin.del(`/api/inventory/${retItemId}`);
    t('المدير يحذف صنف المرتجع', r.status === 200);

    /* ---------- 8. الحماية من الحذف ---------- */
    section('8. منع حذف البيانات المرتبطة');
    r = await admin.del('/api/equipment/' + eq.id); t('منع حذف معدة لها طلبات → 400', r.status === 400);
    r = await admin.del('/api/branches/1'); t('منع حذف فرع له طلبات → 400', r.status === 400);
    r = await admin.del('/api/users/1'); t('منع حذف المدير نفسه → 400', r.status === 400);
    r = await admin.del('/api/equipment/2'); t('حذف معدة بدون طلبات', r.status === 200);
    r = await admin.del('/api/branches/2'); t('حذف فرع بدون طلبات', r.status === 200);

    /* ---------- 9. الإعدادات والواتساب ---------- */
    section('9. الإعدادات وحالة الواتساب');
    r = await admin.get('/api/settings');
    t('قراءة الإعدادات + حالة البوت', r.status === 200 && r.body.whatsapp.enabled === false && !!r.body.settings.base_url);

    /* ---------- 9ألف. الجروب الافتراضي لكل دور قبل أي تخصيص ---------- */
    section('9ألف. الجروب الافتراضي بحسب الدور في /api/settings');
    const ROLE_DEFAULT_GROUP = {
      manager: 'جروب صيانه الجولف 🛠️🧰', technician: 'جروب صيانه الجولف 🛠️🧰',
      supervisor: 'جروب صيانه الجولف 🛠️🧰', requester: '🆘️ Maintenance',
    };
    const roleClients = [
      ['manager', admin], ['technician', tech], ['supervisor', supAssignable], ['requester', reqstr],
    ];
    for (const [role, client] of roleClients) {
      r = await client.get('/api/settings');
      t(`S22: ${role} يرى الجروب الافتراضي الصحيح في /api/settings`,
        r.status === 200 && r.body.settings.whatsapp_group === ROLE_DEFAULT_GROUP[role],
        r.body.settings && r.body.settings.whatsapp_group);
    }
    t('S22: مقدم الطلب لا يرى جروب المدير', ROLE_DEFAULT_GROUP.requester !== ROLE_DEFAULT_GROUP.manager);

    r = await admin.put('/api/settings', { whatsapp_group: 'جروب اختبار', base_url: 'http://test.local:3000' });
    t('حفظ الإعدادات', r.status === 200);
    r = await admin.get('/api/settings');
    t('الإعدادات اتحدثت', r.body.settings.whatsapp_group === 'جروب اختبار' && r.body.settings.base_url === 'http://test.local:3000');
    for (const [role, client] of roleClients) {
      r = await client.get('/api/settings');
      t(`S22: تخصيص المدير محترم — ${role} يرى «جروب اختبار» كما هو`,
        r.status === 200 && r.body.settings.whatsapp_group === 'جروب اختبار',
        r.body.settings && r.body.settings.whatsapp_group);
    }
    r = await admin.put('/api/settings', { evil_key: 'x' });
    t('S10: مفتاح إعداد غير معروف → 400', r.status === 400, r.body);
    r = await admin.put('/api/settings', { base_url: 'javascript:alert(1)' });
    t('S10: base_url ببروتوكول غير http/https → 400', r.status === 400, r.body);
    r = await admin.get('/api/whatsapp/status'); t('حالة الواتساب', r.body.enabled === false && r.body.connected === false && 'lastCode' in r.body && r.body.lastCode === null);
    t('S20: حالة الواتساب تعرض طابع QR وسجل الأحداث وطابع المسح',
      'qrGeneratedAt' in r.body && 'qrAgeMs' in r.body && 'lastScanAt' in r.body &&
      Array.isArray(r.body.timeline) && r.body.timeline.length <= 12, r.body);
    r = await admin.get('/api/whatsapp/qr.png'); t('لا يوجد QR عندما يكون البوت متوقفاً → 404', r.status === 404);
    /* ---------- 9أ. زرار اختبار جروب الواتساب (API) ---------- */
    section('9أ. اختبار جروب الواتساب — صلاحية وصدق النتيجة');
    r = await admin.post('/api/whatsapp/test', {});
    t('المدير: البوت غير متصل ⇒ حالة واضحة بلا ادعاء إرسال', r.status === 200 &&
      r.body.ok === true && r.body.sent === false && r.body.reason === 'bot_disconnected' &&
      r.body.message === 'البوت غير متصل — امسح QR من كارت الواتساب', r.body);
    r = await anon.post('/api/whatsapp/test', {});
    t('بدون دخول ممنوع من اختبار الواتساب → 401', r.status === 401, r.status);

    /* ---------- 9ج. ربط الواتساب لكل الأدوار عدا إدارة المصروفات ---------- */
    section('9ج. وصول الأدوار الأربعة لربط الواتساب');
    const supWa = new Client(BASE0);
    r = await supWa.post('/api/auth/login', { username: 'sup', pin: '888888' });
    t('دخول المشرف على سيرفر الاختبار', r.status === 200 && r.body.user.role === 'supervisor', r.status);
    const waClients = [
      ['manager', admin], ['technician', tech], ['supervisor', supWa], ['requester', reqstr],
    ];
    for (const [role, client] of waClients) {
      r = await client.get('/api/whatsapp/status');
      t(`${role}: GET /api/whatsapp/status → 200`, r.status === 200 && r.body.ok === true &&
        typeof r.body.connected === 'boolean' && 'lastCode' in r.body, r.status);
      if (role !== 'manager') {
        t(`${role}: مسار جلسة السيرفر مخفي في الحالة`, r.body.sessionPath === undefined, r.body.sessionPath);
      }
      r = await client.req('GET', '/api/whatsapp/qr.png');
      t(`${role}: QR محمي بجلسة وليس ممنوحاً للدور (404 لأن البوت متوقف)`,
        r.status === 404 || r.status === 200, r.status);
      r = await client.post('/api/whatsapp/reconnect', {});
      t(`${role}: POST /api/whatsapp/reconnect → 200`, r.status === 200 && r.body.ok === true, r.status);
      r = await client.post('/api/whatsapp/test', {});
      t(`${role}: POST /api/whatsapp/test → 200 بلا ادعاء إرسال`, r.status === 200 &&
        r.body.ok === true && r.body.sent === false &&
        (r.body.reason === 'bot_disconnected' || r.body.reason === 'group_not_configured'), r.body);
    }
    const nonManagerWa = waClients.filter(([role]) => role !== 'manager');
    for (const [role, client] of nonManagerWa) {
      r = await client.get('/api/settings');
      t(`${role}: GET /api/settings → 200 ويحتفظ بحقول الواتساب`, r.status === 200 &&
        !!r.body.settings && !!r.body.whatsapp && 'whatsapp_group' in r.body.settings, r.status);
      for (const [method, url] of [
        ['GET', '/api/dashboard'], ['GET', '/api/stats/maintenance'], ['GET', '/api/users'],
        ['GET', '/api/equipment/export.xlsx'], ['GET', '/api/purchase-requests/export.xlsx'],
        ['POST', '/api/branches'], ['POST', '/api/equipment'],
      ]) {
        r = await client.req(method, url);
        t(`${role}: ${method} ${url} → 403`, r.status === 403, r.status);
      }
    }
    // تغيير PIN متاح لكل الأدوار (POST + PUT) — مستخدمون مخصصون حتى لا تتأثر جلسات الاختبار الأخرى.
    for (const [role, username, pin] of [
      ['technician', 'pintech', '111111'], ['supervisor', 'pinsup', '222222'], ['requester', 'pinreq', '333333'],
    ]) {
      r = await admin.post('/api/users', { name: 'اختبار PIN', username, pin, role, branch_id: 1 });
      t(`إنشاء مستخدم ${role} لاختبار PIN`, r.status === 200, r.status);
      const pinClient = new Client(BASE0);
      r = await pinClient.post('/api/auth/login', { username, pin });
      t(`${role}: دخول لاختبار تغيير PIN`, r.status === 200, r.status);
      r = await pinClient.post('/api/me/change-pin', { current_pin: pin, new_pin: 'Abc12345' });
      t(`${role}: POST /api/me/change-pin → 200`, r.status === 200, r.status);
      r = await pinClient.put('/api/me/change-pin', { current_pin: 'Abc12345', new_pin: pin });
      t(`${role}: PUT /api/me/change-pin → 200`, r.status === 200, r.status);
    }
    r = await admin.post('/api/me/change-pin', { current_pin: '1234', new_pin: 'Mgr12345' });
    t('manager: POST /api/me/change-pin → 200', r.status === 200, r.status);
    r = await admin.put('/api/me/change-pin', { current_pin: 'Mgr12345', new_pin: '1234' });
    t('manager: PUT /api/me/change-pin → 200 (إرجاع PIN المدير)', r.status === 200, r.status);
    const groupBeforeTest = (await admin.get('/api/settings')).body.settings.whatsapp_group;
    r = await admin.post('/api/whatsapp/test', {});
    t('اختبار الجروب لا يغيّر إعدادات المجموعة',
      (await admin.get('/api/settings')).body.settings.whatsapp_group === groupBeforeTest);
    await admin.put('/api/settings', { whatsapp_group: '' });
    r = await admin.post('/api/whatsapp/test', {});
    t('S23: قيمة فارغة ⇒ جروب الدور افتراضياً، والبوت غير متصل بلا ادعاء إرسال', r.status === 200 &&
      r.body.sent === false && r.body.reason === 'bot_disconnected' &&
      r.body.message === 'البوت غير متصل — امسح QR من كارت الواتساب', r.body);
    await admin.put('/api/settings', { whatsapp_group: groupBeforeTest });
    t('إعداد الجروب رجع كما كان بعد الاختبار',
      (await admin.get('/api/settings')).body.settings.whatsapp_group === groupBeforeTest);

    /* ---------- 9د. عزل جلسات الواتساب لكل حساب ---------- */
    section('9د. عزل جلسات الواتساب لكل حساب (بلا إرسال حقيقي)');
    await admin.put('/api/settings', { whatsapp_group: '' }); // القيم الافتراضية حسب الدور
    const waIdentity = [];
    for (const [role, client] of waClients) {
      const me = await client.get('/api/auth/me');
      r = await client.get('/api/whatsapp/status');
      t(`S23: ${role}: الحالة مرتبطة بحسابه فقط (userId)`, r.status === 200 &&
        r.body.userId === me.body.user.id, { got: r.body.userId, want: me.body.user.id });
      t(`S23: ${role}: جروب الإرسال الفعلي حسب الدور`, r.body.groupName === ROLE_DEFAULT_GROUP[role], r.body.groupName);
      waIdentity.push({ role: role, userId: r.body.userId, clientId: r.body.clientId });
      if (role !== 'manager') {
        t(`S23: ${role}: sessionPath غير مسرب`, r.body.sessionPath === undefined, r.body.sessionPath);
        t(`S23: ${role}: clientId خاص بالمستخدم`, r.body.clientId === 'maint-user-' + r.body.userId, r.body.clientId);
      }
    }
    t('S23: أربعة حسابات ⇒ أربعة clientId مختلفة',
      new Set(waIdentity.map((x) => x.clientId)).size === waIdentity.length, waIdentity);
    const managerBefore = (await admin.get('/api/whatsapp/status')).body;
    r = await tech.post('/api/whatsapp/reconnect', {});
    const managerAfter = (await admin.get('/api/whatsapp/status')).body;
    t('S23: reconnect الفني لا يلمس حالة المدير', r.status === 200 &&
      r.body.userId === waIdentity.find((x) => x.role === 'technician').userId &&
      managerAfter.connected === managerBefore.connected &&
      managerAfter.clientId === managerBefore.clientId, { before: managerBefore.clientId, after: managerAfter.clientId });
    const emWa = new Client(BASE0);
    r = await emWa.post('/api/auth/login', { username: 'expenses', pin: '777777' });
    t('S23: دخول إدارة المصروفات لاختبار الحجب', r.status === 200, r.status);
    for (const pair of [
      ['GET', '/api/whatsapp/status'], ['GET', '/api/whatsapp/qr.png'],
      ['POST', '/api/whatsapp/reconnect'], ['POST', '/api/whatsapp/test'],
    ]) {
      r = await emWa.req(pair[0], pair[1]);
      t(`S23: expenses_manager: ${pair[0]} ${pair[1]} → 403`, r.status === 403, r.status);
    }
    await admin.put('/api/settings', { whatsapp_group: groupBeforeTest });

    r = await admin.get('/api/network-info');
    t('GET /api/network-info يرجع lanUrl من نفس الشبكة', r.status === 200 && typeof r.body.lanUrl === 'string' &&
      (r.body.lanUrl === '' || /^https?:\/\/[^\s]+:\d+$/.test(r.body.lanUrl)), r.body);
    r = await anon.get('/api/network-info'); t('/api/network-info محمي بـ requireAuth → 401', r.status === 401, r.status);

    /* ---------- 9ب. واجهة بوت الواتساب في الإعدادات ---------- */
    section('9ب. واجهة بوت الواتساب في الإعدادات');
    let waBrowser = null;
    try {
      const puppeteer = require('puppeteer');
      const executablePath = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        puppeteer.executablePath(),
      ].filter(Boolean).find((p) => fs.existsSync(p));
      if (!executablePath) throw new Error('لا يوجد Chrome/Edge محلي لتشغيل اختبار واجهة الواتساب');
      waBrowser = await puppeteer.launch({ headless: true, executablePath,
        protocolTimeout: 180000, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
      const page = await waBrowser.newPage();
      const waErrors = [];
      page.on('pageerror', (err) => waErrors.push(err.message));
      // صورة PNG صالحة بحجم 1×1 تُقدَّم بدل ملف QR الحقيقي (البوت متوقف في الاختبار)
      const QR_PNG = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      let waMode = 'off'; // off → pairing → code → online → 401
      // محاكاة إجابة endpoint الاختبار: غير متصل / جروب غير مهيّأ / إرسال مباشر / إضافة للطابور
      let waTestMode = 'offline';
      const waTestCalls = [];
      const LAN_URL = 'http://192.168.1.25:3001';
      const QR_GEN = new Date().toISOString();
      const base = (extra) => Object.assign({
        ok: true, qrGeneratedAt: null, qrAgeMs: null, qrFingerprint: null,
        lastAuthAt: null, lastScanAt: null, lastReadyAt: null, timeline: [],
      }, extra);
      const STATUSES = {
        off:     base({ enabled: false, connected: false, qrReady: false, queued: 0, lastError: '', lastCode: null }),
        pairing: base({ enabled: true, connected: false, qrReady: true, queued: 2, lastError: '', lastCode: null,
          qrGeneratedAt: QR_GEN, qrAgeMs: 50, qrFingerprint: 'fp-test' }),
        code:    base({ enabled: true, connected: false, qrReady: true, queued: 0, lastError: '', lastCode: 'ABC12345',
          qrGeneratedAt: QR_GEN, qrAgeMs: 50, qrFingerprint: 'fp-test' }),
        starting:base({ enabled: true, connected: false, qrReady: false, queued: 0, lastError: '', lastCode: null }),
        online:  base({ enabled: true, connected: true, qrReady: false, queued: 0, lastError: '', lastCode: null,
          lastAuthAt: QR_GEN, lastScanAt: QR_GEN, lastReadyAt: QR_GEN }),
      };
      const qrRequests = [];
      await page.setRequestInterception(true);
      page.on('request', async (req) => {
        let u; try { u = new URL(req.url()); } catch (_) { return req.continue(); }
        if (u.pathname === '/api/whatsapp/status') {
          if (waMode === '401') return req.respond({ status: 401, contentType: 'application/json',
            body: JSON.stringify({ ok: false, error: 'غير مصرح' }) });
          return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(STATUSES[waMode]) });
        }
        if (u.pathname === '/api/network-info') {
          return req.respond({ status: 200, contentType: 'application/json',
            body: JSON.stringify({ ok: true, lanUrl: LAN_URL }) });
        }
        if (u.pathname === '/api/whatsapp/test' && req.method() === 'POST') {
          waTestCalls.push({ mode: waTestMode, body: req.postData() });
          const replies = {
            offline: { ok: true, sent: false, queued: false, reason: 'bot_disconnected',
              message: 'البوت غير متصل — امسح QR من كارت الواتساب' },
            slow: { ok: true, sent: false, queued: false, reason: 'bot_disconnected',
              message: 'البوت غير متصل — امسح QR من كارت الواتساب' },
            nogroup: { ok: true, sent: false, queued: false, reason: 'group_not_configured',
              message: 'لم يُهيّأ جروب واتساب' },
            sent: { ok: true, sent: true, queued: false, message: 'تم إرسال رسالة الاختبار' },
            queued: { ok: true, sent: false, queued: true, message: 'تمت جدولة رسالة الاختبار — ستُرسل تلقائياً عند عودة الاتصال' },
          };
          if (waTestMode === 'slow') await new Promise((r) => setTimeout(r, 400)); // نافذة لقياس تعطيل الزر
          return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(replies[waTestMode]) });
        }
        if (u.pathname === '/api/whatsapp/qr.png') {
          qrRequests.push(u.search);
          if (waMode === 'pairing' || waMode === 'code') return req.respond({
            status: 200, contentType: 'image/png', body: QR_PNG,
            headers: { 'X-QR-Generated-At': new Date().toISOString(), 'X-QR-Fingerprint': 'fp' + qrRequests.length },
          });
          return req.respond({ status: 404, contentType: 'application/json', body: JSON.stringify({ ok: false }) });
        }
        return req.continue();
      });
      // الحافظة تُستبدل داخل الصفحة حتى لا نحتاج إذناً نظامياً لاختبار النسخ
      await page.evaluateOnNewDocument(() => {
        window.__copied = '';
        try {
          Object.defineProperty(navigator, 'clipboard', { configurable: true,
            value: { writeText: async (v) => { window.__copied = v; } } });
        } catch (_) {}
        try {
          document.execCommand = (cmd) => {
            if (cmd === 'copy') { window.__copied = (document.activeElement && document.activeElement.value) || window.__copied; return true; }
            return false;
          };
        } catch (_) {}
      });

      await page.goto(BASE0 + '/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-form="login"]', { timeout: 8000 });
      await page.type('[data-form="login"] [name="username"]', 'admin');
      await page.type('[data-form="login"] [name="pin"]', '1234');
      await page.click('[data-form="login"] button[type="submit"]');
      await page.waitForFunction(() => !!document.querySelector('a[href*="page=settings"]'), { timeout: 8000 });
      await page.goto(BASE0 + '/?page=settings', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#waCard', { timeout: 8000 });

      await page.waitForFunction(() => document.getElementById('mobileLanUrl')?.textContent.includes('192.168.1.25'), { timeout: 8000 });
      const snap = () => page.evaluate(() => {
        const card = document.getElementById('waCard');
        const status = document.getElementById('waStatus');
        const mobile = document.getElementById('mobileAccess');
        return {
          text: card ? card.innerText : '',
          badges: status ? Array.from(status.querySelectorAll('.badge')).map((b) => b.textContent.trim()) : [],
          actions: Array.from(card ? card.querySelectorAll('.wa-actions [data-act]') : []).map((b) => b.dataset.act),
          inCard: !!(card && mobile),
          heading: mobile ? (mobile.querySelector('h4') || {}).textContent || '' : '',
          mobileText: mobile ? mobile.innerText : '',
          url: (document.getElementById('mobileLanUrl') || {}).textContent || '',
          codeText: card && card.querySelector('.wa-code') ? card.querySelector('.wa-code').innerText : '',
        };
      });
      const clickRefresh = async (expectText) => {
        await page.$eval('#waCard [data-act="wa-status-refresh"]', (el) => el.click());
        await page.waitForFunction((txt) => document.getElementById('waCard')?.innerText.includes(txt), { timeout: 8000 }, expectText);
      };
      const actSet = (arr) => JSON.stringify(arr);

      /* 1) البوت متوقف — بادجة واحدة وزر تحديث فقط */
      let s = await snap();
      t('كارت «بوت الواتساب» ظاهر في الإعدادات', s.text.includes('بوت الواتساب'));
      t('شرح البوت داخل الكارت لا في المحادثة', s.text.includes('WHATSAPP_ENABLED_IN_DEMO') &&
        s.text.includes('الأجهزة المرتبطة') && s.text.includes('تُحفظ الجلسة'), s.text);
      t('متوقف: بادجة «متوقف» واحدة فقط', s.badges.length === 1 && s.badges[0] === 'متوقف', s.badges);
      t('متوقف: لا بادجتان بديلتان ولا طابور', !s.text.includes('متصل ✅') &&
        !s.text.includes('بانتظار مسح') && !s.text.includes('في الطابور'), s.badges);
      t('متوقف: زر «تحديث الحالة» فقط', actSet(s.actions) === actSet(['wa-status-refresh']), s.actions);

      /* 2) قسم «فتح الموقع على الموبايل» داخل نفس الكارت */
      t('قسم «📲 فتح الموقع على الموبايل» داخل كارت الواتساب',
        s.inCard && s.heading.includes('فتح الموقع على الموبايل'), s.heading);
      t('شرح الموبايل: نفس الـ Wi-Fi + تسجيل دخول المدير + QR + كود الاقتران',
        s.mobileText.includes('نفس شبكة Wi-Fi') && s.mobileText.includes('سجّل الدخول بحساب المدير') &&
        !s.mobileText.includes('1234') &&
        s.mobileText.includes('عرض رمز QR') && s.mobileText.includes('كود الاقتران'), s.mobileText);
      t('عنوان الموبايل يُجلب من /api/network-info', s.url === LAN_URL, s.url);
      const mobileBtn = await page.$eval('#waCard [data-act="wa-copy-mobile-url"]', (el) => ({
        height: el.offsetHeight, gap: getComputedStyle(el).gap, ico: !!el.querySelector('.btn-ico'),
        ghost: el.classList.contains('ghost'), small: el.classList.contains('small'),
      }));
      t('زر «نسخ عنوان الموبايل» بنفس الستايل: .btn.ghost.small + btn-ico + gap 6 + مقاس 36',
        mobileBtn.height === 36 && mobileBtn.gap === '6px' && mobileBtn.ico && mobileBtn.ghost && mobileBtn.small, mobileBtn);
      await page.$eval('#waCard [data-act="wa-copy-mobile-url"]', (el) => el.click());
      await page.waitForFunction((u) => window.__copied === u, { timeout: 8000 }, LAN_URL);
      t('زر «نسخ عنوان الموبايل» ينسخ الرابط الفعلي', true);

      /* 2ب) زر اختبار الجروب بجوار الحقل — نتائج فورية بلا انهيار */
      const testBtn = await page.$eval('[data-act="wa-test"]', (el) => ({
        height: el.offsetHeight, gap: getComputedStyle(el).gap, ico: !!el.querySelector('.btn-ico'),
        ghost: el.classList.contains('ghost'), small: el.classList.contains('small'),
        inForm: !!el.closest('form[data-form="settings"]'),
        nextToGroup: !!(el.closest('.wa-test-row') && el.closest('.wa-test-row').querySelector('input[name="whatsapp_group"]')),
      }));
      t('زر «إرسال رسالة اختبار» بجوار حقل الجروب بنفس الستايل: .btn.ghost.small + btn-ico + gap 6 + مقاس 36',
        testBtn.height === 36 && testBtn.gap === '6px' && testBtn.ico && testBtn.ghost && testBtn.small &&
        testBtn.inForm && testBtn.nextToGroup, testBtn);
      const testHint = await page.$eval('[data-act="wa-test"]', (el) => el.closest('.field').innerText);
      t('تلميح ثابت تحت الزر: كل ضغطة ناجحة ترسل رسالة واحدة فقط',
        testHint.includes('كل ضغطة ناجحة ترسل رسالة واحدة فقط'), testHint);
      const clickTest = async () => {
        await page.$eval('[data-act="wa-test"]', (el) => el.click());
        return page.$eval('[data-act="wa-test"]', (el) => ({ disabled: el.disabled, busy: el.dataset.busy || '' }));
      };
      const testResult = () => page.$eval('#waTestResult', (el) => ({
        text: el.innerText, cls: (el.querySelector('.alert') || {}).className || '',
      }));
      waTestMode = 'slow';
      let busy = await clickTest();
      t('الزر يتعطل أثناء إرسال رسالة الاختبار (منع ضغطة مزدوجة)', busy.disabled === true && busy.busy === '1', busy);
      await page.waitForFunction(() => document.getElementById('waTestResult')?.innerText.includes('البوت غير متصل'), { timeout: 8000 });
      let result = await testResult();
      t('البوت غير متصل: رسالة واضحة داخل الكارت بلا انهيار',
        result.text.includes('امسح QR من كارت الواتساب') && result.cls.includes('warn'), result);
      busy = await page.$eval('[data-act="wa-test"]', (el) => ({ disabled: el.disabled, busy: el.dataset.busy || '' }));
      t('الزر يعود لحالته بعد انتهاء الطلب', busy.disabled === false && busy.busy === '', busy);
      waTestMode = 'nogroup';
      await clickTest();
      await page.waitForFunction(() => document.getElementById('waTestResult')?.innerText.includes('لم يُهيّأ جروب واتساب'), { timeout: 8000 });
      result = await testResult();
      t('جروب غير مهيّأ: رسالة عربية داخل الكارت', result.text.includes('لم يُهيّأ جروب واتساب'), result);
      waTestMode = 'queued';
      await clickTest();
      await page.waitForFunction(() => document.getElementById('waTestResult')?.innerText.includes('تمت جدولة رسالة الاختبار'), { timeout: 8000 });
      result = await testResult();
      t('محاكاة إضافة للطابور: تحذير صريح بأن الرسالة لم تُرسل بعد',
        result.text.includes('ستُرسل تلقائياً') && result.cls.includes('warn') && !result.cls.includes('ok'), result);
      waTestMode = 'sent';
      await clickTest();
      for (let i = 0; i < 60 && waTestCalls.length < 4; i++) await new Promise((r) => setTimeout(r, 50));
      t('محاكاة إرسال مباشر: نجح بلا ادعاء طابور', waTestCalls.length === 4 &&
        waTestCalls.map((c) => c.mode).join(',') === 'slow,nogroup,queued,sent' &&
        waTestCalls.every((c) => c.body === '{}'), waTestCalls);

      /* 3) مفعّل + غير متصل + QR جاهز */
      waMode = 'pairing';
      await clickRefresh('بانتظار مسح رمز QR');
      s = await snap();
      t('بانتظار المسح: بادجتان فقط (الحالة + الطابور)', s.badges.length === 2 &&
        s.badges[0] === 'بانتظار مسح رمز QR' && s.badges[1].includes('في الطابور'), s.badges);
      t('بانتظار المسح: لا «متوقف» ولا «متصل ✅»', !s.badges.some((b) => b.includes('متوقف') || b.includes('متصل ✅')), s.badges);
      t('بانتظار المسح: أزرار التحديث + QR + إعادة الاتصال',
        actSet(s.actions) === actSet(['wa-status-refresh', 'wa-qr', 'wa-reconnect']), s.actions);
      t('قسم الموبايل يظل موجوداً بعد تحديث الكارت', s.inCard && s.url === LAN_URL, s.url);
      t('كارت QR يعرض طابع التجدد وحالة رصد المسح وإرشادات الهاتف',
        s.text.includes('امسحه فوراً') && s.text.includes('لم يُرصد أي مسح') &&
        s.text.includes('لو الهاتف بيقول'), s.text);
      const waBtn = await page.$eval('#waCard [data-act="wa-qr"]', (el) => ({
        height: el.offsetHeight, gap: getComputedStyle(el).gap, ico: !!el.querySelector('.btn-ico'),
        ghost: el.classList.contains('ghost'), small: el.classList.contains('small'),
      }));
      t('زر QR بنفس الستايل: .btn.ghost.small + btn-ico + gap 6 + مقاس 36',
        waBtn.height === 36 && waBtn.gap === '6px' && waBtn.ico && waBtn.ghost && waBtn.small, waBtn);

      // زر QR يفتح مودالاً بالصورة كـ blob داخل نفس التبويب (لا تبويب جديد)
      const pagesBeforeQr = (await waBrowser.pages()).length;
      await page.$eval('#waCard [data-act="wa-qr"]', (el) => el.click());
      await page.waitForFunction(() => {
        const i = document.querySelector('#modalOverlay #waQrImage');
        return i && i.src.startsWith('blob:') && i.complete && i.naturalWidth > 0;
      }, { timeout: 8000 });
      const qrImg = await page.$eval('#waQrImage', (el) => ({ src: el.src, complete: el.complete, w: el.naturalWidth }));
      t('زر QR يفتح مودالاً بصورة blob داخل الواجهة', qrImg.src.startsWith('blob:') && qrImg.complete && qrImg.w > 0, qrImg);
      t('زر QR ما فتحش تبويب جديد', (await waBrowser.pages()).length === pagesBeforeQr,
        { before: pagesBeforeQr, after: (await waBrowser.pages()).length });
      t('كل طلب لصورة QR يحمل cache-buster', qrRequests.length > 0 && qrRequests.every((q) => /\?t=\d+/.test(q)), qrRequests);
      await page.waitForFunction(() => document.querySelector('#waQrCountdown')?.textContent.includes('الرمز الجديد خلال'),
        { timeout: 8000 });
      const modalText = await page.$eval('#modalOverlay', (el) => el.innerText);
      t('مودال QR فيه عدّاد تنازلي + زر تحديث + إرشادات حالة «مفيش اتصال»',
        modalText.includes('الرمز الجديد خلال') && modalText.includes('تحديث الرمز') &&
        modalText.includes('لو الهاتف بيقول') && modalText.includes('web.whatsapp.com'), modalText);
      // زر «تحديث الرمز» يجلب صورة جديدة بدل عرض كود قديم محفوظ في الذاكرة
      const reqBefore = qrRequests.length;
      await page.$eval('#modalOverlay [data-act="wa-qr-refresh"]', (el) => el.click());
      await page.waitForFunction((old) => {
        const i = document.querySelector('#modalOverlay #waQrImage');
        return i && i.src !== old && i.complete && i.naturalWidth > 0;
      }, { timeout: 8000 }, qrImg.src);
      const qrImg2 = await page.$eval('#waQrImage', (el) => ({ src: el.src, complete: el.complete, w: el.naturalWidth }));
      t('زر تحديث الرمز يستبدل الصورة ببلوب جديد', qrImg2.src.startsWith('blob:') && qrImg2.src !== qrImg.src && qrImg2.w > 0,
        { before: qrImg.src, after: qrImg2.src });
      t('تحديث الرمز أرسل طلباً جديداً بـ cache-buster', qrRequests.length > reqBefore &&
        qrRequests.slice(reqBefore).every((q) => /\?t=\d+/.test(q)), qrRequests);
      await page.$eval('#modalOverlay [data-act="close-modal"]', (el) => el.click());

      // زر إعادة الاتصال يعرض نتيجة الطلب بدل كسر الصفحة
      await page.$eval('#waCard [data-act="wa-reconnect"]', (el) => el.click());
      await page.waitForFunction(() => document.body.innerText.includes('أعد تشغيل السيرفر'), { timeout: 8000 });
      // F10b: مباشرة بعد إعادة الاتصال لا يظهر خطأ قفل المتصفح حتى لحظياً
      const stAfterReconnect = await admin.get('/api/whatsapp/status');
      t('زر «إعادة الاتصال» يعرض رسالة نجاح وlastError=null بعده (بلا وميض browser lock)',
        stAfterReconnect.status === 200 && stAfterReconnect.body.lastError === null, stAfterReconnect.body);

      /* 4) كود الاقتران موجود */
      waMode = 'code';
      await clickRefresh('ABC12345');
      s = await snap();
      t('كود الاقتران يظهر مع التلميح الصحيح', s.codeText.includes('ABC12345') &&
        s.codeText.includes('أدخل هذا الكود في واتساب ← الأجهزة المرتبطة ← ربط جهاز بكود الاقتران'), s.codeText);
      t('كود الاقتران: زر النسخ ظاهر', s.actions.includes('wa-copy-code'), s.actions);
      await page.$eval('#waCard [data-act="wa-copy-code"]', (el) => el.click());
      await page.waitForFunction(() => window.__copied === 'ABC12345', { timeout: 8000 });
      t('زر «نسخ كود الاقتران» ينسخ الكود', true);

      /* 5) مفعّل + غير متصل + لا رمز بعد (قيد التهيئة) — زر QR مخفي */
      waMode = 'starting';
      await clickRefresh('جاري التهيئة…');
      s = await snap();
      t('قيد التهيئة: بادجة «جاري التهيئة…» واحدة', s.badges.length === 1 && s.badges[0] === 'جاري التهيئة…', s.badges);
      t('قيد التهيئة: زر QR غير موجود — التحديث وإعادة الاتصال فقط',
        actSet(s.actions) === actSet(['wa-status-refresh', 'wa-reconnect']), s.actions);

      /* 6) مفعّل + متصل */
      waMode = 'online';
      await clickRefresh('متصل ✅');
      s = await snap();
      t('متصل: بادجة «متصل ✅» واحدة فقط', s.badges.length === 1 && s.badges[0] === 'متصل ✅', s.badges);
      t('متصل: لا «غير متصل» ولا «بانتظار مسح رمز QR»', !s.text.includes('غير متصل') &&
        !s.text.includes('بانتظار مسح رمز QR'), s.badges);
      t('متصل: زر QR مخفي تماماً + التحديث وإعادة الاتصال ظاهران',
        actSet(s.actions) === actSet(['wa-status-refresh', 'wa-reconnect']), s.actions);

      /* 7) حالة 401 لا تكسر صفحة الإعدادات */
      waMode = '401';
      await page.goto(BASE0 + '/?page=settings', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#waCard', { timeout: 8000 });
      await page.waitForFunction(() => !!document.getElementById('waCardError'), { timeout: 8000 });
      const wa401 = await page.evaluate(() => ({
        card: document.getElementById('waCard').innerText,
        app: document.getElementById('app').innerText,
        login: !!document.querySelector('[data-form="login"]'),
      }));
      t('حالة 401: رسالة واضحة داخل كارت البوت', wa401.card.includes('صلاحية'), wa401.card);
      t('حالة 401: بقية الإعدادات سليمة والصفحة ما انكسرتش',
        wa401.app.includes('إعدادات النظام') && wa401.app.includes('تفعيل إشعارات الجهاز') && !wa401.login);
      t('واجهة الإعدادات بلا أخطاء JavaScript', waErrors.length === 0, waErrors);
    } catch (err) {
      t('اختبار واجهة بوت الواتساب في الإعدادات', false, err.message);
    } finally {
      if (waBrowser) await waBrowser.close();
    }

    /* ---------- 10. الخروج ---------- */
    section('10. تسجيل الخروج');
    r = await admin.post('/api/auth/logout'); t('logout', r.status === 200);
    r = await admin.get('/api/branches'); t('بعد الخروج → 401', r.status === 401);

    /* ---------- 10ب. البيانات الشخصية والتنبيهات ---------- */
    section('10ب. البيانات الشخصية والتنبيهات والمشكلة العامة');
    await admin.post('/api/auth/login', { username: 'admin', pin: '1234' });
    r = await admin.post('/api/tickets', { branch_id: 1, symptoms: 'عطل كهرباء' });
    t('مشكلة عامة بدون سبب → 400', r.status === 400);
    r = await admin.post('/api/tickets', { branch_id: 1, general_cause: 'كهرباء', symptoms: Array(51).fill('كلمة').join(' ') });
    t('مشكلة عامة أكثر من 50 كلمة → 400', r.status === 400);
    r = await admin.post('/api/tickets', { branch_id: 1, general_cause: 'مياه', symptoms: 'تسريب مياه في المطبخ الرئيسي' });
    t('مشكلة عامة تنشأ بدون معدة', r.status === 200 && !!r.body.code);
    const generalCode = r.body.code;
    r = await admin.get('/api/my-tickets');
    t('المشكلة العامة تظهر في طلباتي بالسبب', r.body.tickets.some((x) => x.code === generalCode && x.general_cause === 'مياه' && x.equipment_name === 'مشكلة عامة'));
    r = await admin.get('/api/tickets?status=new');
    t('المشكلة العامة تظهر في التذاكر', r.body.tickets.some((x) => x.code === generalCode));
    r = await anon.post('/api/public/tickets', { token: eqToken, symptoms: 'محاولة عامة' });
    t('مسار الطلب العام ملغي → 404', r.status === 404);
    r = await admin.get('/api/my-tickets');
    t('طلباتي تظهر للمستخدم المسجل', r.status === 200 && r.body.tickets.length >= 1);
    r = await admin.post('/api/me/profile', { full_name: 'محاولة تغيير', phone: '000' });
    t('البيانات الشخصية لا يمكن تغييرها → 400', r.status === 400);
    r = await admin.get('/api/notifications');
    t('تنبيهات داخلية وصلت للمدير', r.status === 200 && r.body.unread >= 1 && r.body.notifications.some((n) => n.title.includes('بلاغ صيانة جديد')));
    r = await admin.post('/api/notifications/read');
    t('تعليم التنبيهات كمقروء', r.status === 200);
    r = await admin.get('/api/notifications');
    t('عدد غير المقروء صفر', r.body.unread === 0);
    r = await anon.get('/api/public/my-tickets?key=' + qrRequesterKey);
    t('متابعة طلب QR بمفتاحه', r.status === 200 && r.body.tickets.length === 1 && r.body.tickets[0].code === code);
    t('S1: لا تسريب لرمز التأكيد من مسار المتابعة العام',
      r.body.tickets.every((x) => x.confirm_token === undefined), r.body.tickets[0]);
    r = await anon.get('/api/public/my-tickets?phone=0100000000');
    t('S1: البحث برقم الهاتف مرفوض تماماً', r.status === 400, r.body);

    /* ---------- 10ج. حذف التذاكر (مدير فقط / جديد فقط) ---------- */
    section('10ج. حذف التذاكر');
    const genTicket = (await admin.get('/api/my-tickets')).body.tickets.find((x) => x.code === generalCode);
    r = await tech.del('/api/tickets/' + genTicket.id); t('الفني ممنوع من حذف الطلب → 403', r.status === 403);
    r = await reqstr.del('/api/tickets/' + genTicket.id); t('مقدم الطلب ممنوع من حذف الطلب → 403', r.status === 403);
    r = await admin.del('/api/tickets/1'); t('المدير لا يحذف طلباً خارج بند جديد → 400', r.status === 400);
    r = await admin.del('/api/tickets/' + genTicket.id); t('المدير يحذف طلباً جديداً', r.status === 200);
    r = await admin.get('/api/tickets?status=new'); t('الطلب المحذوف اختفى من القائمة', !r.body.tickets.some((x) => x.code === generalCode));

    /* ---------- 6ج. منتقي قطع المخزن في مودالي طلب القطعة والإغلاق ---------- */
    section('6ج. اختيار القطع من المخزن (واجهة الفني)');
    // تحضير صنف بمخزن عام + بلاغ جديد في حالة قيد التنفيذ
    r = await admin.post('/api/inventory', { name: 'ثرموستات ماكينة قهوة', part_code: 'TH-240', unit: 'عدد', quantity: 5, branch_id: 'general' });
    t('صنف المخزن للاختبار (كود TH-240)', r.status === 200, r.body);
    const thId = r.body.id;
    r = await admin.post('/api/tickets', { token: eqToken, symptoms: 'عطل في الثرموستات' });
    const pickTicketId = (await admin.get('/api/tickets')).body.tickets[0].id;
    await tech.post(`/api/tickets/${pickTicketId}/assign`, {});
    await tech.post(`/api/tickets/${pickTicketId}/start`, {});
    r = await admin.get(`/api/tickets/${pickTicketId}`);
    t('بلاغ الاختبار في حالة قيد التنفيذ', r.body.ticket.status === 'in_progress', r.body.ticket.status);

    let pickBrowser = null;
    try {
      const puppeteer = require('puppeteer');
      const executablePath = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        puppeteer.executablePath(),
      ].filter(Boolean).find((p) => fs.existsSync(p));
      if (!executablePath) throw new Error('لا يوجد Chrome/Edge محلي لتشغيل اختبار الواجهة');
      pickBrowser = await puppeteer.launch({ headless: true, executablePath,
        protocolTimeout: 180000, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
      // يختار أول اقتراح عبر نفس حدث mousedown الذي يستمع له المنتقي — دون اعتماد على إحداثيات
      // قد يحجبها إشعار notify المؤقت
      const chooseSuggestion = (pg, formSel) => pg.$eval(
        `${formSel} .part-suggestion:not(.empty)`,
        (el) => el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      );
      const submitForm = (pg, formSel) => pg.$eval(formSel, (el) =>
        el.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
      const clickEl = (pg, sel) => pg.$eval(sel, (el) => el.click());
      const toggleNewPart = (pg) => pg.$eval('[data-form="part"] [data-new-part-toggle]', (el) => {
        el.checked = true;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const setVal = (pg, sel, val) => pg.$eval(sel, (el, v) => {
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, val);
      const page = await pickBrowser.newPage();
      const uiErrors = [];
      page.on('pageerror', (err) => uiErrors.push(err.message));
      await page.goto(BASE0 + '/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-form="login"]');
      await page.type('[data-form="login"] [name="username"]', 'tech');
      await page.type('[data-form="login"] [name="pin"]', '111111');
      await page.click('[data-form="login"] button[type="submit"]');
      await page.waitForFunction(() => !!document.querySelector('tr[data-nav]') ||
        !!document.querySelector('[data-form="profile"]'), { timeout: 10000 });
      if (await page.$('[data-form="profile"]')) {
        await page.type('[data-form="profile"] [name="full_name"]', 'محمد فني');
        await page.type('[data-form="profile"] [name="phone"]', '01000000000');
        await page.click('[data-form="profile"] button[type="submit"]');
      }
      await page.goto(`${BASE0}/?page=ticket&id=${pickTicketId}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-act="part"]', { timeout: 10000 });

      /* --- طلب قطعة: اقتراحات المخزن --- */
      await clickEl(page, '[data-act="part"]');
      await page.waitForSelector('[data-form="part"] [data-part-name]');
      t('مودال طلب القطعة فيه checkbox القطعة الجديدة', !!(await page.$('[data-form="part"] [data-new-part-toggle]')));
      await page.type('[data-form="part"] [data-part-name]', 'ثيرمو');
      await page.waitForSelector('[data-form="part"] .part-suggestion:not(.empty)', { timeout: 8000 });
      const suggestionText = await page.$eval('[data-form="part"] .part-suggestion:not(.empty)', (el) => el.textContent);
      t('كتابة «ثيرمو» تعرض اقتراحاً من المخزن بالاسم والكود',
        suggestionText.includes('ثرموستات') && suggestionText.includes('TH-240'), suggestionText);

      /* --- منع النص الحر --- */
      await page.$eval('[data-form="part"] [data-part-name]', (el) => { el.value = ''; });
      await page.type('[data-form="part"] [data-part-name]', 'نص حر غير موجود');
      // القائمة المنسدلة للاقتراحات فوق زر الإرسال (z-index 60) — أبعد التركيز أولاً حتى تُخفى قبل النقر.
      await page.$eval('[data-form="part"] [data-part-name]', (el) => el.blur());
      await new Promise((r) => setTimeout(r, 200));
      // إرسال الحدث مباشرة حتى لا يحجب سحب الاقتراحات زر الإرسال في بعض التشغيلات
      await page.$eval('[data-form="part"]', (form) => form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })));
      r = await admin.get(`/api/tickets/${pickTicketId}`);
      t('النص الحر ممنوع — البلاغ بقي قيد التنفيذ', r.body.ticket.status === 'in_progress', r.body.ticket.status);
      let notifyText = '';
      try {
        await page.waitForFunction(() => document.body.innerText.includes('اختر قطعة من المخزن.'), { timeout: 3000 });
        notifyText = await page.evaluate(() => document.body.innerText);
      } catch (_) {}
      t('تظهر رسالة «اختر قطعة من المخزن.»', notifyText.includes('اختر قطعة من المخزن.'));
      if (!notifyText.includes('اختر قطعة من المخزن.')) {
        const diag = await page.evaluate(() => {
          const form = document.querySelector('[data-form="part"]');
          const name = form && form.querySelector('[data-part-name]');
          const sugg = form && form.querySelector('[data-suggestions]');
          return {
            form: !!form,
            name: name ? name.value : null,
            suggestionsHidden: sugg ? sugg.hidden : null,
            toasts: Array.from(document.body.children).filter((el) => el.style && el.style.zIndex === '40').map((el) => el.textContent),
            textTail: document.body.innerText.slice(-300),
          };
        });
        console.log('  🔎 diag: ' + JSON.stringify(diag));
      }
      // إزالة إشعار notify المؤقت حتى لا يحجب قائمة الاقتراحات عند النقر عليها
      await page.evaluate(() => {
        for (const el of document.querySelectorAll('body > div')) {
          if (el.style && (el.style.zIndex === '40' || el.style.zIndex === '200')) el.remove();
        }
      });

      /* --- اختيار من الاقتراحات ⇒ الكود التلقائي --- */
      await page.$eval('[data-form="part"] [data-part-name]', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.type('[data-form="part"] [data-part-name]', 'ثيرمو');
      await page.waitForSelector('[data-form="part"] .part-suggestion:not(.empty)', { timeout: 8000 });
      await chooseSuggestion(page, '[data-form="part"]');
      const autoCode = await page.$eval('[data-form="part"] [name="part_no"]', (el) => el.value);
      t('اختيار الاقتراح يملأ الكود تلقائياً', autoCode === 'TH-240', autoCode);
      const codeReadonly = await page.$eval('[data-form="part"] [data-code-view]', (el) => el.readOnly);
      t('حقل الكود للقراءة فقط', codeReadonly === true, codeReadonly);
      await submitForm(page, '[data-form="part"]');
      await page.waitForFunction(() => !document.querySelector('[data-form="part"]'), { timeout: 8000 });
      r = await admin.get('/api/purchase-requests');
      const pr = r.body.requests.find((x) => x.name === 'ثرموستات ماكينة قهوة');
      t('طلب القطعة اتبعت بالاسم والكود من المخزن', !!pr && pr.part_no === 'TH-240', pr);
      t('حالة البلاغ بانتظار قطعة', (await admin.get('/api/tickets/' + pickTicketId)).body.ticket.status === 'awaiting_part');

      /* --- استئناف ثم قطعة جديدة بالـ checkbox --- */
      // U2: الاستئناف يرجع إلى in_progress بنفس الفني — بلا إعادة إسناد/بدء
      await tech.post(`/api/tickets/${pickTicketId}/resume`, {});
      await page.goto(`${BASE0}/?page=ticket&id=${pickTicketId}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-act="part"]', { timeout: 10000 });
      await clickEl(page, '[data-act="part"]');
      await page.waitForSelector('[data-form="part"] [data-new-part-toggle]', { timeout: 8000 });
      await toggleNewPart(page);
      t('تفعيل checkbox يخفي الاقتراحات ويجعل الكود قابلاً للكتابة',
        await page.$eval('[data-form="part"] [data-code-view]', (el) => !el.readOnly));
      await setVal(page, '[data-form="part"] [data-part-name]', 'حزام جديد');
      await setVal(page, '[data-form="part"] [data-code-view]', 'NEW-1');
      await submitForm(page, '[data-form="part"]');
      await page.waitForFunction(() => !document.querySelector('[data-form="part"]'), { timeout: 8000 });
      r = await admin.get('/api/purchase-requests');
      const newPr = r.body.requests.find((x) => x.name === 'حزام جديد');
      t('القطعة الجديدة اتبعت باسم حر وكود اختياري', !!newPr && newPr.part_no === 'NEW-1', newPr);
      //قطعة جديدة بلا اسم لازم تتمنع
      // U2: الاستئناف يرجع إلى in_progress بنفس الفني — بلا إعادة إسناد/بدء
      await tech.post(`/api/tickets/${pickTicketId}/resume`, {});
      await page.goto(`${BASE0}/?page=ticket&id=${pickTicketId}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-act="part"]', { timeout: 10000 });
      await clickEl(page, '[data-act="part"]');
      await page.waitForSelector('[data-form="part"] [data-new-part-toggle]');
      await toggleNewPart(page);
      await submitForm(page, '[data-form="part"]');
      await new Promise((r2) => setTimeout(r2, 300));
      t('قطعة جديدة بلا اسم ممنوعة', !!(await page.$('[data-form="part"]')) &&
        (await page.evaluate(() => document.body.innerText)).includes('اسم القطعة الجديدة مطلوب.'));

      /* --- الإغلاق: اختيار من المخزن فقط --- */
      // U2: الاستئناف يرجع إلى in_progress بنفس الفني — بلا إعادة إسناد/بدء
      await tech.post(`/api/tickets/${pickTicketId}/resume`, {});
      await page.goto(`${BASE0}/?page=ticket&id=${pickTicketId}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-act="close"]', { timeout: 10000 });
      await clickEl(page, '[data-act="close"]');
      await page.waitForSelector('[data-form="close"] .part-row [data-part-name]');
      t('مودال الإغلاق مفيش فيه checkbox قطعة جديدة', !(await page.$('[data-form="close"] [data-new-part-toggle]')));
      await page.type('[data-form="close"] .part-row [data-part-name]', 'ثيرمو');
      await page.waitForSelector('[data-form="close"] .part-suggestion:not(.empty)', { timeout: 8000 });
      await chooseSuggestion(page, '[data-form="close"]');
      const closeCode = await page.$eval('[data-form="close"] [name="p_no"]', (el) => el.value);
      t('الإغلاق: الكود يُملأ تلقائياً', closeCode === 'TH-240', closeCode);
      await page.type('[data-form="close"] [name="resolution_note"]', 'تم تغيير الثرموستات');
      await submitForm(page, '[data-form="close"]');
      await page.waitForFunction(() => !document.querySelector('[data-form="close"]'), { timeout: 8000 });
      r = await admin.get('/api/tickets/' + pickTicketId);
      t('الإغلاق سجّل القطعة بالكود الصحيح',
        r.body.ticket.status === 'pending_confirmation' && r.body.ticket.parts.some((p) => p.name === 'ثرموستات ماكينة قهوة' && p.part_no === 'TH-240'),
        r.body.ticket.parts);
      t('واجهة الفني بلا أخطاء JavaScript', uiErrors.length === 0, uiErrors);

      /* --- صفحة الإحصائيات لدى المدير: كارت الإعدادات غير موجود --- */
      const ctx = await pickBrowser.createBrowserContext();
      const statsPage = await ctx.newPage();
      await statsPage.goto(BASE0 + '/', { waitUntil: 'domcontentloaded' });
      await statsPage.waitForSelector('[data-form="login"]', { timeout: 8000 });
      await statsPage.type('[data-form="login"] [name="username"]', 'admin');
      await statsPage.type('[data-form="login"] [name="pin"]', '1234');
      await statsPage.click('[data-form="login"] button[type="submit"]');
      await statsPage.waitForFunction(() => !!document.querySelector('a[href*="page=stats"]'), { timeout: 8000 });
      await statsPage.goto(BASE0 + '/?page=stats', { waitUntil: 'domcontentloaded' });
      await statsPage.waitForSelector('.stat .value', { timeout: 8000 });
      const statsDOM = await statsPage.evaluate(() => document.getElementById('app').innerText);
      t('صفحة الإحصائيات: كروت KPI وجداول الشهرية/المعدة/الفرع ظاهرة',
        statsDOM.includes('زمن التوقف') && statsDOM.includes('الشهرية') &&
        statsDOM.includes('حسب المعدة') && statsDOM.includes('حسب الفرع'));
      t('صفحة الإحصائيات: كارت «إعدادات الحساب» وحقوله غير موجودة في DOM',
        !statsDOM.includes('إعدادات الحساب') && !statsDOM.includes('ساعات العمل المخططة') &&
        !statsDOM.includes('عدد أيام العمل') && !(await statsPage.$('[data-form="oee"]')));

      /* --- زرار الرجوع: صفحة «بلاغ جديد» فقط، وعلى اليسار --- */
      for (const p of ['/?page=tickets', '/?page=stats', '/?page=inventory', '/?page=settings', '/t/track?code=MT-X']) {
        await statsPage.goto(BASE0 + p, { waitUntil: 'domcontentloaded' });
        await new Promise((r) => setTimeout(r, 120));
        t('لا زرار رجوع في ' + p, !(await statsPage.$('[data-act="back"]')));
      }
      await statsPage.goto(BASE0 + '/?page=tickets', { waitUntil: 'domcontentloaded' });
      await statsPage.waitForSelector('a[href*="page=new-request"]', { timeout: 8000 });
      await statsPage.click('a[href*="page=new-request"]');
      await statsPage.waitForSelector('[data-new-request-back]', { timeout: 8000 });
      const geo = await statsPage.evaluate(() => {
        const btn = document.querySelector('[data-new-request-back]').getBoundingClientRect();
        const h1 = document.querySelector('.public-head h1');
        const range = document.createRange();
        range.selectNodeContents(h1);
        const titleText = range.getBoundingClientRect();
        return { btnX: btn.x, titleTextX: titleText.x };
      });
      t('زرار رجوع «بلاغ جديد» يظهر على اليسار (x أقل من نص العنوان)', geo.btnX < geo.titleTextX, geo);
      await statsPage.click('[data-new-request-back]');
      await new Promise((r) => setTimeout(r, 350));
      t('الضغط على رجوع يرجع للصفحة السابقة بلا loop', statsPage.url().includes('page=tickets'), statsPage.url());
      await ctx.close();
    } catch (err) {
      t('اختبار منتقي القطع بالمتصفح', false, err.message);
    } finally {
      if (pickBrowser) await pickBrowser.close();
    }
    await admin.del(`/api/inventory/${thId}`);

    /* ---------- 10هـ/ز. مراجعة الوكيل 1: جلسة/PIN/CSRF وتحقق PUT ---------- */
    section('10هـ. S1/S2/S7: جلسة حيّة وسياسة PIN وCSRF');
    r = await admin.post('/api/users', { name: 'اختبار جلسة', username: 's1user', pin: '123456', role: 'technician', branch_id: 1 });
    t('S1: مستخدم اختبار للجلسة', r.status === 200, r.body);
    const s1Id = r.body.id;
    const s1a = new Client(BASE0);
    const s1b = new Client(BASE0);
    t('S1: دخول الجهاز أ', (await s1a.post('/api/auth/login', { username: 's1user', pin: '123456' })).status === 200);
    t('S1: دخول الجهاز ب', (await s1b.post('/api/auth/login', { username: 's1user', pin: '123456' })).status === 200);
    r = await admin.put(`/api/users/${s1Id}`, { role: 'requester' });
    t('S1: تخفيض دور المستخدم', r.status === 200);
    r = await s1a.get('/api/tickets');
    t('S1: جلسة قديمة بعد التخفيض → 403 فوراً', r.status === 403, r.body);
    r = await s1a.get('/api/auth/me');
    t('S1: /me يعكس الدور الجديد من DB', r.body.user && r.body.user.role === 'requester', r.body.user);
    r = await admin.put(`/api/users/${s1Id}`, { role: 'technician', active: false });
    t('S1: تعطيل الحساب', r.status === 200);
    r = await s1a.get('/api/tickets');
    t('S1: حساب معطّل → 401', r.status === 401, r.body);
    r = await s1a.get('/api/auth/me');
    t('S1: /me لا يعرض مستخدماً معطّلاً', r.body.user === null, r.body);
    r = await admin.put(`/api/users/${s1Id}`, { active: true });
    t('S1: إعادة تفعيل الحساب', r.status === 200);
    const s1c = new Client(BASE0);
    await s1c.post('/api/auth/login', { username: 's1user', pin: '123456' });
    r = await s1c.post('/api/me/change-pin', { current_pin: '123456', new_pin: '654321' });
    t('S2: تغيير PIN بطول 6 أحرف', r.status === 200, r.body);
    r = await s1b.get('/api/tickets');
    t('S1: الجهاز الآخر يفقد الجلسة بعد تغيير PIN → 401', r.status === 401, r.body);
    r = await admin.del(`/api/users/${s1Id}`);
    t('S1: حذف المستخدم', r.status === 200);
    r = await s1c.get('/api/tickets');
    t('S1: جلسة المستخدم المحذوف → 401', r.status === 401, r.body);

    const csrfCookie = Object.entries(admin.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    const csrfPost = (origin) => {
      const headers = { cookie: csrfCookie, 'content-type': 'application/json' };
      if (origin !== null) headers.origin = origin;
      return fetch(BASE0 + '/api/notifications/read', { method: 'POST', headers, body: '{}' });
    };
    t('S7: POST بكوOKIE بلا Origin → 403', (await csrfPost(null)).status === 403);
    t('S7: POST بنفس الأصل → 200', (await csrfPost(BASE0)).status === 200);
    t('S7: POST بـ Origin خارجي → 403', (await csrfPost('https://evil.example')).status === 403);

    section('10ز. S3: تحققات مسارات التعديل');
    const putInv = await admin.post('/api/inventory', { name: 'فحص PUT', quantity: 3 });
    const putInvId = putInv.body.id;
    r = await admin.put('/api/inventory/999999', { name: 'x', quantity: 1 });
    t('S3: PUT صنف غير موجود → 404', r.status === 404, r.body);
    r = await admin.put(`/api/inventory/${putInvId}`, { name: '', quantity: 1 });
    t('S3: PUT صنف باسم فاضي → 400', r.status === 400, r.body);
    r = await admin.put(`/api/inventory/${putInvId}`, { name: 'فحص PUT', quantity: 1, branch_id: 999999 });
    t('S3: PUT صنف بفرع غير موجود → 400', r.status === 400, r.body);
    r = await admin.put('/api/branches/999999', { name: 'x' });
    t('S3: PUT فرع غير موجود → 404', r.status === 404, r.body);
    r = await admin.put('/api/branches/1', { name: '' });
    t('S3: PUT فرع باسم فاضي → 400', r.status === 400, r.body);
    const dupBranch = await admin.post('/api/branches', { name: 'فرع تكرار', code: 'DUP1' });
    r = await admin.put('/api/branches/1', { name: 'كافيه النخيل', code: dupBranch.body.code });
    const keep1 = await admin.get('/api/branches');
    t('S3: PUT فرع بكود فرع آخر يُتجاهل (الكود ثابت) → 200 والكود لم يتغيّر',
      r.status === 200 && keep1.body.branches.find((b) => b.id === 1).code === 'BR-001', r.body);
    await admin.del(`/api/branches/${dupBranch.body.id}`);
    r = await admin.put('/api/equipment/999999', { name: 'x', branch_id: 1 });
    t('S3: PUT معدة غير موجودة → 404', r.status === 404, r.body);
    r = await admin.put(`/api/equipment/${eq.id}`, { name: '', branch_id: 1 });
    t('S3: PUT معدة باسم فاضي → 400', r.status === 400, r.body);
    r = await admin.put(`/api/equipment/${eq.id}`, { name: 'معدة', branch_id: 999999 });
    t('S3: PUT معدة بفرع غير موجود → 400', r.status === 400, r.body);
    await admin.del(`/api/inventory/${putInvId}`);

    /* ---------- 10د. حماية محاولات الدخول (S3) — بعد كل الدخولات ---------- */
    section('10د. قفل محاولات الدخول الفاشلة');
    const brute = new Client(BASE0);
    for (let i = 0; i < 5; i++) await brute.post('/api/auth/login', { username: 'ghost-' + i, pin: 'wrong' });
    r = await brute.post('/api/auth/login', { username: 'ghost-final', pin: 'wrong' });
    t('S3: بعد 5 فشل تُقفل المحاولات → 429', r.status === 429, r.body);

    await stopServer(real); real = null;

    /* ---------- 11. النسخة التجريبية ---------- */
    section('11. النسخة التجريبية');
    for (let i = 1; i <= 3; i++) {
      await runScript('seed-demo.js', { DEMO: '1', PORT: '3001', WHATSAPP_ENABLED: 'false' });
      t('تهيئة التجريبية للمرة ' + i, true);
    }
    demo = await startServer({ DEMO: '1', PORT: String(PORT1), WHATSAPP_ENABLED: 'false', BASE_URL: BASE1 }, PORT1);
    const d = new Client(BASE1);
    r = await d.post('/api/auth/login', { username: 'admin', pin: '1234' });
    t('دخول أدمن التجريبية', r.status === 200 && r.body.user.profile_complete === true);

    // كل الحسابات التجريبية الموثّقة يجب أن تعمل بعد البذر — مستقلة عن ADMIN_PIN في .env
    const demoCreds = [['admin', '1234'], ['tech', '1111'], ['tech2', '2222'], ['super', '6666'], ['reception', '3333'], ['expenses', '777777']];
    for (const [u, p] of demoCreds) {
      const c = new Client(BASE1);
      r = await c.post('/api/auth/login', { username: u, pin: p });
      t('تجريبية: دخول ' + u, r.status === 200, r.body);
    }

    // فحص حي للسيرفر التجريبي على المنفذ 3001 بعد الدخول
    const live = await d.getRaw('/api/purchase-requests/export.xlsx');
    const liveSheet = await exportedSheet(live.body);
    console.log(`  🔎 فحص حي 3001: أول 4 بايتات = [${[...live.body.subarray(0, 4)].join(', ')}] | ${live.ct}`);
    t('فحص حي: XLSX صالح على السيرفر التجريبي', live.status === 200 &&
      live.body[0] === 0x50 && live.body[1] === 0x4b && live.body[2] === 0x03 && live.body[3] === 0x04 &&
      liveSheet.rowCount >= 1, live.ct);

    r = await d.get('/api/my-tickets');
    t('بيانات مقدم الطلب ثابتة في التجريبية', r.status === 200);
    r = await d.get('/api/auth/me'); t('علم demo = true', r.body.demo === true);
    r = await d.get('/api/dashboard');
    t('بيانات التجريبية: 3 فروع / 10 معدات / 8 طلبات', r.body.totals.branches === 3 && r.body.totals.equipment === 10 && r.body.totals.all === 8);
    const st = Object.fromEntries(r.body.byStatus.map((x) => [x.status, x.n]));
    t('حالات التجريبية الأربع', st.new === 3 && st.awaiting_part === 1 && st.false_alarm === 1 && st.confirmed === 3, st);
    t('لوحة التحكم التجريبية: المطلوب شرائها (pending + approved)',
      Array.isArray(r.body.purchasePending) && r.body.purchasePending.length === 2 &&
      r.body.purchasePending.some((p) => p.status === 'pending') && r.body.purchasePending.some((p) => p.status === 'approved'),
      r.body.purchasePending);
    const pr = await d.get('/api/purchase-requests');
    t('طلبات شراء تجريبية (3)', pr.body.requests.length === 3 && pr.body.requests.some((x) => x.status === 'pending'), pr.body.requests.map((x) => x.status));
    const tk = await d.get('/api/tickets');
    const demoFirst = tk.body.tickets.find((x) => x.code.endsWith('-1200'));
    const demoLast = tk.body.tickets.find((x) => x.code.endsWith('-1207'));
    t('المعدة مطابقة للأعراض (بلاغ 1200)', demoFirst && demoFirst.equipment_name === 'ماكينة قهوة إسبريسو', demoFirst && demoFirst.equipment_name);
    t('المعدة مطابقة للأعراض (بلاغ 1207)', demoLast && demoLast.equipment_name === 'طاحونة قهوة', demoLast && demoLast.equipment_name);
    const dt = new Client(BASE1);
    r = await dt.post('/api/auth/login', { username: 'tech', pin: '1111' }); t('دخول الفني في التجريبية', r.status === 200);
    const dr = new Client(BASE1);
    r = await dr.post('/api/auth/login', { username: 'reception', pin: '3333' }); t('دخول مقدم الطلب في التجريبية', r.status === 200);

    /* ---------- 12. مشرف فني + جرد المخزن ---------- */
    section('12. مشرف فني وجرد المخزن');
    const sup = new Client(BASE1);
    r = await sup.post('/api/auth/login', { username: 'super', pin: '6666' });
    t('دخول المشرف الفني', r.status === 200 && r.body.user.role === 'supervisor', r.body.user?.role);
    r = await sup.get('/api/tickets'); t('المشرف يقدر يشوف التذاكر', r.status === 200);
    r = await sup.get('/api/inventory'); t('المشرف يقدر يفتح المخزن', r.status === 200);
    r = await sup.get('/api/dashboard'); t('المشرف ممنوع من لوحة التحكم → 403', r.status === 403);
    r = await sup.get('/api/tickets?status=confirmed'); t('المشرف ممنوع من فلتر تمت الصيانة → 403', r.status === 403);
    const inv = (await d.get('/api/inventory')).body.items;
    t('كود القطعة موجود في المخزن التجريبي', inv.length === 5 && inv.every((x) => x.part_code), inv.map((x) => x.part_code));
    r = await sup.post(`/api/inventory/${inv[0].id}/count`, { counted_quantity: 9 });
    t('المشرف يعتمد العدد المجرود', r.status === 200);
    r = await d.get('/api/inventory');
    t('العدد المجرود اتحفظ في النظام', r.body.items.find((x) => x.id === inv[0].id).counted_quantity === 9);
    r = await sup.post('/api/inventory/count-batch', { counts: inv.slice(0, 3).map((x, i) => ({ id: x.id, counted_quantity: i + 2 })) });
    t('اعتماد جماعي للأعداد بعد مراجعة الشيت', r.status === 200 && r.body.updated === 3, r.body);
    r = await dr.get('/api/inventory'); t('مقدم الطلب ممنوع من المخزن', r.status === 403);
    r = await sup.post('/api/purchase-requests', { inventory_id: inv[0].id, qty: -1 });
    t('S18: كمية سالبة في طلب المخزن → 400', r.status === 400, r.body);
    r = await sup.post('/api/purchase-requests', { inventory_id: inv[0].id, qty: 3 });
    t('المشرف يطلب صنف من المخزن', r.status === 200);
    const directPrId = r.body.id;
    r = await dr.post('/api/purchase-requests', { inventory_id: inv[0].id, qty: 1 });
    t('مقدم الطلب ممنوع من طلب الأصناف → 403', r.status === 403);
    const dt2 = new Client(BASE1);
    await dt2.post('/api/auth/login', { username: 'tech', pin: '1111' });
    r = await dt2.post('/api/purchase-requests', { inventory_id: inv[0].id, qty: 1 });
    t('الفني ممنوع من طلب الأصناف → 403', r.status === 403);
    r = await d.get('/api/purchase-requests');
    const directPr = r.body.requests.find((x) => x.id === directPrId);
    t('طلب المخزن ظهر في طلبات الشراء بدون تذكرة', !!directPr && directPr.ticket_id === null && directPr.name === inv[0].name && directPr.qty === 3);
    t('طلب المخزن المباشر: الفرع = مخزن في الـ GET', !!directPr && directPr.branch_name === 'مخزن', directPr && directPr.branch_name);
    r = await d.post(`/api/purchase-requests/${directPrId}/approve`);
    t('اعتماد طلب المخزن المباشر', r.status === 200);
    const directEx = await exportedSheet((await d.getRaw('/api/purchase-requests/export.xlsx')).body);
    let directExportBranch = null;
    directEx.eachRow((row, rowNumber) => {
      if (rowNumber > 1 && row.getCell(3).value === inv[0].name) directExportBranch = row.getCell(1).value;
    });
    t('طلب المخزن المباشر: عمود الفرع = مخزن في التصدير', directExportBranch === 'مخزن', directExportBranch);

    /* ---------- 12أ. توحيد PIN حساب مدير المصروفات ---------- */
    section('12أ. PIN حساب expenses من الـ seed مطابق لسياسة 6–128');
    const pinDb = new Database(path.join(DATA, 'demo.db'));
    const emSeed = pinDb.prepare("SELECT role, pin_hash FROM users WHERE username='expenses'").get();
    pinDb.close();
    t('الـ seed أنشأ حساب expenses بدور expenses_manager', !!emSeed && emSeed.role === 'expenses_manager', emSeed && emSeed.role);
    t('PIN المزروع 777777 (6 أحرف — سياسة validPin) وليس 7777',
      !!emSeed && '777777'.length >= 6 && bcrypt.compareSync('777777', emSeed.pin_hash) &&
      !bcrypt.compareSync('7777', emSeed.pin_hash));
    const emPinClient = new Client(BASE1);
    r = await emPinClient.post('/api/auth/login', { username: 'expenses', pin: '777777' });
    t('الدخول الحي بـ expenses/777777 → 200', r.status === 200 && r.body.user.role === 'expenses_manager', r.status);
    r = await emPinClient.post('/api/auth/login', { username: 'expenses', pin: '7777' });
    t('الدخول بـ 7777 (أقل من 6 أحرف) → 401', r.status === 401, r.status);

    /* ---------- 12ب. دور إدارة المصروفات ---------- */
    section('12ب. إدارة المصروفات: تنزيلات محصورة ومنع كل شيء آخر');
    const em = new Client(BASE1);
    r = await em.post('/api/auth/login', { username: 'expenses', pin: '777777' });
    t('دخول مدير المصروفات التجريبي (expenses/777777)', r.status === 200 && r.body.user.role === 'expenses_manager', r.body.user);
    r = await em.get('/api/auth/me');
    t('/api/auth/me يرجع الدور الجديد عادياً', r.status === 200 && r.body.user.role === 'expenses_manager', r.body.user);

    // تجهيز: جرد معتمد + مصروفان لنفس القطعة في فرعين مختلفين
    r = await d.post('/api/inventory', { name: 'قطعة تقرير المصروفات', part_code: 'EXP-77', unit: 'عدد', quantity: 40, branch_id: 'general' });
    t('تحضير صنف لاختبار الدور الجديد', r.status === 200, r.body);
    const expItemId = r.body.id;
    await d.post(`/api/inventory/${expItemId}/count`, { counted_quantity: 37 });
    await d.post(`/api/inventory/${expItemId}/issue`, { qty: 2, branch_id: 1 });
    await d.post(`/api/inventory/${expItemId}/issue`, { qty: 3, branch_id: 3 });

    r = await em.get('/api/inventory/count-review');
    t('قراءة الجرد المعتمد فقط (الرصيد القديم والجديد)', r.status === 200 &&
      r.body.items.some((x) => x.id === expItemId && Number(x.quantity) === 32 && Number(x.counted_quantity) === 37 && Number(x.before_quantity) === 40), r.body.items);
    r = await em.get('/api/inventory');
    t('مدير المصروفات ممنوع من قائمة المخزن الكاملة → 403', r.status === 403, r.body);

    const countRaw = await em.getRaw('/api/inventory/count-review/export.xlsx');
    const countSheet = await exportedSheet(countRaw.body);
    const countTxt = sheetText(countSheet);
    t('تنزيل شيت الجرد بعد الاعتماد: 200 + XLSX صالح', countRaw.status === 200 &&
      countRaw.ct.includes('spreadsheetml') && countRaw.body[0] === 0x50 && countRaw.body[1] === 0x4b, countRaw.ct);
    t('شيت الجرد فيه اسم القطعة والكود والرصيد قبل/بعد الجرد',
      countTxt.includes('قطعة تقرير المصروفات') && countTxt.includes('EXP-77') &&
      countTxt.includes('40') && countTxt.includes('37'), countTxt.slice(0, 300));

    const expRaw = await em.getRaw('/api/inventory/expenses/export.xlsx');
    const expSheet = await exportedSheet(expRaw.body);
    const expTxt = sheetText(expSheet);
    t('تنزيل تقرير مصروفات المخزن: 200 + XLSX صالح', expRaw.status === 200 &&
      expRaw.ct.includes('spreadsheetml') && expRaw.body[0] === 0x50, expRaw.ct);
    t('تقرير المصروفات فيه الأعمدة المطلوبة',
      ['اسم القطعة', 'كود القطعة', 'عدد المصروف', 'الفرع المصروف له', 'التاريخ', 'من قام بالصرف']
        .every((h) => expTxt.includes(h)), expTxt.slice(0, 300));
    const expRows = [];
    expSheet.eachRow((row, n) => {
      if (n > 1) expRows.push({
        name: row.getCell(1).value, code: row.getCell(2).value,
        qty: row.getCell(3).value, branch: row.getCell(4).value,
        date: row.getCell(5).value, by: row.getCell(6).value,
      });
    });
    const dupRows = expRows.filter((x) => x.code === 'EXP-77');
    t('نفس القطعة بفروع مختلفة تظهر كصفين (بدون تجميع ولا DISTINCT)',
      dupRows.length === 2 && dupRows.some((x) => Number(x.qty) === 2) &&
      dupRows.some((x) => Number(x.qty) === 3) && new Set(dupRows.map((x) => x.branch)).size === 2, dupRows);
    t('كل صف في التقرير فيه التاريخ ومن قام بالصرف',
      dupRows.every((x) => !!x.date && typeof x.by === 'string' && x.by.length > 0), dupRows);

    r = await em.get('/api/settings');
    t('الإعدادات متاحة للدور الجديد بلا بيانات واتساب', r.status === 200 &&
      !!r.body.settings.base_url && r.body.whatsapp === undefined &&
      r.body.settings.whatsapp_group === undefined, r.body);
    t('S22: إدارة المصروفات لا ترى أي جروب افتراضي (لا كارت واتساب)',
      r.body.settings.whatsapp_group === undefined && !('whatsapp_group' in r.body.settings), r.body.settings);
    r = await em.put('/api/settings', { base_url: 'http://evil.example' });
    t('تعديل الإعدادات ممنوع للدور الجديد → 403', r.status === 403, r.body);
    r = await em.put('/api/me/change-pin', { current_pin: '777777', new_pin: '888888' });
    t('تغيير الرقم السري عبر PUT متاح للدور الجديد', r.status === 200, r.body);
    r = await em.post('/api/me/change-pin', { current_pin: 'WrongPin', new_pin: '888888' });
    t('تغيير PIN بالرقم الحالي الخاطئ → 401', r.status === 401, r.body);
    // مُهم: نُرجع PIN الحساب التجريبي لقيمته الموثّقة حتى لا يتحرف demo.db الحي
    r = await em.put('/api/me/change-pin', { current_pin: '888888', new_pin: '777777' });
    t('إرجاع PIN حساب expenses إلى 777777', r.status === 200, r.body);
    const emVerify = new Client(BASE1);
    r = await emVerify.post('/api/auth/login', { username: 'expenses', pin: '777777' });
    t('تأكيد حي بعد الإرجاع: expenses/777777 → 200', r.status === 200 && r.body.user.role === 'expenses_manager', r.status);
    r = await emVerify.post('/api/auth/login', { username: 'expenses', pin: '888888' });
    t('تأكيد حي بعد الإرجاع: expenses/888888 → 401', r.status === 401, r.status);

    const forbidden = [
      ['GET', '/api/dashboard'], ['GET', '/api/stats/maintenance'], ['GET', '/api/tickets'],
      ['GET', '/api/inventory/issues'], ['POST', '/api/inventory'],
      ['POST', `/api/inventory/${expItemId}/count`], ['POST', '/api/inventory/count-batch'],
      ['GET', '/api/purchase-requests'], ['GET', '/api/users'], ['GET', '/api/branches'],
      ['GET', '/api/equipment'], ['GET', '/api/notifications'],
      ['GET', '/api/whatsapp/status'], ['GET', '/api/whatsapp/qr.png'],
      ['POST', '/api/whatsapp/reconnect'], ['POST', '/api/whatsapp/test'], ['GET', '/api/push/vapid-public-key'],
      ['POST', '/api/push/subscribe'],
    ];
    for (const [method, url] of forbidden) {
      r = await em.req(method, url);
      t(`${method} ${url} → 403 لمدير المصروفات`, r.status === 403, r.status);
    }
    r = await em.post(`/api/inventory/${expItemId}/issue`, { qty: 1, branch_id: 1 });
    t('محاولة صرف مباشرة → 403', r.status === 403, r.body);
    r = await em.post('/api/inventory/issues/1/return', { qty: 1 });
    t('محاولة مرتجع → 403', r.status === 403, r.body);
    const stockAfter = (await d.get('/api/inventory')).body.items.find((x) => x.id === expItemId).quantity;
    t('بعد محاولات الاختراق الرصيد لم يتغير (32 = المجرود 37 - صرف 2 - صرف 3)', Number(stockAfter) === 32, stockAfter);
    await d.del(`/api/inventory/${expItemId}`);

    /* ---------- 13. واجهة: مودال الإسناد ولوحة إدارة المدير ---------- */
    section('13. A1/A2 واجهة: تسند إلى + إدارة البلاغ');
    let a1Browser = null;
    let a1Server = null;
    try {
      // القسم_deep يعمل بعد إيقاف السيرفر الحقيقي الأصلي — نشغّل نسخة نظيفة على نفس المنفذ
      a1Server = await startServer({ DEMO: '0', PORT: String(PORT0), DB_PATH: REAL_DB, WHATSAPP_ENABLED: 'false',
        CREATE_DEFAULT_ADMIN: 'true', ALLOW_DEFAULT_ADMIN_PIN: 'true' }, PORT0);
      const admin = new Client(BASE0);
      await admin.post('/api/auth/login', { username: 'admin', pin: '1234' });
      const puppeteer = require('puppeteer');
      const exe = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        puppeteer.executablePath(),
      ].filter(Boolean).find((p) => fs.existsSync(p));
      if (!exe) throw new Error('لا يوجد Chrome/Edge محلي لاختبار واجهة A1/A2');
      a1Browser = await puppeteer.launch({ headless: true, executablePath: exe,
        protocolTimeout: 180000, args: ['--no-sandbox', '--disable-dev-shm-usage'] });

      const mkTicket = async () => {
        const made = await admin.post('/api/tickets', { symptoms: '[A1-UI] فحص المودال', general_cause: 'أخرى', branch_id: branch1Id });
        const list = await admin.get('/api/tickets');
        return (list.body.tickets || []).find((x) => x.code === made.body.code);
      };
      const adminId = (await admin.get('/api/auth/me')).body.user.id;
      const techId = (await admin.get('/api/users')).body.users.find((u) => u.username === 'tech').id;

      const p = await a1Browser.newPage();
      await p.goto(BASE0 + '/', { waitUntil: 'domcontentloaded' });
      await p.type('[data-form=login] [name=username]', 'admin');
      await p.type('[data-form=login] [name=pin]', '1234');
      await p.click('[data-form=login] button[type=submit]');
      await p.waitForSelector('.layout', { timeout: 10000 });
      await p.goto(BASE0 + '/?page=inventory', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-inv-search]', { timeout: 10000 });
      t('R1: المدير يرى زرار طباعة شيت المخزن', !!(await p.$('[data-act=print-sheet]')));
      const issueHeaders = await p.$$eval('thead th', (hs) => hs.map((x) => x.textContent.trim()));
      t('I1: عمود صرف قبل طلب وإجراءات عند المدير',
        issueHeaders.indexOf('صرف') >= 0 && issueHeaders.indexOf('صرف') < issueHeaders.indexOf('طلب') &&
        issueHeaders.indexOf('صرف') < issueHeaders.indexOf('إجراءات'), issueHeaders);
      const issueItemId = (await admin.post('/api/inventory', {
        name: 'صنف صرف اختبار', part_code: 'ISS-TEST', unit: 'عدد', quantity: 5, branch_id: branch1Id,
      })).body.id;
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-inv-search]', { timeout: 10000 });
      t('I1: المدير يرى تعديل/حذف المخزن', !!(await p.$('[data-act=inv-edit]')) && !!(await p.$('[data-act=inv-del]')));
      const a1Ticket = await mkTicket();
      await p.goto(BASE0 + '/?page=ticket&id=' + a1Ticket.id, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-act=manager-start]', { timeout: 10000 });
      await p.click('[data-act=manager-start]');
      await p.waitForSelector('[data-form=assign-start]', { timeout: 10000 });
      const opts = await p.$$eval('[data-form=assign-start] select[name=assigned_to] option',
        (os) => os.map((o) => ({ v: o.value, t: o.textContent, disabled: o.disabled })));
      const defaultVal = await p.$eval('[data-form=assign-start] select[name=assigned_to]', (s) => s.value);
      const managerOpt = opts.find((o) => o.t.includes('مدير الصيانة'));
      t('A1: الافتراضي فارغ — لا إسناد تلقائي', defaultVal === '' && opts[0].v === '');
      t('A1: مدير الصيانة ظاهر ومفعّل في القائمة', !!managerOpt && !managerOpt.disabled, managerOpt);
      t('A2: المدير يرى لوحة إدارة البلاغ', !!(await p.$('[data-form=ticket-manage]')));
      await p.click('[data-form=assign-start] button[type=submit]');
      await new Promise((r) => setTimeout(r, 250));
      const noPickErr = await p.$eval('#assignStartErr', (e) => e.textContent).catch(() => '');
      t('A1: بدون اختيار تظهر رسالة ومنع الإسناد', noPickErr.includes('اختر الفني'), noPickErr);
      await p.select('[data-form=assign-start] select[name=assigned_to]', String(adminId));
      await p.click('[data-form=assign-start] button[type=submit]');
      await p.waitForFunction(() => !document.querySelector('[data-form=assign-start]') &&
        document.querySelector('[data-form=ticket-manage] select[name=status]')?.value === 'in_progress', { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 300));
      const afterStart = await admin.get('/api/tickets/' + a1Ticket.id);
      t('A1: إسناد صريح للمدير + الحالة in_progress',
        afterStart.body.ticket.status === 'in_progress' && String(afterStart.body.ticket.assigned_to) === String(adminId),
        afterStart.body.ticket);
      await p.select('[data-form=ticket-manage] select[name=status]', 'confirmed');
      await p.select('[data-form=ticket-manage] select[name=assigned_to]', String(techId));
      await p.click('[data-form=ticket-manage] button[type=submit]');
      await new Promise((r) => setTimeout(r, 900));
      const afterManage = await admin.get('/api/tickets/' + a1Ticket.id);
      t('A2: المدير يغيّر الحالة confirmed ويعيد الإسناد',
        afterManage.body.ticket.status === 'confirmed' && String(afterManage.body.ticket.assigned_to) === String(techId),
        afterManage.body.ticket);

      await p.goto(BASE0 + '/?page=inventory', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('.inv-toolbar-actions', { timeout: 10000 });
      const toolbar = await p.$$eval('.inv-toolbar-actions button', (bs) => bs.map((b) =>
        ({ cls: b.className, h: Math.round(b.getBoundingClientRect().height) })));
      t('S1: كل أزرار شريط المخزن نفس الستايل والارتفاع',
        toolbar.length >= 3 && new Set(toolbar.map((x) => x.cls)).size === 1 &&
        new Set(toolbar.map((x) => x.h)).size === 1, toolbar);
      const tableHeights = await p.$$eval('tbody button', (bs) => bs.map((b) => b.offsetHeight));
      t('S2: كل أزرار الجدول نفس الارتفاع', tableHeights.length > 2 && new Set(tableHeights).size === 1, tableHeights);
      t('I2: المدير يرى سجل المصروفات والمرتجع',
        !!(await p.$('[data-act=issue-log]')) && !!(await p.$('[data-act=return-item]')));
      const logItemId = (await admin.post('/api/inventory', {
        name: 'صنف سجل اختبار', part_code: 'LOG-TEST', unit: 'عدد', quantity: 2, branch_id: branch1Id,
      })).body.id;
      await admin.post('/api/inventory/' + logItemId + '/issue', { qty: 1, branch_id: branch1Id });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-act=issue-log]', { timeout: 10000 });
      await p.click('[data-act=issue-log]');
      await p.waitForSelector('#issueLogBox table', { timeout: 10000 });
      const logHeaders = await p.$$eval('#issueLogBox th', (hs) => hs.map((x) => x.textContent.trim()));
      t('I2: جدول السجل فيه الصنف والكمية والفرع ومن قام بالصرف',
        ['الصنف', 'الكمية', 'الفرع', 'قام بالصرف', 'التاريخ'].every((x) => logHeaders.includes(x)), logHeaders);
      await p.select('#logYear', String(new Date().getFullYear() - 2));
      await p.waitForFunction(() => document.getElementById('issueLogBox')?.textContent.includes('لا توجد مصروفات'), { timeout: 10000 });
      t('I2: فلتر السنة يعيد تحميل السجل برسالة فارغة', true);
      await p.evaluate(() => closeModal());

      const pSup = await a1Browser.newPage();
      await pSup.goto(BASE0 + '/', { waitUntil: 'domcontentloaded' });
      await pSup.evaluate(async () => {
        if (!document.querySelector('[data-form=login]')) await handleAction('logout', { dataset: {} });
      });
      await pSup.waitForSelector('[data-form=login]', { timeout: 10000 });
      await pSup.type('[data-form=login] [name=username]', 'sup');
      await pSup.type('[data-form=login] [name=pin]', '888888');
      await pSup.click('[data-form=login] button[type=submit]');
      await pSup.waitForSelector('.layout, [data-form=profile]', { timeout: 10000 });
      if (await pSup.$('[data-form=profile]')) {
        await pSup.type('[data-form=profile] [name=full_name]', 'مشرف اختبار');
        await pSup.type('[data-form=profile] [name=phone]', '01111111111');
        await pSup.click('[data-form=profile] button[type=submit]');
        await pSup.waitForSelector('.layout', { timeout: 10000 });
      }
      await pSup.goto(BASE0 + '/?page=inventory', { waitUntil: 'domcontentloaded' });
      await pSup.waitForSelector('[data-inv-search]', { timeout: 10000 });
      t('R1: المشرف يرى زرار طباعة شيت المخزن', !!(await pSup.$('[data-act=print-sheet]')));
      t('I1: المشرف يرى صرف ولا يرى تعديل/حذف',
        !!(await pSup.$('[data-act=issue-item]')) && !(await pSup.$('[data-act=inv-edit]')) &&
        !(await pSup.$('[data-act=inv-del]')));
      t('I2: المشرف يرى سجل المصروفات والمرتجع',
        !!(await pSup.$('[data-act=issue-log]')) && !!(await pSup.$('[data-act=return-item]')));
      const supTicket = await mkTicket();
      await pSup.goto(BASE0 + '/?page=ticket&id=' + supTicket.id, { waitUntil: 'domcontentloaded' });
      await pSup.waitForSelector('[data-act=manager-start]', { timeout: 10000 });
      t('A2: المشرف لا يرى لوحة إدارة البلاغ', !(await pSup.$('[data-form=ticket-manage]')));
      await pSup.evaluate(() => document.querySelector('[data-act=manager-start]').click());
      await pSup.waitForSelector('[data-form=assign-start]', { timeout: 15000 });
      const supOpts = await pSup.$$eval('[data-form=assign-start] select[name=assigned_to] option',
        (os) => os.map((o) => o.textContent));
      t('A1-sup: قائمة المشرف لا تحتوي مدير الصيانة', !supOpts.some((x) => x.includes('مدير الصيانة')), supOpts);

      const pTech = await a1Browser.newPage();
      await pTech.goto(BASE0 + '/', { waitUntil: 'domcontentloaded' });
      await pTech.evaluate(async () => {
        if (!document.querySelector('[data-form=login]')) await handleAction('logout', { dataset: {} });
      });
      await pTech.waitForSelector('[data-form=login]', { timeout: 10000 });
      await pTech.type('[data-form=login] [name=username]', 'tech');
      await pTech.type('[data-form=login] [name=pin]', '111111');
      await pTech.click('[data-form=login] button[type=submit]');
      await pTech.waitForSelector('.layout, [data-form=profile]', { timeout: 10000 });
      if (await pTech.$('[data-form=profile]')) {
        await pTech.type('[data-form=profile] [name=full_name]', 'فني اختبار');
        await pTech.type('[data-form=profile] [name=phone]', '01222222222');
        await pTech.click('[data-form=profile] button[type=submit]');
        await pTech.waitForSelector('.layout', { timeout: 10000 });
      }
      await pTech.goto(BASE0 + '/?page=inventory', { waitUntil: 'domcontentloaded' });
      await pTech.waitForSelector('[data-inv-search]', { timeout: 10000 });
      t('R1: الفني لا يرى زرار طباعة شيت المخزن', !(await pTech.$('[data-act=print-sheet]')));
      const guard = await pTech.evaluate(async () => {
        window.__printed = false;
        const orig = window.print; window.print = () => { window.__printed = true; };
        const origNotify = window.notify; let msg = '';
        window.notify = (m) => { msg = m; };
        await handleAction('print-sheet', { dataset: {} });
        window.print = orig; window.notify = origNotify;
        return { msg, printed: window.__printed, sheet: !!document.getElementById('printOnly') };
      });
      t('R1: منع الاستدعاء المباشر من Console للفني',
        !guard.printed && !guard.sheet && guard.msg.includes('ليست لديك صلاحية'), guard);
      t('I1: الفني يرى صرف ولا يرى تعديل/حذف أو طلب',
        !!(await pTech.$('[data-act=issue-item]')) && !(await pTech.$('[data-act=inv-edit]')) &&
        !(await pTech.$('[data-act=inv-del]')) && !(await pTech.$('[data-act=req-item]')));
      t('I2/S1: الفني لا يرى سجل المصروفات ولا المرتجع',
        !(await pTech.$('[data-act=issue-log]')) && !(await pTech.$('[data-act=return-item]')));
      // إزالة إشعار الحارس حتى لا يحجب زرار تأكيد الصرف
      await pTech.evaluate(() => Array.from(document.querySelectorAll('body > div'))
        .forEach((d) => { if (d.style && d.style.position === 'fixed') d.remove(); }));
      await pTech.click('[data-act=issue-item][data-id="' + issueItemId + '"]');
      await pTech.waitForSelector('[data-form=issue-item]', { timeout: 10000 });
      const issueFields = await pTech.$$eval('[data-form=issue-item] [name]', (es) => es.map((e) => e.name));
      t('I1: مودال الصرف فيه الكمية والفرع والملاحظات',
        ['qty', 'branch_id', 'notes'].every((n) => issueFields.includes(n)), issueFields);
      await pTech.$eval('[data-form=issue-item] [name=qty]', (e) => { e.value = '99'; });
      await pTech.evaluate(() => document.querySelector('[data-form=issue-item]')
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
      await new Promise((r) => setTimeout(r, 200));
      const overErr = await pTech.$eval('#issueErr', (e) => e.textContent).catch(() => '');
      t('I1: كمية أكبر من الرصيد ممنوعة', overErr.includes('أكبر من الرصيد'), overErr);
      await pTech.$eval('[data-form=issue-item] [name=qty]', (e) => { e.value = '2'; });
      await pTech.select('[data-form=issue-item] [name=branch_id]', String(branch1Id));
      await pTech.evaluate(() => document.querySelector('[data-form=issue-item]')
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
      await new Promise((r) => setTimeout(r, 900));
      const afterIssue = await admin.get('/api/inventory');
      const iss = afterIssue.body.items.find((x) => x.id === issueItemId);
      const issueDebug = await pTech.evaluate(() => ({
        err: document.getElementById('issueErr')?.textContent || '',
        modalOpen: !!document.querySelector('[data-form=issue-item]'),
        qty: document.querySelector('[data-form=issue-item] [name=qty]')?.value,
        branch: document.querySelector('[data-form=issue-item] [name=branch_id]')?.value,
      }));
      t('I1: صرف الفني نجح وخصم الرصيد', iss && Number(iss.quantity) === 3,
        { stock: iss && iss.quantity, issueDebug });

      // I2: مرتجع من دور المدير بعد صرف الفني — صفحة معزولة لتجنّب تضارب الجلسات
      const retCtx = await a1Browser.createBrowserContext();
      const pRet = await retCtx.newPage();
      await pRet.goto(BASE0 + '/', { waitUntil: 'domcontentloaded' });
      await pRet.type('[data-form=login] [name=username]', 'admin');
      await pRet.type('[data-form=login] [name=pin]', '1234');
      await pRet.click('[data-form=login] button[type=submit]');
      await pRet.waitForSelector('.layout', { timeout: 10000 });
      await pRet.goto(BASE0 + '/?page=inventory', { waitUntil: 'domcontentloaded' });
      await pRet.waitForSelector('[data-act=return-item][data-id="' + issueItemId + '"]', { timeout: 10000 });
      await pRet.click('[data-act=return-item][data-id="' + issueItemId + '"]');
      await pRet.waitForSelector('[data-form=issue-return]', { timeout: 10000 });
      const returnFields = await pRet.$$eval('[data-form=issue-return] [name]', (es) => es.map((e) => e.name));
      t('I2: مودال المرتجع فيه أمر الصرف والكمية والملاحظات',
        ['issue_id', 'qty', 'notes'].every((n) => returnFields.includes(n)), returnFields);
      const nowD = new Date();
      const curMonth = String(nowD.getMonth() + 1), curYear = String(nowD.getFullYear());
      const monthIssues = await admin.get('/api/inventory/issues?item=' + issueItemId +
        '&month=' + curMonth + '&year=' + curYear);
      const expected = (monthIssues.body.issues || []).filter((x) => Number(x.qty) > Number(x.returned_qty || 0)).length;
      const optionCount = await pRet.$$eval('[data-form=issue-return] [name=issue_id] option', (os) => os.length);
      t('R2: مودال المرتجع يعرض مصروفات الشهر الحالي فقط', optionCount === expected,
        { optionCount, expected });
      await pRet.$eval('[data-form=issue-return] [name=qty]', (e) => { e.value = '1'; });
      await pRet.evaluate(() => document.querySelector('[data-form=issue-return]')
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
      await new Promise((r) => setTimeout(r, 900));
      const afterReturn = await admin.get('/api/inventory');
      const returned = afterReturn.body.items.find((x) => x.id === issueItemId);
      t('I2: المرتجع رجع للرصيد', returned && Number(returned.quantity) === 4, returned && returned.quantity);
      const retLog = await admin.get('/api/inventory/issues?item=' + issueItemId);
      t('I2: المرتجع مسجّل في السجل', (retLog.body.issues || []).some((x) => Number(x.returned_qty) > 0));
      await retCtx.close();
      const techTicket = await mkTicket();
      await pTech.goto(BASE0 + '/?page=ticket&id=' + techTicket.id, { waitUntil: 'domcontentloaded' });
      await pTech.waitForSelector('[data-act=assign]', { timeout: 10000 });
      t('A1: الفني لا يرى مودال الإسناد', !(await pTech.$('[data-act=manager-start]')));
      t('A2: الفني لا يرى لوحة إدارة البلاغ', !(await pTech.$('[data-form=ticket-manage]')));
    } catch (err) {
      t('A1/A2 واجهة', false, err.message);
    } finally {
      if (a1Browser) await a1Browser.close();
      await stopServer(a1Server);
    }

    await stopServer(demo); demo = null;

    /* ---------- 11. الإدخال الجماعي الجديد وتصدير إكسيل المعدات ---------- */
    section('11. الإدخال الجماعي الجديد وتصدير إكسيل المعدات');
    // قسم معزول تماماً: منفذ وقاعدة بيانات خاصّان لتجنّب تضارب الأقسام الأخرى
    const EQ_DB = path.join(os.tmpdir(), `maint-equipment-${process.pid}-${Date.now()}.db`);
    const EQ_PORT = PORT1 + 1;
    const EQ_BASE = `http://127.0.0.1:${EQ_PORT}`;
    const eqServer = await startServer({
      DEMO: '0', PORT: String(EQ_PORT), DB_PATH: EQ_DB, WHATSAPP_ENABLED: 'false',
      CREATE_DEFAULT_ADMIN: 'true', ALLOW_DEFAULT_ADMIN_PIN: 'true',
    }, EQ_PORT);
    const eqAdmin = new Client(EQ_BASE);
    const eqAnon = new Client(EQ_BASE);
    const eqTech = new Client(EQ_BASE);
    const eqLogin = await eqAdmin.post('/api/auth/login', { username: 'admin', pin: '1234' });
    t('تسجيل دخول المدير للقسم الجديد', eqLogin.status === 200 && eqLogin.body.user.role === 'manager', eqLogin.body);
    const branchAName = 'كافيه النخيل - التحرير', branchBName = 'فرع التصدير';
    const brA = await eqAdmin.post('/api/branches', { name: branchAName, code: 'C1', address: 'التحرير' });
    const brB = await eqAdmin.post('/api/branches', { name: branchBName, code: 'EX', address: 'القاهرة' });
    const branchAId = brA.body.id, branchBId = brB.body.id;
    t('تهيئة فرعين مستقلين للاختبار', brA.status === 200 && brB.status === 200 && !!branchAId && !!branchBId,
      { brA: brA.body, brB: brB.body });
    await eqAdmin.post('/api/users', { name: 'فني القسم', username: 'eqtech', pin: '123456', role: 'technician', branch_id: branchAId });
    await eqTech.post('/api/auth/login', { username: 'eqtech', pin: '123456' });
    const equipHeaders = ['كود الأصل', 'اسم المعدة', 'الموديل', 'الرقم التسلسلي', 'الموقع'];
    let bulk = await eqAdmin.post('/api/equipment/bulk', {
      branch_id: branchAId,
      items: [
        { name: 'ماكينة اختبار جماعي', model: 'M-100', serial: 'SN-100', location: 'البار' },
        { name: 'ثلاجة اختبار جماعي', model: 'F-200', serial: 'SN-200', location: 'المخزن' },
      ],
    });
    t('استيراد جماعي بالصيغة الجديدة يرجع created/codes',
      bulk.status === 200 && bulk.body.created === 2 && Array.isArray(bulk.body.codes) && bulk.body.codes.length === 2, bulk.body);
    const generatedCodes = bulk.body.codes || [];
    t('أكواد الأصل تُولَّد تلقائياً بصيغة قابلة للتتبّع وبلا تكرار',
      generatedCodes.length === 2 && generatedCodes.every((c) => /^AST-BR\d{3}-\d{3}$/.test(c)) &&
      new Set(generatedCodes).size === 2, generatedCodes);
    const eqList = await eqAdmin.get(`/api/equipment?branch=${branchAId}`);
    t('المعدات أُضيفت للفرع المختار بأكوادها المولّدة',
      ['ماكينة اختبار جماعي', 'ثلاجة اختبار جماعي'].every((n) => eqList.body.equipment.some((e) =>
        e.name === n && generatedCodes.includes(e.asset_code) && e.model && e.serial)), eqList.body.equipment);
    t('الصيغة القديمة (rows) ما زالت تعمل',
      (await eqAdmin.post('/api/equipment/bulk', {
        branch_id: branchAId, rows: [['معدة قديمة', 'OLD', 'S-OLD', 'AST-OLD-1', 'مخزن']],
      })).body.added === 1);
    t('items كنص → 400 (لا سقوط لصيغة CSV القديمة)',
      (await eqAdmin.post('/api/equipment/bulk', { branch_id: branchAId, items: 'x' })).status === 400);
    t('items ككائن → 400',
      (await eqAdmin.post('/api/equipment/bulk', { branch_id: branchAId, items: { name: 'x' } })).status === 400);
    t('استيراد لفرع غير موجود → 404',
      (await eqAdmin.post('/api/equipment/bulk', { branch_id: 999999, items: [{ name: 'x' }] })).status === 404);
    t('items فارغ أو ليس مصفوفة → 400',
      (await eqAdmin.post('/api/equipment/bulk', { branch_id: branchAId, items: [] })).status === 400 &&
      (await eqAdmin.post('/api/equipment/bulk', { branch_id: branchAId, items: 'x' })).status === 400);
    t('معدة بلا اسم → 400',
      (await eqAdmin.post('/api/equipment/bulk', { branch_id: branchAId, items: [{ model: 'M' }, { name: 'اسم' }] })).status === 400);
    t('سقف 200 صف → 400',
      (await eqAdmin.post('/api/equipment/bulk', {
        branch_id: branchAId, items: Array.from({ length: 201 }, () => ({ name: 'معدة' })),
      })).status === 400);
    t('استيراد جماعي بدون دخول → 401',
      (await eqAnon.post('/api/equipment/bulk', { branch_id: branchAId, items: [{ name: 'x' }] })).status === 401);

    const generalBulk = await eqAdmin.post('/api/equipment/bulk', {
      branch_id: 'general',
      items: [{ name: 'معدة عامة', model: 'GEN-1', serial: 'GEN-S1', location: 'مخزن عام' }],
    });
    t('الخيار «عام» ينشئ معدة بلا فرع وكود خاص',
      generalBulk.status === 200 && generalBulk.body.created === 1 &&
      /^AST-GEN-\d{3}$/.test((generalBulk.body.codes || [])[0] || ''), generalBulk.body);
    const generalList = await eqAdmin.get('/api/equipment?branch=general');
    const generalEq = (generalList.body.equipment || []).find((e) => e.name === 'معدة عامة');
    t('المعدة العامة تُعرض في فلتر «عام» باسم فرع عام',
      !!generalEq && generalEq.branch_id === null && generalEq.branch_name === 'عام', generalList.body.equipment);
    t('branch_id = null أو فاضٍ مقبول أيضاً كصنف عام',
      (await eqAdmin.post('/api/equipment/bulk', { branch_id: null, items: [{ name: 'عامة 2' }] })).status === 200 &&
      (await eqAdmin.post('/api/equipment/bulk', { branch_id: '', items: [{ name: 'عامة 3' }] })).status === 200);
    const generalPublic = await eqAnon.get('/api/public/equipment/' + generalEq.qr_token);
    t('ملصق QR للمعدة العامة يعمل',
      generalPublic.status === 200 && generalPublic.body.equipment.branch_name === 'عام', generalPublic.body);
    const pubGeneralList = await eqAnon.get('/api/public/equipment?branch=general');
    t('فلتر المعدات العامة في المسار العام يرجع المعدات بلا فرع',
      (pubGeneralList.body.equipment || []).some((e) => e.name === 'معدة عامة'), pubGeneralList.body);
    const generalTicketBad = await eqAdmin.post('/api/tickets', {
      token: generalEq.qr_token, symptoms: 'عطل في المعدة العامة',
    });
    t('بلاغ بمعدة عامة بلا فرع → 400 صريحة (لا NOT NULL في tickets)',
      generalTicketBad.status === 400 && String(generalTicketBad.body.error).includes('عامة'), generalTicketBad.body);
    const generalTicketOk = await eqAdmin.post('/api/tickets', {
      token: generalEq.qr_token, branch_id: branchAId, symptoms: 'عطل في المعدة العامة',
    });
    t('بلاغ بمعدة عامة مع فرع صالح → 200',
      generalTicketOk.status === 200 && !!generalTicketOk.body.code, generalTicketOk.body);
    t('السيرفر ما زال حيّاً بعد محاولتي البلاغ العام',
      (await eqAdmin.get('/api/auth/me')).status === 200 && (await eqAdmin.get('/api/equipment')).status === 200);

    await eqAdmin.post('/api/equipment/bulk', {
      branch_id: branchBId,
      items: [{ name: 'معدة التصدير', model: 'EX-1', serial: 'EX-S1', location: 'الصالة' }],
    });
    t('تصدير الإكسيل يحتاج صلاحية المدير (401/403)',
      (await eqAnon.getRaw('/api/equipment/export.xlsx')).status === 401 &&
      (await eqTech.getRaw('/api/equipment/export.xlsx')).status === 403);
    const exEq = await eqAdmin.getRaw('/api/equipment/export.xlsx');
    t('تصدير المعدات: XLSX بترويسة OOXML واسم ملف صحيح',
      exEq.status === 200 &&
      exEq.ct.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') &&
      exEq.cd.includes('attachment') && exEq.cd.includes('filename="equipment.xlsx"'),
      { status: exEq.status, ct: exEq.ct, cd: exEq.cd });
    const eqPk = [...exEq.body.subarray(0, 4)];
    t('توقيع ZIP/PK في أول 4 بايتات', eqPk.join(',') === '80,75,3,4', eqPk);
    const eqSheet = await exportedSheet(exEq.body);
    const rowVals = (n) => eqSheet.getRow(n).values.slice(1).map((v) => v == null ? '' : String(v));
    t('اسم الشيت المعدات واتجاه RTL',
      eqSheet.name === 'المعدات' && !!eqSheet.views && !!eqSheet.views[0] && eqSheet.views[0].rightToLeft === true,
      { name: eqSheet.name, views: eqSheet.views });
    const branchHeads = [];
    eqSheet.eachRow((row, n) => {
      const first = rowVals(n)[0];
      if (first === branchAName || first === branchBName)
        branchHeads.push({ n, label: first, font: row.getCell(1).font, fill: row.getCell(1).fill });
    });
    t('صف هيدر لكل فرع باسمه وخط بارز وخلفية مميزة',
      branchHeads.length === 2 && branchHeads.every((h) => h.font.bold === true && h.font.size === 14 &&
        /1F4E79/i.test(h.fill.fgColor.argb)),
      branchHeads.map((h) => ({ n: h.n, label: h.label })));
    t('صف عناوين الأعمدة يتكرر بعد كل هيدر فرع',
      branchHeads.length === 2 && branchHeads.every((h) =>
        JSON.stringify(rowVals(h.n + 1)) === JSON.stringify(equipHeaders)),
      branchHeads.map((h) => rowVals(h.n + 1)));
    const groupOf = (name) => {
      let current = null;
      const found = [];
      for (let n = 1; n <= eqSheet.rowCount; n++) {
        if (branchHeads.some((h) => h.n === n)) { current = rowVals(n)[0]; continue; }
        if (rowVals(n).includes(name)) found.push(current);
      }
      return found;
    };
    t('التصدير يجمع كل معدات الفرع تحت هيدر فرعه',
      groupOf('ماكينة اختبار جماعي').every((g) => g === branchAName) &&
      groupOf('ثلاجة اختبار جماعي').every((g) => g === branchAName) &&
      groupOf('معدة التصدير').every((g) => g === branchBName),
      { a: groupOf('ماكينة اختبار جماعي'), b: groupOf('معدة التصدير') });
    t('الأكواد المولّدة مكتوبة في عمود كود الأصل',
      generatedCodes.every((c) => {
        for (let n = 1; n <= eqSheet.rowCount; n++) if (rowVals(n)[0] === c) return true;
        return false;
      }), generatedCodes);
    t('المعدات العامة تظهر في التصدير تحت «عام / بدون فرع»',
      sheetText(eqSheet).includes('عام / بدون فرع') && sheetText(eqSheet).includes('معدة عامة'));
    const eqLastRow = eqSheet.rowCount, eqLastCol = equipHeaders.length;
    const b1 = eqSheet.getCell(1, 1).border, bl = eqSheet.getCell(eqLastRow, eqLastCol).border;
    const isThick = (s) => s === 'thick'; // في RTL قد ينعكس اتجاه الحدود الأفقية
    t('حدود سوداء عريضة خارجية ورفيعة داخلية',
      b1.top.style === 'thick' && (isThick(b1.left.style) || isThick(b1.right.style)) &&
      bl.bottom.style === 'thick' && (isThick(bl.left.style) || isThick(bl.right.style)) &&
      b1.bottom.style === 'thin' && b1.top.color.argb.includes('000000'),
      { first: b1, last: bl });
    await stopServer(eqServer);
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.rmSync(EQ_DB + suffix, { force: true }); } catch (_) {}
    }

    /* ---------- 15. واجهة المعدات: الاسم + إكسيل + الإدخال الجماعي ---------- */
    section('15. واجهة المعدات: اسم جديد + شيت إكسيل + إدخال جماعي بالصفوف');
    try {
      const vm = require('vm');
      const eqSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
      const extractFn = (name) => {
        const m = eqSrc.match(new RegExp('function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\}'));
        if (!m) throw new Error('لم أجد الدالة ' + name);
        return m[0];
      };
      t('اسم القائمة والعنوان الجديد «🖨️ المعدات» بلا «والملصقات»',
        eqSrc.includes("['equipment', '🖨️', 'المعدات']") &&
        eqSrc.includes("shell('equipment', '🖨️ المعدات', inner)") && !eqSrc.includes('المعدات والملصقات'));
      t('زرار «تنزيل شيت إكسيل» بنفس ستايل أزرار المخزن (.btn ghost small + ico)',
        eqSrc.includes('data-act="eq-export"') && eqSrc.includes("ico('📥', 'تنزيل شيت إكسيل')") &&
        eqSrc.includes('<button class="btn ghost small" data-act="eq-export">'));
      t('معالج الإكسيل ينزّل /api/equipment/export.xlsx',
        eqSrc.includes("downloadFile('/api/equipment/export.xlsx', 'equipment.xlsx')"));
      t('قالب CSV القديم اختفى من الواجهة تماماً',
        !eqSrc.includes('eq-template') && !eqSrc.includes('قالب CSV') && !eqSrc.includes('template.csv'));

      let bulkHtml = '';
      const sandbox = {
        modal: (html) => { bulkHtml = html; },
        branchCache: [{ id: 1, name: 'كافيه النخيل' }],
        h: (v) => String(v === null || v === undefined ? '' : v),
        ico: (sym, label) => '<span class="btn-ico">' + sym + '</span>' + label,
        console,
      };
      vm.runInNewContext(extractFn('bulkRowHtml') + '\n' + extractFn('bulkModal'), sandbox);
      sandbox.bulkModal();
      t('المودال الجديد يبدأ باختيار الفرع (ومعاه خيار «عام») قبل الصفوف',
        bulkHtml.includes('data-form="bulk"') && bulkHtml.includes('name="branch_id"') &&
        bulkHtml.indexOf('name="branch_id"') < bulkHtml.indexOf('data-bulk-row') &&
        bulkHtml.includes('<option value="general">عام</option>'));
      t('كل معدة سطر مستقل بحقول الاسم (مطلوب)/الموديل/السيريال/الموقع',
        (bulkHtml.match(/data-bulk-row/g) || []).length === 1 &&
        bulkHtml.includes('name="name" required') &&
        ['name="model"', 'name="serial"', 'name="location"'].every((x) => bulkHtml.includes(x)));
      t('زرايا «إضافة سطر» و«حذف السطر» موجودان داخل المودال',
        bulkHtml.includes('data-act="bulk-add-row"') && bulkHtml.includes('data-act="bulk-remove-row"') &&
        bulkHtml.includes('إضافة سطر') && bulkHtml.includes('حذف السطر'));
      t('تلميح «سيتم توليد كود الأصل تلقائياً» موجود وبلا حقل إدخال للكود',
        bulkHtml.includes('سيتم توليد كود الأصل تلقائياً') && !bulkHtml.includes('name="asset_code"'));
      t('زر «حفظ الجماعي» موجود', bulkHtml.includes('حفظ الجماعي'));
      t('الإرسال يستخدم العقد { branch_id, items } ولا يرسل كود الأصل',
        eqSrc.includes("body: { branch_id: branchId, items }") && eqSrc.includes("'/api/equipment/bulk'") &&
        !eqSrc.includes('parseDelimited') && !eqSrc.includes('rows: finalRows'));
      t('رسالة النجاح تعرض العدد والأكواد المولّدة',
        eqSrc.includes("' — الأكواد: ' + codes.join('، ')") && eqSrc.includes("notify('تمت إضافة ' + added"));
    } catch (err) {
      t('واجهة المعدات (الاسم/الإكسيل/الجماعي)', false, err.message);
    }

    /* ---------- 16. دور إدارة المصروفات (واجهة + تنزيلات) ---------- */
    section('16. دور إدارة المصروفات: قائمتان + تنزيلات + حجب واتساب');
    let emServer = null, emBrowser = null;
    let EM_DB = '';
    try {
      EM_DB = path.join(os.tmpdir(), `maint-expenses-${process.pid}-${Date.now()}.db`);
      emServer = await startServer({ DEMO: '0', PORT: String(PORT0), DB_PATH: EM_DB,
        WHATSAPP_ENABLED: 'false', CREATE_DEFAULT_ADMIN: 'true', ALLOW_DEFAULT_ADMIN_PIN: 'true' }, PORT0);
      const emAdmin = new Client(BASE0);
      t('تهيئة مدير التحضير', (await emAdmin.post('/api/auth/login', { username: 'admin', pin: '1234' })).status === 200);
      const emBranch = await emAdmin.post('/api/branches', { name: 'فرع المصروفات', code: 'EX1' });
      const emItem = await emAdmin.post('/api/inventory', { name: 'قطعة المصروفات', part_code: 'EXP-1', quantity: 10 });
      t('تحضير فرع وقطعة للصرف', emBranch.status === 200 && emItem.status === 200);
      t('تحضير عملية صرف', (await emAdmin.post('/api/inventory/' + emItem.body.id + '/issue',
        { qty: 2, branch_id: emBranch.body.id, notes: 'اختبار المصروفات' })).status === 200);

      // PIN موحّد 777777 (6 أحرف) في الـ seed وفي إنشاء المستخدم عبر API
      const emCreate = await emAdmin.post('/api/users', { name: 'مدير المصروفات', username: 'expenses',
        pin: '777777', role: 'expenses_manager', branch_id: emBranch.body.id });
      t('إنشاء حساب expenses_manager', emCreate.status === 200, emCreate.body);
      // مثل حساب التجريبة: بياناته الشخصية مكتملة حتى يظهر الهيكل العام مباشرة
      const emDb = new Database(EM_DB);
      emDb.prepare("UPDATE users SET profile_complete=1, full_name='مدير المصروفات', phone='01000000000', job_title='إدارة المصروفات' WHERE username='expenses'").run();
      emDb.close();
      const em = new Client(BASE0);
      r = await em.post('/api/auth/login', { username: 'expenses', pin: '777777' });
      t('تسجيل دخول مدير المصروفات (expenses)',
        r.status === 200 && r.body.user && r.body.user.role === 'expenses_manager', r.body);
      r = await em.get('/api/tickets');
      t('السيرفر يمنع البلاغات على هذا الدور → 403', r.status === 403, r.status);
      r = await em.get('/api/whatsapp/status');
      t('السيرفر يمنع واتساب على هذا الدور → 403', r.status === 403, r.status);

      const firstOk = async (urls) => {
        let last = null;
        for (const u of urls) { last = await em.getRaw(u); if (last.status === 200) return { response: last, url: u }; }
        return { response: last, url: '' };
      };
      const countDl = await firstOk(['/api/inventory/count-review/export.xlsx', '/api/inventory/count-export.xlsx']);
      t('زر شيت الجرد: إحدى نقاط التصدير تُرجع 200', countDl.response && countDl.response.status === 200,
        { url: countDl.url, status: countDl.response && countDl.response.status });
      t('شيت الجرد ملف إكسيل فعلي', !!countDl.url && /spreadsheet|excel|octet-stream/i.test(countDl.response.ct) &&
        countDl.response.body.length > 1000, { ct: countDl.response && countDl.response.ct, len: countDl.response && countDl.response.body.length });
      const issuesDl = await firstOk(['/api/inventory/expenses/export.xlsx', '/api/inventory/issues/export.xlsx']);
      t('زر تقرير المصروفات: /api/inventory/expenses/export.xlsx يُرجع 200',
        issuesDl.response && issuesDl.response.status === 200, issuesDl.response && issuesDl.response.status);
      t('تقرير المصروفات ملف إكسيل فعلي', !!issuesDl.url &&
        /spreadsheet|excel|octet-stream/i.test(issuesDl.response.ct) && issuesDl.response.body.length > 1000);
      const issuesSheet = issuesDl.response && issuesDl.response.status === 200 ? await exportedSheet(issuesDl.response.body) : null;
      const issuesText = issuesSheet ? sheetText(issuesSheet) : '';
      t('التقرير يحتوي القطعة والكود والفرع (صف لكل صرف)',
        /EXP-1/.test(issuesText) && /قطعة المصروفات/.test(issuesText) && /فرع المصروفات/.test(issuesText), issuesText.slice(0, 300));

      // تحقق من كود الواجهة بدون متصفح: القائمة، الراوتر، وحجب كارت الواتساب
      const src = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
      const vm = require('vm');
      const srcFn = (name) => {
        const m = src.match(new RegExp('function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\}'));
        if (!m) throw new Error('لم أجد الدالة ' + name);
        return m[0];
      };
      const sandbox = {};
      vm.runInNewContext(srcFn('menuFor'), sandbox);
      const emMenu = sandbox.menuFor('expenses_manager');
      t('واجهة: قائمة مدير المصروفات حاجتان بالضبط',
        emMenu.length === 2 && emMenu[0][0] === 'expenses' && emMenu[1][0] === 'settings', emMenu);
      t('واجهة: اسم الدور في roleLabel', src.includes("expenses_manager: 'إدارة المصروفات'"));
      t('واجهة: الراوتر يسمح بصفحتين ويارد الباقي لأول صفحة',
        src.includes("expenses_manager: ['expenses', 'settings', 'profile']"));
      const settingsFn = srcFn('renderSettings');
      const settingsGuard = settingsFn.slice(0, settingsFn.indexOf("const d = await api('/api/settings')"));
      t('واجهة: الإعدادات لا تستدعي واتساب ولا تعرض إشعارات الجهاز لهذا الدور',
        settingsGuard.includes("me.role === 'expenses_manager'") &&
        !settingsGuard.includes('fetchWaStatus') && !settingsGuard.includes("fetch(PUBLIC_PATH + '/api/whatsapp") &&
        settingsGuard.includes('change-pin') && !settingsGuard.includes('push-enable'));
      t('واجهة: زرايا التنزيل بنفس الستايل الموحّد',
        /<button class="btn ghost small" data-act="count-export">\s*'\s*\+\s*ico\('📥', 'تنزيل شيت الجرد'\)/.test(src) &&
        /<button class="btn ghost small" data-act="expenses-export">\s*'\s*\+\s*ico\('📥', 'تنزيل تقرير المصروفات'\)/.test(src));
      t('واجهة: معالجا التنزيل يستدعيان نقاط التصدير',
        src.includes('COUNT_EXPORT_URLS') && src.includes("'/api/inventory/count-review/export.xlsx'") &&
        src.includes('ISSUES_EXPORT_URLS') && src.includes("'/api/inventory/expenses/export.xlsx'"));

      // تحقق حي بالمتصفح: القائمة، إعادة التوجيه، غياب كارت الواتساب
      const puppeteer = require('puppeteer');
      const exe = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        puppeteer.executablePath(),
      ].filter(Boolean).find((p) => fs.existsSync(p));
      if (exe) {
        emBrowser = await puppeteer.launch({ headless: true, executablePath: exe,
          protocolTimeout: 180000, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
        const p = await emBrowser.newPage();
        let waCalls = 0;
        p.on('request', (req) => { if (req.url().indexOf('/api/whatsapp/status') !== -1) waCalls++; });
        await p.goto(BASE0 + '/', { waitUntil: 'domcontentloaded' });
        await p.type('[data-form=login] [name=username]', 'expenses');
        await p.type('[data-form=login] [name=pin]', '777777');
        await p.click('[data-form=login] button[type=submit]');
        await p.waitForSelector('.sidebar a[data-nav]', { timeout: 15000 });
        const menu = await p.$$eval('.sidebar a[data-nav]', (as) => as.map((a) => a.textContent.trim()));
        t('متصفح: القائمة فيها حاجتين بس', menu.length === 2 &&
          menu[0].indexOf('ملف الجرد المعتمد') !== -1 && menu[1].indexOf('الإعدادات') !== -1, menu);
        t('متصفح: لا عناصر بلاغات/مخزن/مشتريات/مستخدمين في القائمة',
          !menu.some((x) => /البلاغات|مخزن|مشتريات|إحصائيات|المعدات|الفروع|المستخدمون/.test(x)), menu);
        t('متصفح: كارتا الجرد والمصروفات وزرايا التنزيل موجودة',
          !!(await p.$('[data-act=count-export]')) && !!(await p.$('[data-act=expenses-export]')) &&
          (await p.$eval('#app', (e) => e.textContent)).includes('الجرد المعتمد'));
        await p.goto(BASE0 + '/?page=tickets', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('.sidebar a[data-nav]', { timeout: 15000 });
        t('متصفح: ?page=tickets يُعاد للصفحة المسموحة',
          (await p.$eval('#app', (e) => e.textContent)).includes('تنزيل شيت الجرد') &&
          !(await p.$eval('#app', (e) => e.textContent)).includes('لوحة التحكم'));
        await p.goto(BASE0 + '/?page=settings', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#app .card', { timeout: 15000 });
        const settingsText = await p.$eval('#app', (e) => e.textContent);
        t('متصفح: الإعدادات بلا واتساب وبلا زر اختبار الجروب وبلا إشعارات جهاز وبلا إعدادات النظام',
          !(await p.$('#waCard')) && !(await p.$('[data-act=wa-test]')) && !(await p.$('[data-act=push-enable]')) &&
          !settingsText.includes('بوت الواتساب') && !settingsText.includes('تفعيل إشعارات الجهاز') &&
          settingsText.includes('تغيير الرقم السري') && waCalls === 0, { waCalls });
      }
    } catch (err) {
      t('دور مدير المصروفات', false, err.message);
    } finally {
      if (emBrowser) await emBrowser.close();
      await stopServer(emServer);
      if (EM_DB) for (const suffix of ['', '-wal', '-shm']) {
        try { fs.rmSync(EM_DB + suffix, { force: true }); } catch (_) {}
      }
    }

    /* ---------- 17. الإعدادات وربط الواتساب لكل الأدوار عدا إدارة المصروفات ---------- */
    section('17. الإعدادات وربط الواتساب لكل الأدوار عدا إدارة المصروفات');
    let setsServer = null, setsBrowser = null;
    let SETS_DB = '';
    try {
      SETS_DB = path.join(os.tmpdir(), `maint-shared-settings-${process.pid}-${Date.now()}.db`);
      setsServer = await startServer({ DEMO: '0', PORT: String(PORT0), DB_PATH: SETS_DB,
        WHATSAPP_ENABLED: 'false', CREATE_DEFAULT_ADMIN: 'true', ALLOW_DEFAULT_ADMIN_PIN: 'true' }, PORT0);
      const uiAdmin = new Client(BASE0);
      t('قسم 17: تهيئة المدير', (await uiAdmin.post('/api/auth/login', { username: 'admin', pin: '1234' })).status === 200);
      const uiBranch = await uiAdmin.post('/api/branches', { name: 'فرع الواجهة', code: 'UI1' });
      t('قسم 17: تحضير فرع للمستخدمين', uiBranch.status === 200, uiBranch.body);
      const uiUsers = [
        ['tech', 'فني الواجهة', 'technician', '111111'],
        ['super', 'مشرف الواجهة', 'supervisor', '666666'],
        ['reception', 'مقدم الواجهة', 'requester', '333333'],
        ['expenses', 'إدارة المصروفات', 'expenses_manager', '777777'],
      ];
      for (const [username, name, role, pin] of uiUsers) {
        const cr = await uiAdmin.post('/api/users', { name, username, pin, role,
          branch_id: uiBranch.body && uiBranch.body.id });
        t(`قسم 17: إنشاء ${role}`, cr.status === 200, cr.body);
      }
      const uiDb = new Database(SETS_DB);
      for (const [username, name, role] of uiUsers) {
        uiDb.prepare("UPDATE users SET profile_complete=1, full_name=?, phone='01000000000', job_title=? WHERE username=?")
          .run(name, role, username);
      }
      uiDb.close();

      const puppeteer = require('puppeteer');
      const uiExe = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        puppeteer.executablePath(),
      ].filter(Boolean).find((p) => fs.existsSync(p));
      if (!uiExe) throw new Error('لا يوجد Chrome/Edge محلي لتشغيل اختبار واجهة الإعدادات');
      setsBrowser = await puppeteer.launch({ headless: true, executablePath: uiExe,
        protocolTimeout: 180000, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
      const shotDir = path.join(os.tmpdir(), 'opencode');
      fs.mkdirSync(shotDir, { recursive: true });
      const uiRoles = [
        ['admin', '1234', 'manager'], ['tech', '111111', 'technician'],
        ['super', '666666', 'supervisor'], ['reception', '333333', 'requester'],
      ];
      for (const [username, pin, role] of uiRoles) {
        const ctx = await setsBrowser.createBrowserContext();
        const p = await ctx.newPage();
        const jsErrors = [];
        const waCalls = [];
        p.on('pageerror', (err) => jsErrors.push(err.message));
        p.on('request', (req) => { if (req.url().indexOf('/api/whatsapp/status') !== -1) waCalls.push(req.url()); });
        await p.goto(BASE0 + '/', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('[data-form=login]', { timeout: 15000 });
        await p.type('[data-form=login] [name=username]', username);
        await p.type('[data-form=login] [name=pin]', pin);
        await p.click('[data-form=login] button[type=submit]');
        await p.waitForSelector('.sidebar a[data-nav]', { timeout: 15000 });
        const menu17 = await p.$$eval('.sidebar a[data-nav]', (as) => as.map((a) => ({
          text: a.textContent.trim(), href: a.getAttribute('href') || '',
        })));
        t(`قسم 17: قائمة ${role} فيها ⚙️ الإعدادات`,
          menu17.some((m) => m.text.indexOf('الإعدادات') !== -1 && /[?&]page=settings/.test(m.href)), menu17);
        await p.goto(BASE0 + '/?page=settings', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#waCard', { timeout: 15000 });
        const view17 = await p.evaluate(() => {
          const card = document.getElementById('waCard');
          const btn = (act) => {
            const el = card.querySelector('[data-act="' + act + '"]');
            if (!el) return null;
            return { height: el.offsetHeight, gap: getComputedStyle(el).gap, ghost: el.classList.contains('ghost'),
              small: el.classList.contains('small'), ico: !!el.querySelector('.btn-ico') };
          };
          return {
            cardText: card.innerText,
            appText: document.getElementById('app').innerText,
            qr: btn('wa-qr'), test: btn('wa-test'), refresh: btn('wa-status-refresh'),
            qrAny: (() => { const el = document.querySelector('[data-act=wa-qr]'); return el ? {
              height: el.offsetHeight, gap: getComputedStyle(el).gap, ghost: el.classList.contains('ghost'),
              small: el.classList.contains('small'), ico: !!el.querySelector('.btn-ico') } : null; })(),
            testAny: (() => { const el = document.querySelector('[data-act=wa-test]'); return el ? {
              height: el.offsetHeight, gap: getComputedStyle(el).gap, ghost: el.classList.contains('ghost'),
              small: el.classList.contains('small'), ico: !!el.querySelector('.btn-ico') } : null; })(),
            pin: !!document.querySelector('[data-act=change-pin]'),
            adminForm: !!document.querySelector('form[data-form=settings]'),
            push: !!document.querySelector('[data-act=push-enable]'),
            overflow: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        t(`قسم 17: ${role} يفتح ?page=settings ويجد كارت بوت الواتساب`,
          view17.cardText.indexOf('بوت الواتساب') !== -1, view17.cardText.slice(0, 120));
        // المدير يحتفظ بترتيبه القديم: QR يظهر أثناء انتظار المسح (مغطى في 9ب)، وزر الاختبار بجوار حقل الجروب.
        const qr17 = role === 'manager' ? view17.qrAny : view17.qr;
        const test17 = role === 'manager' ? view17.testAny : view17.test;
        const styled = (b) => !!b && b.ghost && b.small && b.ico && b.gap === '6px' && b.height === 36;
        t(`قسم 17: ${role} يرى زر الاختبار بنفس الستايل الموحّد${role === 'manager' ? '' : ' ومعه QR داخل الكارت'}`,
          styled(test17) && (role === 'manager' || styled(qr17)), { qr: qr17, test: test17 });
        t(`قسم 17: ${role} يرى زر تغيير PIN`, view17.pin && view17.appText.indexOf('تغيير الرقم السري') !== -1);
        const adminSections = view17.adminForm && view17.push && view17.appText.includes('إعدادات النظام');
        t(`قسم 17: ${role} ${role === 'manager' ? 'يرى' : 'لا يرى'} أقسام المدير الإدارية`,
          role === 'manager' ? adminSections : !adminSections, view17.appText.slice(0, 120));
        t(`قسم 17: ${role} جلب حالة الواتساب بلا أخطاء JavaScript`, waCalls.length >= 1 && jsErrors.length === 0,
          { waCalls: waCalls.length, jsErrors });
        t(`قسم 17: ${role} بلا انزياح أفقي على سطح المكتب`, view17.overflow <= 1, view17.overflow);
        if (role === 'technician') {
          await p.screenshot({ path: path.join(shotDir, 'wa-settings-tech-desktop.png'), fullPage: true });
          await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
          const mobile17 = await p.evaluate(() => {
            const el = document.querySelector('#waCard [data-act=wa-test]');
            return { overflow: document.documentElement.scrollWidth - window.innerWidth,
              height: el ? el.offsetHeight : 0 };
          });
          t('قسم 17: موبايل 390px — الأزرار 40px بلا انزياح أفقي',
            mobile17.overflow <= 1 && mobile17.height === 40, mobile17);
          await p.screenshot({ path: path.join(shotDir, 'wa-settings-tech-390.png'), fullPage: true });
        }
        await ctx.close();
      }

      // إدارة المصروفات: القائمة المختصرة والصفحة المختصرة كما كانت، بلا واتساب إطلاقاً.
      const ctxEm = await setsBrowser.createBrowserContext();
      const emPage = await ctxEm.newPage();
      let emWaCalls = 0;
      emPage.on('request', (req) => { if (req.url().indexOf('/api/whatsapp') !== -1) emWaCalls++; });
      await emPage.goto(BASE0 + '/', { waitUntil: 'domcontentloaded' });
      await emPage.waitForSelector('[data-form=login]', { timeout: 15000 });
      await emPage.type('[data-form=login] [name=username]', 'expenses');
      await emPage.type('[data-form=login] [name=pin]', '777777');
      await emPage.click('[data-form=login] button[type=submit]');
      await emPage.waitForSelector('.sidebar a[data-nav]', { timeout: 15000 });
      const emMenu17 = await emPage.$$eval('.sidebar a[data-nav]', (as) => as.map((a) => a.textContent.trim()));
      t('قسم 17: قائمة expenses/777777 ما زالت حاجتين فقط',
        emMenu17.length === 2 && emMenu17[0].indexOf('ملف الجرد المعتمد') !== -1 &&
        emMenu17[1].indexOf('الإعدادات') !== -1, emMenu17);
      await emPage.goto(BASE0 + '/?page=settings', { waitUntil: 'domcontentloaded' });
      await emPage.waitForSelector('#app .card', { timeout: 15000 });
      const emView17 = await emPage.evaluate(() => ({
        text: document.getElementById('app').innerText,
        waCard: !!document.getElementById('waCard'),
        waBtns: !!document.querySelector('[data-act=wa-qr], [data-act=wa-test], [data-act=wa-reconnect]'),
        push: !!document.querySelector('[data-act=push-enable]'),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }));
      t('قسم 17: expenses/777777 → إعدادات مختصرة بلا كارت واتساب ولا أزراره',
        !emView17.waCard && !emView17.waBtns && !emView17.push &&
        !emView17.text.includes('بوت الواتساب') && emView17.text.includes('تغيير الرقم السري'), emView17);
      t('قسم 17: expenses/777777 لم يستدعِ أي مسار واتساب', emWaCalls === 0, emWaCalls);
      t('قسم 17: expenses/777777 بلا انزياح أفقي على سطح المكتب', emView17.overflow <= 1, emView17.overflow);
      await emPage.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
      await new Promise((done) => setTimeout(done, 250));
      const emMobile17 = await emPage.evaluate(() => {
        window.scrollTo(0, 0);
        return { overflow: document.documentElement.scrollWidth - window.innerWidth, scrollX: window.scrollX };
      });
      t('قسم 17: expenses/777777 على 390px بلا انزياح أفقي', emMobile17.overflow <= 1 && emMobile17.scrollX === 0, emMobile17);
      // صفحة إدارة المصروفات قصيرة: لقطة المنفذ أدق في RTL من لقطة fullPage في Chrome.
      await emPage.screenshot({ path: path.join(shotDir, 'wa-settings-expenses-390.png'), fullPage: false });
      await ctxEm.close();
      const emApi = new Client(BASE0);
      t('قسم 17: دخول expenses/777777 ما زال 200',
        (await emApi.post('/api/auth/login', { username: 'expenses', pin: '777777' })).status === 200);
      r = await emApi.get('/api/whatsapp/status');
      t('قسم 17: واتساب ممنوع على expenses/777777 → 403', r.status === 403, r.status);
    } catch (err) {
      t('صفحة الإعدادات وربط الواتساب لكل الأدوار', false, err.message);
    } finally {
      if (setsBrowser) await setsBrowser.close();
      await stopServer(setsServer);
      if (SETS_DB) for (const suffix of ['', '-wal', '-shm']) {
        try { fs.rmSync(SETS_DB + suffix, { force: true }); } catch (_) {}
      }
    }

    /* ---------- 18. ربط الواتساب لكل مستخدم: جلسات منفصلة بلا تسرّب ---------- */
    section('18. ربط الواتساب لكل مستخدم — كل حساب يربط رقمه');
    let pairServer = null, pairBrowser = null;
    let PAIR_DB = '';
    try {
      PAIR_DB = path.join(os.tmpdir(), `maint-per-user-wa-${process.pid}-${Date.now()}.db`);
      pairServer = await startServer({ DEMO: '0', PORT: String(PORT0), DB_PATH: PAIR_DB,
        WHATSAPP_ENABLED: 'false', CREATE_DEFAULT_ADMIN: 'true', ALLOW_DEFAULT_ADMIN_PIN: 'true' }, PORT0);
      const pairApi = new Client(BASE0);
      t('قسم 18: تهيئة المدير', (await pairApi.post('/api/auth/login', { username: 'admin', pin: '1234' })).status === 200);
      const pairBranch = await pairApi.post('/api/branches', { name: 'فرع الربط', code: 'PW1' });
      const pairUser = await pairApi.post('/api/users', { name: 'مقدم الربط', username: 'receiver', pin: '333333',
        role: 'requester', branch_id: pairBranch.body && pairBranch.body.id });
      t('قسم 18: إنشاء حساب مقدم طلب', pairUser.status === 200, pairUser.body);
      const pairDb = new Database(PAIR_DB);
      pairDb.prepare("UPDATE users SET profile_complete=1, full_name=?, phone='01000000000', job_title=? WHERE username=?")
        .run('مقدم الربط', 'requester', 'receiver');
      pairDb.close();

      const puppeteer = require('puppeteer');
      const pairExe = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        puppeteer.executablePath(),
      ].filter(Boolean).find((p) => fs.existsSync(p));
      if (!pairExe) throw new Error('لا يوجد Chrome/Edge محلي لاختبار ربط كل مستخدم');
      pairBrowser = await puppeteer.launch({ headless: true, executablePath: pairExe,
        protocolTimeout: 180000, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
      const shotDir = path.join(os.tmpdir(), 'opencode');
      fs.mkdirSync(shotDir, { recursive: true });
      // صورة QR وهمية واحدة للاثنين — التمييز بين الحسابين يتم ببصمة الرمز لا بإرسال حقيقي.
      const PAIR_PNG = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      const pairAccounts = [
        { username: 'admin', pin: '1234', role: 'manager', code: 'ADMIN4242', fp: 'fp-admin-18',
          group: 'جروب صيانه الجولف 🛠️🧰', connected: false },
        { username: 'receiver', pin: '333333', role: 'requester', code: 'RECEIVE77', fp: 'fp-receiver-18',
          group: '🆘️ Maintenance', connected: false },
      ];
      const pairCalls = [];
      const pairViews = {};
      const pairPages = {};
      const pairErrors = {};
      for (const acc of pairAccounts) {
        const ctx = await pairBrowser.createBrowserContext();
        const p = await ctx.newPage();
        const jsErrors = [];
        p.on('pageerror', (err) => jsErrors.push(err.message));
        await p.setRequestInterception(true);
        p.on('request', async (req) => {
          let u; try { u = new URL(req.url()); } catch (_) { return req.continue(); }
          const pathname = u.pathname;
          if (pathname.indexOf('/api/whatsapp') === 0) {
            pairCalls.push({ user: acc.username, path: pathname, method: req.method(),
              body: req.postData() || '', query: u.search });
          }
          // محاكاة كاملة: أي طلب واتساب يُجاب هنا ولا يصل للسيرفر — لا إرسال حقيقي للجروبات.
          if (pathname === '/api/whatsapp/status') {
            return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
              ok: true, enabled: true, connected: acc.connected, qrReady: true, queued: 0, lastError: '',
              lastCode: acc.code, qrGeneratedAt: new Date().toISOString(), qrAgeMs: 10, qrFingerprint: acc.fp,
              lastAuthAt: null, lastScanAt: null, lastReadyAt: null, timeline: [],
            }) });
          }
          if (pathname === '/api/whatsapp/qr.png') {
            return req.respond({ status: 200, contentType: 'image/png', body: PAIR_PNG,
              headers: { 'X-QR-Generated-At': new Date().toISOString(), 'X-QR-Fingerprint': acc.fp } });
          }
          if (pathname === '/api/whatsapp/reconnect' && req.method() === 'POST') {
            return req.respond({ status: 200, contentType: 'application/json',
              body: JSON.stringify({ ok: true, reconnected: true, note: 'تمت إعادة تهيئة بوت حسابك فقط' }) });
          }
          if (pathname === '/api/whatsapp/test' && req.method() === 'POST') {
            return req.respond({ status: 200, contentType: 'application/json',
              body: JSON.stringify({ ok: true, sent: false, queued: false, reason: 'bot_disconnected',
                message: 'محاكاة — لم تُرسل أي رسالة' }) });
          }
          if (pathname === '/api/network-info') {
            return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, lanUrl: '' }) });
          }
          return req.continue();
        });
        await p.goto(BASE0 + '/', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('[data-form=login]', { timeout: 15000 });
        await p.type('[data-form=login] [name=username]', acc.username);
        await p.type('[data-form=login] [name=pin]', acc.pin);
        await p.click('[data-form=login] button[type=submit]');
        await p.waitForSelector('.sidebar a[data-nav]', { timeout: 15000 });
        await p.goto(BASE0 + '/?page=settings', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#waCard', { timeout: 15000 });
        await p.waitForFunction(() => document.getElementById('waCard')?.innerText.includes('كود الاقتران'), { timeout: 15000 });

        const view = await p.evaluate(() => {
          const card = document.getElementById('waCard');
          const stamp = document.getElementById('waQrStamp');
          const btn = (act) => {
            const el = card.querySelector('[data-act="' + act + '"]') || document.querySelector('[data-act="' + act + '"]');
            if (!el) return null;
            return { height: el.offsetHeight, gap: getComputedStyle(el).gap, ghost: el.classList.contains('ghost'),
              small: el.classList.contains('small'), ico: !!el.querySelector('.btn-ico') };
          };
          return {
            cardText: card.innerText,
            stampText: stamp ? stamp.textContent : '',
            groupText: (document.getElementById('waGroup') || {}).innerText || '',
            acts: Array.from(card.querySelectorAll('.wa-actions [data-act]')).map((b) => b.dataset.act),
            refresh: btn('wa-status-refresh'), qr: btn('wa-qr'), reconnect: btn('wa-reconnect'), test: btn('wa-test'),
            overflow: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        pairViews[acc.username] = view;
        pairPages[acc.username] = p;
        pairErrors[acc.username] = jsErrors;
        const styled = (b) => !!b && b.ghost && b.small && b.ico && b.gap === '6px' && b.height === 36;
        t(`قسم 18: ${acc.username} يرى كارت الواتساب الخاص بحسابه`,
          view.cardText.includes('الربط ده لحسابك الحالي فقط') &&
          view.cardText.includes('كل حساب يربط رقم الواتساب الخاص بيه'), view.cardText.slice(0, 180));
        t(`قسم 18: ${acc.username} يرى كوده ${acc.code} وجروب دوره`,
          view.cardText.includes(acc.code) && view.cardText.includes(acc.group) &&
          view.cardText.includes('الإرسال من واتساب حسابك إلى هذا الجروب'), view.groupText);
        t(`قسم 18: ${acc.username} يرى رسالة الربط عند connected:false`,
          view.cardText.includes('اربط واتساب حسابك بمسح QRّ'), view.cardText.slice(0, 180));
        t(`قسم 18: ${acc.username} يرى الأزرار الأربعة بالستايل الموحّد`,
          styled(view.refresh) && styled(view.qr) && styled(view.reconnect) && styled(view.test),
          { refresh: view.refresh, qr: view.qr, reconnect: view.reconnect, test: view.test });
        t(`قسم 18: ${acc.username} بلا انزياح أفقي على سطح المكتب`, view.overflow <= 1, view.overflow);

        // QR من جلسة هذا الحساب فقط: البصمة تظهر داخل موداله ولا تظهر في مودال الحساب الآخر.
        await p.$eval('#waCard [data-act=wa-qr]', (el) => el.click());
        await p.waitForFunction(() => {
          const i = document.querySelector('#modalOverlay #waQrImage');
          const s = document.getElementById('waQrStamp');
          return i && i.src.startsWith('blob:') && i.complete && i.naturalWidth > 0 && s && s.textContent.indexOf('بصمة الرمز:') !== -1;
        }, { timeout: 15000 });
        const stamp = await p.$eval('#waQrStamp', (el) => el.textContent);
        t(`قسم 18: QR الخاص بـ ${acc.username} يحمل بصمته ${acc.fp}`,
          stamp.includes(acc.fp), stamp);
        await p.$eval('#modalOverlay [data-act=close-modal]', (el) => el.click());

        // إعادة الاتصال والاختبار: كلاهما يُجاب بمحاكاة ولا يصل للسيرفر.
        await p.$eval('#waCard [data-act=wa-reconnect]', (el) => el.click());
        await p.waitForFunction(() => document.body.innerText.includes('بوت حسابك فقط'), { timeout: 15000 });
        await p.$eval('[data-act=wa-test]', (el) => el.click());
        await p.waitForFunction(() => document.body.innerText.includes('لم تُرسل أي رسالة'), { timeout: 15000 });
        t(`قسم 18: ${acc.username} أكمل الأزرار الأربعة بلا أخطاء JavaScript`, jsErrors.length === 0, jsErrors);

        await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
        const mobile = await p.evaluate(() => {
          const el = document.querySelector('#waCard [data-act=wa-test]') || document.querySelector('#waCard [data-act=wa-qr]');
          return { overflow: document.documentElement.scrollWidth - window.innerWidth,
            height: el ? el.offsetHeight : 0, scrollX: window.scrollX };
        });
        t(`قسم 18: ${acc.username} على موبايل 390px — أزرار 40px بلا انزياح`,
          mobile.overflow <= 1 && mobile.scrollX === 0 && mobile.height === 40, mobile);
        await p.screenshot({ path: path.join(shotDir, 'wa-per-user-' + acc.username + '-390.png'), fullPage: true });
      }

      // لا تسرّب: كود/bصمة حساب لا يظهران في صفحة الآخر.
      for (const acc of pairAccounts) {
        const other = pairAccounts.find((a) => a.username !== acc.username);
        const v = pairViews[acc.username];
        t(`قسم 18: ${acc.username} لا يرى كود ولا بصمة ${other.username}`,
          !v.cardText.includes(other.code) && !v.stampText.includes(other.fp),
          { mine: acc.username, other: other.username });
      }
      // كل المسارات نفس المسارات المعروفة، بلا userId في المسار أو الاستعلام أو الجسم.
      const mineCalls = pairCalls.filter((c) => c.user === 'admin');
      const recvCalls = pairCalls.filter((c) => c.user === 'receiver');
      for (const [who, calls] of [['admin', mineCalls], ['receiver', recvCalls]]) {
        const paths = calls.map((c) => c.path);
        t(`قسم 18: ${who} استدعى المسارات الأربعة المعروفة فقط`,
          ['/api/whatsapp/status', '/api/whatsapp/qr.png', '/api/whatsapp/reconnect', '/api/whatsapp/test']
            .every((path) => paths.includes(path)) && paths.every((path) => path.indexOf('/api/whatsapp/') === 0), paths);
        t(`قسم 18: ${who} لم يمرّر userId في أي طلب`,
          calls.every((c) => c.body.indexOf('userId') === -1 && c.query.indexOf('userId') === -1 &&
            !/\/\d+$/.test(c.path)), calls);
      }
      // اتصال حساب لا يقطع الآخر: قلب حالة المدير إلى متصل لا يغيّر رسالة مقدم الطلب.
      const adminAcc = pairAccounts[0];
      adminAcc.connected = true;
      await pairPages.admin.$eval('#waCard [data-act=wa-status-refresh]', (el) => el.click());
      await pairPages.admin.waitForFunction(() => !!document.getElementById('waStatus') &&
        document.getElementById('waStatus').innerText.includes('متصل ✅'), { timeout: 15000 });
      const adminOnline = await pairPages.admin.$eval('#waCard', (el) => el.innerText);
      const receiverStill = await pairPages.receiver.$eval('#waCard', (el) => el.innerText);
      t('قسم 18: اتصال المدير لا يقطع مقدم الطلب ولا ينسخ حالته',
        !adminOnline.includes('اربط واتساب حسابك بمسح QRّ') &&
        receiverStill.includes('اربط واتساب حسابك بمسح QRّ') && receiverStill.includes('RECEIVE77'),
        { admin: adminOnline.slice(0, 120), receiver: receiverStill.slice(0, 120) });
      t('قسم 18: لا أخطاء JavaScript في صفحتي الحسابين',
        pairErrors.admin.length === 0 && pairErrors.receiver.length === 0,
        { admin: pairErrors.admin, receiver: pairErrors.receiver });
      await pairPages.admin.screenshot({ path: path.join(shotDir, 'wa-per-user-admin-online-390.png'), fullPage: true });
    } catch (err) {
      t('ربط الواتساب لكل مستخدم', false, err.message);
    } finally {
      if (pairBrowser) await pairBrowser.close();
      await stopServer(pairServer);
      if (PAIR_DB) for (const suffix of ['', '-wal', '-shm']) {
        try { fs.rmSync(PAIR_DB + suffix, { force: true }); } catch (_) {}
      }
    }

    /* ---------- النتيجة ---------- */
    console.log('\n========================================');
    console.log(`النتيجة: ${passed} نجح / ${failed} فشل`);
    if (failed) { console.log('الفشل:', failures.join(' ; ')); process.exitCode = 1; }
    else console.log('كل الاختبارات نجحت ✅ النظام جاهز للتسليم');
    console.log('========================================');
  } catch (err) {
    console.error('\n!!! خطأ غير متوقع في الاختبار:', err.message, '\n', err.stack);
    process.exitCode = 1;
  } finally {
    await stopServer(real); await stopServer(demo);
    cleanData();
    if (qrMoved) {
      try {
        if (fs.existsSync(QR_BACKUP)) {
          fs.copyFileSync(QR_BACKUP, QR_FILE);
          fs.rmSync(QR_BACKUP, { force: true });
        }
      } catch (_) {}
    }
    console.log('تم تنظيف ملفات الاختبار.');
  }
})();
