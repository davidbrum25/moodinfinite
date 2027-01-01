const CACHE_VERSION = 'v1.11.1-transform-gizmos';
const APP_CACHE = 'moodinfinite-shell-' + CACHE_VERSION;
const RUNTIME_CACHE = 'moodinfinite-runtime-' + CACHE_VERSION;

const PRECACHE_PATHS = [
    './',
    './index.html',
    './picker.html',
    './404.html',
    './cloud.js',
    './manifest.webmanifest',
    './fav_icon_alternative.png',
    './_branding/_png/moodinfinite__Logotipo_alpha.png',
    './_branding/_png/moodinfinite__Iso_small.png',
    './icons/icon-192.png',
    './icons/icon-512.png',
    './icons/icon-192-maskable.png',
    './icons/icon-512-maskable.png',
    './icons/apple-touch-icon.png',
    './vendor/iconify-icon.min.js',
    './vendor/lucide-icons.js',
    './vendor/jszip.min.js',
    './vendor/jspdf.umd.min.js',
    './styles/base.css',
    './styles/layout.css',
    './styles/canvas.css',
    './styles/moodprompts.css',
    './styles/moodflow.css',
    './styles/picker.css',
    './styles/moodgantt.css',
    './styles/modals.css',
    './styles/canvas-studio.css',
    './styles/chrome-overrides.css',
    './styles/mobile.css',
    './styles/print.css',
    './modules/storage-shim.js',
    './modules/color-utils.js',
    './modules/hotkeys.js',
    './modules/laser.js',
    './modules/i18n.js',
    './modules/state.js',
    './modules/asset-library-index.js',
    './modules/spatial-index.js',
    './modules/media-lod.js',
    './modules/snap-engine.js',
    './modules/transform-gizmo.js',
    './modules/freehand.js',
    './modules/image-fx.js',
    './modules/auto-layout.js',
    './modules/ui-modals.js',
    './modules/storage.js',
    './modules/bg-remove-local.js',
    './modules/history.js',
    './modules/projects.js',
    './modules/font-studio.js',
    './modules/design-tokens.js',
    './modules/canvas-widgets.js',
    './modules/moodprompts.js',
    './modules/bundle.js',
    './modules/canvas-core.js',
    './modules/canvas-render.js',
    './modules/canvas-export.js',
    './modules/canvas-interact.js',
    './modules/left-sidebar.js',
    './modules/board-productivity.js',
    './modules/folder-sync.js',
    './modules/layers-frames.js',
    './modules/moodflow.js',
    './modules/moodflow-connect.js',
    './modules/moodflow-picker.js',
    './modules/moodgantt.js',
    './modules/gen-meta.js',
    './modules/gen-meta-ui.js',
    './modules/search-palette.js',
    './modules/globals-bridge.js',
    './modules/app-boot.js',
    './modules/comfy-client.js',
    './modules/comfy-workflows.js',
    './modules/comfy-ui.js',
    './modules/comfy-gen-node.js',
    './modules/moodtone-node.js',
    './modules/pwa.js',
    './modules/share.js',
    './modules/metrics.js',
    './modules/webmcp.js',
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
        await Promise.all(urls.map(async (url) => {
            const req = new Request(url, { cache: 'reload' });
            const res = await fetch(req);
            if (!res || !res.ok) {
                throw new Error(`Failed to precache ${url}: ${res ? res.status : 'no response'}`);
            }
            await cache.put(url, res);
        }));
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

self.addEventListener('message', (event) => {
    if (event?.data && event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    }
});

async function handleNavigation(request, url) {
    const cache = await caches.open(APP_CACHE);
    const scopeRoot = scopeUrl('./');
    const cleanUrl = url.origin + url.pathname;
    const isAppRoot = cleanUrl === scopeRoot || cleanUrl === scopeUrl('./index.html');

    try {
        const fetchReq = request.cache === 'only-if-cached'
            ? request
            : new Request(request, { cache: 'no-cache' });
        const response = await fetch(fetchReq);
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
        const fetchReq = request.cache === 'only-if-cached'
            ? request
            : new Request(request, { cache: 'no-cache' });
        const response = await fetch(fetchReq);
        if (response && response.ok && response.type === 'basic') {
            cache.put(request, response.clone()).catch(() => {});
        }
        return response;
    } catch {
        const cached = await cache.match(request) || await cache.match(request, { ignoreSearch: true });
        return cached || Response.error();
    }
}

async function handleStaticCdn(request, event, url) {
    const cache = await caches.open(RUNTIME_CACHE);
    const cached = await cache.match(request);

    const networkPromise = fetch(request)
        .then((response) => {
            const allowOpaque = url.hostname === 'fonts.gstatic.com' && response?.type === 'opaque';
            if (response && (response.ok || allowOpaque)) {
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
        if (/\/(icons\/|_branding\/|fav_icon|data\/)/.test(url.pathname)) {
            event.respondWith(handleCacheFirst(request));
            return;
        }
        event.respondWith(handleNetworkFirst(request));
        return;
    }

    if (STATIC_CDN_HOSTS.has(url.hostname)) {
        event.respondWith(handleStaticCdn(request, event, url));
    }
});
