const CACHE_NAME = 'finance-pwa-v2.2.0';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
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

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        APP_SHELL.map((url) =>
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
  const url = new URL(event.request.url);

  // Google Apps Script API и Telegram SDK — всегда только сеть (Network-Only)
  if (
    event.request.method !== 'GET' ||
    url.hostname.endsWith('script.google.com') ||
    url.hostname.endsWith('script.googleusercontent.com') ||
    url.hostname.endsWith('telegram.org')
  ) {
    return;
  }

  // Ассеты PWA — Network-First (актуальный код без 10-мин кэша GitHub Pages) с фолбеком на кэш в офлайне
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((networkRes) => {
        if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
          const clone = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return networkRes;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true }))
  );
});
