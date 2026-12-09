'use strict';

// دعم HTTPS الاختياري على الشبكة الداخلية (شهادة CA خاصة). إن لم يُضبط أي متغير HTTPS_* يبقى السلوك كما هو.

const fs = require('fs');
const path = require('path');
const tls = require('tls');

const DEFAULT_HTTPS_PORT = 3443;

// يقرأ إعدادات HTTPS من متغيرات البيئة. لا يرمي أخطاء: يُرجع error نصياً يتحقق منه السيرفر ويخرج برسالة واضحة.
function httpsSettingsFromEnv(env, projectDir, plainPort) {
  const str = (k) => String(env[k] || '').trim();
  const pfxRaw = str('HTTPS_PFX');
  const certRaw = str('HTTPS_CERT');
  const keyRaw = str('HTTPS_KEY');
  const enabled = !!(pfxRaw || certRaw || keyRaw);
  const out = {
    enabled,
    error: '',
    pfx: pfxRaw ? path.resolve(projectDir, pfxRaw) : '',
    passphrase: String(env.HTTPS_PFX_PASSPHRASE || ''),
    cert: certRaw ? path.resolve(projectDir, certRaw) : '',
    key: keyRaw ? path.resolve(projectDir, keyRaw) : '',
    port: DEFAULT_HTTPS_PORT,
    caFile: '',
  };
  if (!enabled) return out;

  if (pfxRaw && (certRaw || keyRaw)) { out.error = 'HTTPS_PFX لا يُجمع مع HTTPS_CERT / HTTPS_KEY — اختر أحدهما فقط'; return out; }
  if (!pfxRaw && !(certRaw && keyRaw)) { out.error = 'HTTPS_CERT و HTTPS_KEY يجب ضبطهما معاً'; return out; }

  const portRaw = str('HTTPS_PORT');
  const port = portRaw ? Number(portRaw) : DEFAULT_HTTPS_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) { out.error = `HTTPS_PORT غير صالح: ${portRaw}`; return out; }
  if (port === Number(plainPort)) { out.error = 'HTTPS_PORT يجب أن يختلف عن PORT'; return out; }
  out.port = port;

  const caExplicit = str('HTTPS_CA_FILE');
  if (caExplicit) {
    out.caFile = path.resolve(projectDir, caExplicit);
    if (!fs.existsSync(out.caFile)) out.error = `ملف HTTPS_CA_FILE غير موجود: ${out.caFile}`;
  } else {
    const def = path.join(projectDir, 'data', 'certs', 'ca.cer');
    if (fs.existsSync(def)) out.caFile = def;
  }
  return out;
}

// الكوOKIE آمنة عند HTTPS: إن ضُبط COOKIE_SECURE صراحةً له الأولوية، وإلا تُفعّل إذا كان BASE_URL https أو HTTPS مضبوط.
function resolveCookieSecure(explicitValue, baseUrl, httpsEnabled) {
  if (explicitValue === undefined) return /^https:\/\//i.test(String(baseUrl || '')) || !!httpsEnabled;
  return /^(1|true)$/i.test(String(explicitValue || ''));
}

// الرابط الذي يُحوَّل إليه طلب HTTP: نفس المضيف بدون المنفذ + منفذ HTTPS + المسار والاستعلام كما هما.
// يُرجع null إن كان المضيف غير صالح.
function redirectTarget(hostHeader, httpsPort, reqUrl) {
  const host = hostOnly(hostHeader);
  if (!host) return null;
  const url = String(reqUrl || '/');
  if (!url.startsWith('/')) return null;
  return `https://${host}:${httpsPort}${url}`;
}

// اسم المضيف من ترويسة Host بلا المنفذ. يُرجع '' إن كان غير صالح.
function hostOnly(hostHeader) {
  const raw = String(hostHeader || '').trim();
  let host;
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    if (end < 0) return '';
    host = raw.slice(0, end + 1);
  } else {
    host = raw.split(':')[0];
  }
  if (!host || !/^[A-Za-z0-9.\-\[\]:]+$/.test(host)) return '';
  return host;
}

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// صفحة تجهيز الموبايل /setup: HTML ثابت RTL بلا أي سكربت أو معالج inline (متوافقة مع CSP).
// httpsOn=true: زر تنزيل الشهادة من HTTP ورابط فتح البرنامج عبر HTTPS. false: للتوضيح فقط.
function setupPageHtml({ host, httpsOn, httpsPort, plainPort }) {
  const h = escHtml(host);
  const openUrl = httpsOn ? `https://${h}:${httpsPort}/` : `http://${h}:${plainPort}/`;
  const caBlock = httpsOn
    ? `<a class="big" href="http://${h}:${plainPort}/ca.cer">📥 تنزيل شهادة الأمان</a>
<p class="note">حمّل الشهادة مرة واحدة على كل موبايل، ثم اتبع الخطوات حسب نوع الجهاز.</p>`
    : '<p class="note">HTTPS غير مفعّل على هذا السيرفر، لذلك لا تحتاج الموبايلات إلى تثبيت شهادة.</p>';
  const steps = httpsOn ? `
<div class="card"><h2>أندرويد</h2><ol>
<li>الإعدادات ← الأمان (Security) ← التشفير وبيانات الاعتماد (Encryption &amp; credentials).</li>
<li>تثبيت شهادة (Install a certificate) ← شهادة CA (CA certificate).</li>
<li>اختر الملف maint-ca.cer الذي نزل من الزر أعلاه ووافق على التثبيت.</li>
</ol></div>
<div class="card"><h2>آيفون</h2><ol>
<li>افتح الملف الذي نزل من الزر أعلاه، ثم الإعدادات ← تم تنزيل ملف التعريف ← تثبيت (Install).</li>
<li>الإعدادات ← عام ← حول ← إعدادات الثقة بالشهادة (Certificate Trust Settings) وفعّل «Maint System Local CA».</li>
</ol></div>` : '';
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>تجهيز الموبايل - نظام الصيانة</title>
<style>
body{margin:0;font-family:system-ui,Tahoma,Arial,sans-serif;background:#f3f5f7;color:#1f2937;line-height:1.8}
main{max-width:520px;margin:0 auto;padding:16px}
h1{font-size:1.35rem;margin:8px 0}
h2{font-size:1.1rem;margin:0 0 6px}
.card{background:#fff;border-radius:12px;padding:14px 16px;margin:12px 0;box-shadow:0 1px 3px rgba(0,0,0,.08)}
.big{display:block;text-align:center;text-decoration:none;color:#fff;background:#1d4ed8;padding:16px;border-radius:12px;font-size:1.15rem;font-weight:700;margin:14px 0}
.big.alt{background:#047857}
ol{padding-inline-start:1.4em;margin:6px 0}
.note{color:#6b7280;font-size:.95rem}
</style>
</head>
<body>
<main>
<h1>تجهيز الموبايل لنظام الصيانة</h1>
<p class="note">تُنفَّذ هذه الخطوات مرة واحدة فقط على كل موبايل.</p>
${caBlock}
${steps}
<a class="big alt" href="${openUrl}">فتح البرنامج</a>
</main>
</body>
</html>
`;
}

// يقرأ الشهادة ويتحقق منها قبل الإقلاع. يرمي Error برسالة عربية إن كانت الملفات مفقودة أو كلمة السر خاطئة.
function loadTlsOptions(cfg) {
  let opts;
  if (cfg.pfx) {
    if (!fs.existsSync(cfg.pfx)) throw new Error(`ملف الشهادة HTTPS_PFX غير موجود: ${cfg.pfx}`);
    opts = { pfx: fs.readFileSync(cfg.pfx), passphrase: cfg.passphrase };
  } else {
    if (!fs.existsSync(cfg.cert)) throw new Error(`ملف HTTPS_CERT غير موجود: ${cfg.cert}`);
    if (!fs.existsSync(cfg.key)) throw new Error(`ملف HTTPS_KEY غير موجود: ${cfg.key}`);
    opts = { cert: fs.readFileSync(cfg.cert), key: fs.readFileSync(cfg.key) };
  }
  try {
    tls.createSecureContext(opts);
  } catch (err) {
    throw new Error(`تعذر فتح ملف الشهادة (تحقق من HTTPS_PFX_PASSPHRASE وصلاحية الملف): ${err.message}`);
  }
  return opts;
}

// معالج خادم HTTP العادي عند تفعيل HTTPS: يقدّم ca.cer للتنزيل، ويحوّل كل شيء آخر إلى HTTPS بـ 301.
function createHttpHandler({ httpsPort, caBuffer, plainPort, resolveHost }) {
  return (req, res) => {
    let pathname = '/';
    try { pathname = new URL(req.url || '/', 'http://localhost').pathname; } catch (_) {}
    const isGet = req.method === 'GET' || req.method === 'HEAD';
    if (pathname === '/ca.cer' && caBuffer && isGet) {
      res.writeHead(200, {
        'Content-Type': 'application/x-x509-ca-cert',
        'Content-Disposition': 'attachment; filename="maint-ca.cer"',
        'Content-Length': caBuffer.length,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
      return res.end(req.method === 'HEAD' ? undefined : caBuffer);
    }
    if (pathname === '/setup' && isGet) {
      const reqHost = hostOnly(req.headers && req.headers.host);
      if (!reqHost) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Bad Request');
      }
      // resolveHost (اختياري): يحوّل localhost إلى عنوان الشبكة الذي يصل منه الموبايل
      const host = typeof resolveHost === 'function' ? (resolveHost(reqHost) || reqHost) : reqHost;
      const html = setupPageHtml({ host, httpsOn: true, httpsPort, plainPort });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html),
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
      return res.end(req.method === 'HEAD' ? undefined : html);
    }
    const target = redirectTarget(req.headers.host, httpsPort, req.url);
    if (!target) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Bad Request');
    }
    res.writeHead(301, { Location: target, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Moved Permanently');
  };
}

module.exports = {
  DEFAULT_HTTPS_PORT,
  httpsSettingsFromEnv,
  resolveCookieSecure,
  redirectTarget,
  hostOnly,
  setupPageHtml,
  loadTlsOptions,
  createHttpHandler,
};
