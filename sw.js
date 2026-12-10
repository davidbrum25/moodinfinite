const CACHE_VERSION = 'v1.4.0-metrics-1';
const APP_CACHE = 'moodinfinite-shell-' + CACHE_VERSION;
const RUNTIME_CACHE = 'moodinfinite-runtime-' + CACHE_VERSION;

const PRECACHE_PATHS = [
    './',
    './index.html',
    './style.css',
    './script.js',
    './cloud.js',
    './manifest.webmanifest',
    './fav_icon_alternative.png',
    './_branding/_png/moodinfinite__Logotipo_alpha.png',
    './icons/icon-192.png',
    './icons/icon-512.png',
    './icons/icon-192-maskable.png',
    './icons/icon-512-maskable.png',
    './icons/apple-touch-icon.png',
    './modules/gen-meta.js',
    './modules/comfy-client.js',
    './modules/comfy-workflows.js',
    './modules/comfy-ui.js',
    './modules/comfy-gen-node.js',
    './modules/moodtone-node.js',
    './modules/pwa.js',
    './modules/share.js',
    './modules/metrics.js',
    './workflows/index.json',
    './workflows/moss-image-t2i.api.json',
    './workflows/moss-image-t2i.moodinfinite.json',
    './workflows/qwen-image-2.1-edit.api.json',
    './workflows/qwen-image-2.1-edit.moodinfinite.json',
    './workflows/qwen-image-2.1-remove-bg.api.json',
    './workflows/qwen-image-2.1-remove-bg.moodinfinite.json',
    './privacy.html',
    './terms.html',
];

const STATIC_CDN_HOSTS = new Set([
    'cdnjs.cloudflare.com',
    'code.iconify.design',
    'api.iconify.design',
    'fonts.googleapis.com',
    'fonts.gstatic.com',
]);

function scopeUrl(relPath) {
    return new URL(relPath, self.registration.scope).href;
}

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(APP_CACHE);
        const urls = PRECACHE_PATHS.map(scopeUrl);
        await cache.addAll(urls);
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(
            keys
                .filter((key) => key.startsWith('moodinfinite-') && key !== APP_CACHE && key !== RUNTIME_CACHE)
                .map((key) => caches.delete(key))
        );
        await self.clients.claim();
    })());
});

async function handleNavigation(request, url) {
    const cache = await caches.open(APP_CACHE);
    const scopeRoot = scopeUrl('./');
    const cleanUrl = url.origin + url.pathname;
    const isAppRoot = cleanUrl === scopeRoot || cleanUrl === scopeUrl('./index.html');

    try {
        const response = await fetch(request);
        if (response && response.ok && response.type === 'basic') {
            const cacheKey = isAppRoot && url.search ? cleanUrl : request;
            cache.put(cacheKey, response.clone()).catch(() => {});
        }
        return response;
    } catch {
        const exact = await cache.match(request);
        if (exact) return exact;
        const ignored = await cache.match(request, { ignoreSearch: true });
        if (ignored) return ignored;
        if (url.pathname.endsWith('/privacy.html')) {
            const privacyCached = await cache.match(scopeUrl('./privacy.html'));
            if (privacyCached) return privacyCached;
        }
        if (url.pathname.endsWith('/terms.html')) {
            const termsCached = await cache.match(scopeUrl('./terms.html'));
            if (termsCached) return termsCached;
        }
        const indexCached = await cache.match(scopeUrl('./index.html'));
        if (indexCached) return indexCached;
        const rootCached = await cache.match(scopeRoot);
        if (rootCached) return rootCached;
        return Response.error();
    }
}

async function handleCacheFirst(request) {
    const cache = await caches.open(APP_CACHE);
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    try {
        const response = await fetch(request);
        if (response && response.ok && response.type === 'basic') {
            cache.put(request, response.clone()).catch(() => {});
        }
        return response;
    } catch {
        return Response.error();
    }
}

async function handleNetworkFirst(request) {
    const cache = await caches.open(APP_CACHE);
    try {
        const response = await fetch(request);
        if (response && response.ok && response.type === 'basic') {
            cache.put(request, response.clone()).catch(() => {});
        }
        return response;
    } catch {
        const cached = await cache.match(request) || await cache.match(request, { ignoreSearch: true });
        return cached || Response.error();
    }
}

async function handleStaticCdn(request, event) {
    const cache = await caches.open(RUNTIME_CACHE);
    const cached = await cache.match(request);

    const networkPromise = fetch(request)
        .then((response) => {
            if (response && (response.ok || response.type === 'opaque')) {
                return cache.put(request, response.clone()).then(() => response).catch(() => response);
            }
            return response;
        })
        .catch(() => null);

    if (cached) {
        if (event && typeof event.waitUntil === 'function') {
            event.waitUntil(networkPromise);
        }
        return cached;
    }

    const fresh = await networkPromise;
    return fresh || Response.error();
}

self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (request.method !== 'GET') return;

    let url;
    try {
        url = new URL(request.url);
    } catch {
        return;
    }

    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

    if (url.origin === self.location.origin) {
        const scopedApiPrefix = new URL('./api/', self.registration.scope).pathname;
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith(scopedApiPrefix)) return;
        if (request.mode === 'navigate') {
            event.respondWith(handleNavigation(request, url));
            return;
        }
        if (/\/(icons\/|_branding\/|fav_icon)/.test(url.pathname)) {
            event.respondWith(handleCacheFirst(request));
            return;
        }
        event.respondWith(handleNetworkFirst(request));
        return;
    }

    if (STATIC_CDN_HOSTS.has(url.hostname)) {
        event.respondWith(handleStaticCdn(request, event));
    }
});
