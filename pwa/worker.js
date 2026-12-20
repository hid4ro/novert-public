const cacheKey = 'novert-__VERSION__';
const assets = __PRECACHE__;
const scope = new URL(self.registration.scope);
const shell = new URL('./', scope).href;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheKey).then(cache => cache.addAll([shell, ...assets])).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith('novert-') && key !== cacheKey).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname) ||
    /\/api(?:\/|$)/.test(url.pathname) || url.searchParams.get('mode') === 'demo') return;
  if (request.mode === 'navigate' && (url.pathname === scope.pathname || url.pathname === scope.pathname + 'index.html')) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheKey);
      try {
        const response = await fetch(request);
        if (response.ok && !url.search) await cache.put(shell, response.clone());
        return response;
      } catch {
        return await cache.match(shell) ?? Response.error();
      }
    })());
    return;
  }
  if (assets.some(asset => new URL(asset, scope).href === url.href)) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheKey);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })());
  }
});
