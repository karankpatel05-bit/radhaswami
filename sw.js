const CACHE_NAME = 'weighbridge-offline-v15';
const STATIC_ASSETS = [
    './',
    './index.html',
    './history.html',
    './settings.html',
    './dashboard.html',
    './static/css/style.css',
    './static/css/bootstrap.min.css',
    './static/js/storage.js',
    './static/js/billing_engine.js',
    './static/js/bootstrap.bundle.min.js',
    './static/js/papaparse.min.js',
    './static/js/jspdf.umd.min.js',
    './static/js/jspdf.plugin.autotable.min.js',
    './static/js/jszip.min.js',
    './manifest.json',
    './static/icon-192.png',
    './static/icon-512.png'
];

// Install — pre-cache all static assets and CDN libraries for full offline PWA phone functionality
self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS))
    );
    self.skipWaiting();
});

// Activate — purge legacy caches
self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys =>
            Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
        )
    );
    self.clients.claim();
});

// Fetch — cache-first network fallback strategy
self.addEventListener('fetch', event => {
    if (event.request.method !== 'GET') return;

    event.respondWith(
        caches.match(event.request).then(cached => {
            const fetchPromise = fetch(event.request).then(response => {
                if (response && response.status === 200) {
                    const clone = response.clone();
                    caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
                }
                return response;
            }).catch(() => cached);

            return cached || fetchPromise;
        })
    );
});
