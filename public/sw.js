'use strict';

/* Service Worker للإشعارات الفورية (Web Push) — يعمل على Chrome/Edge ويندوز وأندرويد */

// ارفع رقم الإصدار عند كل نشر — تغيّر محتوى هذا الملف يجعل المتصفح يثبّت العامل الجديد
const SW_VERSION = '2026-12-05-4';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  // هذا العامل لا يخزّن ملفات؛ نمسح أي كاش قديم من إصدارات سابقة حتى لا تُخدم نسخة app.js قديمة
  event.waitUntil((async () => {
    try {
      const keys = await self.caches.keys();
      await Promise.all(keys.map((k) => self.caches.delete(k)));
    } catch (_) { /* لا كاش متاح */ }
    await self.clients.claim();
  })());
});

self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try { data = event.data.json(); }
    catch (_) { data = { body: event.data.text() }; }
  }
  const title = data.title || '🔧 تنبيه صيانة جديد';
  const options = {
    body: data.body || '',
    icon: '/logo.png',
    badge: '/logo.png',
    tag: data.tag || 'maint-notification',
    data: { url: data.url || '/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const raw = (event.notification.data && event.notification.data.url) || '/';
  // S6: لا ننتقل إلى رابط خارجي قادم من حمولة الإشعار — نفس الأصل فقط
  let safe = '/';
  try {
    const u = new URL(raw, self.location.origin);
    if (u.origin === self.location.origin) safe = u.pathname + u.search + u.hash;
  } catch (_) { /* حمولة تالفة → الصفحة الرئيسية */ }
  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clientList) {
      if (typeof client.focus !== 'function') continue;
      await client.focus();
      if (typeof client.navigate === 'function' && new URL(safe, client.url).href !== client.url) {
        await client.navigate(safe);
      }
      return;
    }
    if (self.clients.openWindow) return self.clients.openWindow(safe);
  })());
});
