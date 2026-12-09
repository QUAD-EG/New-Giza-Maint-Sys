'use strict';

// HTTPS تلقائي على الشبكة الداخلية:
// - CA خاصة واحدة (ca.pfx + ca.cer) تُنشأ مرة واحدة ولا تُعاد إصدارها أبداً إلا إذا فُقدت.
// - شهادة خادم (server.pfx + server.cer) موقّعة من الـ CA، تغطي كل عناوين IPv4 للشبكة و127.0.0.1 و localhost واسم الجهاز،
//   وتُعاد إصدارها فقط عند تغيّر عنوان أو قرب الانتهاء (30 يوماً).
// لا يرمي هذا الملف أخطاء: أي فشل يُسجَّل بالعربية ويعود السيرفر إلى HTTP. كل الملفات داخل CERTS_DIR فقط.
// الإنشاء يتم عبر powershell.exe (New-SelfSignedCertificate) مع تمرير القيم بمتغيرات البيئة لا بالتعويض النصي.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { DEFAULT_HTTPS_PORT } = require('./https');

const DAY_MS = 86400000;
const SERVER_DAYS = 800;
const RENEW_BEFORE_DAYS = 30;
const CA_YEARS = 10;
const CA_SUBJECT = 'Maint System Local CA';
const SERVER_SUBJECT = 'Maint System Server';
const PS_TIMEOUT_MS = 120000;

const isIPv4 = (s) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(s || ''));
  return !!m && m.slice(1).every((n) => Number(n) <= 255);
};
const isPrivateIPv4 = (ip) => /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
const usableIPv4 = (ip) => isIPv4(ip) && !/^127\./.test(ip) && !/^169\.254\./.test(ip) && !/^0\./.test(ip);

// كل كروت الشبكة من os.networkInterfaces() مسطّحة (للاستخدام الفعلي؛ الدوال الأخرى تستقبل القائمة كوسيط)
function osIPv4Entries() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const nic of (list || [])) out.push(nic);
  return out;
}

// عناوين IPv4 للشبكة: غير داخلية، بلا 127 / 169.254 / 0، بلا تكرار، بترتيب الكروت.
function lanIPv4List(entries) {
  const out = [];
  for (const nic of (entries || [])) {
    if (!nic || nic.internal) continue;
    if (!(nic.family === 'IPv4' || nic.family === 4)) continue;
    const ip = String(nic.address || '');
    if (usableIPv4(ip) && !out.includes(ip)) out.push(ip);
  }
  return out;
}

// العنوان الأساسي: SERVER_IP إن كان صالحاً، وإلا أول عنوان خاص (10/8 أو 172.16/12 أو 192.168/16)، وإلا أول عنوان.
function pickPrimaryIPv4(lanIps, serverIp) {
  const forced = String(serverIp || '').trim();
  if (forced && isIPv4(forced)) return { ip: forced, source: 'SERVER_IP' };
  const list = (lanIps || []).filter(usableIPv4);
  const priv = list.find(isPrivateIPv4);
  if (priv) return { ip: priv, source: 'private' };
  if (list.length) return { ip: list[0], source: 'first' };
  return { ip: '', source: 'none' };
}

// قرار تصحيح base_url. يُرجع القيمة الجديدة، أو null إن كان يجب تركها.
// - demo: لا شيء.
// - مضيف IP ليس من عناوين هذا الجهاز، أو مختلف عن المنفذ/البروتوكول الصحيح: يُضبط إلى الهدف.
// - اسم DNS غير localhost واسم الجهاز: يُترك كما اختاره المالك.
// - localhost و127.x و::1 تُعامل كمضيف محلي وتُصحح بروتوكولها ومنفذها كأي عنوان محلي.
function decideBaseUrl({ current, primaryIp, httpsOn, httpsPort, plainPort, localIps = [], hostname = '', demo = false }) {
  if (demo || !primaryIp) return null;
  const scheme = httpsOn ? 'https' : 'http';
  const port = String(httpsOn ? httpsPort : plainPort);
  const target = `${scheme}://${primaryIp}:${port}`;
  const raw = String(current || '').trim();
  if (!raw) return target;
  let u;
  try { u = new URL(raw); } catch (_) { return target; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return target;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const localName = String(hostname || '').toLowerCase();
  if (isIPv4(host) || host.includes(':')) {
    if (!localIps.includes(host)) return target;
  } else if (host !== 'localhost' && host !== localName) {
    return null; // اسم DNS حقيقي اختاره المالك عمداً
  }
  const effectivePort = u.port || (u.protocol === 'https:' ? '443' : '80');
  if (u.protocol !== `${scheme}:` || effectivePort !== port) return target;
  return null;
}

// قرار إعادة إصدار شهادة الخادم. subjectAltName بصيغة Node (مثل "DNS:localhost, IP Address:127.0.0.1").
function decideServerCertRenewal({ subjectAltName = '', validToMs = NaN, wantIps = [], wantDns = [], nowMs = Date.now() }) {
  const joined = Array.isArray(subjectAltName) ? subjectAltName.join(',') : String(subjectAltName || '');
  const have = new Set(joined.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
  if (!have.size) return { regen: true, reasons: ['لا توجد شهادة خادم صالحة للقراءة'] };
  const reasons = [];
  for (const ip of wantIps) {
    if (!have.has(`ip address:${String(ip).toLowerCase()}`)) reasons.push(`عنوان ${ip} غير موجود في الشهادة`);
  }
  for (const d of wantDns) {
    if (!have.has(`dns:${String(d).toLowerCase()}`)) reasons.push(`الاسم ${d} غير موجود في الشهادة`);
  }
  if (!Number.isFinite(validToMs)) reasons.push('تاريخ انتهاء الشهادة غير معروف');
  else if (validToMs - nowMs < RENEW_BEFORE_DAYS * DAY_MS) reasons.push('الشهادة تنتهي خلال 30 يوماً أو أقل');
  return { regen: reasons.length > 0, reasons };
}

// هل يُفعَّل HTTPS التلقائي؟ اختياري فقط: يلزم AUTO_HTTPS=true أو 1 (الافتراضي إيقاف).
// الإعداد الصريح (HTTPS_PFX/HTTPS_CERT) له الأولوية دائماً، والوضع التجريبي لا يتأثر.
function autoHttpsWanted({ env = {}, demo = false, explicitEnabled = false }) {
  if (demo) return { wanted: false, reason: 'demo' };
  if (explicitEnabled) return { wanted: false, reason: 'explicit' };
  if (!/^(1|true)$/i.test(String(env.AUTO_HTTPS || '').trim())) return { wanted: false, reason: 'AUTO_HTTPS off' };
  return { wanted: true, reason: 'auto' };
}

function wantedDns(hostname) {
  const out = ['localhost'];
  const hn = String(hostname || '').trim().toLowerCase();
  if (/^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*$/.test(hn) && !out.includes(hn)) out.push(hn);
  return out;
}

// نص SAN لأمر New-SelfSignedCertificate (صيغة CertEnroll النصية).
function sanText(ips, dns) {
  return [...dns.map((d) => `dns=${d}`), ...ips.map((ip) => `ipaddress=${ip}`)].join('&');
}

function randomSecret() {
  return crypto.randomBytes(24).toString('base64url');
}

function readSecrets(file) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ca: String(o.ca || ''), server: String(o.server || '') };
  } catch (_) {
    return { ca: '', server: '' };
  }
}

function writeSecrets(file, secrets) {
  fs.writeFileSync(file, JSON.stringify({ ca: secrets.ca || '', server: secrets.server || '' }, null, 2), 'utf8');
}

// سكربت إنشاء CA (ASCII فقط). المخرجات في مسارات .new ثم يُنقلان بعد النجاح.
const CA_SCRIPT = [
  "$ProgressPreference = 'SilentlyContinue'",
  "$ErrorActionPreference = 'Stop'",
  '$cert = $null',
  'try {',
  "  $cert = New-SelfSignedCertificate -Subject 'CN=" + CA_SUBJECT + "' -CertStoreLocation 'Cert:\\CurrentUser\\My' -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyUsage CertSign,CRLSign,DigitalSignature -KeyExportPolicy Exportable -NotBefore (Get-Date).AddDays(-1) -NotAfter (Get-Date).AddYears(" + CA_YEARS + ") -TextExtension @('2.5.29.19={critical}{text}ca=1&pathlength=0')",
  '  $pw = ConvertTo-SecureString -String $env:MAINT_CA_PASS -AsPlainText -Force',
  '  Export-PfxCertificate -Cert $cert -FilePath $env:MAINT_OUT_CA_PFX -Password $pw -ChainOption EndEntityCertOnly | Out-Null',
  '  Export-Certificate -Cert $cert -FilePath $env:MAINT_OUT_CA_CER -Type CERT | Out-Null',
  '  exit 0',
  '} catch {',
  '  [Console]::Error.WriteLine($_.Exception.Message)',
  '  exit 1',
  '} finally {',
  "  if ($cert) { Remove-Item -LiteralPath ('Cert:\\CurrentUser\\My\\' + $cert.Thumbprint) -DeleteKey -Force -ErrorAction SilentlyContinue }",
  '}',
].join('\n');

// سكربت إصدار شهادة الخادم من الـ CA: يستورد CA مؤقتاً، يوقّع، يصدّر، ثم يحذف الشهادات المؤقتة من المخزن.
const ISSUE_SCRIPT = [
  "$ProgressPreference = 'SilentlyContinue'",
  "$ErrorActionPreference = 'Stop'",
  '$ca = $null',
  '$srv = $null',
  'try {',
  '  $capw = ConvertTo-SecureString -String $env:MAINT_CA_PASS -AsPlainText -Force',
  "  $imp = Import-PfxCertificate -FilePath $env:MAINT_CA_PFX -Password $capw -CertStoreLocation 'Cert:\\CurrentUser\\My'",
  '  $ca = @($imp | Where-Object { $_.HasPrivateKey })[0]',
  "  if (-not $ca) { throw 'CA private key not found' }",
  "  if ($env:MAINT_EXPORT_CA -eq '1') { Export-Certificate -Cert $ca -FilePath $env:MAINT_OUT_CA_CER -Type CERT | Out-Null }",
  "  $srv = New-SelfSignedCertificate -Subject ('CN=' + $env:MAINT_SRV_CN) -Signer $ca -CertStoreLocation 'Cert:\\CurrentUser\\My' -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyUsage DigitalSignature,KeyEncipherment -KeyExportPolicy Exportable -NotBefore (Get-Date).AddDays(-1) -NotAfter (Get-Date).AddDays([int]$env:MAINT_SRV_DAYS) -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.1', ('2.5.29.17={text}' + $env:MAINT_SAN))",
  '  $srvpw = ConvertTo-SecureString -String $env:MAINT_SRV_PASS -AsPlainText -Force',
  '  Export-PfxCertificate -Cert $srv -FilePath $env:MAINT_OUT_SRV_PFX -Password $srvpw -ChainOption BuildChain | Out-Null',
  '  Export-Certificate -Cert $srv -FilePath $env:MAINT_OUT_SRV_CER -Type CERT | Out-Null',
  '  exit 0',
  '} catch {',
  '  [Console]::Error.WriteLine($_.Exception.Message)',
  '  exit 1',
  '} finally {',
  "  foreach ($c in @($srv, $ca)) { if ($c) { Remove-Item -LiteralPath ('Cert:\\CurrentUser\\My\\' + $c.Thumbprint) -DeleteKey -Force -ErrorAction SilentlyContinue } }",
  // الاستيراد يخزّن الـ CA أيضاً في مخزن الوسطاء (CurrentUser\CA)، وNode مع NODE_USE_SYSTEM_CA يعدّه مرجعاً موثوقاً: نزيله.
  "  if ($ca) { Remove-Item -LiteralPath ('Cert:\\CurrentUser\\CA\\' + $ca.Thumbprint) -Force -ErrorAction SilentlyContinue }",
  '}',
].join('\n');

// تشغيل powershell.exe بوسائط ثابتة. السكربت يُمرَّر كـ -EncodedCommand (UTF-16LE base64) لتفادي مشاكل الاقتباس.
function runPowerShell(script, extraEnv) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  let r = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    r = spawnSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { env: { ...process.env, ...extraEnv }, encoding: 'utf8', timeout: PS_TIMEOUT_MS, windowsHide: true });
    // EPERM/EAGAIN عند إنشاء العملية تكون عابرة (تنافس مع مضيف الأوامر): نعيد المحاولة بعد ثانية
    if (!r.error || !['EPERM', 'EAGAIN', 'EBUSY'].includes(r.error.code)) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  }
  if (r.error) return { ok: false, error: r.error.message };
  if (r.status !== 0) return { ok: false, error: String(r.stderr || '').trim() || `رمز الخروج ${r.status}` };
  return { ok: true, error: '' };
}

// يضمن وجود CA وشهادة خادم صالحتين. يرجع { ok, renewed, reasons, pfxPath, caPath, passphrase } أو { ok:false, error }.
function ensureAutoCerts({ certsDir, lanIps = [], hostname = '', nowMs = Date.now(), runPs = runPowerShell }) {
  if (process.platform !== 'win32') return { ok: false, error: 'HTTPS التلقائي يعمل على ويندوز فقط' };
  const f = {
    caPfx: path.join(certsDir, 'ca.pfx'),
    caCer: path.join(certsDir, 'ca.cer'),
    srvPfx: path.join(certsDir, 'server.pfx'),
    srvCer: path.join(certsDir, 'server.cer'),
    secrets: path.join(certsDir, 'secrets.json'),
  };
  try { fs.mkdirSync(certsDir, { recursive: true }); } catch (err) {
    return { ok: false, error: `تعذر إنشاء مجلد الشهادات: ${err.message}` };
  }
  let secrets = readSecrets(f.secrets);
  const wantIps = [...new Set(['127.0.0.1', ...lanIps])];
  const wantDns = wantedDns(hostname);
  const cleanup = () => {
    for (const p of [f.caPfx, f.caCer, f.srvPfx, f.srvCer]) { try { fs.rmSync(p + '.new', { force: true }); } catch (_) {} }
  };

  let current = null;
  try { if (fs.existsSync(f.srvCer)) current = new crypto.X509Certificate(fs.readFileSync(f.srvCer)); } catch (_) { current = null; }
  const reasons = decideServerCertRenewal({
    subjectAltName: current ? current.subjectAltName : '',
    validToMs: current ? Date.parse(current.validTo) : NaN,
    wantIps, wantDns, nowMs,
  }).reasons;
  if (!fs.existsSync(f.srvPfx)) reasons.push('ملف شهادة الخادم غير موجود');
  if (!secrets.server) reasons.push('كلمة سر شهادة الخادم غير مسجلة');
  if (!fs.existsSync(f.caCer)) reasons.push('ملف ca.cer غير موجود');
  const createCa = !fs.existsSync(f.caPfx);
  if (createCa) reasons.push('شهادة CA غير موجودة فأُنشئت');
  if (!reasons.length) {
    return { ok: true, renewed: false, reasons, pfxPath: f.srvPfx, caPath: f.caCer, passphrase: secrets.server };
  }
  if (!createCa && !secrets.ca) {
    return { ok: false, error: 'كلمة سر CA غير موجودة في secrets.json فلا يمكن إعادة إصدار شهادة الخادم' };
  }

  if (createCa) {
    const caPass = randomSecret();
    const r = runPs(CA_SCRIPT, { MAINT_CA_PASS: caPass, MAINT_OUT_CA_PFX: f.caPfx + '.new', MAINT_OUT_CA_CER: f.caCer + '.new' });
    if (!r.ok) { cleanup(); return { ok: false, error: `تعذر إنشاء شهادة CA: ${r.error}` }; }
    try {
      secrets = { ...secrets, ca: caPass };
      writeSecrets(f.secrets, secrets);
      fs.renameSync(f.caPfx + '.new', f.caPfx);
      fs.renameSync(f.caCer + '.new', f.caCer);
    } catch (err) { cleanup(); return { ok: false, error: `تعذر حفظ شهادة CA: ${err.message}` }; }
  }

  const exportCa = !fs.existsSync(f.caCer);
  const srvPass = randomSecret();
  const r2 = runPs(ISSUE_SCRIPT, {
    MAINT_CA_PFX: f.caPfx,
    MAINT_CA_PASS: secrets.ca,
    MAINT_EXPORT_CA: exportCa ? '1' : '0',
    MAINT_OUT_CA_CER: f.caCer + '.new',
    MAINT_SRV_PASS: srvPass,
    MAINT_OUT_SRV_PFX: f.srvPfx + '.new',
    MAINT_OUT_SRV_CER: f.srvCer + '.new',
    MAINT_SRV_CN: SERVER_SUBJECT,
    MAINT_SRV_DAYS: String(SERVER_DAYS),
    MAINT_SAN: sanText(wantIps, wantDns),
  });
  if (!r2.ok) { cleanup(); return { ok: false, error: `تعذر إصدار شهادة الخادم: ${r2.error}` }; }

  // نتحقق من الشهادة الجديدة قبل تفعيلها: يجب أن تغطي كل المطلوب
  let fresh;
  try { fresh = new crypto.X509Certificate(fs.readFileSync(f.srvCer + '.new')); } catch (err) {
    cleanup(); return { ok: false, error: `تعذر قراءة شهادة الخادم الجديدة: ${err.message}` };
  }
  const check = decideServerCertRenewal({
    subjectAltName: fresh.subjectAltName, validToMs: Date.parse(fresh.validTo), wantIps, wantDns, nowMs,
  });
  if (check.regen) { cleanup(); return { ok: false, error: `الشهادة الجديدة لا تطابق المطلوب: ${check.reasons.join('، ')}` }; }
  try {
    writeSecrets(f.secrets, { ...secrets, server: srvPass });
    fs.renameSync(f.srvPfx + '.new', f.srvPfx);
    fs.renameSync(f.srvCer + '.new', f.srvCer);
    if (exportCa) fs.renameSync(f.caCer + '.new', f.caCer);
  } catch (err) { cleanup(); return { ok: false, error: `تعذر حفظ شهادة الخادم: ${err.message}` }; }
  cleanup();
  return { ok: true, renewed: true, reasons, pfxPath: f.srvPfx, caPath: f.caCer, passphrase: srvPass };
}

// منفذ HTTPS للوضع التلقائي: HTTPS_PORT إن كان صالحاً ومختلفاً عن PORT، وإلا 3443.
function autoHttpsPort(env, plainPort, log) {
  const raw = String(env.HTTPS_PORT || '').trim();
  if (!raw) return DEFAULT_HTTPS_PORT;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1 && n <= 65535 && n !== Number(plainPort)) return n;
  log.warn(`[تنبيه] HTTPS_PORT غير صالح للوضع التلقائي (${raw}) — يُستخدم ${DEFAULT_HTTPS_PORT}`);
  return DEFAULT_HTTPS_PORT;
}

// نقطة الدخول من server.js / config: تُرجع إعداد HTTPS النهائي وملخص الحالة.
// explicit = نتيجة httpsSettingsFromEnv. الإعداد الصريح يبقى كما هو دائماً.
function resolveAutoHttps({ env = process.env, projectDir, demo = false, plainPort, explicit, hostname = os.hostname(),
  lanEntries = osIPv4Entries(), nowMs = Date.now(), runPs = runPowerShell, log = console }) {
  const lanIps = lanIPv4List(lanEntries);
  const serverIp = String(env.SERVER_IP || '').trim();
  if (serverIp && !isIPv4(serverIp)) log.warn(`[تنبيه] SERVER_IP غير صالح (${serverIp}) — سيُختار العنوان تلقائياً`);
  const primary = pickPrimaryIPv4(lanIps, serverIp);
  const info = {
    active: false, reason: '', primaryIp: primary.ip, primarySource: primary.source,
    lanIps, certsDir: '', caFile: '', httpsPort: explicit.port,
  };
  const decision = autoHttpsWanted({ env, demo, explicitEnabled: explicit.enabled });
  if (!decision.wanted) {
    info.active = explicit.enabled;
    info.reason = decision.reason;
    return { https: explicit, info };
  }
  if (!primary.ip) {
    info.reason = 'no-lan';
    log.warn('[تحذير] لا يوجد عنوان IPv4 على الشبكة — يعمل السيرفر على HTTP');
    return { https: explicit, info };
  }
  const httpsPort = autoHttpsPort(env, plainPort, log);
  const certsDir = env.CERTS_DIR && String(env.CERTS_DIR).trim()
    ? path.resolve(projectDir, String(env.CERTS_DIR).trim())
    : path.join(projectDir, 'data', 'certs');
  info.certsDir = certsDir;
  info.httpsPort = httpsPort;
  const r = ensureAutoCerts({ certsDir, lanIps, hostname, nowMs, runPs });
  if (!r.ok) {
    info.reason = 'failed';
    log.warn(`[تحذير] تعذر تفعيل HTTPS التلقائي — يعمل السيرفر على HTTP. السبب: ${r.error}`);
    return { https: explicit, info };
  }
  if (r.renewed) log.log(`[HTTPS] تم إصدار شهادة الخادم (${r.reasons.join('، ')})`);
  else log.log('[HTTPS] شهادة الخادم صالحة ولم تُعَد إصدارها');
  info.active = true;
  info.reason = 'auto';
  info.caFile = r.caPath;
  return {
    https: { enabled: true, error: '', pfx: r.pfxPath, passphrase: r.passphrase, cert: '', key: '', port: httpsPort, caFile: r.caPath },
    info,
  };
}

module.exports = {
  isIPv4,
  osIPv4Entries,
  lanIPv4List,
  pickPrimaryIPv4,
  decideBaseUrl,
  decideServerCertRenewal,
  autoHttpsWanted,
  wantedDns,
  sanText,
  ensureAutoCerts,
  resolveAutoHttps,
  CA_SCRIPT,
  ISSUE_SCRIPT,
};
