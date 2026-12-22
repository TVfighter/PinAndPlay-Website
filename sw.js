const STATIC_CACHE = 'pinplay-static-v27';
const PAGES_CACHE = 'pinplay-pages-v27';

// Nur rein oeffentliche statische Assets beim Installieren vorladen
const PUBLIC_STATIC_PRECACHE = [
    '/logo.png',
    '/favicon.png',
    '/apple-touch-icon.png',
    '/style.css',
    '/app.js',
    'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2',
    'https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js',
    'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js'
];

let allowedPagesSet = new Set(['/', '/highscores', '/login', '/timeline']);

self.addEventListener('install', (e) => {
    self.skipWaiting();
    e.waitUntil(
        caches.open(STATIC_CACHE).then((cache) => cache.addAll(PUBLIC_STATIC_PRECACHE))
    );
});

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys.map((k) => (k !== STATIC_CACHE && k !== PAGES_CACHE ? caches.delete(k) : null))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('message', (e) => {
    const data = e.data || {};
    if (data.type === 'CLEAR_PRIVATE_CACHE') {
        allowedPagesSet = new Set(['/', '/highscores', '/login', '/timeline']);
        e.waitUntil(caches.delete(PAGES_CACHE));
        return;
    }

    if (data.type === 'SYNC_ALLOWED_PAGES' && Array.isArray(data.urls)) {
        const normalized = Array.from(new Set(
            data.urls
                .map((u) => String(u || '').trim())
                .filter((u) => u.startsWith('/'))
        ));
        allowedPagesSet = new Set(normalized);

        e.waitUntil((async () => {
            const cache = await caches.open(PAGES_CACHE);
            const existingReqs = await cache.keys();

            // Alle nicht mehr erlaubten Seiten sofort aus dem Cache entfernen
            await Promise.all(existingReqs.map((req) => {
                const p = new URL(req.url).pathname;
                if (!allowedPagesSet.has(p)) return cache.delete(req);
                return null;
            }));

            // Nur die ausdruecklich erlaubten Seiten schonend vorladen
            for (const path of normalized) {
                try {
                    const already = await cache.match(path);
                    if (already) continue;
                    const res = await fetch(path, { credentials: 'same-origin' });
                    if (res && res.status === 200 && !res.redirected) {
                        await cache.put(path, res.clone());
                    }
                } catch (err) {}
            }
        })());
    }
});

self.addEventListener('fetch', (e) => {
    const req = e.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (!url.protocol.startsWith('http')) return;
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/manuals/') || url.pathname.startsWith('/manuals/')) return;
    if (url.hostname.includes('supabase.co')) return;

    const isLocal = url.origin === self.location.origin;

    // HTML-Seiten: Network-First; Offline-Fallback nur wenn Pfad fuer aktuellen Zugang erlaubt ist
    if (req.mode === 'navigate' || req.destination === 'document') {
        e.respondWith((async () => {
            try {
                const netRes = await fetch(req);
                if (isLocal && netRes && netRes.status === 200 && !netRes.redirected && allowedPagesSet.has(url.pathname)) {
                    const cache = await caches.open(PAGES_CACHE);
                    cache.put(url.pathname, netRes.clone());
                }
                return netRes;
            } catch (err) {
                if (isLocal && allowedPagesSet.has(url.pathname)) {
                    const cached = await caches.open(PAGES_CACHE).then((c) => c.match(url.pathname));
                    if (cached) return cached;
                }
                throw err;
            }
        })());
        return;
    }

    if (isLocal && (url.pathname.endsWith('.css') || url.pathname.endsWith('.js'))) {
        e.respondWith(
            fetch(req, { cache: 'no-cache' })
                .then((res) => {
                    if (res && res.status === 200) {
                        caches.open(STATIC_CACHE).then((c) => c.put(url.pathname, res.clone()));
                    }
                    return res;
                })
                .catch(() => caches.match(url.pathname))
        );
        return;
    }

    e.respondWith(
        caches.open(STATIC_CACHE).then(async (cache) => {
            const cached = await cache.match(req, { ignoreSearch: isLocal });
            const net = fetch(req).then((res) => {
                if (res && res.status === 200 && !res.redirected) {
                    cache.put(isLocal ? url.pathname : req, res.clone());
                }
                return res;
            }).catch(() => cached);
            return cached || net;
        })
    );
});