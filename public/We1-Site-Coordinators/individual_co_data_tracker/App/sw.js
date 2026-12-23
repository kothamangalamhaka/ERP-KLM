const CACHE_NAME = 'sc-app-shell-v1';
const APP_BASE = '/We1-Site-Coordinators/individual_co_data_tracker/App/';

const SHELL_ASSETS = [
    `${APP_BASE}index.html`,
    `${APP_BASE}expense.html`,
    `${APP_BASE}manifest.json`,
    '/webfonts/Inter-Regular.woff2',
    '/webfonts/Inter-SemiBold.woff2',
    '/webfonts/Montserrat-Bold.woff2',
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches
            .open(CACHE_NAME)
            .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {}))
            .then(() => self.skipWaiting()),
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((keys) =>
                Promise.all(
                    keys
                        .filter((k) => k.startsWith('sc-app-shell-') && k !== CACHE_NAME)
                        .map((k) => caches.delete(k)),
                ),
            )
            .then(() => self.clients.claim()),
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);

    // Never cache API calls or uploaded bill files
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) {
        return;
    }

    // Network-first for HTML pages so updates load immediately when online
    if (req.mode === 'navigate' || url.pathname.endsWith('.html')) {
        event.respondWith(
            fetch(req)
                .then((res) => {
                    if (res && res.status === 200) {
                        const copy = res.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
                    }
                    return res;
                })
                .catch(() => caches.match(req)),
        );
        return;
    }

    // Cache-first for static fonts, icons, manifest
    if (
        url.pathname.startsWith(APP_BASE) ||
        url.pathname.startsWith('/webfonts/')
    ) {
        event.respondWith(
            caches.match(req).then((cached) => {
                if (cached) return cached;
                return fetch(req).then((res) => {
                    if (res && res.status === 200) {
                        const copy = res.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
                    }
                    return res;
                });
            }),
        );
    }
});