'use strict';

/* ============================================================
   نظام الصيانة — الواجهة العربية (SPA)
   ============================================================ */

const app = document.getElementById('app');
const PUBLIC_PATH = '';

// معاملات الرابط — تُقرأ في كل عرض ( تدعم التنقل بدون إعادة تحميل )
let params = new URLSearchParams(location.search);

let me = null;
let demo = false;
let renderSeq = 0;
let notifOpen = false;
let branchCache = [];
let equipmentCache = [];
let inventoryCache = []; // أصناف المخزن — تُستخدم في منتقي القطع داخل المودالات
let waStatus = {}; // حالة بوت الواتساب المعروضة في كارت الإعدادات
let waQrRefreshTimer = null; // مؤقت تجديد صورة QR داخل المودال المفتوح
let waQrStatusTimer = null; // مؤقت قراءة حدث authenticated/ready أثناء محاولة المسح
let waQrCountdownTimer = null;
let waQrBlobUrl = null;
let waQrNextAt = 0;
let eqScannerTimer = null;
let eqScannerStream = null;
let mobileLanUrl = ''; // عنوان الوصول من الموبايل (يُجلب من /api/network-info أو من hostname الحالي)
let waGroup = ''; // جروب واتساب حساب المستخدم الحالي — يُقرأ من /api/settings عند كل رسم
const WA_GROUP_TEAM = 'جروب صيانه الجولف 🛠️🧰';
const WA_GROUP_REQUESTER = '🆘️ Maintenance';

// الجروب الافتراضي حسب الدور — يُستخدم احتياطياً لو /api/settings لم يُرجع قيمة.
function waGroupForRole(role) {
  if (role === 'requester') return WA_GROUP_REQUESTER;
  if (role === 'manager' || role === 'technician' || role === 'supervisor') return WA_GROUP_TEAM;
  return '';
}
async function fetchWaGroup() {
  if (!me || me.role === 'expenses_manager') return '';
  try {
    const d = await api('/api/settings');
    const g = d && d.settings && d.settings.whatsapp_group;
    if (typeof g === 'string' && g.trim()) return g.trim();
  } catch (_) { /* الاحتياطي أدناه يضمن عرض جروب الدور */ }
  return waGroupForRole(me && me.role);
}
// لا تبقى حالة أو صورة QR من حساب سابق في ذاكرة الصفحة بعد دخول/خروج أو انتهاء جلسة.
function resetWaSessionState() {
  waStatus = {};
  waGroup = '';
  [waQrRefreshTimer, waQrStatusTimer, waQrCountdownTimer].forEach(function (timer) {
    if (timer) { try { clearInterval(timer); } catch (_) {} }
  });
  waQrRefreshTimer = null;
  waQrStatusTimer = null;
  waQrCountdownTimer = null;
  if (waQrBlobUrl) { try { URL.revokeObjectURL(waQrBlobUrl); } catch (_) {} }
  waQrBlobUrl = null;
  waQrNextAt = 0;
}

/* ---------- أدوات عامة ---------- */
function h(v) {
  return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
const fv = (form, name) => { const el = form.querySelector(`[name="${name}"]`); return el ? el.value.trim() : ''; };
// I3: صياغة موحّدة لأيقونات الأزرار — نفس قاعدة أزرار المخزن ( span.btn-ico + مسافة 6px عبر flex gap )
function ico(symbol, label) {
  return '<span class="btn-ico" aria-hidden="true">' + symbol + '</span>' + label;
}

function fmtDate(v) {
  if (!v) return '-';
  const d = new Date(String(v).replace(' ', 'T') + (String(v).includes('Z') || String(v).includes('T') ? '' : 'Z'));
  if (isNaN(d.getTime())) return String(v);
  return d.toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });
}
function fmtNum(n) { return Number(n || 0).toLocaleString('ar-EG'); }

// تحويل مفتاح VAPID من base64url إلى Uint8Array المطلوب من pushManager
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
}

/* ---------- API ---------- */
async function api(path, options) {
  const opts = Object.assign({}, options || {});
  opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  if (opts.body !== undefined && typeof opts.body !== 'string') opts.body = JSON.stringify(opts.body);
  // كل طلبات الواجهة تُرسل مع كوOKIE الجلسة — السيرفر يربط بوت الواتساب بحساب req.session.user.id.
  // لا يُمرَّر أي userId من الواجهة: الجلسة وحدها تحدد حساب المستخدم الحالي.
  opts.credentials = 'same-origin';
  const res = await fetch(PUBLIC_PATH + path, opts);
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch (_) { data = text; }
  if (!res.ok || (data && data.ok === false)) {
    throw new Error((data && data.error) || ('خطأ في الطلب (' + res.status + ')'));
  }
  return data;
}
api.get = (p) => api(p);
api.post = (p, b) => api(p, { method: 'POST', body: b === undefined ? {} : b });
api.put = (p, b) => api(p, { method: 'PUT', body: b === undefined ? {} : b });
api.del = (p) => api(p, { method: 'DELETE' });
const post = api.post;
const put = api.put;

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch (_) { /* تجاهل */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = String(text || '');
    ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    const done = document.execCommand('copy');
    ta.remove();
    return done;
  } catch (_) { return false; }
}

function downloadFile(url, filename) {
  const a = document.createElement('a');
  a.href = PUBLIC_PATH + url;
  a.download = filename || '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/* ---------- إشعارات ونوافذ ---------- */
function notify(message, type) {
  const colors = { ok: '#16a34a', err: '#dc2626', warn: '#d97706', info: '#2563eb' };
  const box = document.createElement('div');
  // أعلى من كل الطبقات (المودال 50، الدرج 70) ولا يحجب النقر — يظهر فوق النوافذ لمدة قصيرة فقط
  box.style.cssText = 'position:fixed;bottom:22px;left:22px;z-index:1000;pointer-events:none;background:' +
    (colors[type] || colors.ok) + ';color:#fff;padding:12px 18px;border-radius:10px;' +
    'box-shadow:0 8px 24px rgba(0,0,0,.22);font-weight:600;max-width:min(360px,calc(100vw - 44px))';
  box.textContent = String(message);
  document.body.appendChild(box);
  setTimeout(() => box.remove(), String(message).length > 40 ? 7000 : 3800);
}
function modal(html, wide) {
  closeModal();
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.id = 'modalOverlay';
  ov.innerHTML = '<div class="modal"' + (wide ? ' style="max-width:900px"' : '') + '>' + html + '</div>';
  ov.addEventListener('click', (e) => { if (e.target === ov) closeModal(); });
  document.body.appendChild(ov);
  return ov;
}
/* ---------- رسائل التحقق بالعربية (بدل نص المتصفح الإنجليزي) ---------- */
document.addEventListener('invalid', (e) => {
  const el = e.target;
  if (!el || typeof el.setCustomValidity !== 'function' || !el.validity) return;
  if (el.validity.valueMissing) el.setCustomValidity('هذا الحقل مطلوب');
  else if (!el.validity.valid) el.setCustomValidity('القيمة المدخلة غير صالحة');
}, true);
['input', 'change'].forEach((type) => document.addEventListener(type, (e) => {
  const el = e.target;
  if (el && typeof el.setCustomValidity === 'function') el.setCustomValidity('');
}, true));

function stopEquipmentQrScanner() {
  if (eqScannerTimer) { clearInterval(eqScannerTimer); eqScannerTimer = null; }
  if (eqScannerStream) {
    try { eqScannerStream.getTracks().forEach((tr) => tr.stop()); } catch (_) {}
    eqScannerStream = null;
  }
}

function extractEquipmentToken(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    const eParam = u.searchParams.get('e');
    if (eParam) return eParam.trim();
  } catch (_) {}
  const m = /[?&]e=([^&#\s]+)/i.exec(s);
  if (m) {
    try { return decodeURIComponent(m[1]).trim(); } catch (_) { return m[1].trim(); }
  }
  if (/^[0-9a-f]{16,128}$/i.test(s)) return s;
  return '';
}

async function openEquipmentQrScanner() {
  stopEquipmentQrScanner();
  const hasDetector = typeof window.BarcodeDetector === 'function';
  const hasCam = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  modal('<h3>📷 مسح باركود QR للمعدة</h3>' +
    '<p class="hint">وجّه كاميرا الموبايل نحو ملصق QR الموجود على المعدة لفتح صفحة بلاغ العطل الخاصة بها وبفرعها فوراً.</p>' +
    (hasDetector && hasCam
      ? '<div style="margin:10px 0;text-align:center"><video id="eqQrVideo" autoplay playsinline muted style="width:100%;max-height:300px;border-radius:10px;background:#0f172a"></video></div>'
      : '') +
    '<div id="eqQrScanStatus" class="hint" style="margin-top:8px">' +
      (hasDetector && hasCam ? 'جارٍ تشغيل الكاميرا…' : 'متصفح هذا الجهاز لا يدعم المسح المباشر داخل الصفحة — افتح تطبيق كاميرا الموبايل العادي وامسح ملصق QR مباشرةً، أو اختر صورة الملصق أدناه:') +
    '</div>' +
    (hasDetector ? '<div class="field" style="margin-top:10px"><label>أو التقط/اختر صورة ملصق QR</label><input type="file" id="eqQrFile" accept="image/*" capture="environment"></div>' : '') +
    '<div class="actions"><button type="button" class="btn ghost" data-act="close-modal">إغلاق</button></div>');

  const statusEl = () => document.getElementById('eqQrScanStatus');
  const onDecoded = (rawVal) => {
    const tok = extractEquipmentToken(rawVal);
    if (!tok) {
      if (statusEl()) statusEl().innerHTML = '<div class="alert warn">تم رصد رمز QR ولكن لا يخص معدة في النظام.</div>';
      return false;
    }
    closeModal();
    go('/t/new?e=' + encodeURIComponent(tok));
    return true;
  };

  if (hasDetector) {
    const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    const fileInput = document.getElementById('eqQrFile');
    if (fileInput) {
      fileInput.onchange = async () => {
        const f = fileInput.files && fileInput.files[0];
        if (!f) return;
        try {
          const bmp = await createImageBitmap(f);
          const codes = await detector.detect(bmp);
          if (!codes.length) {
            if (statusEl()) statusEl().innerHTML = '<div class="alert warn">لم يتم العثور على رمز QR واضح في الصورة — قرّب الكاميرا وحاول مرة أخرى.</div>';
            return;
          }
          onDecoded(codes[0].rawValue);
        } catch (err) {
          if (statusEl()) statusEl().innerHTML = '<div class="alert err">تعذر قراءة الصورة: ' + h(err.message) + '</div>';
        }
      };
    }

    if (hasCam) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        const video = document.getElementById('eqQrVideo');
        if (!video) { stream.getTracks().forEach((t) => t.stop()); return; }
        eqScannerStream = stream;
        video.srcObject = stream;
        await video.play().catch(() => {});
        if (statusEl()) statusEl().textContent = 'الكاميرا جاهزة — وجّهها نحو ملصق QR على المعدة…';
        let busy = false;
        eqScannerTimer = setInterval(async () => {
          if (busy || !video || video.readyState < 2) return;
          busy = true;
          try {
            const codes = await detector.detect(video);
            if (codes && codes.length && codes[0].rawValue) onDecoded(codes[0].rawValue);
          } catch (_) {}
          finally { busy = false; }
        }, 220);
      } catch (err) {
        if (statusEl()) {
          statusEl().innerHTML = '<div class="alert warn">تعذر فتح الكاميرا (' + h(err && err.message ? err.message : 'تأكد من السماح بإذن الكاميرا') + '). يمكنك مسح الملصق مباشرةً من تطبيق كاميرا الموبايل.</div>';
        }
      }
    }
  }
}

function closeModal() {
  // إغلاق أي مودال يوقف مؤقتات QR والكاميرا ويحرر رابط blob القديم — لا صورة قديمة في الذاكرة.
  stopEquipmentQrScanner();
  if (waQrRefreshTimer) { clearInterval(waQrRefreshTimer); waQrRefreshTimer = null; }
  if (waQrStatusTimer) { clearInterval(waQrStatusTimer); waQrStatusTimer = null; }
  if (waQrCountdownTimer) { clearInterval(waQrCountdownTimer); waQrCountdownTimer = null; }
  if (waQrBlobUrl) { try { URL.revokeObjectURL(waQrBlobUrl); } catch (_) {} waQrBlobUrl = null; }
  const m = document.getElementById('modalOverlay');
  if (m) m.remove();
}

/* ---------- مصطلحات ---------- */
const STATUS_LABEL = {
  new: 'جديد', assigned: 'مسند', in_progress: 'قيد التنفيذ', awaiting_part: 'بانتظار قطعة',
  pending_confirmation: 'بانتظار التأكيد', confirmed: 'مكتمل', false_alarm: 'إشعار خاطيء'
};
function statusLabel(s) { return STATUS_LABEL[s] || s || '-'; }
function statusBadge(s) { return '<span class="badge ' + h(s) + '">' + h(statusLabel(s)) + '</span>'; }
function roleLabel(r) {
  return ({ manager: 'مدير صيانة', technician: 'فني', supervisor: 'مشرف فني', requester: 'مقدم طلب',
    expenses_manager: 'إدارة المصروفات', ops_manager: 'مدير العمليات', ops_supervisor: 'مشرف العمليات' })[r] || r || '-';
}
const STATUS_FILTERS = [
  ['all', 'كل الحالات'], ['new', 'الجديدة'], ['awaiting_part', 'بانتظار قطعة'],
  ['pending_confirmation', 'بانتظار تأكيد'], ['confirmed', 'المكتملة'], ['false_alarm', 'إشعارات خاطئة']
];
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

/* ---------- التنقل ---------- */
function go(path) {
  history.pushState({}, '', PUBLIC_PATH + path);
  render();
}
function href(path) { return PUBLIC_PATH + path; }

/* ============================================================
   الراوتر
   ============================================================ */
async function render() {
  params = new URLSearchParams(location.search);
  const seq = ++renderSeq;
  const path = location.pathname || '/';

  if (path === '/t/new') return renderPublicNew(seq);
  if (path === '/t/confirm') return renderConfirm(seq);
  if (path === '/t/track') return renderTrack(seq);
  if (path === '/requester') return renderRequester(seq);

  if (!me) return renderLogin();
  if (!me.profile_complete && params.get('page') !== 'profile') return renderProfileSetup();

  const page = params.get('page') || 'dashboard';
  const allowed = {
    manager: ['dashboard', 'tickets', 'ticket', 'new-request', 'stats', 'purchases', 'inventory', 'equipment', 'branches', 'users', 'settings', 'profile'],
    technician: ['tickets', 'ticket', 'my-tickets', 'inventory', 'settings', 'profile'],
    supervisor: ['tickets', 'ticket', 'inventory', 'purchases', 'settings', 'profile'],
    requester: ['my-tickets', 'new-request', 'settings', 'profile'],
    // E1: دور إدارة المصروفات — صفحتان فقط، وأي ?page= أخرى تُرَدّ لأول صفحة مسموحة
    expenses_manager: ['expenses', 'settings', 'profile'],
    ops_manager: ['dashboard', 'tickets', 'ticket', 'new-request', 'stats', 'purchases', 'equipment', 'branches', 'users', 'settings', 'profile'],
    ops_supervisor: ['dashboard', 'tickets', 'ticket', 'new-request', 'users', 'settings', 'profile']
  }[me.role] || [];
  const target = allowed.includes(page) ? page : (allowed[0] || 'my-tickets');
  if (target !== page) {
    // تحويل لصفحة مسموحة: نصحّح العنوان أيضاً حتى لا يبقى ?page= الممنوعة ظاهراً
    const fixed = new URLSearchParams(location.search);
    fixed.set('page', target);
    history.replaceState(history.state, '', location.pathname + '?' + fixed.toString());
    params = new URLSearchParams(location.search);
  }

  try {
    switch (target) {
      case 'dashboard': return await renderDashboard(seq);
      case 'stats': return await renderStats(seq);
      case 'tickets': return await renderTickets(seq);
      case 'ticket': return await renderTicketDetail(seq);
      case 'new-request': return await renderNewRequest(seq);
      case 'my-tickets': return await renderMyTickets(seq);
      case 'purchases': return await renderPurchases(seq);
      case 'inventory': return await renderInventory(seq);
      case 'expenses': return await renderExpenses(seq);
      case 'equipment': return await renderEquipment(seq);
      case 'branches': return await renderBranches(seq);
      case 'users': return await renderUsers(seq);
      case 'settings': return await renderSettings(seq);
      case 'profile': return renderProfileSetup();
      default: return renderLogin();
    }
  } catch (err) {
    if (seq !== renderSeq) return;
    if (err.message && err.message.indexOf('401') >= 0) {
      me = null;
      return renderLogin();
    }
    app.innerHTML = '<div class="card"><div class="alert err">' + h(err.message) + '</div>' +
      '<button class="btn" data-act="reload">إعادة المحاولة</button></div>';
  }
}

/* ============================================================
   الدخول وإكمال البيانات
   ============================================================ */
function renderLogin() {
  closeModal(); // لا تبقى نافذة مفتوحة (مثل خطأ تغيير الرقم السري) بعد الخروج أو قبل دخول مستخدم آخر
  resetWaSessionState(); // لا تنتقل حالة/QR من حساب سابق إلى شاشة الدخول
  const tokenE = params.get('e');
  app.innerHTML = '<div class="login-wrap"><div class="login-card">' +
    '<div class="logo"><img src="/logo.png" alt="شعار"></div>' +
    '<h1>نيوجيزه — نظام الصيانة</h1>' +
    '<p class="sub">تسجيل الدخول لحسابك</p>' +
    (tokenE ? '<div class="alert warn" id="loginQrBanner">سجّل الدخول أولاً لإرسال البلاغ من ملصق QR</div>' : '') +
    '<form data-form="login">' +
    '<div class="field"><label>اسم المستخدم</label><input name="username" autocomplete="username" required></div>' +
    '<div class="field"><label>الرقم السري</label><input name="pin" type="password" autocomplete="current-password" required></div>' +
    '<label style="display:flex;gap:8px;align-items:center;margin:0 0 12px"><input type="checkbox" name="remember" checked style="width:auto"> تذكّر الجهاز ده (90 يوم)</label>' +
    '<button class="btn block" type="submit">دخول</button>' +
    '</form><div id="loginErr"></div>' +
    // M1: لا تُعرض أسماء المستخدمين أو كلمات المرور في صفحة الدخول في أي وضع (demo أو إنتاج)
    (demo ? '<p class="hint" style="margin-top:14px">النسخة التجريبية — أي بيانات تُدخل هنا لا تؤثر على النظام الحقيقي.</p>' : '') +
    '</div></div>';

  if (tokenE) {
    api('/api/public/equipment/' + encodeURIComponent(tokenE)).then((info) => {
      const eq = info && info.equipment;
      const banner = document.getElementById('loginQrBanner');
      if (eq && banner) {
        banner.innerHTML = '🔧 بلاغ صيانة لمعدة: <b>' + h(eq.name) + '</b> — الفرع: <b>' + h(eq.branch_name) + '</b>' +
          (eq.location ? ' (' + h(eq.location) + ')' : '') +
          '<div class="small" style="margin-top:4px">سجّل دخولك بحسابك لفتح نموذج البلاغ لهذه المعدة مباشرةً.</div>';
      }
    }).catch(() => {});
  }

  const form = $('[data-form="login"]');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      const d = await api('/api/auth/login', { method: 'POST', body: { username: fv(form, 'username'), pin: fv(form, 'pin'), remember: !!form.elements.remember.checked } });
      closeModal(); // نافذة مفتوحة من جلسة سابقة لا تظهر مع الحساب الجديد
      me = d.user;
      resetWaSessionState(); // بداية جلسة حساب جديد: لا حالة ولا QR من حساب آخر
      notify('أهلاً بك يا ' + (me.full_name || me.name));
      if (tokenE && location.pathname !== '/t/new') {
        history.replaceState({}, '', PUBLIC_PATH + '/t/new?e=' + encodeURIComponent(tokenE));
        params = new URLSearchParams(location.search);
      }
      if (!me.profile_complete) { render(); return; }
      if (tokenE) go('/t/new?e=' + encodeURIComponent(tokenE));
      else render();
    } catch (err) {
      const box = document.getElementById('loginErr');
      if (box) box.innerHTML = '<div class="alert err">' + h(err.message) + '</div>';
      btn.disabled = false;
    }
  };
}

function renderProfileSetup() {
  app.innerHTML = '<div class="public-wrap"><div class="card">' +
    '<div class="public-head"><div class="logo"><img src="/logo.png" alt="شعار"></div>' +
    '<h1>أكمل بياناتك الشخصية</h1><p>تظهر هذه البيانات في البلاغات ولا يمكن تغييرها لاحقاً</p></div>' +
    '<form data-form="profile">' +
    '<div class="field"><label>الاسم الكامل</label><input name="full_name" required></div>' +
    '<div class="field"><label>رقم الهاتف</label><input name="phone" required dir="ltr"></div>' +
    '<div class="field"><label>المسمى الوظيفي</label><input name="job_title"></div>' +
    '<button class="btn block" type="submit">حفظ والمتابعة</button>' +
    '</form><div id="profileErr"></div></div></div>';
  const form = $('[data-form="profile"]');
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const d = await api('/api/me/profile', { method: 'POST', body: {
        full_name: fv(form, 'full_name'), phone: fv(form, 'phone'), job_title: fv(form, 'job_title')
      } });
      me = d.user;
      render();
    } catch (err) {
      document.getElementById('profileErr').innerHTML = '<div class="alert err">' + h(err.message) + '</div>';
    }
  };
}

/* ============================================================
   الهيكل العام
   ============================================================ */
function menuFor(role) {
  if (role === 'manager') return [
    ['dashboard', '📊', 'لوحة التحكم'], ['tickets', '🎫', 'البلاغات'], ['new-request', '➕', 'بلاغ جديد'],
    ['stats', '📈', 'الإحصائيات'], ['purchases', '🛒', 'طلبات الشراء'], ['inventory', '🏭', 'مخزن الصيانة'],
    ['equipment', '🖨️', 'المعدات'], ['branches', '🏬', 'الفروع'], ['users', '👥', 'المستخدمون'],
    ['settings', '⚙️', 'الإعدادات']
  ];
  if (role === 'technician') return [
    ['tickets', '🎫', 'البلاغات'], ['my-tickets', '📋', 'طلباتي'], ['inventory', '🏭', 'مخزن الصيانة'],
    ['settings', '⚙️', 'الإعدادات']
  ];
  if (role === 'supervisor') return [
    ['tickets', '🎫', 'البلاغات'], ['inventory', '🏭', 'مخزن الصيانة'], ['purchases', '🛒', 'طلبات الشراء'],
    ['settings', '⚙️', 'الإعدادات']
  ];
  // قائمة مدير العمليات ومشرف العمليات: قراءة فقط + بلاغ جديد (المستخدمون لمدير العمليات فقط)
  if (role === 'ops_manager' || role === 'ops_supervisor') {
    const opsItems = [
      ['dashboard', '📊', 'لوحة التحكم'], ['tickets', '🎫', 'البلاغات'], ['new-request', '➕', 'بلاغ جديد']
    ];
    if (role === 'ops_manager') opsItems.push(['stats', '📈', 'الإحصائيات'], ['purchases', '🛒', 'طلبات الشراء'], ['equipment', '🖨️', 'المعدات'], ['branches', '🏬', 'الفروع'], ['users', '👥', 'المستخدمون']);
    else opsItems.push(['users', '👥', 'المستخدمون']);
    opsItems.push(['settings', '⚙️', 'الإعدادات']);
    return opsItems;
  }
  // E1: قائمة إدارة المصروفات = حاجتان فقط — لا بلاغات/مخزن/مشتريات/إحصائيات/معدات/فروع/مستخدمين
  if (role === 'expenses_manager') return [
    ['expenses', '📄', 'ملف الجرد المعتمد'], ['settings', '⚙️', 'الإعدادات']
  ];
  return [['my-tickets', '📋', 'طلباتي'], ['new-request', '➕', 'بلاغ جديد'], ['settings', '⚙️', 'الإعدادات']];
}

function shell(active, title, inner) {
  const items = menuFor(me.role);
  app.innerHTML = '<div class="layout">' +
    '<aside class="sidebar">' +
    '<div class="brand"><img class="side-logo" src="/logo.png" alt="logo"><span>نيوجيزه</span> صيانة</div>' +
    items.map(([k, icon, label]) => '<a data-nav href="' + href('/?page=' + k) + '" class="' + (active === k ? 'active' : '') + '">' + icon + ' ' + label + '</a>').join('') +
    '<div class="user"><b>' + h(me.full_name || me.name) + '</b><div>' + h(roleLabel(me.role)) + '</div>' +
    '<a data-act="logout" href="#" style="display:inline-block;margin-top:8px;color:#93c5fd">🚪 تسجيل الخروج</a></div>' +
    '</aside><div class="sidebar-backdrop" data-act="menu-close"></div><div class="main">' +
    '<div class="topbar"><div style="display:flex;align-items:center;gap:10px">' +
    '<button type="button" class="btn ghost small menu-btn" data-act="menu-toggle" aria-label="القائمة" title="القائمة">☰</button>' +
    '<h2>' + title + '</h2></div><div style="display:flex;align-items:center;gap:12px">' +
    (demo ? '<span class="who">🧪 نسخة تجريبية</span>' : '') +
    '<span class="who">' + h(me.full_name || me.name) + '</span>' +
    // E3: مدير المصروفات لا يرى زر الجرس — /api/notifications ممنوع لهذا الدور (403)
    (me.role === 'expenses_manager' ? '' :
      '<button class="btn ghost small" data-act="notif" title="التنبيهات"><span class="btn-ico" aria-hidden="true">🔔</span><span class="bell-count" id="notifCount" style="display:none">0</span></button>') +
    '</div></div><div class="content">' + inner + '</div></div></div>';
  if (me.role !== 'expenses_manager') refreshNotifications();
}

async function refreshNotifications() {
  // E3: حاجز نهائي — حتى مؤقت الإقلاع (كل 30 ثانية) لا يستدعي النقطة الممنوعة
  if (!me || me.role === 'expenses_manager') return;
  try {
    const d = await api('/api/notifications');
    const el = document.getElementById('notifCount');
    if (el) {
      const unread = d.unread || 0;
      el.textContent = String(unread);
      el.style.display = unread > 0 ? '' : 'none';
    }
  } catch (_) { /* تجاهل */ }
}

function renderNotifPanel(list) {
  const old = document.getElementById('notifPanel');
  if (old) { old.remove(); notifOpen = false; return; }
  notifOpen = true;
  const div = document.createElement('div');
  div.id = 'notifPanel';
  div.className = 'notif-panel';
  div.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
    '<b>التنبيهات</b><button class="btn ghost small" data-act="notif-read">تحديد الكل كمقروء</button></div>' +
    (list.length ? list.map((n) => '<a class="notif-item ' + (n.read_at ? '' : 'unread') + '" data-nav href="' + h(href(n.link || '/')) + '">' +
      '<b>' + h(n.title) + '</b><div class="small muted">' + h(n.body) + '</div>' +
      '<div class="small muted">' + fmtDate(n.created_at) + '</div></a>').join('')
      : '<div class="muted small">لا توجد تنبيهات</div>');
  document.body.appendChild(div);
}

/* ============================================================
   الصفحات العامة
   ============================================================ */
function publicHead(title, sub) {
  return '<div class="public-head">' +
    '<div class="logo"><img src="/logo.png" alt="شعار"></div>' +
    '<h1>' + title + '</h1><p>' + sub + '</p></div>';
}

async function renderPublicNew(seq) {
  const eqToken = params.get('e');
  if (!me) { renderLogin(); return; }
  if (!me.profile_complete) { renderProfileSetup(); return; }
  if (me.role === 'expenses_manager') {
    app.innerHTML = '<div class="public-wrap"><div class="card">' +
      publicHead('بلاغ صيانة جديد', '') +
      '<div class="alert warn">حساب إدارة المصروفات مخصص لتقارير الجرد فقط. سجّل الخروج وادخل بحساب موظف الفرع لتسجيل البلاغ.</div>' +
      '<button class="btn block" data-act="logout">🚪 تسجيل الخروج لتبديل الحساب</button></div></div>';
    return;
  }
  let equipment = null;
  if (eqToken) {
    try { const d = await api('/api/public/equipment/' + encodeURIComponent(eqToken)); equipment = d.equipment; }
    catch (err) {
      app.innerHTML = '<div class="public-wrap"><div class="card"><div class="alert err">' + h(err.message) + '</div>' +
        '<a class="btn ghost" data-nav href="' + href('/?page=new-request') + '">اختيار المعدة يدوياً</a></div></div>';
      return;
    }
  }
  if (seq !== renderSeq) return;
  // لو فُتح /t/new بدون باركود معدة، نحوّله لواجهة البلاغ الجديد الكاملة
  if (!eqToken) { return renderNewRequest(seq); }
  // المعدة العامة أو المعدة التي فُقد فرعها لا تحمل branch_id — يجب اختيار الفرع يدوياً
  const needsBranch = !equipment || equipment.branch_id == null;
  const branchHint = !equipment ? '' : (equipment.branch_name === 'N/A'
    ? '<div class="hint">الفرع الأصلي محذوف — اختر الفرع</div>'
    : '<div class="hint">معدة عامة — اختر الفرع</div>');
  const branchField = '<div class="field"><label>الفرع *</label><select name="branch_id" id="pubBranch" required><option value="">اختر الفرع</option></select>' + branchHint + '</div>';
  const homePage = (me.role === 'manager' || me.role === 'ops_manager' || me.role === 'ops_supervisor') ? 'dashboard' : (me.role === 'requester' ? 'my-tickets' : 'tickets');
  const lockedSummary = equipment
    ? '<div class="grid cols-2" style="margin-bottom:10px">' +
        (needsBranch ? '' : '<div class="field"><label>الفرع (محدد تلقائياً من QR)</label><div class="readonly-code">' + h(equipment.branch_name) + '</div></div>') +
        '<div class="field"><label>المعدة (محددة تلقائياً من QR)</label><div class="readonly-code">' + h(equipment.name) + (equipment.asset_code ? ' — <span dir="ltr">' + h(equipment.asset_code) + '</span>' : '') + '</div></div>' +
      '</div>'
    : '';
  app.innerHTML = '<div class="public-wrap"><div class="card">' +
    '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px">' +
      '<a class="btn ghost small" data-nav href="' + href('/?page=' + homePage) + '">🏠 الرئيسية / طلباتي</a>' +
      '<span class="small muted">👤 ' + h(me.full_name || me.name) + '</span>' +
    '</div>' +
    publicHead('بلاغ عطل جديد للمعدة', equipment ? ('تم التعرف على المعدة والفرع تلقائياً من رمز QR') : 'اشرح العطل بأكبر قدر من الدقة') +
    (equipment ? '<div class="equip-chip"><div class="name">🖥️ ' + h(equipment.name) + '</div>' +
      '<div class="meta">📍 الفرع: <b>' + h(equipment.branch_name) + '</b> · المكان: ' + h(equipment.location || '-') + ' · الكود: <span dir="ltr">' + h(equipment.asset_code || '-') + '</span></div></div>'
      : '<div class="alert warn">لم يتم تحديد معدة — اختر "مشكلة عامة" وحدد السبب والفرع.</div>') +
    '<form data-form="ticket">' +
    (equipment ? '<input type="hidden" name="token" value="' + h(eqToken) + '">' :
      '<div class="field"><label>نوع الطلب</label><select name="general_cause" required><option value="">اختر سبب المشكلة</option>' +
      ['مشكلة في المطبخ', 'مشكلة في الكهرباء', 'مشكلة في المياه', 'مشكلة في التكييف', 'أخرى'].map((x) => '<option>' + h(x) + '</option>').join('') +
      '</select></div>') +
    lockedSummary +
    (needsBranch ? branchField : '') +
    '<div class="field"><label>وصف العطل (100 حرف كحد أقصى) *</label>' +
    '<textarea name="symptoms" id="pubSymptoms" maxlength="100" required placeholder="مثال: ماكينة القهوة لا تسخّن المياه وتصدر صوت طنين"></textarea>' +
    '<div class="hint" style="text-align:left"><span id="pubCount">0</span> حرف / 100</div></div>' +
    '<div class="field"><label>نوع الصيانة *</label><select name="maintenance_type" required>' +
    '<option value="دورية" selected>دورية</option><option value="طارئة">طارئة</option></select>' +
    '<div class="hint">اختر «طارئة» للأعطال التي توقف التشغيل وتحتاج تدخلاً فورياً.</div></div>' +
    '<button class="btn block" type="submit">📨 إرسال بلاغ العطل</button></form><div id="ticketFormErr"></div>' +
    '<p class="hint" style="margin-top:12px">عند الإرسال ستحصل على رابط لتتبع الطلب ورابط لتأكيد اتمام الصيانة.</p>' +
    '</div></div>';
  const pubSym = document.getElementById('pubSymptoms');
  const pubCnt = document.getElementById('pubCount');
  if (pubSym && pubCnt) pubSym.oninput = () => { pubCnt.textContent = String(pubSym.value.length); };
  if (needsBranch) {
    try {
      const d = await api('/api/public/branches');
      branchCache = d.branches;
      const sel = document.getElementById('pubBranch');
      if (sel) sel.innerHTML = '<option value="">اختر الفرع</option>' + d.branches.map((b) => '<option value="' + b.id + '">' + h(b.name) + '</option>').join('');
    } catch (_) { /* تجاهل */ }
  }
  const form = $('[data-form="ticket"]');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = {
      symptoms: fv(form, 'symptoms'),
      maintenance_type: fv(form, 'maintenance_type') || 'دورية',
    };
    if (equipment) {
      body.token = eqToken;
      if (equipment.branch_id == null) body.branch_id = fv(form, 'branch_id');
    } else { body.general_cause = fv(form, 'general_cause'); body.branch_id = fv(form, 'branch_id'); }
    try {
      const d = await api('/api/tickets', { method: 'POST', body });
      app.innerHTML = '<div class="public-wrap"><div class="card"><div class="success-box">' +
        '<div class="ico">✅</div><h2>تم إرسال البلاغ</h2>' +
        '<div class="ticket-num">' + h(d.code) + '</div>' +
        (d.requesterKey ? '<div class="hint" style="margin-top:10px">مفتاح الطلبات (احتفظ به لتتبع كل طلباتك): <b dir="ltr">' + h(d.requesterKey) + '</b> ' +
          '<button class="btn ghost small" data-act="copy-key" data-key="' + h(d.requesterKey) + '">📋 نسخ</button></div>' : '') +
        '<p class="hint">سيصلك تنبيه عند تحديث حالته. احتفظ برابط التتبع:</p>' +
        '<p><a href="' + h(d.trackUrl) + '">🔗 رابط تتبع الطلب</a></p>' +
        '<p><a href="' + h(d.confirmUrl) + '">🔗 رابط تأكيد الصيانة</a></p>' +
        (d.whatsappShareText ? '<p style="margin:12px 0"><a class="btn green" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(d.whatsappShareText) + '">📲 إرسال البلاغ على واتساب بضغطة واحدة</a></p>' : '') +
        '<button class="btn ghost" data-nav href="' + href('/?page=my-tickets') + '">طلباتي</button>' +
        '</div></div></div>';
    } catch (err) {
      document.getElementById('ticketFormErr').innerHTML = '<div class="alert err">' + h(err.message) + '</div>';
    }
  };
}

async function renderConfirm(seq) {
  const token = params.get('token');
  if (!token) { app.innerHTML = '<div class="public-wrap"><div class="alert err">رابط التأكيد غير صالح</div></div>'; return; }
  try {
    const d = await api('/api/public/tickets/confirm/' + encodeURIComponent(token));
    if (seq !== renderSeq) return;
    const t = d.ticket;
    const canAct = t.status === 'pending_confirmation';
    // U3: رسالة حالة صحيحة — «تم التأكيد» فقط للحالة confirmed، وباقي الحالات رسالة محايدة
    const stateMsg = t.status === 'confirmed' ? ['ok', 'تم تأكيد هذا الطلب مسبقاً.']
      : t.status === 'false_alarm' ? ['ok', 'تم إغلاق هذا الطلب كإشعار خاطيء.']
        : t.status === 'awaiting_part' ? ['warn', 'الطلب بانتظار قطعة غيار وليس جاهزاً للتأكيد بعد.']
          : ['warn', 'الطلب ليس جاهزاً للتأكيد بعد.'];
    app.innerHTML = '<div class="public-wrap"><div class="card">' + publicHead('تأكيد اتمام الصيانة', 'طلب رقم ' + h(t.code)) +
      '<div class="kv"><dt>المعدة</dt><dd>' + h(t.equipment_name) + '</dd>' +
      '<dt>الفرع</dt><dd>' + h(t.branch_name) + '</dd>' +
      '<dt>وصف العطل</dt><dd>' + h(t.symptoms) + '</dd>' +
      '<dt>ملاحظة الفني</dt><dd>' + h(t.resolution_note || '-') + '</dd>' +
      '<dt>الحالة</dt><dd>' + statusBadge(t.status) + '</dd></div>' +
      (canAct ? '<hr style="margin:18px 0;border:0;border-top:1px solid var(--line)">' +
        '<div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn green" data-act="confirm" data-token="' + h(token) + '">✅ تم، أؤكد الصيانة</button>' +
        '<button class="btn red" data-act="reject" data-token="' + h(token) + '">✖️ لم تتم — اعتراض</button></div>' +
        '<p class="hint" style="margin-top:10px">في حالة الاعتراض سيعود الطلب للفني ليكمل العمل.</p>'
        : '<div class="alert ' + stateMsg[0] + '" style="margin-top:16px">' + stateMsg[1] + '</div>') +
      '</div></div>';
  } catch (err) {
    app.innerHTML = '<div class="public-wrap"><div class="alert err">' + h(err.message) + '</div></div>';
  }
}

async function renderTrack(seq) {
  const code = params.get('code');
  if (!code) {
    app.innerHTML = '<div class="public-wrap"><div class="card">' + publicHead('تتبع الطلب', 'أدخل كود الطلب') +
      // S4: صيغة الكود الجديدة MT-YYYYMMDD-XXXXXX (6 أحرف سداسية عشوائية)
      '<form data-form="track"><div class="field"><label>كود الطلب</label><input name="code" required dir="ltr" placeholder="MT-20260101-A1B2C3">' +
      '<div class="hint">أدخل كود الطلب كما يظهر في إشعار البلاغ — مثال: MT-20260101-A1B2C3</div></div>' +
      '<button class="btn block" type="submit">تتبع</button></form></div></div>';
    const form = $('[data-form="track"]');
    form.onsubmit = (e) => { e.preventDefault(); go('/t/track?code=' + encodeURIComponent(fv(form, 'code'))); };
    return;
  }
  try {
    const d = await api('/api/public/tickets/track/' + encodeURIComponent(code));
    if (seq !== renderSeq) return;
    const t = d.ticket;
    app.innerHTML = '<div class="public-wrap"><div class="card">' + publicHead('حالة الطلب', 'كود ' + h(t.code)) +
      '<div class="kv"><dt>الحالة</dt><dd>' + statusBadge(t.status) + '</dd>' +
      '<dt>المعدة</dt><dd>' + h(t.equipment_name) + '</dd>' +
      '<dt>الفرع</dt><dd>' + h(t.branch_name) + '</dd>' +
      '<dt>تاريخ البلاغ</dt><dd>' + fmtDate(t.created_at) + '</dd>' +
      '<dt>وصف العطل</dt><dd>' + h(t.symptoms) + '</dd></div>' +
      '<div class="hint" style="margin-top:14px">للاستعلام عن كل طلباتك استخدم <b>مفتاح الطلبات</b> فقط (36 خانة سداسية عشرية ظهرت لك عند إرسال البلاغ) في صفحة <a href="' + href('/requester') + '">مقدم الطلب</a>.</div>' +
      '</div></div>';
  } catch (err) {
    app.innerHTML = '<div class="public-wrap"><div class="alert err">' + h(err.message) + '</div></div>';
  }
}

async function renderRequester(seq) {
  if (!me || me.role !== 'requester') {
    app.innerHTML = '<div class="public-wrap"><div class="card">' + publicHead('بوابة مقدم الطلب', 'تتبع طلباتك أو أرسل بلاغاً جديداً') +
      '<div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center">' +
      '<a class="btn" href="' + href('/t/new') + '">➕ بلاغ جديد</a>' +
      '<button class="btn ghost" data-act="mykeys">🔎 تتبع طلباتي</button></div>' +
      '<div id="keyResult"></div></div></div>';
    return;
  }
  go('/?page=my-tickets');
}

/* ============================================================
   لوحة التحكم
   ============================================================ */
async function renderDashboard(seq) {
  const d = await api('/api/dashboard');
  if (seq !== renderSeq) return;
  const cards = [
    ['🎫', 'إجمالي البلاغات', d.totals.all], ['🔓', 'بلاغات مفتوحة', d.totals.open],
    ['🏬', 'الفروع', d.totals.branches], ['🖨️', 'المعدات', d.totals.equipment]
  ];
  let inner = '<div class="grid cols-4">' + cards.map(([ic, label, val]) =>
    '<div class="stat"><span class="icon">' + ic + '</span><div class="label">' + label + '</div><div class="value">' + fmtNum(val) + '</div></div>').join('') + '</div>' +
    '<div class="grid cols-2" style="margin-top:18px">' +
    '<div class="card"><h3>البلاغات حسب الحالة</h3>' +
    d.byStatus.map((s) => '<div style="margin-bottom:10px"><div style="display:flex;justify-content:space-between">' +
      '<span>' + statusBadge(s.status === 'new' ? 'new' : s.status) + '</span><b>' + s.n + '</b></div>' +
      '<div class="bar"><i style="width:' + (d.totals.all ? Math.round(s.n / d.totals.all * 100) : 0) + '%"></i></div></div>').join('') +
    '</div><div class="card"><h3>البلاغات حسب الفرع</h3>' +
    d.byBranch.map((b) => '<div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--line);padding:8px 0">' +
      '<span>' + h(b.branch) + '</span><b>' + b.n + '</b></div>').join('') + '</div></div>' +
    '<div class="card" style="margin-top:18px"><h3>آخر البلاغات</h3><div class="table-wrap"><table><thead><tr>' +
    '<th>الكود</th><th>المعدة</th><th>الفرع</th><th>الوصف</th><th>الحالة</th><th>التاريخ</th></tr></thead><tbody>' +
    d.recent.map((t) => '<tr data-nav href="' + href('/?page=ticket&id=' + t.id) + '" style="cursor:pointer">' +
      '<td dir="ltr">' + h(t.code) + '</td><td>' + h(t.equipment_name) + '</td><td>' + h(t.branch_name) + '</td>' +
      '<td>' + h(t.symptoms) + '</td><td>' + statusBadge(t.status) + '</td><td>' + fmtDate(t.created_at) + '</td></tr>').join('') +
    '</tbody></table></div></div>';

  // بند «المطلوب شرائها»: طلبات الشراء غير المشتراة (بانتظار الموافقة + موافقة عليه)
  const purchaseRows = (d.purchasePending || []).map((p) => '<tr>' +
    '<td>' + h(p.name) + '</td><td>' + h(p.qty) + '</td>' +
    '<td><span class="badge ' + (p.status === 'pending' ? 'awaiting_part' : 'confirmed') + '">' +
    h(p.status === 'pending' ? 'بانتظار الموافقة' : 'موافقة عليه') + '</span></td>' +
    '<td>' + h(p.branch_name || '-') + '</td><td dir="ltr">' + h(p.ticket_code || '-') + '</td></tr>').join('');
  if (me.role !== 'ops_supervisor') inner += '<div class="card" style="margin-top:18px"><div class="row"><h3 style="margin:0">🛒 المطلوب شرائها</h3>' +
    '<span class="spacer"></span><span class="muted">' + (d.purchasePending || []).length + ' طلب</span>' +
    '<a class="btn ghost small" data-nav href="' + href('/?page=purchases') + '">فتح طلبات الشراء</a></div>' +
    '<div class="table-wrap"><table><thead><tr>' +
    '<th>اسم القطعة</th><th>الكمية</th><th>الحالة</th><th>الفرع</th><th>البلاغ</th></tr></thead><tbody>' +
    (purchaseRows || '<tr><td colspan="5" class="muted">لا توجد قطع مطلوب شراؤها</td></tr>') +
    '</tbody></table></div></div>';
  shell('dashboard', '📊 لوحة التحكم', inner);
}

/* ============================================================
   الإحصائيات
   ============================================================ */
async function renderStats(seq) {
  const d = await api('/api/stats/maintenance');
  if (seq !== renderSeq) return;
  const t = d.totals;
  const kpis = [
    ['زمن التوقف (ساعة)', t.downtimeHours], ['متوسط الإصلاح MTTR', t.mttrHours],
    ['متوسط زمن بين الأعطال', t.mtbfHours], ['الجاهزية %', t.availability],
    ['الأداء %', t.performance], ['الجودة %', t.quality],
    ['OEE %', t.oee], ['متوسط OEE %', t.avgOee]
  ];
  const inner = '<div class="grid cols-4">' + kpis.map(([label, val]) => '<div class="stat"><div class="label">' + label + '</div><div class="value">' + fmtNum(val) + '</div></div>').join('') + '</div>' +
    '<div class="card" style="margin-top:18px"><h3>الشهرية</h3><div class="table-wrap"><table><thead><tr>' +
    '<th>الشهر</th><th>البلاغات</th><th>ساعات التوقف</th><th>جاهزية %</th><th>كفاءة %</th><th>جودة %</th><th>OEE %</th></tr></thead><tbody>' +
    d.months.map((m) => '<tr><td>' + h(m.label) + '</td><td>' + m.tickets + '</td><td>' + fmtNum(m.downtime) + '</td>' +
      '<td>' + m.availability + '</td><td>' + m.performance + '</td><td>' + m.quality + '</td><td><b>' + m.oee + '</b></td></tr>').join('') +
    '</tbody></table></div></div>' +
    '<div class="grid cols-2"><div class="card"><h3>حسب المعدة</h3><div class="table-wrap"><table><thead><tr><th>المعدة</th><th>الفرع</th><th>البلاغات</th><th>توقف</th></tr></thead><tbody>' +
    d.byEquipment.map((e) => '<tr><td>' + h(e.equipment) + '</td><td>' + h(e.branch) + '</td><td>' + e.tickets + '</td><td>' + fmtNum(e.downtime) + '</td></tr>').join('') +
    '</tbody></table></div></div><div class="card"><h3>حسب الفرع</h3><div class="table-wrap"><table><thead><tr><th>الفرع</th><th>البلاغات</th><th>توقف</th></tr></thead><tbody>' +
    d.byBranch.map((b) => '<tr><td>' + h(b.branch) + '</td><td>' + b.tickets + '</td><td>' + fmtNum(b.downtime) + '</td></tr>').join('') +
    '</tbody></table></div></div></div>';
  shell('stats', '📈 إحصائيات الصيانة', inner);
}

/* ============================================================
   البلاغات
   ============================================================ */
async function renderTickets(seq) {
  const status = params.get('status') || 'all';
  const branch = params.get('branch') || 'all';
  const month = params.get('month') || 'all';
  const year = params.get('year') || 'all';
  const mine = params.get('mine') === '1' ? '1' : '0';
  const qs = '?status=' + encodeURIComponent(status) + '&branch=' + encodeURIComponent(branch) +
    '&month=' + encodeURIComponent(month) + '&year=' + encodeURIComponent(year) + '&mine=' + mine;
  const [d, bd] = await Promise.all([
    api('/api/tickets' + qs),
    api('/api/branches').catch(() => ({ branches: [] }))
  ]);
  if (seq !== renderSeq) return;
  branchCache = bd.branches;
  const canManage = ['manager', 'technician', 'supervisor'].includes(me.role);
  const filters = STATUS_FILTERS.filter(([k]) => !['technician', 'supervisor', 'ops_manager', 'ops_supervisor'].includes(me.role) || !['confirmed', 'false_alarm'].includes(k));
  const options = (arr, selected) => arr.map(([v, l]) => '<option value="' + h(v) + '"' + (String(v) === String(selected) ? ' selected' : '') + '>' + h(l) + '</option>').join('');
  const months = [['all', 'كل الشهور']].concat(AR_MONTHS.map((m, i) => [i + 1, m]));
  const years = [['all', 'كل السنوات'], [new Date().getFullYear(), new Date().getFullYear()], [new Date().getFullYear() - 1, new Date().getFullYear() - 1]];
  const inner = '<div class="card"><div class="row">' +
    '<select data-filter="status" style="width:auto">' + options(filters, status) + '</select>' +
    '<select data-filter="branch" style="width:auto">' + options([['all', 'كل الفروع']].concat(bd.branches.map((b) => [b.id, b.name])), branch) + '</select>' +
    '<select data-filter="month" style="width:auto">' + options(months, month) + '</select>' +
    '<select data-filter="year" style="width:auto">' + options(years, year) + '</select>' +
    (canManage ? '<label style="display:flex;gap:6px;align-items:center;margin:0"><input type="checkbox" data-filter="mine" style="width:auto"' + (mine === '1' ? ' checked' : '') + '> لي فقط</label>' : '') +
    '<span class="spacer"></span><span class="muted">' + d.tickets.length + ' بلاغ</span></div></div>' +
    '<div class="card"><div class="table-wrap"><table><thead><tr>' +
    '<th>الكود</th><th>المعدة</th><th>الفرع</th><th>وصف العطل</th><th>الفني</th><th>الحالة</th><th>التاريخ</th></tr></thead><tbody>' +
    (d.tickets.length ? d.tickets.map((t) => '<tr data-nav href="' + href('/?page=ticket&id=' + t.id) + '" style="cursor:pointer">' +
      '<td dir="ltr">' + h(t.code) + '</td><td>' + h(t.equipment_name) + '</td><td>' + h(t.branch_name) + '</td>' +
      '<td class="col-desc">' + h(t.symptoms) + '</td><td>' + h(t.technician_name || '-') + '</td><td>' + statusBadge(t.status) + '</td>' +
      '<td>' + fmtDate(t.created_at) + '</td></tr>').join('')
      : '<tr><td colspan="7" class="muted">لا توجد بلاغات مطابقة</td></tr>') +
    '</tbody></table></div></div>';
  shell('tickets', '🎫 البلاغات', inner);
}

// S10: مسار مشترك للمدير والمشرف — لا localStorage ولا /api/users (مدير فقط)
async function loadAssignableUsers() {
  try {
    const d = await api('/api/users/assignable');
    return d.users || d.assignable || [];
  } catch (_) {
    // توافق فقط مع المدير لو المسار الجديد غير محمّل بعد؛ المشرف يعتمد على المسار المشترك
    try {
      if (me && me.role === 'manager') { const d = await api('/api/users'); return d.users || []; }
    } catch (__) { /* تجاهل */ }
    return [];
  }
}

async function openAssignStartModal(id, status) {
  const users = await loadAssignableUsers();
  const eligible = users.filter((u) => ['technician', 'supervisor', 'manager'].includes(u.role));
  // المشرف لا يرى مدير الصيانة في قائمته إطلاقاً؛ المدير يراه كخيار عادي ومفعّل
  const list = me.role === 'manager' ? eligible : eligible.filter((u) => u.role !== 'manager');
  // S10: لو المسار رجع قائمة (حتى فاضية) المودال لازم يفتح — ما نمنعش بسبب «لا توجد بيانات»
  modal('<h3>▶️ بدء التنفيذ — تسند إلى</h3><form data-form="assign-start">' +
    '<input type="hidden" name="id" value="' + h(id) + '"><input type="hidden" name="status" value="' + h(status) + '">' +
    '<div class="field"><label>تسند إلى *</label><select name="assigned_to">' +
    '<option value="">— اختر الفني المسؤول عن الإصلاح —</option>' +
    list.map((u) => '<option value="' + h(u.id) + '">' + h(u.name) + ' — ' + h(roleLabel(u.role)) + '</option>').join('') +
    '</select><div class="hint">لا يوجد إسناد تلقائي — يجب اختيار المستخدم صراحةً من القائمة.</div></div>' +
    '<div id="assignStartErr"></div>' +
    '<div class="actions"><button class="btn green" type="submit">إسناد وبدء التنفيذ</button>' +
    '<button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
}

async function renderTicketDetail(seq) {
  const id = params.get('id');
  if (!id) { app.innerHTML = '<div class="card alert err">رقم البلاغ غير صالح</div>'; return; }
  const d = await api('/api/tickets/' + encodeURIComponent(id));
  if (seq !== renderSeq) return;
  const t = d.ticket;
  const canManage = ['manager', 'technician', 'supervisor'].includes(me.role);
  const busy = ['new', 'assigned', 'in_progress', 'awaiting_part'].includes(t.status);
  const canClose = canManage && ['assigned', 'in_progress'].includes(t.status);
  const actions = [];
  // A1: المدير والمشرف يختاران المسؤول صراحةً عند بدء التنفيذ؛ الفني يحتفظ بالزرار القديم بلا مودال
  const pickAssignee = canManage && ['manager', 'supervisor'].includes(me.role);
  if (canManage && t.status === 'new') {
    actions.push(pickAssignee
      ? '<button class="btn" data-act="manager-start" data-id="' + t.id + '" data-status="' + h(t.status) + '">▶️ بدء التنفيذ</button>'
      : '<button class="btn" data-act="assign" data-id="' + t.id + '">📌 استلام/إسناد</button>');
  }
  if (canManage && t.status === 'assigned') {
    actions.push(pickAssignee
      ? '<button class="btn" data-act="manager-start" data-id="' + t.id + '" data-status="' + h(t.status) + '">▶️ بدء التنفيذ</button>'
      : '<button class="btn" data-act="start" data-id="' + t.id + '">▶️ بدء التنفيذ</button>');
  }
  if (canClose) actions.push('<button class="btn green" data-act="close" data-id="' + t.id + '" data-branch="' + h(t.branch_id || '') + '">✅ إغلاق وإرسال للتأكيد</button>');
  if (canManage && t.status === 'in_progress') {
    actions.push('<button class="btn amber" data-act="part" data-id="' + t.id + '" data-branch="' + h(t.branch_id || '') + '">🛒 طلب قطعة غيار</button>');
    actions.push('<button class="btn ghost" data-act="false-alarm" data-id="' + t.id + '">🚫 إشعار خاطيء</button>');
  }
  if (canManage && t.status === 'awaiting_part') actions.push('<button class="btn green" data-act="resume" data-id="' + t.id + '">▶️ استئناف بعد وصول القطعة</button>');
  if (canManage && ['pending_confirmation', 'confirmed', 'false_alarm'].includes(t.status)) actions.push('<button class="btn ghost" data-act="reopen" data-id="' + t.id + '">🔄 إعادة فتح</button>');
  if (canManage) actions.push('<button class="btn ghost" data-act="notify-text" data-id="' + t.id + '">📋 نص الإشعار</button>');
  if (me.role === 'manager' && ['new', 'assigned', 'in_progress'].includes(t.status)) actions.push('<button class="btn red" data-act="del-ticket" data-id="' + t.id + '">🗑️ حذف</button>');
  // A2: لوحة إدارة الحالة والإسناد — للمدير فقط (الوكيل 2 يوفّر PATCH /api/tickets/:id/manage)
  let manageCard = '';
  if (me.role === 'manager') {
    const users = await loadAssignableUsers();
    const eligible = users.filter((u) => ['technician', 'supervisor', 'manager'].includes(u.role));
    const statusOpts = Object.keys(STATUS_LABEL).map((k) =>
      '<option value="' + k + '"' + (k === t.status ? ' selected' : '') + '>' + h(statusLabel(k)) + '</option>').join('');
    const userOpts = '<option value="">— بلا إسناد —</option>' + eligible.map((u) =>
      '<option value="' + h(u.id) + '"' + (String(u.id) === String(t.assigned_to) ? ' selected' : '') + '>' +
      h(u.name) + ' — ' + h(roleLabel(u.role)) + '</option>').join('');
    manageCard = '<div class="card"><h3>🛠️ إدارة البلاغ (مدير الصيانة)</h3>' +
      '<p class="hint">تعديل الحالة والإسناد في أي وقت — هذه اللوحة متاحة لمدير الصيانة فقط.</p>' +
      '<form data-form="ticket-manage"><input type="hidden" name="id" value="' + h(t.id) + '">' +
      '<div class="grid cols-2"><div class="field"><label>الحالة</label><select name="status">' + statusOpts + '</select></div>' +
      '<div class="field"><label>الإسناد إلى</label><select name="assigned_to">' + userOpts + '</select></div></div>' +
      '<div id="manageErr"></div><button class="btn" type="submit">💾 حفظ التغييرات</button></form></div>';
  }
  const kv = [
    ['الكود', '<span dir="ltr">' + h(t.code) + '</span>'], ['الحالة', statusBadge(t.status)],
    ['الفرع', h(t.branch_name)], ['المعدة', h(t.equipment_name) + (t.equipment_model ? ' — ' + h(t.equipment_model) : '')],
    ['كود الأصل', h(t.asset_code || '-')], ['الموقع', h(t.location || '-')],
    ['نوع الصيانة', h(t.maintenance_type || '-')], ['مقدم الطلب', h(t.requester_name)],
    ['رقم الهاتف', h(t.requester_phone || '-')], ['الفني', h(t.technician_name || '-')],
    ['تاريخ البلاغ', fmtDate(t.created_at)], ['تاريخ الإغلاق', fmtDate(t.closed_at)],
    ['وصف العطل', h(t.symptoms)], ['سبب عام', h(t.general_cause || '-')],
    ['نتيجة الصيانة', h(t.resolution_note || '-')], ['سبب الاعتراض', h(t.rejection_reason || '-')]
  ];
  const inner = '<div class="card"><div class="row" style="justify-content:space-between"><h3 style="margin:0">تفاصيل البلاغ ' + h(t.code) + '</h3>' +
    '<div class="row">' + actions.join('') + '</div></div></div>' +
    manageCard +
    '<div class="grid cols-2"><div class="card"><h3>البيانات</h3><dl class="kv">' +
    kv.map(([k, v]) => '<dt>' + k + '</dt><dd>' + v + '</dd>').join('') + '</dl></div>' +
    '<div class="card"><h3>مسار البلاغ</h3><ul class="timeline">' +
    (t.actions || []).map((a) => '<li><div class="t-action">' + h(a.action) + ' — ' + h(a.actor) + '</div>' +
      (a.note ? '<div class="t-note">' + h(a.note) + '</div>' : '') +
      '<div class="t-meta">' + fmtDate(a.created_at) + '</div></li>').join('') +
    '</ul>' + ((t.parts || []).length ? '<h3 style="margin-top:16px">قطع الغيار المستخدمة</h3><div class="table-wrap"><table><thead><tr><th>اسم القطعة</th><th>العدد</th><th>ملاحظات</th></tr></thead><tbody>' +
      t.parts.map((p) => '<tr><td>' + h(p.name) + '</td><td>' + h(p.qty) + '</td><td>' + h(p.notes || '-') + '</td></tr>').join('') + '</tbody></table></div>' : '') +
    '</div></div>';
  shell('ticket', '🎫 ' + h(t.code), inner);
}

/* ============================================================
   بلاغ جديد / طلباتي
   ============================================================ */
async function renderNewRequest(seq) {
  if (seq !== renderSeq) return;
  const mode = window.__newReqMode || 'equipment';
  const tabs = '<div class="row" style="justify-content:center;margin-bottom:16px;flex-wrap:wrap">' +
    '<button type="button" class="btn green" data-act="scan-eq-qr">📷 مسح QR المعدة</button>' +
    '<button type="button" class="btn ' + (mode === 'equipment' ? '' : 'ghost') + '" data-act="req-mode" data-mode="equipment">🖥️ معدة</button>' +
    '<button type="button" class="btn ' + (mode === 'general' ? '' : 'ghost') + '" data-act="req-mode" data-mode="general">⚡ مشكلة عامة</button></div>';

  const firstLabel = mode === 'equipment' ? 'المعدة *' : 'سبب المشكلة *';
  const firstId = mode === 'equipment' ? 'reqEquip' : 'reqCause';
  const firstOptions = mode === 'equipment'
    ? '<option value="">— اختر الفرع أولاً —</option>'
    : '<option value="">— اختر الفرع أولاً —</option><option value="كهرباء">⚡ كهرباء</option><option value="مياه">💧 مياه</option><option value="أخرى">📝 أخرى</option>';
  const formHtml = '<div class="grid cols-2">' +
    '<div class="field"><label>الفرع *</label><select name="branch_id" id="reqBranch"><option value="">— اختر الفرع —</option></select></div>' +
    '<div class="field"><label>' + firstLabel + '</label><select ' + (mode === 'equipment' ? 'name="equipment_id"' : 'name="general_cause"') +
    ' id="' + firstId + '" disabled>' + firstOptions + '</select></div></div>' +
    '<p class="hint" id="reqHint">' + (mode === 'equipment' ? 'اختر الفرع أولاً لتظهر معداته.' : 'اختر الفرع أولاً ثم السبب. الشرح إلزامي ولا يتعدى 50 كلمة.') + '</p>';

  // زرار الرجوع خاص بصفحة «بلاغ جديد» فقط — في أقصى اليسار بصرياً حتى في تخطيط RTL
  app.innerHTML = '<div class="public-wrap"><div class="card">' +
    '<div class="new-request-back-row" style="display:flex;direction:ltr;justify-content:flex-start;margin-bottom:6px">' +
    '<button type="button" class="btn ghost small" data-act="back" data-new-request-back>← رجوع</button></div>' +
    publicHead('بلاغ صيانة جديد', mode === 'equipment' ? 'اختر المعدة اللي فيها العطل' : 'اشرح المشكلة العامة') +
    tabs +
    '<form data-form="ticket2">' + formHtml +
    '<div class="field"><label>' + (mode === 'general' ? 'شرح المشكلة (50 كلمة كحد أقصى) *' : 'وصف العطل (100 حرف كحد أقصى) *') + '</label>' +
    '<textarea name="symptoms" id="reqSymptoms" ' + (mode === 'general' ? 'data-maxwords="50"' : 'maxlength="100"') + ' required></textarea>' +
    '<div class="hint" style="text-align:left"><span id="reqCount">0</span> ' + (mode === 'general' ? 'كلمة / 50' : 'حرف / 100') + '</div></div>' +
    // حقل النوع مشترك بين تبويبي «معدة» و«مشكلة عامة» — يوضَع بعد الشرح قبل زر الإرسال
    '<div class="field"><label>نوع الصيانة *</label><select name="maintenance_type" required>' +
    '<option value="دورية" selected>دورية</option><option value="طارئة">طارئة</option></select>' +
    '<div class="hint">اختر «طارئة» للأعطال التي تحتاج تدخلاً فورياً.</div></div>' +
    '<button class="btn block" type="submit">إرسال البلاغ</button></form><div id="ticket2Err"></div></div></div>';

  const countEl = document.getElementById('reqCount');
  const symptomsEl = document.getElementById('reqSymptoms');
  if (symptomsEl && countEl) symptomsEl.oninput = () => {
    const n = mode === 'general'
      ? symptomsEl.value.trim().split(/\s+/).filter(Boolean).length
      : symptomsEl.value.length;
    const max = mode === 'general' ? 50 : 100;
    countEl.textContent = String(n);
    countEl.style.color = n > max ? '#dc2626' : '';
  };

  const form = $('[data-form="ticket2"]');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const err = document.getElementById('ticket2Err');
    err.innerHTML = '';
    const symptoms = fv(form, 'symptoms').trim();
    if (!symptoms) { err.innerHTML = '<div class="alert err">الشرح مطلوب.</div>'; return; }
    const maintenanceType = fv(form, 'maintenance_type') || 'دورية';
    if (!['دورية', 'طارئة'].includes(maintenanceType)) {
      err.innerHTML = '<div class="alert err">اختر نوع الصيانة: دورية أو طارئة.</div>'; return;
    }
    const body = { symptoms, maintenance_type: maintenanceType };
    if (mode === 'general') {
      body.general_cause = fv(form, 'general_cause');
      body.branch_id = fv(form, 'branch_id');
      if (!body.branch_id || !body.general_cause) { err.innerHTML = '<div class="alert err">اختر الفرع والسبب.</div>'; return; }
      const words = symptoms.split(/\s+/).filter(Boolean).length;
      if (words > 50) { err.innerHTML = '<div class="alert err">الشرح لا يتعدى 50 كلمة.</div>'; return; }
    } else {
      if (!fv(form, 'branch_id')) { err.innerHTML = '<div class="alert err">اختر الفرع.</div>'; return; }
      body.equipment_id = fv(form, 'equipment_id');
      if (!body.equipment_id) { err.innerHTML = '<div class="alert err">اختر المعدة.</div>'; return; }
    }
    try {
      const d = await api('/api/tickets', { method: 'POST', body });
      app.innerHTML = '<div class="public-wrap"><div class="card"><div class="success-box"><div class="ico">✅</div>' +
        '<h2>تم إرسال البلاغ</h2><div class="ticket-num">' + h(d.code) + '</div>' +
        (d.requesterKey ? '<div class="hint" style="margin-top:10px">مفتاح الطلبات (احتفظ به لتتبع كل طلباتك): <b dir="ltr">' + h(d.requesterKey) + '</b> ' +
          '<button class="btn ghost small" data-act="copy-key" data-key="' + h(d.requesterKey) + '">📋 نسخ</button></div>' : '') +
        '<p><a href="' + h(d.trackUrl) + '">🔗 تتبع الطلب</a> · <a href="' + h(d.confirmUrl) + '">🔗 تأكيد الصيانة</a></p>' +
        (d.whatsappShareText ? '<p style="margin:12px 0"><a class="btn green" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(d.whatsappShareText) + '">📲 إرسال البلاغ على واتساب بضغطة واحدة</a></p>' : '') +
        '<button class="btn ghost" data-nav href="' + href('/?page=my-tickets') + '">طلباتي</button></div></div></div>';
    } catch (err2) { err.innerHTML = '<div class="alert err">' + h(err2.message) + '</div>'; }
  };

  try {
    const [b, e] = await Promise.all([
      api('/api/public/branches'),
      api('/api/public/equipment')
    ]);
    if (seq !== renderSeq) return;
    branchCache = b.branches;
    equipmentCache = e.equipment;

    const branchSel = document.getElementById('reqBranch');
    const firstSel = document.getElementById(firstId);
    const hint = document.getElementById('reqHint');
    const defaultHint = mode === 'equipment'
      ? 'اختر الفرع أولاً لتظهر معداته.'
      : 'اختر الفرع أولاً ثم السبب. الشرح إلزامي ولا يتعدى 50 كلمة.';
    if (branchSel && firstSel) {
      branchSel.innerHTML = '<option value="">— اختر الفرع —</option>' +
        branchCache.map((x) => '<option value="' + x.id + '">' + h(x.name) + '</option>').join('');
      branchSel.onchange = () => {
        const bid = branchSel.value;
        if (!bid) {
          firstSel.disabled = true;
          firstSel.innerHTML = firstOptions;
          firstSel.value = '';
          if (hint) hint.textContent = defaultHint;
          return;
        }
        firstSel.disabled = false;
        if (mode === 'equipment') {
          const rows = equipmentCache.filter((x) => String(x.branch_id) === String(bid));
          if (!rows.length) {
            firstSel.disabled = true;
            firstSel.innerHTML = '<option value="">— لا توجد معدات مسجّلة في هذا الفرع —</option>';
            if (hint) hint.textContent = 'لا توجد معدات مسجّلة في هذا الفرع — اختر فرعاً آخر.';
          } else {
            firstSel.innerHTML = '<option value="">— اختر المعدة —</option>' +
              rows.map((x) => '<option value="' + x.id + '">' + h(x.name + (x.asset_code ? ' — ' + x.asset_code : '')) + '</option>').join('');
            if (hint) hint.textContent = 'اختر المعدة من قائمة معدات الفرع.';
          }
        } else {
          firstSel.value = '';
          if (hint) hint.textContent = 'اختر السبب ثم اكتب الشرح (50 كلمة كحد أقصى).';
        }
      };
    }
  } catch (_) { /* تجاهل */ }
}

async function renderMyTickets(seq) {
  const d = await api('/api/my-tickets');
  if (seq !== renderSeq) return;
  const inner = '<div class="card"><h3>طلباتي</h3><div class="table-wrap"><table><thead><tr>' +
    '<th>الكود</th><th>المعدة</th><th>الفرع</th><th>الوصف</th><th>الحالة</th><th>التاريخ</th><th>تأكيد</th></tr></thead><tbody>' +
    (d.tickets.length ? d.tickets.map((t) => '<tr><td dir="ltr">' + h(t.code) + '</td><td>' + h(t.equipment_name) + '</td>' +
      '<td>' + h(t.branch_name) + '</td><td>' + h(t.symptoms) + '</td><td>' + statusBadge(t.status) + '</td>' +
      '<td>' + fmtDate(t.created_at) + '</td><td>' +
      (t.status === 'pending_confirmation' ? '<a class="btn green small" href="' + href('/t/confirm?token=' + encodeURIComponent(t.confirm_token)) + '">تأكيد</a>' : '-') +
      '</td></tr>').join('')
      : '<tr><td colspan="7" class="muted">لا توجد طلبات</td></tr>') +
    '</tbody></table></div></div>';
  shell('my-tickets', '📋 طلباتي', inner);
}

/* ============================================================
   طلبات الشراء
   ============================================================ */
async function renderPurchases(seq) {
  const d = await api('/api/purchase-requests?status=' + encodeURIComponent(params.get('status') || 'all'));
  if (seq !== renderSeq) return;
  const isManager = me.role === 'manager';
  const inner = '<div class="card"><div class="row"><h3 style="margin:0">طلبات الشراء</h3><span class="spacer"></span>' +
    (isManager ? '<button class="btn ghost small" data-act="export-purchases">📥 تصدير المعتمدة (Excel)</button>' : '') +
    '<select data-filter="pr-status" style="width:auto">' +
    [['all', 'كل الحالات'], ['pending', 'بانتظار الموافقة'], ['approved', 'موافقة عليه'], ['purchased', 'تم الشراء']]
      .map(([v, l]) => '<option value="' + v + '"' + ((params.get('status') || 'all') === v ? ' selected' : '') + '>' + l + '</option>').join('') +
    '</select></div></div>' +
    '<div class="card"><div class="table-wrap"><table><thead><tr><th>#</th><th>البلاغ</th><th>الفرع</th><th>المعدة</th>' +
    '<th>كود القطعة</th><th>القطعة</th><th>العدد</th><th>الملاحظات</th><th>الحالة</th><th>التاريخ</th><th>إجراءات</th></tr></thead><tbody>' +
    (d.requests.length ? d.requests.map((r) => '<tr><td>' + r.id + '</td><td dir="ltr">' + h(r.ticket_code || '-') + '</td>' +
      '<td>' + h(r.branch_name || '-') + '</td><td>' + h(r.equipment_name || '-') + '</td><td dir="ltr">' + h(r.part_no || '-') + '</td>' +
      '<td>' + h(r.name) + '</td><td>' + h(r.qty) + '</td><td>' + h(r.notes || '-') + '</td>' +
      '<td><span class="badge ' + (r.status === 'pending' ? 'awaiting_part' : r.status === 'approved' ? 'confirmed' : 'new') + '">' +
      h(({ pending: 'بانتظار الموافقة', approved: 'موافقة عليه', purchased: 'تم الشراء' })[r.status] || r.status) + '</span></td>' +
      '<td>' + fmtDate(r.created_at) + '</td><td>' +
      (isManager && r.status === 'pending' ? '<button class="btn green small" data-act="approve" data-id="' + r.id + '">موافقة</button> ' : '') +
      (isManager && r.status === 'approved' ? '<button class="btn small" data-act="purchase" data-id="' + r.id + '">تم الشراء</button>' : '') +
      '</td></tr>').join('')
      : '<tr><td colspan="11" class="muted">لا توجد طلبات</td></tr>') +
    '</tbody></table></div></div>';
  shell('purchases', '🛒 طلبات الشراء', inner);
}

/* ============================================================
   مخزن الصيانة — مع حالتي المنتهي والمنخفض
   ============================================================ */
async function renderInventory(seq) {
  // S23: تعديل/حذف عناصر المخزن للمدير فقط — المشرف يضيف ويجرد ويصرف ويطلب
  const canEdit = me.role === 'manager';
  const canStockManage = ['manager', 'supervisor'].includes(me.role);
  const canRequest = ['manager', 'supervisor'].includes(me.role);
  // I1: الصرف متاح للمدير والمشرف والفني — التعديل/الحذف فقط للمدير
  const canIssue = ['manager', 'supervisor', 'technician'].includes(me.role);
  // I2/S1: سجل المصروفات والمرتجع للمدير والمشرف فقط
  const canManageIssues = ['manager', 'supervisor'].includes(me.role);
  const showSystem = me.role === 'manager';
  // R1: طباعة شيت المخزن للمدير والمشرف فقط — الفني لا يرى الزرار ولا يستطيع استدعاءه
  const canPrintSheet = ['manager', 'supervisor'].includes(me.role);
  // «العدد المجرود» يظهر للمدير فقط — الفني والمشرف لا يريان العمود إطلاقاً
  const showCounted = me.role === 'manager';
  const branch = params.get('branch') || 'all';
  const [d, bd] = await Promise.all([
    api('/api/inventory?branch=' + encodeURIComponent(branch)),
    api('/api/branches').catch(() => ({ branches: [] }))
  ]);
  if (seq !== renderSeq) return;
  branchCache = bd.branches;
  inventoryCache = Array.isArray(d.items) ? d.items : [];
  const cols = 4 + (showSystem ? 2 : 0) + (showCounted ? 1 : 0) +
    (canIssue ? 1 : 0) + (canManageIssues ? 1 : 0) + (canRequest ? 1 : 0) + (canEdit ? 1 : 0);

  // I3: كل أيقونة في زرار تُلفّ في span.btn-ico حتى تنطبق عليها قواعد الحجم/المحاذاة/Mسافة
  const ico = (symbol, label) => '<span class="btn-ico" aria-hidden="true">' + symbol + '</span>' + label;
  const allRows = d.items.map((i) => {
    const q = Number(i.quantity);
    const state = q <= 0 ? 'out' : (q <= 2 ? 'low' : 'ok');
    const rowClass = state === 'out' ? 'row-out' : (state === 'low' ? 'row-low' : '');
    const stockBadge = state === 'out'
      ? '<span class="badge badge-out">منتهي</span> <button class="btn req-item btn-order-now small" data-act="req-item" data-id="' + i.id + '">اطلب الأن</button>'
      : (state === 'low' ? '<span class="badge badge-low">منخفض</span>' : '');
    const qtyCell = '<span class="' + (state === 'out' ? 'qty-out' : state === 'low' ? 'qty-low' : '') + '">' +
      '<b>' + h(i.quantity) + '</b> ' + h(i.unit || '') + '</span>';
    const html = '<tr class="' + rowClass + '">' +
      '<td dir="ltr"><span class="badge new">' + h(i.part_code || '-') + '</span></td>' +
      '<td><b>' + h(i.name) + '</b> ' + stockBadge + '</td>' +
      (showSystem ? '<td><span class="badge assigned">' + h(i.unit) + '</span></td><td>' + h(i.quantity) + '</td>' : '') +
      (showCounted ? '<td>' + qtyCell + '</td>' : '') +
      '<td class="muted col-desc">' + h(i.description || '-') + '</td>' +
      '<td>' + h(i.branch_name || 'عام') + '</td>' +
      (canIssue ? '<td><button class="btn ghost small issue-item" data-act="issue-item" data-id="' + i.id + '">' + ico('💰', 'صرف') + '</button></td>' : '') +
      (canManageIssues ? '<td><button class="btn ghost small return-item" data-act="return-item" data-id="' + i.id + '">' + ico('↩️', 'مرتجع') + '</button></td>' : '') +
      (canRequest ? '<td><button class="btn ghost small req-item" data-act="req-item" data-id="' + i.id + '">' + ico('📦', 'طلب') + '</button></td>' : '') +
      (canEdit ? '<td><button class="btn ghost small" data-act="inv-edit" data-id="' + i.id + '">' + ico('✏️', 'تعديل') + '</button> ' +
        '<button class="btn red small" data-act="inv-del" data-id="' + i.id + '">' + ico('🗑️', 'حذف') + '</button></td>' : '') +
      '</tr>';
    // نص البحث مخزّن مسبقاً ليطابق العربية والإنجليزية بدون إعادة جلب من السيرفر
    const search = [i.name, i.part_code, i.description, i.branch_name]
      .map((v) => (v === null || v === undefined ? '' : String(v))).join(' ').toLowerCase();
    return { html, search };
  });

  // S1: كل أزرار الشريط بنفس الستايل والحجم — صف واحد متناسق يلتف على الموبايل
  const toolbarButtons = [
    canStockManage ? '<button class="btn ghost small" data-act="count-review">' + ico('📝', 'مراجعة الجرد') + '</button>' : '',
    canStockManage ? '<button class="btn ghost small" data-act="issue-log">' + ico('📋', 'سجل المصروفات') + '</button>' : '',
    canStockManage ? '<button class="btn ghost small" data-act="inv-add">' + ico('➕', 'إضافة قطعة') + '</button>' : '',
    canPrintSheet ? '<button class="btn ghost small" data-act="print-sheet">' + ico('🖨️', 'طباعة شيت المخزن') + '</button>' : '',
  ].filter(Boolean).join('');
  const inner = '<div class="card"><div class="row inv-toolbar" style="flex-wrap:wrap;gap:8px;align-items:center">' +
    '<select data-filter="inv-branch" style="width:auto">' +
    [['all', 'كل الفروع'], ['general', 'عام']].concat(bd.branches.map((b) => [b.id, b.name]))
      .map(([v, l]) => '<option value="' + v + '"' + (String(branch) === String(v) ? ' selected' : '') + '>' + h(l) + '</option>').join('') +
    '</select>' +
    '<label class="inv-search-wrap" for="inv-search"><span class="btn-ico" aria-hidden="true">🔍</span>' +
    '<input type="search" id="inv-search" class="inv-search" data-inv-search placeholder="ابحث بالاسم أو كود القطعة أو الوصف" autocomplete="off"></label>' +
    '<span class="spacer"></span>' +
    '<div class="inv-toolbar-actions" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">' + toolbarButtons + '</div></div>' +
    '<div class="hint" style="margin-top:10px">🔴 منتهي (الكمية 0 أو أقل) — 🟠 منخفض (الكمية 2 أو أقل) — الألوان تنبيه للطلب.</div></div>' +
    '<div class="card"><div class="table-wrap"><table><thead><tr>' +
    '<th>كود القطعة</th><th>اسم القطعة</th>' +
    (showSystem ? '<th>الوحدة</th><th>بالسيستم</th>' : '') +
    (showCounted ? '<th>العدد المجرود</th>' : '') +
    '<th>وصف القطعة</th><th>الفرع</th>' +
    (canIssue ? '<th>صرف</th>' : '') +
    (canManageIssues ? '<th>مرتجع</th>' : '') +
    (canRequest ? '<th>طلب</th>' : '') + (canEdit ? '<th>إجراءات</th>' : '') +
    '</tr></thead><tbody id="inv-tbody"></tbody></table></div></div>';
  shell('inventory', '🏭 مخزن الصيانة', inner);

  // البحث محلي بالكامل: يحدّث الـ tbody فقط دون إعادة رسم الصفحة أو تغيير السيرفر
  let searchTerm = '';
  const searchInput = $('#inv-search');
  const tbody = $('#inv-tbody');
  function applyInventoryFilter() {
    if (!tbody) return;
    const term = searchTerm.trim().toLowerCase();
    const matched = term ? allRows.filter((r) => r.search.indexOf(term) !== -1) : allRows;
    tbody.innerHTML = matched.length
      ? matched.map((r) => r.html).join('')
      : '<tr><td colspan="' + cols + '" class="muted">' +
        (term ? 'لا توجد نتائج مطابقة للبحث.' : 'لا توجد أصناف في هذا الفرع') + '</td></tr>';
  }
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      searchTerm = searchInput.value;
      applyInventoryFilter();
    });
  }
  applyInventoryFilter();
}

/* ============================================================
   E1: إدارة المصروفات — ملف الجرد المعتمد + تقرير المصروفات
   ============================================================ */
// أسماء نقاط التصدير كما أضافها السيرفر (مع الأسماء البديلة المتوقعة كاحتياطي).
const COUNT_EXPORT_URLS = ['/api/inventory/count-review/export.xlsx', '/api/inventory/count-export.xlsx'];
const ISSUES_EXPORT_URLS = ['/api/inventory/expenses/export.xlsx', '/api/inventory/issues/export.xlsx'];
// E3: لا معاينة JSON لمدير المصروفات — /api/inventory/expenses و/issues?month=all&year=all ممنوعة لهذا الدور.
// زرايا التحميل يستخدمان ملفات التصدير المسموحة فقط، ولا تُستدعى أي نقطة معاينة إضافية.
async function downloadResolved(paths, filename) {
  for (const url of paths) {
    try {
      const res = await fetch(PUBLIC_PATH + url, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } });
      if (res.ok) { downloadFile(url, filename); return; }
    } catch (_) { /* جرّب الاسم البديل */ }
  }
  notify('تعذّر تنزيل الملف. تأكد من تجهيز التقرير ومن صلاحية حسابك.', 'err');
}

async function renderExpenses(seq) {
  if (seq !== renderSeq) return;
  // E3: كارتان وزرايا تحميل فقط — بلا أي معاينة JSON لأن نقاط المعاينة ممنوعة لهذا الدور.
  const inner = '<div class="grid cols-2">' +
    '<div class="card"><h3>📄 الجرد المعتمد</h3>' +
    '<p class="hint">شيت الجرد بعد الاعتماد: الرصيد القديم (بالسيستم) والرصيد الجديد (المجرود) لكل قطعة.</p>' +
    '<button class="btn ghost small" data-act="count-export">' + ico('📥', 'تنزيل شيت الجرد') + '</button></div>' +
    '<div class="card"><h3>📦 تقرير المصروفات</h3>' +
    '<p class="hint">تقرير كل عمليات الصرف — صف مستقل لكل عملية حتى لو تكررت القطعة بفرع آخر، داخل الملف القابل للتنزيل.</p>' +
    '<button class="btn ghost small" data-act="expenses-export">' + ico('📥', 'تنزيل تقرير المصروفات') + '</button></div>' +
    '</div>';
  shell('expenses', '📄 ملف الجرد المعتمد', inner);
}

function inventoryModal(item, units) {
  const b = item || {};
  const branches = branchCache || [];
  modal('<h3>' + (item ? 'تعديل القطعة' : 'إضافة قطعة للمخزن') + '</h3>' +
    '<form data-form="inventory"><input type="hidden" name="id" value="' + h(b.id || '') + '">' +
    '<div class="field"><label>اسم القطعة</label><input name="name" required value="' + h(b.name || '') + '"></div>' +
    '<div class="field"><label>كود القطعة</label><input name="part_code" dir="ltr" value="' + h(b.part_code || '') + '"></div>' +
    '<div class="row"><div style="flex:1"><div class="field"><label>الوحدة</label><select name="unit">' +
    (units || ['عدد', 'كيلو', 'علبة', 'كرتونة']).map((u) => '<option' + (b.unit === u ? ' selected' : '') + '>' + h(u) + '</option>').join('') +
    '</select></div></div><div style="flex:1"><div class="field"><label>الكمية</label><input name="quantity" type="number" min="0" required value="' + h(b.quantity === undefined ? 0 : b.quantity) + '"></div></div></div>' +
    '<div class="field"><label>وصف القطعة</label><textarea name="description">' + h(b.description || '') + '</textarea></div>' +
    '<div class="field"><label>الفرع</label><select name="branch_id"><option value="general">عام (كل الفروع)</option>' +
    branches.map((x) => '<option value="' + x.id + '"' + (String(b.branch_id) === String(x.id) ? ' selected' : '') + '>' + h(x.name) + '</option>').join('') +
    '</select></div>' +
    '<div class="actions"><button class="btn" type="submit">حفظ</button><button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
}

function openRequestItemModal(id, items) {
  const item = (items || []).find((x) => String(x.id) === String(id));
  modal('<h3>طلب قطعة من المخزن</h3>' +
    '<form data-form="request-item"><input type="hidden" name="inventory_id" value="' + h(id) + '">' +
    '<p class="hint">القطعة: <b>' + h(item ? item.name : '—') + '</b>' +
    (item && Number(item.quantity) <= 0 ? ' <span class="badge badge-out">منتهي</span>' : '') + '</p>' +
    '<div class="field"><label>الكمية المطلوبة</label><input name="qty" type="number" min="1" value="1" required></div>' +
    '<div class="field"><label>ملاحظات</label><textarea name="notes"></textarea></div>' +
    '<div class="actions"><button class="btn" type="submit">إرسال الطلب</button><button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
}

// I1: نافذة صرف المخزن — متاحة للمدير والمشرف والفني
async function openIssueModal(id) {
  const item = inventoryCache.find((x) => String(x.id) === String(id));
  if (!item) { notify('الصنف غير موجود.', 'err'); return; }
  const stock = Number(item.quantity) || 0;
  let branches = [];
  try { const d = await api('/api/branches'); branches = d.branches || []; } catch (_) { /* تجاهل */ }
  modal('<h3>💰 صرف من المخزن</h3><form data-form="issue-item">' +
    '<input type="hidden" name="id" value="' + h(item.id) + '">' +
    '<p class="hint">الصنف: <b>' + h(item.name) + '</b> · الرصيد الحالي: <b>' + h(stock) + ' ' + h(item.unit || '') + '</b></p>' +
    '<div class="field"><label>الكمية المصروفة *</label><input name="qty" type="number" min="1" value="1" required>' +
    '<div class="hint">يجب أن تكون أكبر من صفر ولا تتجاوز الرصيد.</div></div>' +
    // السيرفر يتطلب فرعاً صالحاً للصرف — لا خيار «عام» هنا
    '<div class="field"><label>الفرع المصروف له *</label><select name="branch_id" required>' +
    branches.map((b) => '<option value="' + h(b.id) + '">' + h(b.name) + '</option>').join('') + '</select></div>' +
    '<div class="field"><label>ملاحظات (اختياري)</label><textarea name="notes"></textarea></div>' +
    '<div id="issueErr"></div>' +
    '<div class="actions"><button class="btn" type="submit">تأكيد الصرف</button>' +
    '<button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
}

async function openIssueLogModal() {
  const y = new Date().getFullYear();
  const months = [['all', 'كل الشهور']].concat(AR_MONTHS.map((m, i) => [i + 1, m]));
  const years = [['all', 'كل السنوات']].concat([0, 1, 2].map((i) => [y - i, y - i]));
  const opt = (arr, sel) => arr.map(([v, l]) => '<option value="' + h(v) + '"' +
    (String(v) === String(sel) ? ' selected' : '') + '>' + h(l) + '</option>').join('');
  modal('<h3>📋 سجل المصروفات</h3>' +
    '<div class="row" style="flex-wrap:wrap;gap:8px"><select id="logMonth">' + opt(months, 'all') + '</select>' +
    '<select id="logYear">' + opt(years, y) + '</select></div>' +
    '<div id="issueLogBox" style="margin-top:12px">جارٍ التحميل...</div>' +
    '<div class="actions"><button type="button" class="btn ghost small" data-act="close-modal">إغلاق</button></div>', true);
  const load = async () => {
    const box = document.getElementById('issueLogBox');
    if (!box) return;
    const m = $('#logMonth').value, yr = $('#logYear').value;
    try {
      const d = await api('/api/inventory/issues?month=' + encodeURIComponent(m) + '&year=' + encodeURIComponent(yr));
      if (!document.getElementById('issueLogBox')) return;
      const rows = d.issues || [];
      box.innerHTML = rows.length
        ? '<div class="table-wrap"><table><thead><tr><th>الصنف</th><th>الكمية</th><th>الفرع</th>' +
          '<th>قام بالصرف</th><th>التاريخ</th><th>المرتجع</th><th>الملاحظة</th></tr></thead><tbody>' +
          rows.map((r) => '<tr><td>' + h(r.item_name) + '</td><td>' + h(r.qty) + '</td><td>' + h(r.branch_name || '-') + '</td>' +
            '<td>' + h(r.issued_by || '-') + '</td><td>' + fmtDate(r.created_at) + '</td>' +
            '<td>' + h(r.returned_qty || 0) + '</td><td>' + h(r.notes || '-') + '</td></tr>').join('') +
          '</tbody></table></div>'
        : '<div class="alert warn">لا توجد مصروفات في هذه الفترة.</div>';
    } catch (e) { box.innerHTML = '<div class="alert err">' + h(e.message) + '</div>'; }
  };
  ['logMonth', 'logYear'].forEach((id) => { const el = document.getElementById(id); if (el) el.onchange = load; });
  await load();
}

async function openReturnModal(itemId) {
  // R2: المرتجع يقتصر على مصروفات الشهر الحالي فقط (عكس سجل المصروفات العام)
  const now = new Date();
  const month = now.getMonth() + 1, year = now.getFullYear();
  let d;
  try {
    d = await api('/api/inventory/issues?item=' + encodeURIComponent(itemId) +
      '&month=' + month + '&year=' + year);
  } catch (e) { notify(e.message, 'err'); return; }
  const issues = (d.issues || []).filter((x) => Number(x.qty) - Number(x.returned_qty || 0) > 0);
  if (!issues.length) { notify('لا توجد مصروفات لهذا الصنف في الشهر الحالي.', 'warn'); return; }
  const item = inventoryCache.find((x) => String(x.id) === String(itemId));
  modal('<h3>↩️ مرتجع — ' + h(item ? item.name : '') + '</h3><form data-form="issue-return">' +
    '<input type="hidden" name="inventory_id" value="' + h(itemId) + '">' +
    '<div class="field"><label>أمر الصرف *</label><select name="issue_id" required>' +
    issues.map((x) => '<option value="' + h(x.id) + '">' + h(x.item_name) + ' — صُرف ' + h(x.qty) +
      ' · المتاح ' + (Number(x.qty) - Number(x.returned_qty || 0)) + ' · ' + fmtDate(x.created_at) + '</option>').join('') +
    '</select><div class="hint" id="returnHint"></div></div>' +
    '<div class="field"><label>الكمية المرتجعة *</label><input name="qty" type="number" min="1" value="1" required></div>' +
    '<div class="field"><label>ملاحظات (اختياري)</label><textarea name="notes"></textarea></div>' +
    '<div id="returnErr"></div><div class="actions"><button class="btn ghost small" type="submit">تأكيد الإرجاع</button>' +
    '<button type="button" class="btn ghost small" data-act="close-modal">إلغاء</button></div></form>');
  const form = document.querySelector('[data-form=issue-return]');
  form.__issues = issues;
  const sel = form.querySelector('[name=issue_id]');
  const hint = document.getElementById('returnHint');
  const update = () => {
    const x = issues.find((i) => String(i.id) === String(sel.value));
    if (hint && x) hint.textContent = 'المتاح للإرجاع: ' + (Number(x.qty) - Number(x.returned_qty || 0));
  };
  sel.onchange = update;
  update();
}

function openCountReview(items) {
  modal('<h3>مراجعة الجرد</h3><p class="hint">أدخل العدد المجرود لكل قطعة ثم اعتمد التعديلات. اترك الخانة فارغة إذا لم تجرَ هذه القطعة.</p>' +
    '<div class="table-wrap"><table><thead><tr><th>القطعة</th><th>بالسيستم</th><th>المجرود</th></tr></thead><tbody>' +
    items.map((i) => '<tr><td>' + h(i.name) + '</td><td>' + h(i.quantity) + '</td>' +
      '<td><input type="number" min="0" data-count-id="' + i.id + '" value="' + h(i.counted_quantity === null || i.counted_quantity === undefined ? '' : i.counted_quantity) + '" placeholder="—"></td></tr>').join('') +
    '</tbody></table></div><div class="actions"><button class="btn" data-act="count-save">اعتماد الجرد</button>' +
    '<button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div>', true);
}

function printInventorySheet(items) {
  const old = document.getElementById('printOnly');
  if (old) old.remove();
  const div = document.createElement('div');
  div.id = 'printOnly';
  div.innerHTML = '<div class="stock-sheet"><h2>شيت جرد المخزن</h2><table><thead><tr>' +
    '<th>كود القطعة</th><th>اسم القطعة</th><th>الوحدة</th><th>العدد المجرود</th></tr></thead><tbody>' +
    items.map((i) => '<tr><td>' + h(i.part_code) + '</td><td>' + h(i.name) + '</td><td>' + h(i.unit) + '</td>' +
      '<td class="write-box"></td></tr>').join('') + '</tbody></table></div>';
  document.body.appendChild(div);
  window.print();
  setTimeout(() => div.remove(), 1500);
}

/* ============================================================
   الفروع والمعدات والمستخدمون والإعدادات
   ============================================================ */
async function renderBranches(seq) {
  const d = await api('/api/branches');
  if (seq !== renderSeq) return;
  const ro = me.role === 'ops_manager';
  const inner = '<div class="card"><div class="row"><h3 style="margin:0">الفروع</h3><span class="spacer"></span>' +
    (ro ? '' : '<button class="btn" data-act="branch-add">➕ إضافة فرع</button>') + '</div></div>' +
    '<div class="card"><div class="table-wrap"><table><thead><tr><th>الاسم</th><th>الكود</th><th>العنوان</th><th>عدد المعدات</th>' + (ro ? '' : '<th>إجراءات</th>') + '</tr></thead><tbody>' +
    d.branches.map((b) => '<tr><td>' + h(b.name) + '</td><td dir="ltr">' + h(b.code || '-') + '</td><td>' + h(b.address || '-') + '</td>' +
      '<td>' + b.equipment_count + '</td>' + (ro ? '' : '<td><button class="btn ghost small" data-act="branch-edit" data-id="' + b.id + '">✏️ تعديل</button> ' +
      '<button class="btn red small" data-act="branch-del" data-id="' + b.id + '">🗑️ حذف</button></td>') + '</tr>').join('') +
    '</tbody></table></div></div>';
  shell('branches', '🏬 الفروع', inner);
}

function branchModal(b) {
  b = b || {};
  modal('<h3>' + (b.id ? 'تعديل الفرع' : 'إضافة فرع') + '</h3><form data-form="branch">' +
    '<input type="hidden" name="id" value="' + h(b.id || '') + '">' +
    '<div class="field"><label>اسم الفرع</label><input name="name" required value="' + h(b.name || '') + '"></div>' +
    (b.id ? '<div class="field"><label>الكود</label><div class="readonly-code" dir="ltr">' + h(b.code || '-') + '</div></div>'
      : '<div class="hint" style="margin-bottom:14px">كود الفرع يُولَّد تلقائياً عند الحفظ.</div>') +
    '<div class="field"><label>العنوان</label><input name="address" value="' + h(b.address || '') + '"></div>' +
    '<div class="actions"><button class="btn" type="submit">حفظ</button><button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
}

async function renderEquipment(seq) {
  const branch = params.get('branch') || 'all';
  const [d, bd] = await Promise.all([
    api('/api/equipment?branch=' + encodeURIComponent(branch)),
    api('/api/branches')
  ]);
  if (seq !== renderSeq) return;
  branchCache = bd.branches; equipmentCache = d.equipment;
  const ro = me.role === 'ops_manager';
  const inner = '<div class="card"><div class="row inv-toolbar" style="flex-wrap:wrap;gap:8px;align-items:center">' +
    '<select data-filter="eq-branch" style="width:auto">' +
    [['all', 'كل الفروع'], ['general', 'عام'], ['na', 'N/A (فرع محذوف)']].concat(bd.branches.map((b) => [b.id, b.name]))
      .map(([v, l]) => '<option value="' + v + '"' + (String(branch) === String(v) ? ' selected' : '') + '>' + h(l) + '</option>').join('') +
    '</select><span class="spacer"></span>' +
    (ro ? '' : '<div class="inv-toolbar-actions" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">' +
    // زرار طباعة كل باركودات الفرع — يظهر فقط عند اختيار فرع محدد (مش «كل الفروع»)
    (branch !== 'all' ? '<button class="btn ghost small" data-act="eq-print-all">' + ico('🖨️', 'طباعة كل باركودات الفرع') + '</button>' : '') +
    '<button class="btn ghost small" data-act="eq-export">' + ico('📥', 'تنزيل شيت إكسيل') + '</button>' +
    '<button class="btn ghost small" data-act="bulk">' + ico('🧾', 'الإدخال الجماعي') + '</button>' +
    '<button class="btn" data-act="eq-add">' + ico('➕', 'إضافة معدة') + '</button></div>') + '</div></div>' +
    '<div class="card"><div class="table-wrap"><table><thead><tr><th>الاسم</th><th>الفرع</th><th>الموديل</th><th>كود الأصل</th><th>الموقع</th>' + (ro ? '' : '<th>إجراءات</th>') + '</tr></thead><tbody>' +
    (d.equipment.length ? d.equipment.map((e) => '<tr><td>' + h(e.name) + '</td><td>' + h(e.branch_name) + '</td>' +
      '<td>' + h(e.model || '-') + '</td><td dir="ltr">' + h(e.asset_code || '-') + '</td><td>' + h(e.location || '-') + '</td>' +
      (ro ? '' : '<td><button class="btn ghost small" data-act="qr" data-id="' + e.id + '">🔳 QR</button> ' +
      '<button class="btn ghost small" data-act="label" data-id="' + e.id + '">🖨️ ملصق</button> ' +
      '<button class="btn ghost small" data-act="eq-edit" data-id="' + e.id + '" aria-label="تعديل المعدة" title="تعديل المعدة">' + ico('✏️', '') + '</button> ' +
      '<button class="btn red small" data-act="eq-del" data-id="' + e.id + '" aria-label="حذف المعدة" title="حذف المعدة">' + ico('🗑️', '') + '</button></td>') + '</tr>').join('')
      : '<tr><td colspan="' + (ro ? 5 : 6) + '" class="muted">لا توجد معدات</td></tr>') +
    '</tbody></table></div></div>';
  shell('equipment', '🖨️ المعدات', inner);
}

function equipmentModal(e) {
  e = e || {};
  // معدة فرعها محذوف (N/A): خيار فارغ محدد حتى لا تنتقل تلقائياً إلى أول فرع عند الحفظ
  const naEq = Number(e.branch_deleted) === 1;
  modal('<h3>' + (e.id ? 'تعديل المعدة' : 'إضافة معدة') + '</h3><form data-form="equipment">' +
    '<input type="hidden" name="id" value="' + h(e.id || '') + '">' +
    '<div class="field"><label>الفرع</label><select name="branch_id">' +
    (naEq ? '<option value="" selected>— بدون فرع (N/A) —</option>' : '') +
    branchCache.map((b) =>
      '<option value="' + b.id + '"' + (!naEq && String(e.branch_id) === String(b.id) ? ' selected' : '') + '>' + h(b.name) + '</option>').join('') + '</select>' +
    (naEq ? '<div class="muted" style="font-size:13px;margin-top:4px">الفرع الأصلي محذوف (N/A) — اختر فرعاً جديداً لنقل المعدة</div>' : '') + '</div>' +
    '<div class="field"><label>اسم المعدة</label><input name="name" required value="' + h(e.name || '') + '"></div>' +
    '<div class="row"><div style="flex:1"><div class="field"><label>الموديل</label><input name="model" value="' + h(e.model || '') + '"></div></div>' +
    '<div style="flex:1"><div class="field"><label>الرقم التسلسلي</label><input name="serial" value="' + h(e.serial || '') + '"></div></div></div>' +
    '<div class="row"><div style="flex:1"><div class="field"><label>كود الأصل</label>' +
    (e.id ? '<div class="readonly-code" dir="ltr">' + h(e.asset_code || '-') + '</div>'
      : '<div class="readonly-code muted">يُولَّد تلقائياً</div>') + '</div></div>' +
    '<div style="flex:1"><div class="field"><label>الموقع</label><input name="location" value="' + h(e.location || '') + '"></div></div></div>' +
    '<div class="actions"><button class="btn" type="submit">حفظ</button><button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
}

// كل معدة سطر مستقل داخل نافذة الإدخال الجماعي — نفس الـ cluster يُستخدم للسطر الأول وللصفوف المضافة
function bulkRowHtml() {
  return '<div class="bulk-row" data-bulk-row>' +
    '<div class="field"><label>اسم المعدة *</label><input name="name" required placeholder="مثال: ماكينة قهوة"></div>' +
    '<div class="row"><div style="flex:1"><div class="field"><label>الموديل</label><input name="model" placeholder="مثال: CM-100"></div></div>' +
    '<div style="flex:1"><div class="field"><label>الرقم التسلسلي</label><input name="serial" placeholder="مثال: LM-123"></div></div></div>' +
    '<div class="field"><label>الموقع داخل الفرع</label><input name="location" placeholder="مثال: البار"></div>' +
    '<button type="button" class="btn red small" data-act="bulk-remove-row">' + ico('🗑️', 'حذف السطر') + '</button>' +
    '</div>';
}

function bulkModal() {
  const branches = [['general', 'عام']].concat(branchCache.map((b) => [b.id, b.name]));
  modal('<h3>الإدخال الجماعي للمعدات</h3>' +
    '<p class="hint">أدخل كل معدة في سطر مستقل. سيتم توليد كود الأصل تلقائياً.</p>' +
    '<form data-form="bulk">' +
    '<div class="field"><label>الفرع *</label><select name="branch_id" required>' +
    '<option value="">اختر الفرع</option>' +
    branches.map(([v, l]) => '<option value="' + v + '">' + h(l) + '</option>').join('') +
    '</select><div class="hint">سيتم توليد كود الأصل تلقائياً — لا يوجد حقل لإدخاله.</div></div>' +
    '<div id="bulkRows">' + bulkRowHtml() + '</div>' +
    '<button type="button" class="btn ghost small" data-act="bulk-add-row">' + ico('➕', 'إضافة سطر') + '</button>' +
    '<div class="actions"><button class="btn" type="submit">حفظ الجماعي</button>' +
    '<button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>', true);
}

function printLabel(e) {
  const old = document.getElementById('printOnly');
  if (old) old.remove();
  const div = document.createElement('div');
  div.id = 'printOnly';
  // M2: قالب طباعة الملصق بدون لوجو الشركة — الباركود + اسم المعدة + كودها + مكانها فقط
  div.innerHTML = '<div class="print-label">' +
    '<div class="pl-name">' + h(e.name) + '</div>' +
    '<div class="pl-branch">' + h(e.branch_name || '') + (e.location ? ' — ' + h(e.location) : '') + '</div>' +
    '<div class="pl-meta">' + h(e.asset_code || '') + '</div>' +
    '<div style="margin-top:10px"><img src="' + href('/api/equipment/' + e.id + '/qr.png') + '" style="width:45mm"></div>' +
    '<div class="pl-tip">امسح الرمز لإرسال بلاغ صيانة</div></div>';
  document.body.appendChild(div);
  window.print();
  setTimeout(() => div.remove(), 1500);
}

// طباعة كل باركودات فرع واحد في جدول ورقة طباعة — نفس باركود الملصق الفردي ونفس أحجام الخط
function printBranchLabels(items, branchName) {
  const old = document.getElementById('printOnly');
  if (old) old.remove();
  const div = document.createElement('div');
  div.id = 'printOnly';
  // B1: كل خلية نسخة مطابقة لملصق M2 الفردي — مترصين جنب بعض في شبكة، بدون جدول أو لوجو
  div.innerHTML = '<div class="branch-label-sheet" dir="rtl">' +
    '<h2>باركودات معدات الفرع: ' + h(branchName || '-') + '</h2>' +
    '<div class="branch-label-grid">' +
    items.map((e) => '<div class="print-label">' +
      '<div class="pl-name">' + h(e.name) + '</div>' +
      '<div class="pl-branch">' + h(e.branch_name || '') + (e.location ? ' — ' + h(e.location) : '') + '</div>' +
      '<div class="pl-meta">' + h(e.asset_code || '') + '</div>' +
      '<div style="margin-top:10px"><img src="' + href('/api/equipment/' + e.id + '/qr.png') + '" style="width:45mm"></div>' +
      '<div class="pl-tip">امسح الرمز لإرسال بلاغ صيانة</div></div>').join('') +
    '</div></div>';
  document.body.appendChild(div);
  window.print();
  setTimeout(() => div.remove(), 1500);
}

async function renderUsers(seq) {
  // U1: حمّل الفروع مع المستخدمين — مودال المستخدم يقرأ branchCache
  const [d, b] = await Promise.all([api('/api/users'), api('/api/branches')]);
  if (seq !== renderSeq) return;
  branchCache = b.branches || [];
  const inner = '<div class="card"><div class="row"><h3 style="margin:0">المستخدمون</h3><span class="spacer"></span>' +
    '<button class="btn" data-act="user-add">➕ إضافة مستخدم</button></div></div>' +
    '<div class="card"><table><thead><tr><th>الاسم</th><th>اسم المستخدم</th><th>الدور</th><th>الفرع</th><th>الحالة</th><th>إجراءات</th></tr></thead><tbody>' +
    d.users.map((u) => '<tr><td>' + h(u.name) + '</td><td dir="ltr">' + h(u.username) + '</td><td>' + h(roleLabel(u.role)) + '</td>' +
      '<td>' + h(u.branch_name || 'عام') + '</td><td>' + (u.active ? '<span class="badge confirmed">نشط</span>' : '<span class="badge false_alarm">معطل</span>') + '</td>' +
      '<td><button class="btn ghost small" data-act="user-edit" data-id="' + u.id + '">✏️ تعديل</button> ' +
      '<button class="btn red small" data-act="user-del" data-id="' + u.id + '">🗑️ حذف</button></td></tr>').join('') +
    '</tbody></table></div>';
  // U5: تابlest المستخدمين أعرض من شاشة الموبايل — اسمح بالتمرير الأفقي داخل التابلست بدل دفع الصفحة
  const wrapped = inner.replace('<div class="card"><table>',
    '<div class="card"><div class="table-wrap" style="overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%"><table style="min-width:640px">')
    .replace('</tbody></table></div>', '</tbody></table></div></div>');
  shell('users', '👥 المستخدمون', wrapped);
}

async function ensureBranchCache() {
  if (branchCache.length) return;
  try { const d = await api('/api/branches'); branchCache = d.branches || []; } catch (_) { /* تجاهل */ }
}

function userModal(u) {
  u = u || {};
  modal('<h3>' + (u.id ? 'تعديل مستخدم' : 'إضافة مستخدم') + '</h3><form data-form="user">' +
    '<input type="hidden" name="id" value="' + h(u.id || '') + '">' +
    '<div class="field"><label>الاسم</label><input name="name" required value="' + h(u.name || '') + '"></div>' +
    '<div class="field"><label>اسم المستخدم</label><input name="username" dir="ltr" required value="' + h(u.username || '') + '"></div>' +
    '<div class="field"><label>الرقم السري ' + (u.id ? '(اتركه فارغاً للاحتفاظ به)' : '') + '</label><input name="pin" type="password" ' + (u.id ? '' : 'required') + '></div>' +
    '<div class="field"><label>الدور</label><select name="role">' +
    (me.role === 'ops_supervisor' ? ['requester'] : me.role === 'ops_manager' ? ['ops_manager', 'ops_supervisor', 'requester', 'expenses_manager']
      : ['manager', 'technician', 'supervisor', 'requester', 'expenses_manager', 'ops_manager', 'ops_supervisor']).map((r) => '<option value="' + r + '"' + (u.role === r ? ' selected' : '') + '>' + roleLabel(r) + '</option>').join('') + '</select></div>' +
    '<div class="field"><label>الفرع</label><select name="branch_id"><option value="">عام</option>' +
    branchCache.map((b) => '<option value="' + b.id + '"' + (String(u.branch_id) === String(b.id) ? ' selected' : '') + '>' + h(b.name) + '</option>').join('') + '</select></div>' +
    '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="active" style="width:auto"' + (u.active === undefined || u.active ? ' checked' : '') + '> نشط</label>' +
    '<div class="actions"><button class="btn" type="submit">حفظ</button><button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
}

/* ---------- بوت الواتساب داخل الإعدادات ---------- */
// قراءة الحالة من endpoint مخصص (وليس من /api/settings فقط) مع الإمساك بالأخطاء
// حتى لا تُكسر صفحة الإعدادات لو رجع 401/403.
async function fetchWaStatus() {
  const res = await fetch(PUBLIC_PATH + '/api/whatsapp/status', {
    credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }
  });
  if (!res.ok) {
    const err = new Error('خطأ في الطلب (' + res.status + ')');
    err.status = res.status;
    throw err;
  }
  return res.json();
}
function waStatusError(err) {
  const raw = String((err && err.message) || '');
  const code = (err && err.status) || (raw.match(/\b(401|403)\b/) || [])[0];
  if (Number(code) === 401 || Number(code) === 403) {
    return 'لا تملك صلاحية عرض حالة بوت الواتساب. سجّل الدخول كمدير ثم حدّث الحالة.';
  }
  return 'تعذر تحميل حالة بوت الواتساب: ' + (raw || 'خطأ غير متوقع');
}
function waBadge(label, cls) {
  return '<span class="badge ' + cls + '">' + h(label) + '</span>';
}
// لو فتحنا الموقع من الموبايل أصلاً، الـ hostname نفسه هو عنوان الشبكة (حتى لو endpoint فشل)
function localMobileUrl() {
  const host = window.location.hostname;
  if (!host || ['localhost', '127.0.0.1', '::1'].includes(host)) return '';
  return window.location.protocol + '//' + host + (window.location.port ? ':' + window.location.port : '');
}
async function ensureMobileLanUrl() {
  if (mobileLanUrl) return mobileLanUrl;
  try {
    const res = await fetch(PUBLIC_PATH + '/api/network-info', {
      credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }
    });
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data.lanUrl === 'string' && /^https?:\/\//i.test(data.lanUrl)) mobileLanUrl = data.lanUrl;
    }
  } catch (_) { /* Fallback أدناه يضمن ظهور عنوان حتى لو الـ endpoint غير متاح */ }
  if (!mobileLanUrl) mobileLanUrl = localMobileUrl();
  return mobileLanUrl;
}
function paintMobileLanUrl() {
  const el = document.getElementById('mobileLanUrl');
  if (!el) return;
  const url = mobileLanUrl || localMobileUrl();
  el.textContent = url || 'جارٍ تحديد عنوان الشبكة المحلية…';
}
async function refreshMobileAccess() {
  await ensureMobileLanUrl();
  paintMobileLanUrl();
}
function mobileAccessHtml() {
  const shown = mobileLanUrl || localMobileUrl() || 'جارٍ تحديد عنوان الشبكة المحلية…';
  return '<div class="mobile-access" id="mobileAccess">' +
    '<h4>📲 فتح الموقع على الموبايل</h4>' +
    '<div class="hint">' +
      '• الموبايل لازم يكون على نفس شبكة Wi-Fi الخاصة بالكمبيوتر.<br>' +
      '• افتح العنوان ده على الموبايل ← سجّل الدخول ' +
      (me && me.role === 'manager' ? 'بحساب المدير' : 'بحسابك') + ' ثم افتح كارت بوت الواتساب.<br>' +
      '• بعدين من كارت «📱 بوت الواتساب» اضغط «عرض رمز QR» وامسح الكود من واتساب ← ⋮ ← الأجهزة المرتبطة ← ربط جهاز.<br>' +
      '• لو المسح من نفس شاشة الموبايل صعب، استخدم كود الاقتران: أدخل هذا الكود في واتساب ← الأجهزة المرتبطة ← ربط جهاز بكود الاقتران.' +
    '</div>' +
    '<div class="mobile-url-row">' +
      '<code id="mobileLanUrl" dir="ltr">' + h(shown) + '</code>' +
      '<button class="btn ghost small" data-act="wa-copy-mobile-url">' + ico('📋', 'نسخ عنوان الموبايل') + '</button>' +
    '</div>' +
  '</div>';
}
// بادجة واحدة فقط لكل بُعد — البديل غير المنطقي لا يُرسم في DOM أصلاً
function waState(st) {
  const s = st || {};
  if (s.enabled === false) return { key: 'off', badge: waBadge('متوقف', 'false_alarm') };
  if (s.connected === true) return { key: 'connected', badge: waBadge('متصل ✅', 'confirmed') };
  if (s.qrReady === true) return { key: 'pairing', badge: waBadge('بانتظار مسح رمز QR', 'in_progress') };
  return { key: 'starting', badge: waBadge('جاري التهيئة…', 'assigned') };
}
// الأزرار تتبع نفس الحالة: غير المنطقي يُحذف من DOM وليس فقط معطّلاً
function waActionsHtml(st) {
  const state = waState(st).key;
  const buttons = ['<button class="btn ghost small" data-act="wa-status-refresh">' + ico('🔄', 'تحديث الحالة') + '</button>'];
  // كل حساب غير إدارة المصروفات يقدر يربط واتساب خاصه — زر QR موجود دايماً في كارته،
  // حتى لو البوت متوقف أو متصل؛ سلوك المدير كما هو تماماً (QR في حالة انتظار المسح فقط).
  if (me && me.role !== 'manager') buttons.push('<button class="btn ghost small" data-act="wa-qr">' + ico('📷', 'عرض رمز QR') + '</button>');
  if (state !== 'off') {
    // QR له معنى فقط أثناء انتظار المسح — مخفي تماماً لما البوت متوقف أو متصل أو قيد التهيئة
    if (state === 'pairing' && (!me || me.role === 'manager')) buttons.push('<button class="btn ghost small" data-act="wa-qr">' + ico('📷', 'عرض رمز QR') + '</button>');
    buttons.push('<button class="btn ghost small" data-act="wa-reconnect">' + ico('🔃', 'إعادة الاتصال') + '</button>');
    if (st && st.lastCode) buttons.push('<button class="btn ghost small" data-act="wa-copy-code">' + ico('📋', 'نسخ كود الاقتران') + '</button>');
  }
  return '<div class="wa-actions">' + buttons.join('') + '</div>';
}
// هوية الربط: واضحة داخل الكارت — الربط لحساب المستخدم الحالي فقط، وكل حساب يربط رقمه.
function waIdentityHtml() {
  const who = (me && (me.full_name || me.name || me.username)) || 'حسابك';
  return '<div class="wa-identity" id="waIdentity">' +
    '<span class="btn-ico" aria-hidden="true">🔗</span>' +
    '<span>الربط ده لحسابك الحالي فقط: <b>' + h(who) + '</b>. كل حساب يربط رقم الواتساب الخاص بيه.</span>' +
  '</div>';
}
function waGroupHtml(group) {
  if (!group) return '';
  return '<div class="wa-group" id="waGroup">' +
    '<div class="wa-group-title">جروب واتساب حسابك</div>' +
    '<code dir="ltr">' + h(group) + '</code>' +
    '<div class="hint">الإرسال من واتساب حسابك إلى هذا الجروب.</div>' +
  '</div>';
}
function waCardHtml(wa, err) {
  const st = wa || {};
  const head = '<h3>📱 بوت الواتساب</h3>';
  const group = waGroup || waGroupForRole(me && me.role);
  const help = '<div class="hint">' +
    '• لتفعيل البوت تجريبياً يُضبط <code dir="ltr">WHATSAPP_ENABLED_IN_DEMO=true</code> ثم يُعاد تشغيل الموقع.<br>' +
    '• للمتابعة: افتح صورة QR ← واتساب ← ⋮ ← الأجهزة المرتبطة ← ربط جهاز ← امسح الكود.<br>' +
    '• بعد الربط تُحفظ الجلسة ولا تحتاج مسحاً مرة أخرى.<br>' +
    '• أثناء المسح لا تضغط «إعادة الاتصال» — ذلك يبطل الكود ويولّد كوداً جديداً.<br>' +
    '• إعادة الاتصال تخص حسابك أنت فقط ولا تؤثر على بوت حساب آخر.<br>' +
    '• لو الهاتف بيقول «مفيش اتصال» أثناء الربط: افتح «عرض رمز QR» واتبع قسم «لو الهاتف بيقول مفيش اتصال» داخل المودال.' +
    '</div>';
  const actions = waActionsHtml(st);
  // غير المدير: الأقسام الإدارية مخفية، فكل أدوات الربط (بما فيها اختبار الإرسال) داخل هذا الكارت.
  const extras = me && me.role !== 'manager'
    ? '<div class="wa-actions wa-card-extras">' +
        '<button class="btn ghost small" data-act="wa-test">' + ico('🧪', 'إرسال رسالة اختبار') + '</button>' +
      '</div>' +
      '<div class="wa-test-result" id="waTestResult" role="status" aria-live="polite"></div>' +
      '<div class="hint">كل ضغطة ناجحة ترسل رسالة واحدة فقط.</div>'
    : '';
  if (err) {
    return '<div class="card" id="waCard">' + head + waIdentityHtml() + waGroupHtml(group) +
      '<div class="alert err" id="waCardError">' + h(err) + '</div>' + help + mobileAccessHtml() + actions + extras + '</div>';
  }
  const state = waState(st);
  // connected:false ⇒ رسالة ربط صريحة بصوت المستخدم الحالي، وليس رسالة "غير متصل" غامضة.
  const pairAlert = st.connected === true ? '' :
    '<div class="alert warn" id="waPairHint">اربط واتساب حسابك بمسح QRّ — اضغط «تحديث الحالة» ثم «عرض رمز QR» عندما يظهر.</div>';
  const queued = Number(st.queued) || 0;
  const queueBadge = state.key !== 'off' && queued > 0 ? waBadge(fmtNum(queued) + ' في الطابور', 'assigned') : '';
  const badges = '<div class="wa-status" id="waStatus">' + state.badge + queueBadge + '</div>';
  // S20: طابع زمني للكود + ما إذا وصل المسح للسيرفر فعلاً — الفرق بين كود قديم ومشكلة شبكة على الهاتف.
  const freshLine = state.key === 'pairing'
    ? '<div class="wa-qr-fresh" id="waQrFresh">' +
        (typeof st.qrAgeMs === 'number' && st.qrGeneratedAt
          ? 'آخر تحديث للرمز قبل ' + fmtNum(Math.max(0, Math.round(st.qrAgeMs / 1000))) + ' ثانية — امسحه فوراً، بيتجدد كل ~٢٠ ثانية.'
          : 'امسح الكود فوراً — بيتجدد كل ~٢٠ ثانية، واضغط «عرض رمز QR» لأحدث نسخة.') +
      '</div>'
    : '';
  const scanLine = state.key === 'pairing'
    ? '<div class="wa-qr-scan" id="waScanHint">' +
        (st.lastScanAt ? '✅ تم رصد المسح على السيرفر — جارٍ إتمام الربط.'
                       : 'لم يُرصد أي مسح على السيرفر بعد.') +
      '</div>'
    : '';
  const errBox = st.lastError ? '<div class="alert err">آخر خطأ: ' + h(st.lastError) + '</div>' : '';
  const codeBox = state.key !== 'off' && st.lastCode
    ? '<div class="wa-code">' +
        '<div class="hint">كود الاقتران: <code dir="ltr"><b>' + h(st.lastCode) + '</b></code></div>' +
        '<div class="hint">أدخل هذا الكود في واتساب ← الأجهزة المرتبطة ← ربط جهاز بكود الاقتران</div>' +
      '</div>'
    : '';
  return '<div class="card" id="waCard">' + head + waIdentityHtml() + waGroupHtml(group) + badges + pairAlert +
    freshLine + scanLine + errBox + codeBox + help + mobileAccessHtml() + actions + extras + '</div>';
}

// ---------- مودال QR: أحدث صورة دائماً + عدّاد تنازلي + تشخيص المسح ----------
function waQrCountdownText() {
  const secs = Math.max(0, Math.ceil((waQrNextAt - Date.now()) / 1000));
  return secs > 0 ? 'الرمز الجديد خلال ' + fmtNum(secs) + ' ثانية' : 'الرمز جاهز للتجديد الآن';
}

async function loadWaQrImage(ov) {
  if (!ov || !ov.isConnected) return false;
  // cache-buster إلزامي (top-level الرابط + no-store): لا نسخة قديمة من كاش المتصفح.
  const res = await fetch(PUBLIC_PATH + '/api/whatsapp/qr.png?t=' + Date.now(), {
    credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) return false;
  const blob = await res.blob();
  const img = ov.querySelector('#waQrImage');
  if (!img) return false;
  const url = URL.createObjectURL(blob);
  if (waQrBlobUrl && waQrBlobUrl !== url) { try { URL.revokeObjectURL(waQrBlobUrl); } catch (_) {} }
  waQrBlobUrl = url;
  img.src = url;
  const gen = res.headers.get('X-QR-Generated-At');
  const genMs = gen ? Date.parse(gen) : 0;
  waQrNextAt = (genMs || Date.now()) + 20000;
  // البصمة تسمح بالتحقق أن رمز كل حساب جاء من جلسته هو، لا من كود حساب آخر محفوظ.
  const fp = res.headers.get('X-QR-Fingerprint');
  const stamp = ov.querySelector('#waQrStamp');
  if (stamp) stamp.textContent = 'آخر تحميل: ' + new Date().toLocaleTimeString('ar-EG') +
    (fp ? ' — بصمة الرمز: ' + fp : '');
  return true;
}

async function openWaQrModal() {
  if (!waStatus || waStatus.qrReady === false) {
    modal('<h3>📷 رمز QR</h3>' +
      '<div class="alert warn">الرمز غير جاهز حالياً — حدّث الحالة أو أعد الاتصال.</div>' +
      '<div class="actions"><button class="btn ghost" data-act="close-modal">إغلاق</button></div>');
    return;
  }
  const ov = modal('<h3>📷 رمز QR — بوت الواتساب</h3>' +
    '<div class="wa-qr-note">امسح الكود فوراً — بيتجدد كل ~٢٠ ثانية، والصورة هنا هتتجدد تلقائياً.</div>' +
    '<div class="qr-preview"><img id="waQrImage" class="qr-modal-img" src="" alt="رمز QR للربط"></div>' +
    '<div class="wa-qr-meta"><span id="waQrCountdown">' + waQrCountdownText() + '</span>' +
      '<span id="waQrStamp"></span></div>' +
    '<div class="wa-qr-scan" id="waQrScan">لم يُرصد أي مسح على السيرفر بعد.</div>' +
    '<ol class="wa-qr-steps">' +
      '<li>افتح واتساب على الموبايل ← ⋮ ← الأجهزة المرتبطة ← ربط جهاز، ثم امسح الكود.</li>' +
      '<li>لو المسح من نفس الشاشة صعب، استخدم كود الاقتران الظاهر في كارت البوت.</li>' +
    '</ol>' +
    '<div class="wa-qr-network"><b>لو الهاتف بيقول «مفيش اتصال» أثناء الربط:</b><br>' +
      '• أوقف VPN/proxy على الهاتف واترك واتساب يستخدم الشبكة العادية.<br>' +
      '• بدّل DNS إلى 8.8.8.8 أو 1.1.1.1، أو أعد ضبط إعدادات الشبكة.<br>' +
      '• تأكد إن التاريخ والوقت على الهاتف تلقائيان وصحيحان.<br>' +
      '• حدّث واتساب من المتجر، ثم أغلقه وأعد فتحه وأعد تشغيل الهاتف.<br>' +
      '• جرّب فتح web.whatsapp.com من نفس الهاتف والشبكة. لو فشل، المشكلة في اتصال الهاتف بخوادم واتساب وليست في رمزنا.' +
    '</div>' +
    '<div class="actions">' +
      '<button class="btn ghost small" data-act="wa-qr-refresh">' + ico('🔄', 'تحديث الرمز') + '</button>' +
      '<button class="btn ghost" data-act="close-modal">إغلاق</button></div>');
  let ok = false;
  try { ok = await loadWaQrImage(ov); } catch (_) { ok = false; }
  if (!ok) {
    notify('تعذر عرض رمز QR — حدّث الحالة ثم حاول مرة أخرى', 'err');
    closeModal();
    return;
  }
  waQrRefreshTimer = setInterval(() => { loadWaQrImage(ov).catch(() => {}); }, 15000);
  waQrCountdownTimer = setInterval(() => {
    const el = ov.querySelector('#waQrCountdown');
    if (el) el.textContent = waQrCountdownText();
  }, 1000);
  // متابعة أحداث السيرفر أثناء المحاولة: authenticated = وصل المسح، ready = تم الربط.
  waQrStatusTimer = setInterval(async () => {
    if (!ov.isConnected) return;
    try {
      const st = await fetchWaStatus();
      waStatus = st;
      const box = ov.querySelector('#waQrScan');
      if (box) box.textContent = st.connected ? '✅ تم الربط — البوت متصل الآن.'
        : (st.lastScanAt ? '✅ تم رصد المسح على السيرفر — جارٍ إتمام الربط.'
                         : 'لم يُرصد أي مسح على السيرفر بعد.');
      if (st.connected) {
        closeModal();
        notify('تم ربط بوت الواتساب بنجاح ✅');
        const card = document.getElementById('waCard');
        if (card) card.outerHTML = waCardHtml(st, '');
        refreshMobileAccess();
      }
    } catch (_) { /* حالة مؤقتة — لا نغلق المودال بسبب خطأ شبكة */ }
  }, 5000);
}

async function renderSettings(seq) {
  // E2: إدارة المصروفات لا يرى إلا تغيير الرقم السري.
  // كارت الواتساب مخفي بالكامل، وكذلك زر «تفعيل إشعارات الجهاز» (جزء من الربط ويمنعه السيرفر 403).
  // لا يُستدعى /api/whatsapp/status ولا /api/network-info لهذا الدور.
  if (me.role !== 'manager') {
    const inner = '<div class="card"><h3>الأمان — الرقم السري</h3><p>غيّر رقمك السري بشكل دوري (6 أحرف على الأقل). يُطلب الرقم الحالي لتأكيد التغيير.</p>' +
      '<button class="btn ghost small" data-act="change-pin">🔑 تغيير الرقم السري</button></div>';
    shell('settings', '⚙️ الإعدادات', inner);
    return;
  }
  // الفني / المشرف / مقدم الطلب: الإعدادات الإدارية وتعديل النظام للمدير وحده.
  // صفحتهم تعرض كارت ربط الواتساب + تغيير PIN فقط، بلا استدعاء /api/settings.
  if (me.role !== 'manager') return renderSharedSettings(seq);
  const d = await api('/api/settings');
  if (seq !== renderSeq) return;
  const s = d.settings || {};
  const net = d.network || {};
  waGroup = s.whatsapp_group || waGroupForRole(me.role);
  let wa = d.whatsapp || {};
  let waErr = '';
  try {
    wa = await fetchWaStatus();
    if (seq !== renderSeq) return;
  } catch (err) {
    waErr = waStatusError(err);
  }
  waStatus = wa;
  const inner = '<div class="card"><h3>إعدادات النظام</h3><form data-form="settings">' +
    '<div class="field"><label>عنوان الموقع الأساسي (يظهر في روابط التتبع ورموز QR)</label><input name="base_url" dir="ltr" value="' + h(s.base_url || '') + '">' +
      (location.protocol === 'https:' && /^http:\/\//i.test(String(s.base_url || ''))
        ? '<div class="hint" role="alert" style="color:#b45309;font-weight:600">عنوان السيرفر في الإعدادات يبدأ بـ http — غيّره إلى https ثم أعد طباعة ملصقات QR</div>'
        : '') +
      '</div>' +
    '<div class="field"><label for="waGroupInput">اسم مجموعة الواتساب المستقبلة للإشعارات</label>' +
      '<div class="wa-test-row"><input id="waGroupInput" name="whatsapp_group" value="' + h(s.whatsapp_group || '') + '">' +
      (me.role === 'manager'
        ? '<button type="button" class="btn ghost small" data-act="wa-test">' + ico('🧪', 'إرسال رسالة اختبار') + '</button>'
        : '') +
      '</div><div class="wa-test-result" id="waTestResult" role="status" aria-live="polite"></div>' +
      '<div class="hint">كل ضغطة ناجحة ترسل رسالة واحدة فقط.</div>' +
      '<div class="hint">الافتراضي: «جروب صيانه الجولف 🛠️🧰» للمدير/المشرف/الفني، و«🆘️ Maintenance» لمقدم الطلب. أي قيمة تحفظها هنا تُستخدم لكل الأدوار.</div></div>' +
    '<div class="field"><label>ساعات العمل المخططة يومياً (لحساب OEE)</label><input name="oee_planned_hours" type="number" min="1" value="' + h(s.oee_planned_hours || '12') + '"></div>' +
    '<div class="field"><label>عدد أيام العمل شهرياً</label><input name="oee_days_per_month" type="number" min="1" value="' + h(s.oee_days_per_month || '30') + '"></div>' +
    '<button class="btn" type="submit">حفظ الإعدادات</button></form></div>' +
    (location.protocol === 'https:' && net.port ? setupDevicesCardHtml(net.port, net.lanHost) : '') +
    waCardHtml(wa, waErr) +
    '<div class="card"><h3>الإشعارات</h3><p>فعّل إشعارات الأعطال على هذا الجهاز (ويندوز أو أندرويد) لتصلك التنبيهات فور صدور البلاغات حتى لو كانت الصفحة غير مفتوحة.</p>' +
    (window.isSecureContext ? '<button class="btn ghost small" data-act="push-enable" title="تفعيل إشعارات الجهاز">🔔 تفعيل إشعارات الجهاز</button>' : '') + '</div>' +
    '<div class="card"><h3>الأمان — الرقم السري</h3><p>غيّر رقمك السري بشكل دوري (6 أحرف على الأقل). يُطلب الرقم الحالي لتأكيد التغيير.</p>' +
    '<button class="btn ghost small" data-act="change-pin">🔑 تغيير الرقم السري</button></div>';
  shell('settings', '⚙️ الإعدادات', inner);
  refreshMobileAccess(); // عنوان الموبايل يُجلب خفيفاً بعد رسم الكارت
}

// كارت «تجهيز الموبايلات» (المدير، عند الفتح عبر HTTPS): QR لصفحة /setup وعنوانها وتعليمة قصيرة.
// lanHost من السيرفر (عنوان الشبكة الذي يصل منه الموبايل)، ولا نثق بـ location.hostname إن كان localhost.
function setupDevicesCardHtml(port, lanHost) {
  const host = lanHost || location.hostname;
  const url = 'http://' + host + ':' + port + '/setup';
  return '<div class="card" id="setupDevicesCard"><h3>تجهيز الموبايلات</h3>' +
    '<div style="text-align:center"><img src="/api/setup-qr.png?h=' + encodeURIComponent(host) + '" alt="رمز QR لصفحة تجهيز الموبايل" width="200" height="200" style="background:#fff;border-radius:8px;max-width:100%;height:auto"></div>' +
    '<div class="hint" dir="ltr" style="word-break:break-all;text-align:center">' + h(url) + '</div>' +
    '<p>امسح الرمز من كل موبايل مرة واحدة لتثبيت شهادة الأمان.</p></div>';
}

// صفحة الإعدادات للأدوار غير المدير: ربط الواتساب + الأمان فقط.
// أي قسم إداري (إعدادات النظام، المستخدمون، الفروع، إشعارات الجهاز) يبقى للمدير وحده.
async function renderSharedSettings(seq) {
  let wa = {};
  let waErr = '';
  // الفني/المشرف/مقدم الطلب يرون جروب حسابهم من /api/settings (السيرفر يحسبه من دور الطالب).
  waGroup = await fetchWaGroup();
  try {
    wa = await fetchWaStatus();
    if (seq !== renderSeq) return;
  } catch (err) {
    // 401/403 تُعرض داخل الكارت كما في صفحة المدير — بلا كسر للصفحة وبلا تسجيل خروج قسري.
    waErr = waStatusError(err);
  }
  waStatus = wa;
  const inner = waCardHtml(wa, waErr) +
    '<div class="card"><h3>الأمان — الرقم السري</h3><p>غيّر رقمك السري بشكل دوري (6 أحرف على الأقل). يُطلب الرقم الحالي لتأكيد التغيير.</p>' +
    '<button class="btn ghost small" data-act="change-pin">' + ico('🔑', 'تغيير الرقم السري') + '</button></div>';
  shell('settings', '⚙️ الإعدادات', inner);
  refreshMobileAccess();
}

function openChangePinModal() {
  modal('<h3>🔑 تغيير الرقم السري</h3><form data-form="change-pin">' +
    '<div class="field"><label>الرقم السري الحالي *</label><input name="current_pin" type="password" autocomplete="current-password" required></div>' +
    '<div class="field"><label>الرقم السري الجديد *</label><input name="new_pin" type="password" autocomplete="new-password" minlength="6" maxlength="128" required>' +
    '<div class="hint">6 أحرف على الأقل، وبحد أقصى 128 حرفاً.</div></div>' +
    '<div class="field"><label>تأكيد الرقم السري الجديد *</label><input name="confirm_pin" type="password" autocomplete="new-password" minlength="6" maxlength="128" required></div>' +
    '<div id="changePinErr"></div>' +
    '<div class="actions"><button class="btn" type="submit">تغيير الرقم السري</button>' +
    '<button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
}

/* ============================================================
   دوال الواجهة المطلوبة (أسماء عامة موحّدة)
   ============================================================ */
// صفحة طلباتي — الاسم الرسمي المستخدم في الراوتر
async function renderMyTicketsApp(seq) { return renderMyTickets(seq); }

/* ============================================================
   منتقي قطع المخزن (Autocomplete)
   — اقتراحات مخصصة تعمل على Chrome/Edge والموبايل، وتعرض الاسم + الكود
   ============================================================ */
// تطبيع نص البحث: حالة الأحرف، التشكيل والتطويل العربي، وتوحيد الألف/التاء
function normalizePartText(v) {
  return String(v === null || v === undefined ? '' : v)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/\u0640/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}
function partLabel(item) {
  return String((item && item.name) || '') + (item && item.part_code ? ' — ' + item.part_code : '');
}
function partMatches(item, term) {
  const hay = normalizePartText([item.name, item.part_code, item.description, item.branch_name].join(' '));
  const needle = normalizePartText(term);
  if (!needle) return true;
  const tokens = needle.split(' ');
  if (tokens.every((token) => hay.indexOf(token) !== -1)) return true;
  // مطابقة مرنة: الفني قد يكتب «ثيرمو» ويعني «ثرموستات» (حروف العلة العربية)
  const looseHay = hay.replace(/[يو]/g, '');
  return tokens.every((token) => looseHay.indexOf(token.replace(/[يو]/g, '')) !== -1);
}
// أصناف عامة (branch_id فارغ) + أصناف فرع البلاغ فقط
function availableParts(branchId) {
  return (inventoryCache || []).filter((i) => {
    if (!i) return false;
    const b = i.branch_id;
    if (b === null || b === undefined || b === '') return true;
    return branchId !== null && branchId !== undefined && branchId !== '' && String(b) === String(branchId);
  });
}
function searchParts(term, branchId, limit) {
  return availableParts(branchId).filter((i) => partMatches(i, term)).slice(0, limit || 40);
}
async function loadPartsForPicker(force) {
  if (!force && Array.isArray(inventoryCache) && inventoryCache.length) return inventoryCache;
  try {
    const d = await api('/api/inventory');
    inventoryCache = Array.isArray(d.items) ? d.items : [];
  } catch (_) { inventoryCache = []; }
  return inventoryCache;
}

// يربط حقل بحث بالاقتراحات. يرجع كائنًا له validate() و setMode() و getSelected()
function attachPartPicker(container, opts) {
  const o = opts || {};
  const nameInput = container.querySelector('[data-part-name]');
  const codeInput = o.codeField ? container.querySelector(o.codeField) : container.querySelector('[name="part_no"]');
  const codeView = o.codeViewEl || container.querySelector('[data-code-view]');
  const suggestBox = container.querySelector('[data-suggestions]');
  const hint = container.querySelector('[data-part-hint]');
  const allowNew = !!o.allowNew;
  let selected = null;
  let isNew = false;

  function setHint(text) { if (hint) hint.textContent = text; }

  function paintCode() {
    if (codeView) codeView.value = selected ? (selected.part_code || '') : '';
    if (codeInput) codeInput.value = selected ? (selected.part_code || '') : '';
  }
  function clearSelection(message) {
    selected = null;
    paintCode();
    if (message) setHint(message);
  }
  function hide() { if (suggestBox) { suggestBox.hidden = true; suggestBox.innerHTML = ''; } }

  function render() {
    if (!suggestBox || isNew) return;
    const matches = searchParts(nameInput ? nameInput.value : '', o.branchId);
    suggestBox.innerHTML = '';
    if (!matches.length) {
      const empty = document.createElement('div');
      empty.className = 'part-suggestion empty';
      empty.textContent = 'لا توجد قطع مطابقة في المخزن.';
      suggestBox.appendChild(empty);
    } else {
      matches.forEach((item) => {
        const row = document.createElement('div');
        row.className = 'part-suggestion';
        row.setAttribute('role', 'option');
        row.dataset.partId = String(item.id === undefined ? '' : item.id);
        row.textContent = partLabel(item);
        row.addEventListener('mousedown', (ev) => {
          ev.preventDefault();
          if (nameInput) nameInput.value = String(item.name || '');
          selected = item;
          paintCode();
          setHint('✅ تم اختيار القطعة من المخزن — الكود املأ تلقائياً.');
          hide();
        });
        suggestBox.appendChild(row);
      });
    }
    suggestBox.hidden = false;
  }

  if (nameInput) {
    nameInput.addEventListener('input', () => {
      // أي تعديل على الاسم بعد الاختيار يلغي الاختيار والكود
      if (selected && normalizePartText(nameInput.value) !== normalizePartText(selected.name)) clearSelection('اختر قطعة من المخزن.');
      if (!isNew) render();
    });
    nameInput.addEventListener('focus', () => { if (!isNew) render(); });
    nameInput.addEventListener('blur', () => setTimeout(hide, 150));
  }
  if (codeView && !isNew) codeView.setAttribute('readonly', 'readonly');

  function setMode(newPart) {
    isNew = !!newPart;
    clearSelection('');
    if (nameInput) {
      nameInput.value = '';
      nameInput.placeholder = isNew ? 'اكتب اسم القطعة الجديدة' : 'ابحث بالاسم أو الكود — مثال: ثيرمو';
    }
    hide();
    if (codeView) {
      codeView.value = '';
      if (isNew) codeView.removeAttribute('readonly');
      else codeView.setAttribute('readonly', 'readonly');
    }
    if (codeInput) codeInput.value = '';
    setHint(isNew
      ? 'قطعة جديدة: اكتب الاسم (مطلوب) والكود اختياري.'
      : 'اكتب للبحث في المخزن ثم اختر قطعة من القائمة — الكود يُملأ تلقائياً.');
  }
  function validate() {
    const name = nameInput ? nameInput.value.trim() : '';
    if (isNew) {
      if (!name) return { ok: false, error: 'اسم القطعة الجديدة مطلوب.' };
      if (codeInput && codeView) codeInput.value = codeView.value.trim(); // الكود اختياري للقطعة الجديدة
      return { ok: true, error: '' };
    }
    if (!selected || !name) return { ok: false, error: 'اختر قطعة من المخزن.' };
    if (normalizePartText(name) !== normalizePartText(selected.name)) return { ok: false, error: 'اختر قطعة من المخزن.' };
    if (codeInput && codeView && normalizePartText(codeView.value) !== normalizePartText(selected.part_code || '')) {
      clearSelection('اختر قطعة من المخزن.');
      return { ok: false, error: 'اختر قطعة من المخزن.' };
    }
    if (codeInput) codeInput.value = selected.part_code || '';
    return { ok: true, error: '' };
  }
  const apiObj = {
    validate, setMode, render, hide,
    isNew: () => isNew,
    getSelected: () => selected,
    setSelected: (item) => { if (nameInput) nameInput.value = String(item.name || ''); selected = item; paintCode(); hide(); },
  };
  container.__partPicker = apiObj;
  return apiObj;
}

// يجهّز المودال بالأصناف ثم يربط كل منتقيات القطع داخله
async function setupPartPickers(root, branchId, allowNew) {
  await loadPartsForPicker(true);
  const pickers = [];
  $$('[data-part-picker]', root).forEach((container) => {
    pickers.push(attachPartPicker(container, { branchId, allowNew }));
  });
  return pickers;
}

// نافذة إغلاق العطل وتسجيل قطع الغيار — الاختيار من المخزن فقط
async function openCloseModal(id, branchId) {
  await loadPartsForPicker(true);
  const ov = modal('<h3>إغلاق وإرسال للتأكيد</h3><form data-form="close"><input type="hidden" name="id" value="' + h(id) + '">' +
    '<div class="field"><label>ملاحظة الحل</label><textarea name="resolution_note" required></textarea></div>' +
    '<div id="partsBox"></div><button type="button" class="btn ghost small" data-act="add-part" data-branch="' + h(branchId || '') + '">➕ إضافة قطعة غيار</button>' +
    '<div class="actions"><button class="btn green" type="submit">إغلاق الطلب</button>' +
    '<button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
  // صف القطعة الأولى يظهر فور فتح المودال
  const addBtn = ov.querySelector('[data-act="add-part"]');
  if (addBtn) addBtn.click();
}

// نافذة طلب قطعة غيار — اختيار من المخزن أو قطعة جديدة بالcheckbox
async function openPartModal(id, branchId) {
  await loadPartsForPicker(true);
  const ov = modal('<h3>طلب قطعة غيار</h3><form data-form="part"><input type="hidden" name="id" value="' + h(id) + '">' +
    '<label class="new-part-toggle" style="display:flex;gap:8px;align-items:center;margin-bottom:12px">' +
    '<input type="checkbox" name="is_new_part" data-new-part-toggle style="width:auto"> ☑ قطعة جديدة (غير موجودة في المخزن)</label>' +
    '<div class="field" data-part-picker>' +
    '<label data-part-label>اسم القطعة (من المخزن)</label>' +
    '<input data-part-name name="name" autocomplete="off" placeholder="ابحث بالاسم أو الكود — مثال: ثيرمو">' +
    '<input type="hidden" name="part_no" value="">' +
    '<div class="part-suggestions" data-suggestions hidden></div>' +
    '<div class="hint" data-part-hint>اكتب للبحث في المخزن ثم اختر قطعة من القائمة — الكود يُملأ تلقائياً.</div>' +
    '</div>' +
    '<div class="field"><label>كود القطعة <span class="muted">(يُملأ تلقائياً من المخزن)</span></label>' +
    '<input data-code-view dir="ltr" readonly placeholder="—"></div>' +
    '<div class="row"><div style="flex:1"><div class="field"><label>العدد</label><input name="qty" type="number" min="1" value="1"></div></div></div>' +
    '<div class="field"><label>ملاحظات</label><textarea name="notes"></textarea></div>' +
    '<div class="actions"><button class="btn" type="submit">إرسال الطلب</button>' +
    '<button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
  const picker = attachPartPicker(ov.querySelector('[data-part-picker]'), {
    branchId, allowNew: true, codeViewEl: ov.querySelector('[data-code-view]')
  });
  const toggle = ov.querySelector('[data-new-part-toggle]');
  const label = ov.querySelector('[data-part-label]');
  if (toggle) toggle.addEventListener('change', () => {
    picker.setMode(toggle.checked);
    if (label) label.textContent = toggle.checked ? 'اسم القطعة الجديدة' : 'اسم القطعة (من المخزن)';
  });
  ov.__partPickers = [picker];
}

// نافذة تسجيل إشعار خاطيء
function openFalseAlarmModal(id) {
  modal('<h3>إشعار خاطيء</h3><form data-form="false-alarm"><input type="hidden" name="id" value="' + h(id) + '">' +
    '<div class="field"><label>السبب</label><textarea name="note"></textarea></div>' +
    '<div class="actions"><button class="btn red" type="submit">تأكيد</button>' +
    '<button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
}

// نافذة عرض رمز QR عام (رابط أو ملصق معدة)
function openQrModal(url, title, equipmentId) {
  // S9: المسار الخارجي api.qrserver.com كان ميتاً ومحجوباً بـ CSP — نستخدم QR المحلي فقط
  const src = href(url);
  // equipmentId يُحفظ على زر الطباعة ليطبع نفس ملصق زر «ملصق» للمعدة
  modal('<h3>' + h(title || 'رمز QR') + '</h3><div class="qr-preview"><img src="' + h(src) + '" alt="QR"></div>' +
    '<div class="actions"><button class="btn" data-act="print" data-id="' + h(equipmentId || '') + '">🖨️ طباعة</button>' +
    '<button class="btn ghost" data-act="close-modal">إغلاق</button></div>');
}

/* ============================================================
   معالجة الأحداث
   ============================================================ */
let lastInventoryItems = [];

async function loadInventoryItems() {
  try {
    const d = await api('/api/inventory');
    lastInventoryItems = d.items;
    inventoryCache = Array.isArray(d.items) ? d.items : [];
    return d;
  } catch (_) { return { items: [], units: [] }; }
}

async function handleAction(act, el) {
  const id = el.dataset.id;
  switch (act) {
    case 'reload': return render();
    case 'close-modal': return closeModal();
    case 'menu-toggle': { const lay = $('.layout'); if (lay) lay.classList.toggle('menu-open'); return; }
    case 'menu-close': { const lay = $('.layout'); if (lay) lay.classList.remove('menu-open'); return; }
    case 'back': {
      // آمن ومخصص لصفحة «بلاغ جديد»: رجوع للتاريخ السابق إن وُجد، وإلا للرئيسية حسب الدور
      const role = me && me.role;
      const homePage = (role === 'manager' || role === 'ops_manager' || role === 'ops_supervisor') ? 'dashboard'
        : (role === 'technician' || role === 'requester') ? 'my-tickets'
        : role === 'supervisor' ? 'tickets'
        : role === 'expenses_manager' ? 'expenses' : '';
      const home = homePage ? '/?page=' + homePage : '/';
      const isRoot = location.pathname === '/' || location.pathname === '';
      const curPage = isRoot ? (new URLSearchParams(location.search).get('page') || '') : '';
      if (curPage === 'new-request' && history.length > 1) { history.back(); return; }
      go(home);
      return;
    }
    case 'req-mode': {
      window.__newReqMode = el.dataset.mode || 'equipment';
      return renderNewRequest(renderSeq);
    }
    case 'logout': {
      closeModal(); // إغلاق أي نافذة مفتوحة قبل الخروج
      await api('/api/auth/logout', { method: 'POST', body: {} });
      resetWaSessionState(); // مسح حالة وQR الحساب قبل العودة لشاشة الدخول
      me = null; go('/'); return;
    }
    case 'notif': {
      if (me.role === 'expenses_manager') return;
      const d = await api('/api/notifications');
      renderNotifPanel(d.notifications);
      return;
    }
    case 'push-enable': {
      if (!window.isSecureContext) { notify('الإشعارات على الموبايل تحتاج HTTPS', 'err'); return; }
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') {
        notify('المتصفح لا يدعم إشعارات الجهاز — استخدم Chrome أو Edge على ويندوز/أندرويد.', 'err');
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        notify('تم رفض الإشعارات. فعّلها من إعدادات المتصفح/الموقع ثم حاول مرة أخرى.', 'warn');
        return;
      }
      try {
        const reg = await navigator.serviceWorker.ready;
        const keyData = await api('/api/push/vapid-public-key');
        let sub = await reg.pushManager.getSubscription();
        if (!sub) {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
          });
        }
        const payload = typeof sub.toJSON === 'function' ? sub.toJSON() : {
          endpoint: sub.endpoint,
          keys: {
            p256dh: btoa(String.fromCharCode.apply(null, new Uint8Array(sub.getKey('p256dh')))),
            auth: btoa(String.fromCharCode.apply(null, new Uint8Array(sub.getKey('auth')))),
          },
        };
        await api('/api/push/subscribe', { method: 'POST', body: payload });
        notify('✅ الإشعارات مفعّلة على هذا الجهاز');
      } catch (err) {
        notify('تعذر تفعيل الإشعارات: ' + (err && err.message ? err.message : 'خطأ غير متوقع'), 'err');
      }
      return;
    }
    case 'notif-read': {
      await api('/api/notifications/read', { method: 'POST', body: {} });
      const panel = document.getElementById('notifPanel');
      if (panel) { panel.remove(); notifOpen = false; }
      refreshNotifications(); notify('تم تحديد التنبيهات كمقروءة'); return;
    }
    case 'confirm': {
      await api('/api/public/tickets/confirm/' + encodeURIComponent(el.dataset.token), { method: 'POST', body: { action: 'confirm' } });
      notify('تم تأكيد الصيانة'); render(); return;
    }
    case 'reject': {
      modal('<h3>اعتراض على الصيانة</h3><form data-form="reject"><input type="hidden" name="token" value="' + h(el.dataset.token) + '">' +
        '<div class="field"><label>سبب الاعتراض</label><textarea name="reason" required></textarea></div>' +
        '<div class="actions"><button class="btn red" type="submit">إرسال الاعتراض</button><button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
      return;
    }
    case 'mykeys': {
      modal('<h3>تتبع طلباتك</h3><form data-form="mykeys">' +
        '<div class="field"><label>مفتاح الطلبات *</label><input name="key" required dir="ltr" placeholder="مثال: 4f3a... (36 خانة سداسية عشرية)">' +
        '<div class="hint">أدخل مفتاح الطلبات (36 خانة سداسية عشرية) الذي ظهر لك بعد إرسال البلاغ.</div></div>' +
        '<div id="keyResult"></div>' +
        '<div class="actions"><button class="btn" type="submit">بحث</button><button type="button" class="btn ghost" data-act="close-modal">إلغاء</button></div></form>');
      return;
    }
    case 'scan-eq-qr': return openEquipmentQrScanner();
    case 'assign': await api('/api/tickets/' + id + '/assign', { method: 'POST', body: {} }); notify('تم إسناد الطلب'); render(); return;
    case 'manager-start': {
      // A1: لا إسناد تلقائي — المدير/المشرف يختار المسؤول من القائمة قبل المتابعة
      await openAssignStartModal(id, el.dataset.status || 'new');
      return;
    }
    case 'start': await api('/api/tickets/' + id + '/start', { method: 'POST', body: {} }); notify('بدأ التنفيذ'); render(); return;
    case 'resume': await api('/api/tickets/' + id + '/resume', { method: 'POST', body: {} }); notify('تم استئناف الصيانة'); render(); return;
    case 'reopen': await api('/api/tickets/' + id + '/reopen', { method: 'POST', body: {} }); notify('تمت إعادة فتح الطلب'); render(); return;
    case 'del-ticket': {
      if (!confirm('هل تريد حذف هذا البلاغ نهائياً؟')) return;
      await api('/api/tickets/' + id, { method: 'DELETE' }); notify('تم حذف البلاغ'); go('/?page=tickets'); return;
    }
    case 'notify-text': {
      const d = await api('/api/tickets/' + id + '/notify-text');
      modal('<h3>نص إشعار الواتساب</h3><textarea style="min-height:220px" dir="ltr">' + h(d.text) + '</textarea>' +
        '<div class="actions" style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<a class="btn green" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(d.text) + '">📲 فتح وإرسال في واتساب</a>' +
        '<button class="btn ghost" data-act="close-modal">إغلاق</button></div>');
      return;
    }
    case 'close': return openCloseModal(id, el.dataset.branch);
    case 'add-part': {
      const box = document.getElementById('partsBox');
      if (!box) return;
      const div = document.createElement('div');
      div.className = 'part-row';
      div.style.cssText = 'border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:10px';
      div.innerHTML = '<div class="field" data-part-picker>' +
        '<label>القطعة (اختيار من المخزن)</label>' +
        '<input data-part-name name="p_name" autocomplete="off" placeholder="ابحث بالاسم أو الكود — مثال: ثيرمو">' +
        '<input type="hidden" name="p_no" value="">' +
        '<div class="part-suggestions" data-suggestions hidden></div>' +
        '<div class="hint" data-part-hint>اكتب للبحث ثم اختر قطعة — الكود يُملأ تلقائياً.</div>' +
        '</div>' +
        '<div class="row"><div style="flex:1"><div class="field"><label>كود القطعة (تلقائي)</label>' +
        '<input data-code-view dir="ltr" readonly placeholder="—"></div></div>' +
        '<div style="width:110px"><div class="field"><label>العدد</label>' +
        '<input name="p_qty" type="number" min="1" value="1" placeholder="العدد"></div></div></div>' +
        '<div class="field"><label>ملاحظات</label><textarea name="p_notes"></textarea></div>' +
        '<button type="button" class="btn red small" data-act="remove-part" style="margin-top:6px">✖ إزالة القطعة</button>';
      box.appendChild(div);
      await loadPartsForPicker(false);
      const codeEl = div.querySelector('[data-code-view]');
      // المنتقي يُربط بالحاوية [data-part-picker] نفسها — هذا ما يقرؤه التحقق عند الإغلاق
      attachPartPicker(div.querySelector('[data-part-picker]'), { branchId: el.dataset.branch, allowNew: false,
        codeField: '[name="p_no"]', codeViewEl: codeEl });
      return;
    }
    case 'remove-part': el.closest('.part-row').remove(); return;
    case 'part': return openPartModal(id, el.dataset.branch);
    case 'false-alarm': return openFalseAlarmModal(id);
    case 'approve': await api('/api/purchase-requests/' + id + '/approve', { method: 'POST', body: {} }); notify('تمت الموافقة'); render(); return;
    case 'purchase': await api('/api/purchase-requests/' + id + '/purchase', { method: 'POST', body: {} }); notify('تم تسجيل الشراء'); render(); return;
    case 'export-purchases': downloadFile('/api/purchase-requests/export.xlsx', 'purchase-requests.xlsx'); return;
    case 'count-export': {
      if (me.role !== 'expenses_manager') { notify('هذا الملف متاح لإدارة المصروفات فقط.', 'warn'); return; }
      await downloadResolved(COUNT_EXPORT_URLS, 'inventory-count-approved.xlsx'); return;
    }
    case 'expenses-export': {
      if (me.role !== 'expenses_manager') { notify('هذا التقرير متاح لإدارة المصروفات فقط.', 'warn'); return; }
      await downloadResolved(ISSUES_EXPORT_URLS, 'expenses-report.xlsx'); return;
    }
    case 'inv-add': {
      const d = await api('/api/inventory');
      inventoryModal(null, d.units); return;
    }
    case 'inv-edit': {
      const d = await loadInventoryItems();
      const item = d.items.find((x) => String(x.id) === String(id));
      if (item) inventoryModal(item, d.units); return;
    }
    case 'inv-del': {
      if (!confirm('هل تريد حذف هذه القطعة؟')) return;
      await api('/api/inventory/' + id, { method: 'DELETE' });
      notify('تم حذف القطعة'); render(); return;
    }
    case 'issue-item': {
      // I1: صرف متاح لكل الأدوار الثلاثة التي تفتح المخزن
      if (!['manager', 'supervisor', 'technician'].includes(me.role)) { notify('ليست لديك صلاحية صرف المخزن.', 'warn'); return; }
      if (!inventoryCache.length) { const d = await loadInventoryItems(); inventoryCache = d.items || []; }
      await openIssueModal(id); return;
    }
    case 'req-item': {
      if (!['manager', 'supervisor'].includes(me.role)) { notify('طلب القطع متاح للمدير والمشرف الفني فقط', 'warn'); return; }
      const d = await loadInventoryItems();
      openRequestItemModal(id, d.items); return;
    }
    case 'count-review': {
      const d = await loadInventoryItems();
      openCountReview(d.items); return;
    }
    case 'count-save': {
      const counts = $$('[data-count-id]').map((inp) => ({ id: inp.dataset.countId, counted_quantity: inp.value }))
        .filter((c) => c.counted_quantity !== '');
      const d = await api('/api/inventory/count-batch', { method: 'POST', body: { counts } });
      closeModal(); notify('تم اعتماد ' + d.updated + ' قطعة'); render(); return;
    }
    case 'issue-log': {
      if (!['manager', 'supervisor'].includes(me.role)) { notify('سجل المصروفات متاح للمدير والمشرف فقط.', 'warn'); return; }
      await openIssueLogModal(); return;
    }
    case 'return-item': {
      if (!['manager', 'supervisor'].includes(me.role)) { notify('المرتجع متاح للمدير والمشرف فقط.', 'warn'); return; }
      await openReturnModal(id); return;
    }
    case 'print-sheet': {
      // R1: حماية إضافية لو الإجراء استُدعي من Console بدل الزرار
      if (!['manager', 'supervisor'].includes(me.role)) { notify('ليست لديك صلاحية طباعة شيت المخزن.', 'warn'); return; }
      const d = await loadInventoryItems();
      printInventorySheet(d.items); return;
    }
    case 'branch-add': branchModal(null); return;
    case 'branch-edit': {
      const d = await api('/api/branches');
      const b = d.branches.find((x) => String(x.id) === String(id));
      if (b) branchModal(b); return;
    }
    case 'branch-del': {
      if (!confirm('حذف الفرع؟ المعدات المرتبطة به ستبقى وسيظهر فرعها N/A.')) return;
      try {
        const r = await api('/api/branches/' + id, { method: 'DELETE' });
        const kept = Number(r && r.kept_equipment) || 0;
        notify('تم الحذف' + (kept > 0 ? ' — بقيت ' + kept + ' معدة بفرع N/A' : '')); render();
      }
      catch (err) { notify(err.message, 'err'); }
      return;
    }
    case 'eq-add': equipmentModal(null); return;
    case 'eq-edit': {
      const d = await api('/api/equipment');
      const e = d.equipment.find((x) => String(x.id) === String(id));
      if (e) equipmentModal(e); return;
    }
    case 'eq-del': {
      if (!confirm('حذف المعدة؟')) return;
      try { await api('/api/equipment/' + id, { method: 'DELETE' }); notify('تم الحذف'); render(); }
      catch (err) { notify(err.message, 'err'); }
      return;
    }
    case 'qr': return openQrModal(href('/api/equipment/' + id + '/qr.png'), 'رمز QR للمعدة', id);
    case 'print': {
      // زر «طباعة» في نافذة QR: يطبع نفس ملصق زر «ملصق» لنفس المعدة (printLabel)
      if (!id) return;
      let qe = equipmentCache.find((x) => String(x.id) === String(id));
      if (!qe) {
        const d = await api('/api/equipment');
        qe = d.equipment.find((x) => String(x.id) === String(id));
      }
      if (qe) printLabel(qe);
      return;
    }
    case 'label': {
      const e = equipmentCache.find((x) => String(x.id) === String(id));
      if (e) printLabel(e); return;
    }
    case 'eq-print-all': {
      const bid = params.get('branch') || '';
      if (!bid || bid === 'all') return;
      if (!equipmentCache.length) { notify('لا توجد معدات في هذا الفرع للطباعة.', 'warn'); return; }
      const b = branchCache.find((x) => String(x.id) === String(bid));
      printBranchLabels(equipmentCache, b ? b.name : 'الفرع المختار');
      return;
    }
    case 'eq-export': downloadFile('/api/equipment/export.xlsx', 'equipment.xlsx'); return;
    case 'bulk': bulkModal(); return;
    case 'bulk-add-row': {
      const box = document.getElementById('bulkRows');
      if (box) box.insertAdjacentHTML('beforeend', bulkRowHtml());
      return;
    }
    case 'bulk-remove-row': {
      const box = document.getElementById('bulkRows');
      const rows = box ? $$('[data-bulk-row]', box) : [];
      if (rows.length > 1) el.closest('[data-bulk-row]').remove();
      else notify('يجب أن يبقى سطر واحد على الأقل.', 'warn');
      return;
    }
    case 'user-add': await ensureBranchCache(); userModal(null); return;
    case 'user-edit': {
      await ensureBranchCache();
      const d = await api('/api/users');
      const u = d.users.find((x) => String(x.id) === String(id));
      if (u) userModal(u); return;
    }
    case 'user-del': {
      if (!confirm('حذف المستخدم؟')) return;
      try { await api('/api/users/' + id, { method: 'DELETE' }); notify('تم الحذف'); render(); }
      catch (err) { notify(err.message, 'err'); }
      return;
    }
    case 'copy-key': {
      const done = await copyText(el.dataset.key || '');
      notify(done ? 'تم نسخ مفتاح الطلبات' : 'تعذر النسخ — انسخ المفتاح يدوياً', done ? 'ok' : 'warn');
      return;
    }
    case 'change-pin': openChangePinModal(); return;
    case 'wa-test': {
      if (el.disabled || el.dataset.busy === '1') return; // منع ضغطة مزدوجة أثناء الإرسال
      const box = document.getElementById('waTestResult');
      const show = (msg, kind) => { if (box) box.innerHTML = '<div class="alert ' + h(kind) + '">' + h(msg) + '</div>'; };
      el.dataset.busy = '1';
      el.disabled = true;
      show('جارٍ إرسال رسالة الاختبار…', 'info');
      try {
        const res = await api('/api/whatsapp/test', { method: 'POST', body: {} });
        if (res && res.sent) show('تم إرسال رسالة الاختبار ✅', 'ok');
        else if (res && res.queued) show((res && res.message) || 'تمت جدولة رسالة الاختبار — ستُرسل عند عودة الاتصال', 'warn');
        else show((res && res.message) || 'تعذر إرسال رسالة الاختبار', 'warn');
      } catch (err) {
        show((err && err.message) || 'تعذر إرسال رسالة الاختبار', 'err');
      } finally {
        el.disabled = false;
        delete el.dataset.busy;
      }
      return;
    }
    case 'wa-status-refresh': {
      try {
        const st = await fetchWaStatus();
        waStatus = st;
        const card = document.getElementById('waCard');
        if (card) card.outerHTML = waCardHtml(st, '');
        refreshMobileAccess(); // الكارت اتحدّث — نعيد رسم عنوان الموبايل داخله
        notify('تم تحديث حالة البوت');
      } catch (err) {
        const msg = waStatusError(err);
        const card = document.getElementById('waCard');
        if (card) card.outerHTML = waCardHtml(waStatus, msg);
        notify(msg, 'err');
      }
      return;
    }
    case 'wa-qr': return openWaQrModal();
    case 'wa-qr-refresh': {
      const ov = document.getElementById('modalOverlay');
      try {
        const ok = await loadWaQrImage(ov);
        notify(ok ? 'تم جلب أحدث رمز QR' : 'تعذر تحديث الرمز — حاول مرة أخرى', ok ? 'ok' : 'err');
      } catch (err) { notify('تعذر تحديث الرمز: ' + err.message, 'err'); }
      return;
    }
    case 'wa-reconnect': {
      try {
        const res = await api('/api/whatsapp/reconnect', { method: 'POST', body: {} });
        notify((res && res.note) || 'تم طلب إعادة الاتصال — أعد تشغيل السيرفر لتحديث الاتصال');
      } catch (err) { notify(err.message, 'err'); }
      return;
    }
    case 'wa-copy-code': {
      const code = waStatus && waStatus.lastCode;
      if (!code) { notify('لا يوجد كود اقتران حالياً.', 'warn'); return; }
      const done = await copyText(String(code));
      notify(done ? 'تم نسخ كود الاقتران' : 'تعذر النسخ — انسخ الكود يدوياً', done ? 'ok' : 'warn');
      return;
    }
    case 'wa-copy-mobile-url': {
      const url = await ensureMobileLanUrl();
      if (!url) { notify('تعذر تحديد عنوان الموبايل — سجّل الدخول وتأكد من الاتصال بالشبكة.', 'warn'); return; }
      paintMobileLanUrl();
      const done = await copyText(url);
      notify(done ? 'تم نسخ عنوان الموبايل: ' + url : 'تعذر النسخ — انسخ العنوان يدوياً', done ? 'ok' : 'warn');
      return;
    }
    default: return;
  }
}

async function handleForm(kind, form) {
  switch (kind) {
    case 'reject': {
      await api('/api/public/tickets/confirm/' + encodeURIComponent(fv(form, 'token')), { method: 'POST', body: { action: 'reject', reason: fv(form, 'reason') } });
      closeModal(); notify('تم إرسال الاعتراض'); render(); return;
    }
    case 'mykeys': {
      const d = await api('/api/public/my-tickets', { headers: { 'X-Requester-Key': fv(form, 'key') } });
      const box = document.querySelector('#modalOverlay #keyResult') || document.getElementById('keyResult');
      if (box) box.innerHTML = '<div class="card"><h3>النتائج</h3>' +
        (d.tickets.length ? d.tickets.map((t) => '<div class="notif-item"><b>' + h(t.code) + ' — ' + h(statusLabel(t.status)) + '</b><div class="small">' + h(t.symptoms) + '</div></div>').join('')
          : '<div class="muted small">لا توجد طلبات لهذا المفتاح.</div>') + '</div>';
      if (!document.querySelector('#modalOverlay #keyResult')) closeModal();
      return;
    }
    case 'close': {
      const rows = $$('.part-row');
      const parts = [];
      for (const row of rows) {
        const nameField = row.querySelector('[name="p_name"]');
        const name = nameField ? nameField.value.trim() : '';
        const notesField = row.querySelector('[name="p_notes"]');
        const notes = notesField ? notesField.value.trim() : '';
        const qtyRaw = String((row.querySelector('[name="p_qty"]') || {}).value || '').trim();
        // الصف الافتراضي الفارغ (بلا اسم، وبعدد 1 أو بلا عدد، وبلا ملاحظات) يُتجاهل قبل أي تحقق
        const qtyTouched = qtyRaw !== '' && qtyRaw !== '1';
        if (!name && !notes && !qtyTouched) continue;
        if (!name) {
          notify('اختر قطعة من المخزن.', 'err');
          if (nameField) nameField.focus();
          return;
        }
        // المنتقي يُحفظ على الحاوية [data-part-picker] داخل الصف، لا على الصف نفسه
        const pickerBox = row.querySelector('[data-part-picker]');
        const picker = pickerBox ? pickerBox.__partPicker : null;
        // لا يُسمح بصف بلا منتقي: غياب المنتقي يعني أن التحقق لم يُربط — نفشل بدل أن نتخطى
        const check = picker ? picker.validate() : { ok: false, error: 'اختر قطعة من المخزن.' };
        if (!check.ok) {
          notify(check.error, 'err');
          if (nameField) nameField.focus();
          return;
        }
        parts.push({
          name,
          part_no: row.querySelector('[name="p_no"]').value.trim(),
          qty: Number(row.querySelector('[name="p_qty"]').value) || 1,
          notes: row.querySelector('[name="p_notes"]') ? row.querySelector('[name="p_notes"]').value.trim() : '',
        });
      }
      await api('/api/tickets/' + fv(form, 'id') + '/close', { method: 'POST', body: { resolution_note: fv(form, 'resolution_note'), parts } });
      closeModal(); notify('تم إغلاق الطلب وإرساله للتأكيد'); render(); return;
    }
    case 'part': {
      const container = form.querySelector('[data-part-picker]');
      const picker = container && container.__partPicker;
      if (!picker) { notify('اختر قطعة من المخزن.', 'err'); return; }
      const check = picker.validate();
      if (!check.ok) { notify(check.error, 'err'); return; }
      await api('/api/tickets/' + fv(form, 'id') + '/request-part', { method: 'POST', body: {
        name: fv(form, 'name'), part_no: fv(form, 'part_no'), qty: Number(fv(form, 'qty')) || 1, notes: fv(form, 'notes')
      } });
      closeModal(); notify('تم طلب القطعة'); render(); return;
    }
    case 'false-alarm': {
      await api('/api/tickets/' + fv(form, 'id') + '/false-alarm', { method: 'POST', body: { note: fv(form, 'note') } });
      closeModal(); notify('تم تسجيل إشعار خاطيء'); render(); return;
    }
    case 'inventory': {
      const id = fv(form, 'id');
      const body = {
        name: fv(form, 'name'), part_code: fv(form, 'part_code'), unit: fv(form, 'unit'),
        quantity: Number(fv(form, 'quantity')) || 0, description: fv(form, 'description'), branch_id: fv(form, 'branch_id')
      };
      if (id) await api('/api/inventory/' + id, { method: 'PUT', body });
      else await api('/api/inventory', { method: 'POST', body });
      closeModal(); notify('تم حفظ القطعة'); render(); return;
    }
    case 'issue-return': {
      const box = document.getElementById('returnErr');
      const showErr = (m) => { if (box) box.innerHTML = '<div class="alert err">' + h(m) + '</div>'; };
      const issue = (form.__issues || []).find((x) => String(x.id) === String(fv(form, 'issue_id')));
      if (!issue) { showErr('اختر أمر صرف صالحاً.'); return; }
      // R2: منع مرتجع من شهر سابق حتى لو تُ تلاعب بالـ select
      const now = new Date();
      const thisMonth = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
      if (String(issue.created_at || '').slice(0, 7) !== thisMonth) {
        showErr('لا يمكن إرجاع مصروف من شهر سابق.'); return;
      }
      const qty = Number(fv(form, 'qty'));
      const available = Number(issue.qty) - Number(issue.returned_qty || 0);
      if (!Number.isFinite(qty) || qty <= 0) { showErr('الكمية المرتجعة يجب أن تكون أكبر من صفر.'); return; }
      if (qty > available) { showErr('الكمية المرتجعة أكبر من المتاح (' + available + ').'); return; }
      try {
        const d = await api('/api/inventory/issues/' + issue.id + '/return', {
          method: 'POST', body: { qty, notes: fv(form, 'notes') }
        });
        closeModal();
        notify('تم إرجاع ' + qty + ' قطعة إلى المخزن — الرصيد الآن ' + d.quantity);
        render();
      } catch (e) { showErr(e.message); }
      return;
    }
    case 'issue-item': {
      const box = document.getElementById('issueErr');
      const showErr = (m) => { if (box) box.innerHTML = '<div class="alert err">' + h(m) + '</div>'; };
      const id = fv(form, 'id');
      const item = inventoryCache.find((x) => String(x.id) === String(id));
      const qty = Number(fv(form, 'qty'));
      const stock = Number(item && item.quantity) || 0;
      if (!Number.isFinite(qty) || qty <= 0) { showErr('الكمية المصروفة يجب أن تكون أكبر من صفر.'); return; }
      if (stock <= 0) { showErr('الرصيد غير كافٍ — لا يمكن الصرف.'); return; }
      if (qty > stock) { showErr('الكمية المصروفة أكبر من الرصيد المتاح (' + stock + ').'); return; }
      const branchId = fv(form, 'branch_id');
      if (!branchId) { showErr('اختر الفرع المصروف له.'); return; }
      try {
        await api('/api/inventory/' + id + '/issue', {
          method: 'POST', body: { qty, branch_id: branchId || null, notes: fv(form, 'notes') }
        });
        const branchName = (branchCache.find((b) => String(b.id) === String(branchId)) || {}).name || 'الفرع';
        closeModal();
        notify('تم صرف ' + qty + ' من الصنف ' + (item ? item.name : '') + ' لصالح ' + (branchName || 'الفرع'));
        render();
      } catch (e) { showErr(e.message); }
      return;
    }
    case 'request-item': {
      await api('/api/purchase-requests', { method: 'POST', body: {
        inventory_id: Number(fv(form, 'inventory_id')), qty: Number(fv(form, 'qty')) || 1, notes: fv(form, 'notes')
      } });
      closeModal(); notify('تم إرسال طلب الصنف'); render(); return;
    }
    case 'branch': {
      const id = fv(form, 'id');
      // كود الفرع يُولَّد في السيرفر ولا يُرسل من الواجهة
      const body = { name: fv(form, 'name'), address: fv(form, 'address') };
      let savedBranch;
      if (id) savedBranch = await api('/api/branches/' + id, { method: 'PUT', body });
      else savedBranch = await api('/api/branches', { method: 'POST', body });
      const bCode = !id && savedBranch ? ((savedBranch.branch && savedBranch.branch.code) || savedBranch.code) : '';
      closeModal(); notify('تم حفظ الفرع' + (bCode ? ' — الكود: ' + bCode : '')); render(); return;
    }
    case 'equipment': {
      const id = fv(form, 'id');
      const body = {
        branch_id: fv(form, 'branch_id'), name: fv(form, 'name'), model: fv(form, 'model'),
        serial: fv(form, 'serial'), location: fv(form, 'location')
      }; // كود الأصل يُولَّد في السيرفر ولا يُرسل من الواجهة
      let savedEq;
      if (id) savedEq = await api('/api/equipment/' + id, { method: 'PUT', body });
      else savedEq = await api('/api/equipment', { method: 'POST', body });
      const eqCode = !id && savedEq ? ((savedEq.equipment && savedEq.equipment.asset_code) || savedEq.asset_code || savedEq.code) : '';
      closeModal(); notify('تم حفظ المعدة' + (eqCode ? ' — كود الأصل: ' + eqCode : '')); render(); return;
    }
    case 'bulk': {
      const branchId = fv(form, 'branch_id');
      if (!branchId) { notify('اختر الفرع أولاً.', 'warn'); return; }
      // كل سطر معدة مستقلة — كود الأصل يُولَّد في السيرفر ولا يُرسل من الواجهة
      const items = $$('[data-bulk-row]', form).map((row) => ({
        name: fv(row, 'name'), model: fv(row, 'model'), serial: fv(row, 'serial'), location: fv(row, 'location')
      })).filter((x) => x.name);
      if (!items.length) { notify('أدخل اسم معدة واحدة على الأقل.', 'warn'); return; }
      let d;
      try {
        d = await api('/api/equipment/bulk', { method: 'POST', body: { branch_id: branchId, items } });
      } catch (err) {
        notify(err.message, 'err'); return;
      }
      // الأكواد الجاية من السيرفر (أي صيغة مدعومة) تُعرض للمستخدم مع العدد
      const created = d.created || d.items || d.equipment || [];
      const codes = Array.isArray(d.codes) ? d.codes : (Array.isArray(created) ? created.map((x) => x && x.asset_code).filter(Boolean) : []);
      const added = Number.isFinite(Number(d.added)) ? Number(d.added) : (created.length || codes.length || items.length);
      closeModal();
      notify('تمت إضافة ' + added + ' معدة' + (codes.length ? ' — الأكواد: ' + codes.join('، ') : ''));
      render(); return;
    }
    case 'user': {
      const id = fv(form, 'id');
      const body = {
        name: fv(form, 'name'), username: fv(form, 'username'), role: fv(form, 'role'),
        branch_id: fv(form, 'branch_id'), active: !!form.elements.active.checked
      };
      const pin = fv(form, 'pin'); if (pin) body.pin = pin;
      if (id) await api('/api/users/' + id, { method: 'PUT', body });
      else await api('/api/users', { method: 'POST', body });
      closeModal(); notify('تم حفظ المستخدم'); render(); return;
    }
    case 'assign-start': {
      const errBox = document.getElementById('assignStartErr');
      const showErr = (m) => { if (errBox) errBox.innerHTML = '<div class="alert err">' + h(m) + '</div>'; };
      const uid = fv(form, 'assigned_to');
      if (!uid) { showErr('اختر الفني المسؤول عن الإصلاح.'); return; }
      const tid = fv(form, 'id');
      try {
        // assigned → new → assigned يسمح به السيرفر؛ assign واحدة فقط ثم start
        if (fv(form, 'status') === 'assigned') await api('/api/tickets/' + tid + '/reopen', { method: 'POST', body: {} });
        await api('/api/tickets/' + tid + '/assign', { method: 'POST', body: { assigned_to: Number(uid) } });
        await api('/api/tickets/' + tid + '/start', { method: 'POST', body: {} });
        closeModal(); notify('تم الإسناد وبدء التنفيذ'); render();
      } catch (e) { showErr(e.message); }
      return;
    }
    case 'ticket-manage': {
      const errBox = document.getElementById('manageErr');
      const showErr = (m) => { if (errBox) errBox.innerHTML = '<div class="alert err">' + h(m) + '</div>'; };
      const tid = fv(form, 'id');
      const status = fv(form, 'status');
      const assignedTo = fv(form, 'assigned_to');
      if (!status) { showErr('اختر الحالة.'); return; }
      try {
        // A2: endpoint إدارة المدير (يُؤكَّد مع الوكيل 2)
        await api('/api/tickets/' + tid + '/manage', { method: 'PATCH', body: {
          status, assigned_to: assignedTo ? Number(assignedTo) : null, clear_assigned: !assignedTo
        } });
        notify('تم حفظ حالة البلاغ والإسناد'); render();
      } catch (e) { showErr(e.message); }
      return;
    }
    case 'change-pin': {
      const currentPin = fv(form, 'current_pin');
      const newPin = fv(form, 'new_pin');
      const confirmPin = fv(form, 'confirm_pin');
      const box = document.getElementById('changePinErr');
      const showErr = (msg) => { if (box) box.innerHTML = '<div class="alert err">' + h(msg) + '</div>'; };
      if (newPin.length < 6 || newPin.length > 128) { showErr('الرقم السري الجديد يجب أن يكون بين 6 و128 حرفاً.'); return; }
      if (newPin !== confirmPin) { showErr('تأكيد الرقم السري غير مطابق للرقم الجديد.'); return; }
      try {
        await api('/api/me/change-pin', { method: 'POST', body: { current_pin: currentPin, new_pin: newPin } });
        closeModal();
        notify('تم تغيير الرقم السري بنجاح — استخدمه عند الدخول القادم.');
      } catch (e) { showErr(e.message); }
      return;
    }
    case 'settings': {
      await api('/api/settings', { method: 'PUT', body: {
        base_url: fv(form, 'base_url'), whatsapp_group: fv(form, 'whatsapp_group'),
        oee_planned_hours: fv(form, 'oee_planned_hours'), oee_days_per_month: fv(form, 'oee_days_per_month')
      } });
      notify('تم حفظ الإعدادات'); return;
    }
    case 'oee': {
      await api('/api/settings', { method: 'PUT', body: {
        oee_planned_hours: fv(form, 'oee_planned_hours'), oee_days_per_month: fv(form, 'oee_days_per_month')
      } });
      notify('تم حفظ الإعدادات'); render(); return;
    }
    default: return;
  }
}

document.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]');
  const nav = e.target.closest('[data-nav]');
  // الأزرار داخل صف قابل للتنقل (مثل صفوف البلاغات) تُنفَّذ ولا تفتح التفاصيل
  if (act && nav && act !== nav && nav.contains(act)) {
    if (act.tagName === 'A') e.preventDefault();
    handleAction(act.dataset.act, act).catch((err) => notify(err.message, 'err'));
    return;
  }
  if (nav) {
    e.preventDefault();
    const url = new URL(nav.getAttribute('href'), location.origin);
    go(url.pathname + url.search);
    return;
  }
  if (!act) return;
  if (act.tagName === 'A') e.preventDefault();
  handleAction(act.dataset.act, act).catch((err) => notify(err.message, 'err'));
});

document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-filter]');
  if (!el) return;
  const key = el.dataset.filter;
  const values = {};
  $$('[data-filter]').forEach((x) => { values[x.dataset.filter] = x.type === 'checkbox' ? (x.checked ? '1' : '0') : x.value; });
  if (key === 'inv-branch') { go('/?page=inventory&branch=' + encodeURIComponent(el.value)); return; }
  if (key === 'eq-branch') { go('/?page=equipment&branch=' + encodeURIComponent(el.value)); return; }
  if (key === 'pr-status') { go('/?page=purchases&status=' + encodeURIComponent(el.value)); return; }
  const q = new URLSearchParams();
  ['status', 'branch', 'month', 'year', 'mine'].forEach((k) => {
    if (values[k] && values[k] !== 'all' && !(k === 'mine' && values[k] === '0')) q.set(k, values[k]);
  });
  go('/?page=tickets' + (q.toString() ? '&' + q.toString() : ''));
});

document.addEventListener('submit', (e) => {
  const form = e.target;
  const kind = form.dataset.form;
  if (!kind) return;
  e.preventDefault();
  handleForm(kind, form).catch((err) => notify(err.message, 'err'));
});

// U7: إغلاق لوحة التنبيهات عند الضغط خارجها حتى لا تحجب أزرار الصفحة
// (بعد معالج change عمداً — بعض اختبارات الواجهة تستخرج أول معالج click حتى change)
document.addEventListener('click', (e) => {
  if (!notifOpen) return;
  const panel = document.getElementById('notifPanel');
  if (!panel) { notifOpen = false; return; }
  const bell = e.target.closest('[data-act="notif"]');
  if (!panel.contains(e.target) && !bell) { panel.remove(); notifOpen = false; }
});

/* ---------- الإقلاع ---------- */
(async function boot() {
  try {
    const d = await api('/api/auth/me');
    me = d.user;
    demo = !!d.demo;
  } catch (_) { /* تجاهل */ }
  window.addEventListener('popstate', () => render());
  if (me) setInterval(refreshNotifications, 30000);
  if ('serviceWorker' in navigator) {
    const registerSW = () => navigator.serviceWorker.register('/sw.js').catch(() => {});
    if (document.readyState === 'complete') registerSW();
    else window.addEventListener('load', registerSW);
  }
  render();
})();
