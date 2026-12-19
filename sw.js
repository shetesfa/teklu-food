/**
 * ተክሉ ፉድ እና ቢዝነስ ማኔጅመንት (Teklu Food & Business Management)
 * Service Worker - በስልክና በኮምፒውተር ከመስመር ውጭ እንዲሰራ (Offline-First Cache)
 */

const CACHE_NAME = 'teklu-food-v2026-12-prod-v14-r7';
// NOTE: do NOT precache anything under ./icons/ — those URLs 404 live
// (Debian Apache's /icons/ Alias shadows the app's own icons dir), and
// cache.addAll() is atomic: one 404 failed the whole install, so the
// worker never activated and an offline reload showed Chrome's
// "no internet" page. Only assets verified to return 200 live are listed.
// JS entries carry the same ?v= as index.html — cache keys are
// query-sensitive, so precaching './js/app.js' would NOT match the
// page's './js/app.js?v=14r7' request offline. Bump ?v= and CACHE_NAME
// together in the same commit whenever assets change.
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './card.html',
  './manifest.json',
  './css/app.css',
  './js/i18n.js?v=14r7',
  './js/db.js?v=14r7',
  './js/api.js?v=14r7',
  './js/cards.js?v=14r7',
  './js/app.js?v=14r7',
  './js/vendor/html5-qrcode.min.js',
  './js/vendor/qrcode.min.js',
  './js/vendor/jspdf.umd.min.js',
  './img/logo.svg',
  './img/card-food.jpg',
  './js/history.js?v=14r7',
  './js/receive.js?v=14r7'
];

// 1. መጫን እና ፋይሎችን መሸጎጥ (Install Event)
// Resilient install: cache.addAll() is atomic — a single 404 (or any
// other failed asset) rejects the whole install and the worker is
// discarded, so the app cannot open offline at all. Cache each asset
// on its own instead: one failure is logged and skipped, the rest
// still install and the worker activates.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.all(
        ASSETS_TO_CACHE.map((url) =>
          cache.add(url).catch((err) => {
            console.warn('[SW] precache skipped (not cached):', url, err);
          })
        )
      );
    }).then(() => self.skipWaiting())
  );
});

// 2. አሮጌ መሸጎጫዎችን ማጽዳት (Activate Event)
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((name) => {
          if (name !== CACHE_NAME) {
            return caches.delete(name);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// 3. ጥያቄዎችን ማስተናገድ (Fetch Event: Stale-While-Revalidate for Assets, Network-First for API)
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // 1. API ጥያቄዎች
  if (url.pathname.includes('/api/')) {
    event.respondWith(
      fetch(event.request).catch(() => {
        // ከመስመር ውጭ ሲሆን የተዘጋጀ JSON መልስ
        return new Response(JSON.stringify({
          success: false,
          offline: true,
          error: 'ኔትወርክ የለም (Offline Mode): ክንውኑ በአካባቢው ዳታቤዝ ይከናወናል'
        }), {
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        });
      })
    );
    return;
  }

  // 2. ቋሚ ፋይሎች (Network-First when online, Cache fallback when offline)
  event.respondWith(
    fetch(event.request).then((networkResponse) => {
      if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
        const responseToCache = networkResponse.clone();
        caches.open(CACHE_NAME).then((cache) => {
          cache.put(event.request, responseToCache);
        });
      }
      return networkResponse;
    }).catch(() => {
      // ignoreSearch: a cached './js/app.js' (older SW) still answers a
      // './js/app.js?v=14r7' request if the versioned entry is missing.
      return caches.match(event.request, { ignoreSearch: true }).then((cachedResponse) => {
        if (cachedResponse) return cachedResponse;
        if (event.request.mode === 'navigate') {
          return caches.match('./index.html');
        }
      });
    })
  );
});
