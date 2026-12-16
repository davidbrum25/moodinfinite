// Layer 1 (Rank R12) — ImageBitmap Mipmap Pyramid & VRAM-Bounded LRU Cache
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
    const prefix = `${String(imageId)}@`;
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
}

export function getMediaLodStats() {
    return {
        cachedBitmaps: _lru.size,
        vramBytes: _totalVramBytes,
        queuedDecodes: _queue.length,
        activeDecodes: _activeDecodes,
    };
}
