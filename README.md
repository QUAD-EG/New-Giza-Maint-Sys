# 🔧 نيوجيزه — نظام الصيانة (مطاعم وكافيهات / جولف)

نظام ويب لإدارة بلاغات الصيانة في الفروع. مقدم الطلب يفتح البلاغ بمسح كود QR الموجود على المعدة،
فيصل إشعار لجروب الواتساب الخاص بفريق الصيانة، والفني ينفّذ ويغلق البلاغ، ثم مقدم الطلب يؤكد اكتمال الصيانة
(وإن لم يؤكد خلال 4 ساعات يُعتبر البلاغ مؤكداً تلقائياً).

الواجهة عربية بالكامل (RTL). البيانات في قاعدة SQLite داخل مجلد `data/`.

> **English summary:** Arabic-first maintenance ticket system for New Giza (golf / restaurant & café branches).
> Requesters scan a QR code on equipment to open a ticket; the maintenance team is notified via WhatsApp and
> Web Push; technicians assign, work, request spare parts and close tickets; requesters confirm completion.
> Includes purchase requests, inventory, and equipment management. Node.js + Express + SQLite (`node:sqlite`).

---

## ✨ المميزات

- **بلاغات الصيانة**: إنشاء بلاغ عبر QR أو باختيار الفرع والمعدة، مع وصف العطل ونوع الصيانة (دورية / طارئة).
- **دورة حياة البلاغ**: `جديد` ← `مسند` ← `قيد التنفيذ` ← (`بانتظار قطعة` ↔ `قيد التنفيذ`) ← `بانتظار التأكيد` ← `مكتمل`، إضافة إلى `إشعار خاطيء`.
  - مقدم الطلب يؤكد الإنجاز أو يرفضه (فيعود البلاغ لـ«قيد التنفيذ»).
  - تأكيد تلقائي للبلاغات «بانتظار التأكيد» بعد 4 ساعات (`src/autoconfirm.js`).
- **الأدوار والصلاحيات**: مدير صيانة، فني، مشرف فني، مقدم طلب، إدارة المصروفات. الأدوار تُدار من شاشة «المستخدمون» وليس من متغيرات البيئة.
  - أول دخول لأي مستخدم يطلب الاسم الكامل ورقم الهاتف والوظيفة، وتُرفق تلقائياً ببلاغاته.
- **الفروع والمعدات**: إدارة الفروع والمعدات، وتوليد كود أصل تلقائي للمعدة، وطباعة ملصق QR، وإدخال جماعي للمعدات، وتصدير XLSX.
- **إشعارات الواتساب**: كل مستخدم يربط رقمه بـ QR خاص به (عبر `whatsapp-web.js`)، والإشعارات تذهب لجروب الدور. الرسائل التي تُضاف أثناء الانقطاع تُحفظ في طابور وتُرسل عند عودة الاتصال.
- **إشعارات الجهاز (Web Push)**: إشعارات على ويندوز وأندرويد عبر المتصفح (تحتاج HTTPS لبعض الحالات).
- **طلبات الشراء**: إنشاء طلب شراء، واعتماده، ثم تنفيذه، مع تصدير XLS/XLSX.
- **المخزون**: أصناف، صرف للفنيين، إرجاع، جرد مع مراجعة، وتقارير مصروفات (تصدير XLSX).
- **لوحة المدير والإحصائيات**: لوحة متابعة وإحصائيات صيانة للمدير.
- **النسخ الاحتياطي اليومي**: نسخة يومية للقاعدة عبر `VACUUM INTO` (كل 6 ساعات يتحقق)، وتُحذف النسخ الأقدم من 30 يوماً افتراضياً.
- **أمان**: جلسات Express، قفل محاولات الدخول (`src/login-guard.js`)، ترويسات أمان، وCache-Control: no-store لردود الـ API.
- **HTTPS اختياري**: شهادة CA داخلية تُولَّد تلقائياً عند `AUTO_HTTPS=true`، أو شهادة خاصة بك عبر `HTTPS_PFX`.

---

## 🧱 التقنيات المستخدمة

| الجزء | التقنية |
|---|---|
| الخادم | Node.js (>= 22.5) + Express 4 |
| قاعدة البيانات | SQLite عبر الوحدة المدمجة `node:sqlite` (`src/sqlite.js`, `src/db.js`) |
| الجلسات والمصادقة | express-session + cookie-parser + bcryptjs |
| الواتساب | whatsapp-web.js (متصفح Chrome/Chromium) |
| الإشعارات | web-push (VAPID) |
| QR و Excel | qrcode، exceljs |
| الواجهة | HTML/CSS/JS بدون إطار عمل (`public/`)، مع Service Worker وmanifest للتثبيت كتطبيق |

لا يوجد خطوة بناء (build) للواجهة؛ الملفات الثابتة تُقدَّم مباشرة من `public/`.

---

## 📁 هيكل المشروع

```
.
├── src/
│   ├── server.js        # نقطة الدخول: كل مسارات الـ API والصفحات
│   ├── config.js        # قراءة متغيرات البيئة والإعدادات الافتراضية
│   ├── db.js            # إنشاء الجداول والترحيلات وأدوات البلاغات
│   ├── sqlite.js        # غلاف node:sqlite
│   ├── whatsapp.js      # جلسات واتساب لكل مستخدم والطابور
│   ├── autoconfirm.js   # التأكيد التلقائي للبلاغات بعد 4 ساعات
│   ├── backup.js        # النسخ الاحتياطي اليومي
│   ├── login-guard.js   # حد محاولات تسجيل الدخول
│   ├── https.js         # إعدادات HTTPS من متغيرات البيئة
│   ├── autocert.js      # توليد شهادة CA وشهادة الخادم تلقائياً
│   └── launcher.js      # مشغّل ويندوز: يفتح نافذة التطبيق ويشغّل السيرفر
├── public/              # الواجهة (index.html, app.js, styles.css, sw.js, manifest.json)
├── tests/
│   ├── unit.test.js     # الاختبارات الوحدوية (تعمل بـ npm test)
│   ├── e2e.test.js      # اختبارات تكاملية شاملة تشغّل السيرفر
│   ├── live-check.js    # فحص سريع لسيرفر تجريبي يعمل
│   └── _mkuser.js       # أداة مساعدة للاختبارات
├── seed-demo.js         # بيانات تجريبية (DEMO=1 فقط)
├── check-stray-dirs.js  # فحص قراءة فقط لمداخل جذر المشروع
├── start.vbs            # تشغيل الإنتاج على ويندوز (بدون نافذة Cmd)
├── start-demo.vbs       # تشغيل النسخة التجريبية على ويندوز
├── .env.example         # نموذج متغيرات البيئة (بدون قيم حقيقية)
└── package.json
```

البيانات والشهادات وملفات الواتساب تُنشأ داخل `data/` (وهو مستبعد من Git).

---

## 🚀 التشغيل

### المتطلبات
- Node.js **22.5 أو أحدث** (لأن المشروع يستخدم `node:sqlite`).
- Google Chrome أو Chromium (لجلسات واتساب). المسار يُضبط بـ `CHROME_PATH` إن لم يُكتشف تلقائياً.

### التثبيت والتشغيل من الطرفية
```bash
npm install
cp .env.example .env     # ثم عدّل القيم (انظر قسم الإعدادات)
npm start                # يعمل على المنفذ 3000 افتراضياً
```
افتح المتصفح على `http://localhost:3000`.

### التشغيل على ويندوز (الإنتاج)
1. عدّل ملف `.env` بجانب `start.vbs`، وخصوصاً `ADMIN_PIN` و`SESSION_SECRET` و`BASE_URL`.
2. اضغط مرتين على `start.vbs`. أول تشغيل يثبّت الحزم تلقائياً إن لم يوجد `node_modules`.
3. السيرفر يعمل ما دامت نافذة المشغّل مفتوحة؛ إغلاقها يوقف السيرفر.

### النسخة التجريبية
- `start-demo.vbs` (أو `DEMO=1 node seed-demo.js` ثم `npm start`) يشغّل النسخة على المنفذ **3001** وقاعدة `data/demo.db`.
- في كل تشغيل تُعاد البيانات التجريبية لحالتها الأصلية. سكربت `seed-demo.js` يرفض العمل خارج `DEMO=1` أو على أي قاعدة غير `demo.db`.
- حسابات التجربة موضّحة في `seed-demo.js` (لا تُنشر هنا).

---

## ⚙️ متغيرات البيئة

القيم الحقيقية تُكتب في `.env` فقط ولا تُرفع إلى Git. القائمة الكاملة مع الشرح في `.env.example`.

| المتغير | الغرض |
|---|---|
| `PORT` | المنفذ (الافتراضي 3000، أو 3001 في `DEMO=1`) |
| `HOST` | عنوان الاستماع (الافتراضي `0.0.0.0`) |
| `BASE_URL` | العنوان الذي تفتحه الموبايلات، ويُستخدم في روابط QR |
| `SESSION_SECRET` | سر الجلسات (يُنصح بقيمة عشوائية طويلة) |
| `ADMIN_PIN` | الرقم السري لحساب المدير `admin` عند إنشائه لأول مرة في قاعدة فارغة (الإنتاج) |
| `CREATE_DEFAULT_ADMIN` | إنشاء حساب المدير صراحةً عند قاعدة فارغة |
| `ALLOW_DEFAULT_ADMIN_PIN` | السماح بالرقم الافتراضي في الإنتاج (للاختبار فقط، الافتراضي `false`) |
| `DEMO` | `1` لتشغيل النسخة التجريبية |
| `DEMO_ADMIN_PIN` | تجاوز رقم مدير النسخة التجريبية |
| `DB_PATH` | مسار قاعدة البيانات (لعزل الاختبارات) |
| `COOKIE_SECURE` | إرسال كوكي الجلسة عبر HTTPS فقط (تلقائي إذا كان `BASE_URL` بـ `https://`) |
| `TRUST_PROXY` | عند وجود Reverse Proxy فقط (nginx/Caddy) |
| `WHATSAPP_ENABLED` | تشغيل إشعارات الواتساب في الإنتاج |
| `WHATSAPP_ENABLED_IN_DEMO` | تشغيل الواتساب في النسخة التجريبية |
| `WHATSAPP_GROUP_NAME` | اسم جروب الواتساب الافتراضي لفريق الصيانة (يطابق الاسم كما يظهر في واتساب) |
| `WHATSAPP_SESSION_PATH` / `WHATSAPP_QR_PATH` | مسارات جلسات واتساب وملف QR |
| `WHATSAPP_AUTH_TIMEOUT_MS` / `WHATSAPP_RECONNECT_MAX_MS` | مهلة الاتصال وسقف إعادة المحاولة |
| `WHATSAPP_PAIRING_PHONE` | ربط المدير برقم بدل QR (صيغة دولية بدون +) |
| `CHROME_PATH` | مسار متصفح Chrome/Chromium |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | مفاتيح Web Push. تغييرها يُبطل اشتراكات الأجهزة القديمة |
| `AUTO_HTTPS` | توليد شهادة CA وشهادة خادم تلقائياً (افتراضياً متوقف) |
| `CERTS_DIR` | مجلد الشهادات (الافتراضي `data/certs`) |
| `SERVER_IP` | عنوان الخادم عند وجود أكثر من كرت شبكة |
| `HTTPS_PFX` / `HTTPS_PFX_PASSPHRASE` / `HTTPS_CERT` / `HTTPS_KEY` / `HTTPS_CA_FILE` / `HTTPS_PORT` | HTTPS بشهادة خاصة بك |
| `BACKUP_ENABLED` / `BACKUP_DIR` / `BACKUP_KEEP_DAYS` | إعدادات النسخ الاحتياطي اليومي |

> ⚠️ **الإنتاج fail-closed:** في الوضع الحقيقي وبقاعدة فارغة لا يُنشأ أي حساب مدير إلا بعد ضبط `ADMIN_PIN` أو `CREATE_DEFAULT_ADMIN=true`، ورقم `1234` مرفوض في الإنتاج.

### HTTPS (اختياري)
- بدون أي متغير من `AUTO_HTTPS` أو `HTTPS_*` يعمل السيرفر على HTTP فقط.
- `AUTO_HTTPS=true` يُنشئ CA داخلية في `data/certs` وشهادة للخادم، ويحوّل المنفذ 3000 إلى 3443. الموبايلات تحتاج تثبيت شهادة CA مرة واحدة من صفحة `/setup`.
- شهادة CA الموجودة في `data/certs` حساسة (تحوي المفتاح الخاص)، فاحتفظ بها ولا تشاركها.

---

## 📱 ربط واتساب

- كل مستخدم يربط حسابه برقمه عبر QR خاص به من **الإعدادات ← كارت بوت الواتساب** (المسار `/api/whatsapp/qr.png`). لا توجد جلسة مشتركة.
- الجروب حسب الدور:
  - مدير / مشرف / فني: جروب فريق الصيانة (الافتراضي «جروب صيانه الجولف 🛠️🧰»).
  - مقدم طلب: جروب مخصص لمقدمي الطلبات (الافتراضي «🆘️ Maintenance»).
  - إدارة المصروفات: بدون واتساب.
- إذا عدّل المدير اسم الجروب من الإعدادات، تُستخدم القيمة المحفوظة لكل الأدوار.
- زر «🔃 إعادة الاتصال» يعيد تهيئة جلسة الحساب الحالي فقط.
- زر اختبار الجروب (`POST /api/whatsapp/test`) يرسل رسالة واحدة عند كل ضغطة. لا يعمل لإدارة المصروفات.

---

## 🔌 واجهة الـ API (ملخص)

كل المسارات تحت `/api/`. المسارات المحمية تتطلب تسجيل الدخول، والصلاحيات مذكورة في `src/server.js`.

| المجموعة | أمثلة |
|---|---|
| المصادقة والحساب | `POST /api/auth/login`، `POST /api/auth/logout`، `GET /api/auth/me`، `POST /api/me/change-pin`، `POST /api/me/profile` |
| البلاغات | `GET/POST /api/tickets` (إنشاء بلاغ)، `GET /api/tickets/:id`، `POST /api/tickets/:id/{assign,start,close,reopen,request-part,resume,false-alarm}`، `PATCH /api/tickets/:id/manage` |
| عامة (بدون دخول) | `GET /api/public/branches`، `GET /api/public/equipment/:token`، `GET/POST /api/public/tickets/confirm/:token`، `GET /api/public/tickets/track/:code` |
| الفروع والمعدات | `/api/branches`، `/api/equipment`، `/api/equipment/bulk`، `/api/equipment/export.xlsx`، `/api/equipment/:id/qr.png` |
| طلبات الشراء والمخزون | `/api/purchase-requests`، `/api/inventory`، `/api/inventory/:id/issue`، `/api/inventory/count-batch`، `/api/inventory/count-review` |
| المستخدمون والإعدادات | `/api/users`، `/api/settings`، `/api/network-info` |
| الواتساب و Push | `/api/whatsapp/status`، `/api/whatsapp/reconnect`، `/api/push/subscribe` |
| إحصائيات | `/api/dashboard`، `/api/stats/maintenance` |

---

## 🧪 الاختبارات

```bash
npm test                      # الاختبارات الوحدوية (tests/unit.test.js)
node tests/e2e.test.js        # اختبارات تكاملية تشغّل سيرفراً معزولاً
node tests/live-check.js 3001 # فحص سريع لسيرفر تجريبي يعمل على المنفذ المحدد
```

اختبار e2e يعزل قاعدة بياناته عبر `DB_PATH`، ويُنصح بعدم تشغيله على قاعدة الإنتاج.

---

## 🗂️ البيانات والنسخ الاحتياطي

- قاعدة الإنتاج: `data/maintenance.db`، والتجريبية: `data/demo.db`.
- النسخ اليومية: `data/backups/maintenance-YYYY-MM-DD.db` (أو مسار `BACKUP_DIR`). يُحذف فقط ما يطابق هذا الاسم ويتجاوز `BACKUP_KEEP_DAYS`.
- انسخ مجلد `data/` كاملاً عند النقل، مع `data/certs` إن كنت تستخدم HTTPS.

---

## 📄 الترخيص

لم يُحدَّد ترخيص لهذا المشروع بعد.
