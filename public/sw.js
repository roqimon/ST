const CACHE_NAME = 'st-bp-v98-pdf-nota';
const APP_SHELL = [
  './',
  './index.html',
  './theme-init.js',
  './style.css',
  './surat-tugas.css',
  './offline-expenses.js',
  './voice-parser.js',
  './app.js',
  './receipt-pdf-text.js',
  './receipt-pdf-render.js',
  './manifest.json',
  './bp_logo.png',
  './favicon.png',
  './apple-touch-icon.png',
  './icon-192.png',
  './icon-512.png',
  './icon-192-maskable.png',
  './icon-512-maskable.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith('st-bp-') && k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const shellPaths = APP_SHELL.map((entry) => new URL(entry, self.registration.scope).pathname);
  if (url.origin !== self.location.origin || !shellPaths.includes(url.pathname)) return;

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true }))
  );
});

self.addEventListener('sync', (event) => {
  if (event.tag !== 'st-expense-outbox') return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      clients.forEach((client) => {
        client.postMessage({ type: 'FLUSH_EXPENSE_OUTBOX' });
      });
    })
  );
});
