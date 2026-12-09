'use strict';

/* فحص حي سريع للسيرفر التجريبي: node tests/live-check.js [port] */
const port = Number(process.argv[2] || 3001);
const base = `http://127.0.0.1:${port}`;

async function getText(p) {
  const r = await fetch(base + p);
  return { status: r.status, text: await r.text() };
}

(async () => {
  const manifest = await getText('/manifest.json');
  const mj = JSON.parse(manifest.text);
  const sw = await getText('/sw.js');
  const index = await getText('/');
  const app = await getText('/app.js');

  console.log(`manifest.json: ${manifest.status} | name="${mj.name}" | display=${mj.display}`);
  console.log(`sw.js: ${sw.status} | showNotification=${sw.text.includes('showNotification')} | notificationclick=${sw.text.includes('notificationclick')}`);
  console.log(`index.html: ${index.status} | نيوجيزه=${index.text.includes('نيوجيزه')} | manifest link=${index.text.includes('/manifest.json')}`);
  console.log(`app.js: ${app.status} | المطلوب شرائها=${app.text.includes('المطلوب شرائها')} | زر الإشعارات=${app.text.includes('تفعيل إشعارات الجهاز')} | sw register=${app.text.includes("register('/sw.js')")}`);

  const login = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', pin: '1234' }),
  });
  const cookie = (login.headers.getSetCookie() || []).map((c) => c.split(';')[0]).join('; ');
  const key = await (await fetch(base + '/api/push/vapid-public-key', { headers: { cookie } })).json();
  const dashboard = await (await fetch(base + '/api/dashboard', { headers: { cookie } })).json();
  const me = await (await fetch(base + '/api/auth/me', { headers: { cookie } })).json();

  console.log(`vapid-public-key: ok=${key.ok} | length=${(key.publicKey || '').length}`);
  console.log(`dashboard.purchasePending: ${(dashboard.purchasePending || []).length} | ${JSON.stringify((dashboard.purchasePending || []).map((p) => `${p.name}:${p.status}`))}`);
  console.log(`demo flag: ${me.demo}`);

  const allOk = manifest.status === 200 && sw.status === 200 && index.status === 200 && app.status === 200 &&
    mj.name.includes('نيوجيزه') && mj.display === 'standalone' &&
    sw.text.includes('showNotification') && sw.text.includes('notificationclick') &&
    index.text.includes('نيوجيزه') && index.text.includes('/manifest.json') &&
    app.text.includes('المطلوب شرائها') && app.text.includes('تفعيل إشعارات الجهاز') &&
    key.ok === true && (key.publicKey || '').length > 50 &&
    (dashboard.purchasePending || []).length >= 1 && me.demo === true;
  console.log(allOk ? '\n✅ الفحص الحي نجح' : '\n❌ الفحص الحي فشل');
  if (!allOk) process.exitCode = 1;
})().catch((err) => { console.error(err); process.exitCode = 1; });
