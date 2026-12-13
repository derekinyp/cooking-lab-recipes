/* 振達廚房輕量 Service Worker：App Shell 離線快取，讓超市地下室重整 /menu 也能從 localStorage 完整呈現 */
const CACHE_VERSION = 'zd-v2-polish-4';

const PRECACHE_URLS = [
  '/menu',
  '/app/topbar.css?v=4',
  '/app/app.css?v=4',
  '/app/common.js?v=4',
  '/app/home.js?v=4',
  '/app/basics.js?v=4',
  '/app/menu-app.js?v=4',
  '/app/fridge-app.js?v=4',
  '/assets/site.css?v=4',
  '/assets/shopping.js?v=4',
  '/assets/fridge.js?v=4',
  '/assets/nav.js',
  '/assets/zd-1.2.1/tokens.css',
  '/assets/zd-1.2.1/components.css',
  '/assets/zd-1.2.1/fonts/fonts.css',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // /api/* 與 /sw.js 一律不攔截
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;

  // 導覽請求（mode === 'navigate'）：network-first，離線時回傳快取中的同網址或 /menu
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const cc = (res && res.headers && res.headers.get('cache-control')) || '';
          if (res && res.ok && !cc.includes('no-store') && url.pathname !== '/account') {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() =>
          caches.match(req).then((hit) => hit || caches.match('/menu'))
        )
    );
    return;
  }

  // 靜態資源：stale-while-revalidate
  if (
    url.pathname.startsWith('/app/') ||
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/explore/')
  ) {
    event.respondWith(
      caches.open(CACHE_VERSION).then((cache) =>
        cache.match(req).then((cached) => {
          const networkFetch = fetch(req)
            .then((res) => {
              if (res && res.ok) {
                cache.put(req, res.clone()).catch(() => {});
              }
              return res;
            })
            .catch(() => cached);
          return cached || networkFetch;
        })
      )
    );
  }
});
