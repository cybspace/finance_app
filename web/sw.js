const CACHE_NAME = 'finance-pwa-v2.3.0';
const NETWORK_TIMEOUT_MS = 2500;

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
  './js/calc.js',
  './js/debts-calc.js',
  './js/telegram.js',
  './js/api.js',
  './js/store.js',
  './js/modal.js',
  './js/ui-month.js',
  './js/ui-debts.js',
  './js/ui-settings.js',
  './js/app.js',
];

function isCacheFirstAsset(pathname) {
  return /\.(?:png|svg|ico|wasm|webp|woff2?)$/i.test(pathname);
}

function fetchWithTimeout(request, init = {}, timeoutMs = NETWORK_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(request, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        PRECACHE_ASSETS.map((url) =>
          fetch(url, { cache: 'no-cache' })
            .then((res) => (res.ok ? cache.put(url, res) : null))
            .catch(() => null)
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Все сторонние домены (script.google.com, script.googleusercontent.com, telegram.org и др.) — Network-Only
  if (url.origin !== self.location.origin) {
    return;
  }

  // Навигация: всегда отдаём ./index.html, игнорируя query-параметры (?api=...), без дублей в кэше
  if (req.mode === 'navigate') {
    event.respondWith(
      fetchWithTimeout('./index.html', { cache: 'no-cache' })
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
            const clone = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', clone));
          }
          return networkRes;
        })
        .catch(() => caches.match('./index.html').then((cached) => cached || caches.match('./')))
    );
    return;
  }

  // Иконки и тяжёлые статические ассеты — Cache-First
  if (isCacheFirstAsset(url.pathname)) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((networkRes) => {
          if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
            const clone = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          }
          return networkRes;
        });
      })
    );
    return;
  }

  // Код приложения (.html, .css, .js, .webmanifest) — Network-First с коротким таймаутом и фолбеком на кэш
  event.respondWith(
    fetchWithTimeout(req, { cache: 'no-cache' })
      .then((networkRes) => {
        if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
          const clone = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return networkRes;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }))
  );
});
