const CACHE_NAME = 'adria-cross-v7';

// Versioned static assets (CSS/JS are served with a 1-year immutable cache)
const ASSETS_TO_CACHE = [
    '/css/landing.min.css?v=5',
    '/js/main.min.js?v=3',
    '/js/auth.js?v=3',
    '/images/icon-152x152.png',
    '/images/icon-144x144.webp',
    '/images/photos/adria-portrait.webp',
    '/manifest.json'
];

// Never cache these (private, personalised or dynamic)
const NEVER_CACHE = [
    /^\/api\//,
    /^\/auth\//,
    /^\/admin(\.html)?(\/|$)/,
    /^\/member-portal\.html$/,
    /^\/login\.html$/,
    /^\/intake-form\.html$/
];

const isNeverCache = (url) => NEVER_CACHE.some((re) => re.test(url.pathname));

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(ASSETS_TO_CACHE))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((cacheNames) => Promise.all(
                cacheNames.map((cacheName) => (cacheName !== CACHE_NAME ? caches.delete(cacheName) : undefined))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;

    // Let the browser handle private/dynamic routes directly
    if (isNeverCache(url)) return;

    const acceptHeader = request.headers.get('accept') || '';
    const isHtmlRequest = request.mode === 'navigate' || acceptHeader.includes('text/html');

    // Network-first for HTML so content updates (like new blog posts) show immediately;
    // fall back to the cached copy only when offline.
    if (isHtmlRequest) {
        event.respondWith(
            fetch(request)
                .then((response) => {
                    if (response && response.status === 200 && response.type === 'basic') {
                        const copy = response.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
                    }
                    return response;
                })
                .catch(() => caches.match(request))
        );
        return;
    }

    // Cache-first for static assets (URLs are versioned with ?v=)
    event.respondWith(
        caches.match(request).then((cached) => {
            if (cached) return cached;
            return fetch(request).then((response) => {
                if (!response || response.status !== 200 || response.type !== 'basic') {
                    return response;
                }
                const copy = response.clone();
                caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
                return response;
            });
        })
    );
});
