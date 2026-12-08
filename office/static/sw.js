// QUAD service worker: makes the app installable and keeps the shell instant. Never caches /api or anything private.
const C = 'quad-shell-1';
self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== C).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  if (r.mode === 'navigate') { e.respondWith(fetch(r).catch(() => new Response('<meta charset=utf-8><meta name=viewport content="width=device-width"><body style="font:18px sans-serif;background:#0f1420;color:#fff;display:grid;place-items:center;height:100vh;text-align:center" dir=rtl>الشركة مش متصلة. اتأكد إن اللاب توب شغّال وافتح الرابط الجديد.', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }))); return; }
  if (/\.(?:png|ico|glb)$/.test(u.pathname) || u.pathname.startsWith('/vendor/')) {
    e.respondWith(caches.open(C).then((c) => c.match(r).then((m) => m || fetch(r).then((n) => { if (n.ok && n.status === 200 && !n.headers.get('set-cookie')) c.put(r, n.clone()); return n; }))));
  }
});
