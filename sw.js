// Offline support: keeps a copy of the app on the phone so it opens without a connection.
// It only caches the app's own files. Your clients, invoices and bank details are never sent anywhere.
// When the app is updated, bump VERSION so phones fetch the new files.

const VERSION = '1.5.0';
const CACHE = `invoices-${VERSION}`;
const FILES = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/store.js',
  './js/format.js',
  './js/invoice.js',
  './js/summary.js',
  './js/messages.js',
  './js/records.js',
  './js/files.js',
  './js/pdf.js',
  './js/metrics.js',
  './js/templates.js',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', event => {
  // cache: 'reload' skips the browser's own cache, so an update never mixes new files with old ones.
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('invoices-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then(hit => hit || fetch(request)
      .then(response => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => (request.mode === 'navigate' ? caches.match('./index.html') : Response.error()))),
  );
});
