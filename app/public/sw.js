/* 振達廚房輕量 Service Worker：僅快取公開靜態資源；受保護路徑（/explore、/menu、/fridge、/admin、/account）一律 network-only 不快取 */
const CACHE_VERSION = 'zd-v2-gypsum-shop-3';

const PRECACHE_URLS = [
  '/app/topbar.css?v=10',
  '/app/app.css?v=10',
  '/app/common.js?v=10',
  '/app/home.js?v=10',
  '/app/basics.js?v=10',
  '/app/menu-app.js?v=10',
  '/app/fridge-app.js?v=10',
  '/app/account-app.js?v=10',
  '/app/admin-app.js?v=10',
  '/assets/site.css?v=10',
  '/assets/shopping.js?v=10',
  '/assets/fridge.js?v=10',
  '/assets/nav.js',
  '/assets/zd-1.2.1/tokens.css',
  '/assets/zd-1.2.1/components.css',
  '/assets/zd-1.2.1/fonts/fonts.css',
];

const NO_CACHE_PREFIXES = ['/explore', '/menu', '/fridge', '/admin', '/account'];

function isProtectedOrAuthPath(pathname) {
  for (let i = 0; i < NO_CACHE_PREFIXES.length; i++) {
    const p = NO_CACHE_PREFIXES[i];
    if (pathname === p || pathname.startsWith(p + '/')) return true;
  }
  return false;
}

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

  // /api/*、/sw.js 與所有受保護或帳號頁一律直連網路、不讀寫快取
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js' || isProtectedOrAuthPath(url.pathname)) {
    return;
  }

  // 導覽請求（mode === 'navigate'）：一律 network-only，不寫入快取（避免離線殘留受保護或舊登入畫面）
  if (req.mode === 'navigate') {
    return;
  }

  // 公開靜態資源（/app/*、/assets/*）：stale-while-revalidate
  if (url.pathname.startsWith('/app/') || url.pathname.startsWith('/assets/')) {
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
