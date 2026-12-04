// Cross-origin isolation for static hosts that can't send headers. The engine runs threads, which need SharedArrayBuffer, which a page
// only gets with Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy set. This service worker adds them to the page's own
// responses; release/index.html registers it and reloads once. A server that already sends the headers doesn't need it.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (ev) => ev.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (ev) => {
  const req = ev.request;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  ev.respondWith(fetch(req).then((res) => {
    if (res.status === 0) return res;
    const headers = new Headers(res.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }));
});
