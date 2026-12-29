// Layer 1 (Rank R12): ImageBitmap Mipmap Pyramid & VRAM-Bounded LRU Cache
// Strictly imports only ./state.js (R10). Never imports storage.js or upward canvas modules.

import { callHook, hasHook } from './state.js';

export const LOD_TIERS = Object.freeze([256, 512, 1024, 2048]);
const MAX_VRAM_BYTES = 256 * 1024 * 1024;
const MAX_CONCURRENT_DECODES = 4;

// Map<cacheKey, { bitmap: ImageBitmap, width: number, height: number, bytes: number, imageId: string, tier: number }>
const _lru = new Map();
const _inFlight = new Set();
const _failedKeys = new Set();
const _queue = [];
let _activeDecodes = 0;
let _totalVramBytes = 0;
let _blobResolver = null;

export function setMediaBlobResolver(fn) {
    _blobResolver = typeof fn === 'function' ? fn : null;
}

function _isVectorOrAnimated(img, blob) {
    const mime = (blob && typeof blob.type === 'string') ? blob.type.toLowerCase() : '';
    if (mime === 'image/svg+xml' || mime === 'image/gif') return true;
    const src = (img && typeof img.src === 'string') ? img.src : '';
    if (!src) return false;
    const low = src.slice(0, 64).toLowerCase();
    return low.startsWith('data:image/svg+xml') || low.startsWith('data:image/gif');
}

function _touchLru(key, entry) {
    _lru.delete(key);
    _lru.set(key, entry);
}

function _evictIfOverBudget() {
    while (_totalVramBytes > MAX_VRAM_BYTES && _lru.size > 0) {
        const oldest = _lru.entries().next().value;
        if (!oldest) break;
        const [oldKey, oldEntry] = oldest;
        _lru.delete(oldKey);
        _totalVramBytes = Math.max(0, _totalVramBytes - (oldEntry.bytes || 0));
        try {
            if (oldEntry.bitmap && typeof oldEntry.bitmap.close === 'function') {
                oldEntry.bitmap.close();
            }
        } catch (_) {
            // ignore already closed ImageBitmap
        }
    }
}

function _drainQueue() {
    if (typeof createImageBitmap !== 'function') return;
    while (_activeDecodes < MAX_CONCURRENT_DECODES && _queue.length > 0) {
        const job = _queue.shift();
        if (!job) continue;
        if (_lru.has(job.key) || _failedKeys.has(job.key)) {
            _inFlight.delete(job.key);
            continue;
        }
        const source = job.blob || job.img;
        if (!source) {
            _inFlight.delete(job.key);
            continue;
        }
        if (!job.blob && job.img && (!job.img.complete || !(job.img.naturalWidth > 0))) {
            _inFlight.delete(job.key);
            continue;
        }

        _activeDecodes++;
        let opts;
        if (job.natW >= job.natH) {
            opts = { resizeWidth: job.tier, resizeQuality: 'high' };
        } else {
            opts = { resizeHeight: job.tier, resizeQuality: 'high' };
        }

        Promise.resolve()
            .then(() => createImageBitmap(source, opts))
            .then((bitmap) => {
                _inFlight.delete(job.key);
                if (!bitmap || !(bitmap.width > 0) || !(bitmap.height > 0)) {
                    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
                    return;
                }
                const bytes = bitmap.width * bitmap.height * 4;
                const entry = {
                    bitmap,
                    width: bitmap.width,
                    height: bitmap.height,
                    bytes,
                    imageId: job.imageId,
                    tier: job.tier,
                };
                _touchLru(job.key, entry);
                _totalVramBytes += bytes;
                _evictIfOverBudget();
                if (typeof job.onReady === 'function') {
                    job.onReady();
                } else if (hasHook('requestUpdate')) {
                    callHook('requestUpdate');
                }
            })
            .catch(() => {
                _inFlight.delete(job.key);
                _failedKeys.add(job.key);
            })
            .finally(() => {
                _activeDecodes = Math.max(0, _activeDecodes - 1);
                _drainQueue();
            });
    }
}

export function getBestImageDrawable(item, screenW, screenH, dpr = 1, onReady = null) {
    const img = item && item.img;
    if (!img) return null;
    const natW = img.naturalWidth || img.width || 0;
    const natH = img.naturalHeight || img.height || 0;
    if (natW <= 0 || natH <= 0) return null;

    const imageId = item.imageId ? String(item.imageId) : '';
    const blob = (imageId && _blobResolver) ? _blobResolver(imageId) : null;

    if (
        !imageId ||
        typeof createImageBitmap !== 'function' ||
        _isVectorOrAnimated(img, blob)
    ) {
        return { drawable: img, width: natW, height: natH, isMip: false };
    }

    const natMax = Math.max(natW, natH);
    if (natMax <= LOD_TIERS[0]) {
        return { drawable: img, width: natW, height: natH, isMip: false };
    }

    // Account for active crop fraction so zoomed-in cropped regions pick sharp mip levels
    const crop = item.crop;
    const cropW = (crop && Number.isFinite(crop.w) && crop.w > 0) ? Math.max(0.05, Math.min(1, Number(crop.w))) : 1;
    const cropH = (crop && Number.isFinite(crop.h) && crop.h > 0) ? Math.max(0.05, Math.min(1, Number(crop.h))) : 1;
    const neededMax = Math.max(Math.abs(screenW) / cropW, Math.abs(screenH) / cropH) * Math.max(1, dpr);

    // If needed resolution is >= 85% of native, draw native directly
    if (neededMax >= natMax * 0.85) {
        return { drawable: img, width: natW, height: natH, isMip: false };
    }

    let chosenTier = null;
    for (let i = 0; i < LOD_TIERS.length; i++) {
        if (LOD_TIERS[i] >= neededMax && LOD_TIERS[i] < natMax * 0.92) {
            chosenTier = LOD_TIERS[i];
            break;
        }
    }
    if (chosenTier === null) {
        return { drawable: img, width: natW, height: natH, isMip: false };
    }

    const key = `${imageId}@${chosenTier}`;
    const exact = _lru.get(key);
    if (exact && exact.bitmap) {
        _touchLru(key, exact);
        return { drawable: exact.bitmap, width: exact.width, height: exact.height, isMip: true };
    }

    if (!_inFlight.has(key) && !_failedKeys.has(key)) {
        _inFlight.add(key);
        _queue.push({ key, imageId, tier: chosenTier, img, blob, natW, natH, onReady });
        _drainQueue();
    }

    // While chosen tier decodes async, prefer any higher cached tier before falling back to native img
    for (let i = 0; i < LOD_TIERS.length; i++) {
        const t = LOD_TIERS[i];
        if (t > chosenTier) {
            const fallback = _lru.get(`${imageId}@${t}`);
            if (fallback && fallback.bitmap) {
                _touchLru(`${imageId}@${t}`, fallback);
                return { drawable: fallback.bitmap, width: fallback.width, height: fallback.height, isMip: true };
            }
        }
    }
    for (let i = LOD_TIERS.length - 1; i >= 0; i--) {
        const t = LOD_TIERS[i];
        if (t < chosenTier) {
            const fallback = _lru.get(`${imageId}@${t}`);
            if (fallback && fallback.bitmap) {
                _touchLru(`${imageId}@${t}`, fallback);
                return { drawable: fallback.bitmap, width: fallback.width, height: fallback.height, isMip: true };
            }
        }
    }

    return { drawable: img, width: natW, height: natH, isMip: false };
}

export function evictImageLods(imageId) {
    if (imageId == null) return;
    const idStr = String(imageId);
    const prefix = `${idStr}@`;
    for (const [key, entry] of _lru.entries()) {
        if (key.startsWith(prefix)) {
            _lru.delete(key);
            _totalVramBytes = Math.max(0, _totalVramBytes - (entry.bytes || 0));
            try {
                if (entry.bitmap && typeof entry.bitmap.close === 'function') {
                    entry.bitmap.close();
                }
            } catch (_) {}
        }
    }
    for (const k of _failedKeys) {
        if (k.startsWith(prefix)) _failedKeys.delete(k);
    }
    for (const [tKey, tEntry] of _thumbLru.entries()) {
        if (tKey === idStr || (tEntry && tEntry.cacheKey === idStr)) {
            _thumbLru.delete(tKey);
            _revokeThumbEntry(tEntry);
        }
    }
    _thumbFailedKeys.delete(idStr);
}

export function clearAllLods() {
    for (const entry of _lru.values()) {
        try {
            if (entry.bitmap && typeof entry.bitmap.close === 'function') {
                entry.bitmap.close();
            }
        } catch (_) {}
    }
    _lru.clear();
    _inFlight.clear();
    _failedKeys.clear();
    _queue.length = 0;
    _totalVramBytes = 0;

    for (const tEntry of _thumbLru.values()) {
        _revokeThumbEntry(tEntry);
    }
    _thumbLru.clear();
    _thumbInFlight.clear();
    _thumbFailedKeys.clear();
    _thumbQueue.length = 0;
}

export function getMediaLodStats() {
    return {
        cachedBitmaps: _lru.size,
        vramBytes: _totalVramBytes,
        queuedDecodes: _queue.length,
        activeDecodes: _activeDecodes,
        cachedThumbnails: _thumbLru.size,
        queuedThumbnails: _thumbQueue.length,
        activeThumbnails: _activeThumbJobs,
    };
}

// ── ASSET LIBRARY THUMBNAIL CACHE (DOWNSCALED WEBP OBJECT URLS) ──

const MAX_THUMB_ENTRIES = 400;
const DEFAULT_THUMB_MAX_EDGE = 320;
const MAX_CONCURRENT_THUMBS = 3;

// Map<thumbKey, { thumbUrl: string, width: number, height: number, owned: boolean, cacheKey: string }>
const _thumbLru = new Map();
const _thumbInFlight = new Map();
const _thumbFailedKeys = new Set();
const _thumbQueue = [];
let _activeThumbJobs = 0;

function _revokeThumbEntry(entry) {
    if (!entry || !entry.owned || !entry.thumbUrl) return;
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try { URL.revokeObjectURL(entry.thumbUrl); } catch (_) {}
    }
}

function _touchThumbLru(key, entry) {
    _thumbLru.delete(key);
    _thumbLru.set(key, entry);
}

function _evictThumbsIfOverLimit() {
    while (_thumbLru.size > MAX_THUMB_ENTRIES) {
        const oldest = _thumbLru.entries().next().value;
        if (!oldest) break;
        const [oldKey, oldEntry] = oldest;
        _thumbLru.delete(oldKey);
        _revokeThumbEntry(oldEntry);
    }
}

function _yieldToMain() {
    if (typeof globalThis !== 'undefined' && globalThis.scheduler && typeof globalThis.scheduler.yield === 'function') {
        return globalThis.scheduler.yield();
    }
    return new Promise((resolve) => setTimeout(resolve, 0));
}

function _isVectorOrAnimatedBlobOrSrc(blob, src) {
    const mime = (blob && typeof blob.type === 'string') ? blob.type.toLowerCase() : '';
    if (mime === 'image/svg+xml' || mime === 'image/gif') return true;
    if (typeof src === 'string' && src) {
        const low = src.slice(0, 64).toLowerCase();
        if (low.startsWith('data:image/svg+xml') || low.startsWith('data:image/gif')) return true;
    }
    return false;
}

function _probeImageDimensions(src) {
    return new Promise((resolve) => {
        if (typeof Image === 'undefined' || !src) {
            resolve({ width: 0, height: 0, img: null });
            return;
        }
        const img = new Image();
        img.decoding = 'async';
        const done = (ok) => {
            img.onload = null;
            img.onerror = null;
            resolve({
                width: ok ? (img.naturalWidth || 0) : 0,
                height: ok ? (img.naturalHeight || 0) : 0,
                img: ok ? img : null,
            });
        };
        img.onload = () => done(true);
        img.onerror = () => done(false);
        img.src = src;
    });
}

async function _canvasToThumbBlob(canvas) {
    if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas && typeof canvas.convertToBlob === 'function') {
        try {
            const webp = await canvas.convertToBlob({ type: 'image/webp', quality: 0.74 });
            if (webp && webp.type === 'image/webp' && webp.size > 0) return webp;
        } catch (_) {}
        try {
            const jpg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.78 });
            if (jpg && jpg.size > 0) return jpg;
        } catch (_) {}
        return null;
    }
    return new Promise((resolve) => {
        if (!canvas || typeof canvas.toBlob !== 'function') {
            resolve(null);
            return;
        }
        canvas.toBlob((webp) => {
            if (webp && webp.type === 'image/webp' && webp.size > 0) {
                resolve(webp);
                return;
            }
            canvas.toBlob((jpg) => {
                resolve(jpg && jpg.size > 0 ? jpg : null);
            }, 'image/jpeg', 0.78);
        }, 'image/webp', 0.74);
    });
}

async function _renderScaledThumbBlob(source, srcW, srcH, maxEdge) {
    const scale = maxEdge / Math.max(srcW, srcH);
    const tw = Math.max(1, Math.round(srcW * scale));
    const th = Math.max(1, Math.round(srcH * scale));

    let canvas = null;
    let ctx = null;
    if (typeof OffscreenCanvas !== 'undefined') {
        try {
            canvas = new OffscreenCanvas(tw, th);
            ctx = canvas.getContext('2d');
        } catch (_) {
            canvas = null;
            ctx = null;
        }
    }
    if (!ctx && typeof document !== 'undefined') {
        canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        ctx = canvas.getContext('2d');
    }
    if (!canvas || !ctx) return null;

    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(source, 0, 0, tw, th);
    return _canvasToThumbBlob(canvas);
}

function _allSignalsAborted(signals) {
    if (!signals || signals.size === 0) return false;
    for (const sig of signals) {
        if (!sig || !sig.aborted) return false;
    }
    return true;
}

async function _generateThumbnail(cacheKey, fallbackSrc, maxEdge) {
    let blob = (cacheKey && _blobResolver) ? _blobResolver(cacheKey) : null;
    const safeFallback = typeof fallbackSrc === 'string' ? fallbackSrc.trim() : '';

    if (!blob && safeFallback && (safeFallback.startsWith('blob:') || safeFallback.startsWith('data:'))) {
        try {
            const resp = await fetch(safeFallback);
            if (resp && resp.ok) {
                blob = await resp.blob();
            }
        } catch (_) {
            blob = null;
        }
    }

    if (_isVectorOrAnimatedBlobOrSrc(blob, safeFallback)) {
        const probed = await _probeImageDimensions(safeFallback);
        if (probed.width > 0 && probed.height > 0) {
            return {
                thumbUrl: safeFallback,
                width: probed.width,
                height: probed.height,
                owned: false,
                cacheKey,
            };
        }
        return null;
    }

    let bmp = null;
    let fallbackImg = null;
    let natW = 0;
    let natH = 0;
    let drawable = null;

    try {
        if (blob && typeof createImageBitmap === 'function') {
            try {
                bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
                natW = bmp.width || 0;
                natH = bmp.height || 0;
                drawable = bmp;
            } catch (_) {
                bmp = null;
            }
        }

        if (!drawable) {
            let probeSrc = safeFallback;
            let tempUrl = '';
            if (!probeSrc && blob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                tempUrl = URL.createObjectURL(blob);
                probeSrc = tempUrl;
            }
            const probed = await _probeImageDimensions(probeSrc);
            if (tempUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                try { URL.revokeObjectURL(tempUrl); } catch (_) {}
            }
            if (!probed.img || !(probed.width > 0) || !(probed.height > 0)) {
                return null;
            }
            fallbackImg = probed.img;
            natW = probed.width;
            natH = probed.height;
            drawable = fallbackImg;
        }

        if (!(natW > 0) || !(natH > 0)) return null;

        if (Math.max(natW, natH) <= maxEdge && safeFallback) {
            return {
                thumbUrl: safeFallback,
                width: natW,
                height: natH,
                owned: false,
                cacheKey,
            };
        }

        const thumbBlob = await _renderScaledThumbBlob(drawable, natW, natH, maxEdge);
        if (thumbBlob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            const thumbUrl = URL.createObjectURL(thumbBlob);
            return {
                thumbUrl,
                width: natW,
                height: natH,
                owned: true,
                cacheKey,
            };
        }

        if (safeFallback) {
            return {
                thumbUrl: safeFallback,
                width: natW,
                height: natH,
                owned: false,
                cacheKey,
            };
        }
        return null;
    } finally {
        if (bmp && typeof bmp.close === 'function') {
            try { bmp.close(); } catch (_) {}
        }
        fallbackImg = null;
    }
}

function _drainThumbQueue() {
    while (_activeThumbJobs < MAX_CONCURRENT_THUMBS && _thumbQueue.length > 0) {
        const job = _thumbQueue.shift();
        if (!job) continue;

        const existing = _thumbLru.get(job.thumbKey);
        if (existing) {
            _touchThumbLru(job.thumbKey, existing);
            _thumbInFlight.delete(job.thumbKey);
            job.resolve({ thumbUrl: existing.thumbUrl, width: existing.width, height: existing.height });
            continue;
        }

        if (_allSignalsAborted(job.signals) || _thumbFailedKeys.has(job.thumbKey)) {
            _thumbInFlight.delete(job.thumbKey);
            job.resolve(null);
            continue;
        }

        _activeThumbJobs++;
        Promise.resolve()
            .then(() => _generateThumbnail(job.cacheKey, job.fallbackSrc, job.maxEdge))
            .then((entry) => {
                if (entry && entry.thumbUrl) {
                    const prev = _thumbLru.get(job.thumbKey);
                    if (prev && prev !== entry) _revokeThumbEntry(prev);
                    _touchThumbLru(job.thumbKey, entry);
                    _evictThumbsIfOverLimit();
                    job.resolve({ thumbUrl: entry.thumbUrl, width: entry.width, height: entry.height });
                } else {
                    _thumbFailedKeys.add(job.thumbKey);
                    job.resolve(null);
                }
            })
            .catch(() => {
                _thumbFailedKeys.add(job.thumbKey);
                job.resolve(null);
            })
            .finally(async () => {
                _thumbInFlight.delete(job.thumbKey);
                _activeThumbJobs = Math.max(0, _activeThumbJobs - 1);
                if (_thumbQueue.length > 0) {
                    await _yieldToMain();
                    _drainThumbQueue();
                }
            });
    }
}

export function peekAssetThumbnail(cacheKey, fallbackSrc = '') {
    const thumbKey = (typeof cacheKey === 'string' && cacheKey.trim())
        ? cacheKey.trim()
        : (typeof fallbackSrc === 'string' ? fallbackSrc.trim() : '');
    if (!thumbKey) return null;
    const entry = _thumbLru.get(thumbKey);
    if (!entry) return null;
    _touchThumbLru(thumbKey, entry);
    return { thumbUrl: entry.thumbUrl, width: entry.width, height: entry.height };
}

export function requestAssetThumbnail(cacheKey, fallbackSrc = '', { maxEdge = DEFAULT_THUMB_MAX_EDGE, signal = null } = {}) {
    const cleanKey = typeof cacheKey === 'string' ? cacheKey.trim() : '';
    const cleanSrc = typeof fallbackSrc === 'string' ? fallbackSrc.trim() : '';
    const thumbKey = cleanKey || cleanSrc;
    if (!thumbKey) return Promise.resolve(null);

    const cached = _thumbLru.get(thumbKey);
    if (cached) {
        _touchThumbLru(thumbKey, cached);
        return Promise.resolve({ thumbUrl: cached.thumbUrl, width: cached.width, height: cached.height });
    }
    if (signal && signal.aborted) return Promise.resolve(null);
    if (_thumbFailedKeys.has(thumbKey)) return Promise.resolve(null);

    const existingJob = _thumbInFlight.get(thumbKey);
    if (existingJob) {
        existingJob.signals.add(signal || null);
        return existingJob.promise;
    }

    let resolveFn;
    const promise = new Promise((resolve) => { resolveFn = resolve; });
    const job = {
        thumbKey,
        cacheKey: cleanKey,
        fallbackSrc: cleanSrc,
        maxEdge: Math.max(64, Number(maxEdge) || DEFAULT_THUMB_MAX_EDGE),
        signals: new Set([signal || null]),
        resolve: resolveFn,
        promise,
    };
    _thumbInFlight.set(thumbKey, job);
    _thumbQueue.push(job);
    _drainThumbQueue();
    return promise;
}

