const CACHE_NAME = 'gem-ref-v131';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './manifest-dark.json',
  './css/style.css?v=129',
  './css/ui.css?v=129',
  './assets/cells/erythrocytes.webp',
  './assets/cells/leukocyte.webp',
  './assets/cells/platelets.webp',
  './assets/cells/dna.webp',
  './css/desktop.css?v=114',
  './js/app.js?v=131',
  './js/ui.js?v=121',
  './js/search-engine.js',
  './js/storage.js',
  './js/offline-books.js',
  './js/reader.js?v=127',
  './js/custom-materials.js?v=131',
  './js/minzdrav-api.js',
  './js/vendor/pdf.min.mjs',
  './js/vendor/pdf.worker.min.mjs',
  './icons/flat-logo.png',
  './icons/flat-favicon-32.png',
  './icons/flat-apple-touch-icon.png',
  './icons/flat-apple-touch-icon-dark.png',
  './icons/flat-icon-192.png',
  './icons/flat-icon-192-dark.png',
  './icons/flat-icon-512.png',
  './icons/flat-icon-512-dark.png'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // The page seeds the catalog on first load. Updates fetch a fresh copy.
      const catalog = './data/catalog.json';
      const seeded = await cache.match(catalog);
      await cache.addAll(seeded ? ASSETS_TO_CACHE : [...ASSETS_TO_CACHE, catalog]);
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          // Сохраняем офлайн-книги пользователей (gem-book-*), удаляем только старые версии оболочки
          if (key !== CACHE_NAME && !key.startsWith('gem-book-')) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;

  const isAppShellCode = url.pathname.endsWith('.js') || url.pathname.endsWith('.css') || url.pathname.endsWith('.html') || url.pathname === '/';

  if (isAppShellCode) {
    // Network-first для скриптов и стилей оболочки, чтобы всегда подтягивать свежие обновления
    event.respondWith(
      fetch(event.request).then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && event.request.method === 'GET') {
          const clone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return networkResponse;
      }).catch(() => caches.match(event.request, { ignoreSearch: true }))
    );
    return;
  }

  // Cache-first для статических иконок и ассетов
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }
      return fetch(event.request).then((networkResponse) => {
        // Кэшируем только базовую оболочку, не забивая память нескачанными учебниками
        const isHeavyBookAsset = url.pathname.includes('/images/') || url.pathname.includes('/pdfs/') || url.pathname.endsWith('.fb2');
        if (networkResponse && networkResponse.status === 200 && !isHeavyBookAsset && event.request.method === 'GET') {
          const clone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return networkResponse;
      });
    })
  );
});
