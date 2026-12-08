// QUAD service worker: installable shell. If the office is unreachable (tunnel gone / URL changed) navigations show the camera scan page.
// Never caches /api or anything private.
const C = 'quad-shell-4';
const SHELL = ['/scan.html', '/vendor/jsqr.js'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(C).then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {})))).catch(() => {}).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== C).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
const scanPage = () => caches.open(C).then((c) => c.match('/scan.html')).then((m) => m || new Response('<meta charset=utf-8><body dir=rtl style="font:18px sans-serif;background:#0f1420;color:#fff;text-align:center;padding:40px">المكتب مش متصل. افتح الرابط الجديد من اللاب توب.', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return; // /api and pages are always network-only (pages fall back to the scan page only when unreachable)
  if (r.mode === 'navigate') {
    if (u.pathname === '/scan.html') { e.respondWith(fetch(r, { cache: 'no-cache' }).then((res) => { if (res.ok) { const cp = res.clone(); caches.open(C).then((c) => c.put('/scan.html', cp)).catch(() => {}); return res; } return scanPage(); }).catch(scanPage)); return; } // revalidate, cache only as offline fallback
    // A dead quick tunnel answers with an HTTP error page (5xx), not a network error: treat both as "office not reachable".
    e.respondWith(fetch(r).then((res) => (res.status >= 500 ? scanPage() : res)).catch(scanPage));
    return;
  }
  if (/\.(?:png|ico|glb)$/.test(u.pathname) || u.pathname.startsWith('/vendor/')) {
    e.respondWith(caches.open(C).then((c) => c.match(r).then((m) => m || fetch(r).then((n) => { if (n.ok && n.status === 200 && !n.headers.get('set-cookie')) c.put(r, n.clone()); return n; }))));
  }
});
