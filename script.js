// --- TABS & PROJECT MANAGEMENT ---
let projects = [];
let activeProjectId = null;
let storyflowAnimaticTimer = 0;
let storyflowFullscreenTimer = 0;

const tabsBar = document.getElementById('tabs-bar');
const tabsList = document.getElementById('tabs-list');
const addMoodinfiniteTabBtn = document.getElementById('add-moodinfinite-tab-btn');
const addMoodpromptTabBtn = document.getElementById('add-moodprompt-tab-btn');
const addStoryflowTabBtn = document.getElementById('add-storyflow-tab-btn');
const moodinfiniteContainer = document.getElementById('moodinfinite-container');
const moodpromptContainer = document.getElementById('moodprompt-container');
const storyflowContainer = document.getElementById('storyflow-container');
const promptImageInput = document.getElementById('prompt-image-input');
const mobileTabsBtn = document.getElementById('mobile-tabs-btn');
const mobileTabsPopup = document.getElementById('mobile-tabs-popup');
const assetLibraryOverlay = document.getElementById('asset-library-overlay');
const assetLibraryGrid = document.getElementById('asset-library-grid');
const assetLibraryEmpty = document.getElementById('asset-library-empty');
const closeAssetLibraryBtn = document.getElementById('close-asset-library-btn');
const assetLibraryFilter = document.getElementById('asset-library-filter');

const closeBoardModalOverlay = document.getElementById('close-board-modal-overlay');
const cancelCloseBtn = document.getElementById('cancel-close-btn');
const confirmCloseBtn = document.getElementById('confirm-close-btn');
let projectPendingClose = null;

const leftScrollIndicator = document.getElementById('scroll-left-indicator') || document.querySelector('.tabs-list-container .scroll-indicator.left');
const rightScrollIndicator = document.getElementById('scroll-right-indicator') || document.querySelector('.tabs-list-container .scroll-indicator.right');

// Performance: Lazy loading observer for board images
const imageLazyObserver = new IntersectionObserver((entries, observer) => {
    entries.forEach(entry => {
        if (entry.isIntersecting) {
            const img = entry.target;
            if (img.dataset.src) {
                img.src = img.dataset.src;
                img.removeAttribute('data-src');
            }
            img.classList.remove('lazy-load');
            observer.unobserve(img);
        }
    });
}, { rootMargin: '200px' });

const PENDING_AUTOSAVE_KEY = 'moodinfinite_pending_autosave_v1';
let autoSaveTimeout = null;
let _hasPendingAutoSave = false;
let _pendingAutosaveSeq = 0;
let _lastFlushedAutosaveSeq = 0;
let _lastSavedImageCacheSig = '';
let _lastSavedVideoCacheSig = '';
let _mediaCacheDirty = { image: false, video: false };

function markMediaCacheDirty(kind = 'both') {
    if (kind === 'image' || kind === 'both') _mediaCacheDirty.image = true;
    if (kind === 'video' || kind === 'both') _mediaCacheDirty.video = true;
}
window.markMediaCacheDirty = markMediaCacheDirty;

function getCacheSignature(obj) {
    if (!obj || typeof obj !== 'object') return '0:';
    const keys = Object.keys(obj);
    return `${keys.length}:${keys.join(',')}`;
}

window.isShareReadOnly = () => Boolean(window.__moodShareViewerMode);

function scheduleAutoSave() {
    if (window.isShareReadOnly()) return;
    clearTimeout(autoSaveTimeout);
    _hasPendingAutoSave = true;
    _pendingAutosaveSeq++;
    const activeProject = projects.find(p => p.id === activeProjectId);
    if (activeProject && activeProject.data) {
        activeProject.data._isDirty = true;
    }
    autoSaveTimeout = setTimeout(saveToBrowser, 1500);
}

function _cloneProjectForPendingSnapshot(proj) {
    const clone = JSON.parse(JSON.stringify(proj, storageReplacer));
    if (clone && clone.data && typeof clone.data === 'object') {
        clone.data.historyStack = [];
        clone.data.historyIndex = -1;
    }
    return clone;
}

function _writePendingAutosaveSnapshot(seq, workersList, savedAt) {
    if (typeof localStorage === 'undefined') return;
    try {
        const projectsToSave = projects.map(_cloneProjectForPendingSnapshot);
        const serialized = JSON.stringify({
            savedAt,
            seq,
            activeProjectId,
            projects: projectsToSave,
            workers: workersList,
        });
        localStorage.setItem(PENDING_AUTOSAVE_KEY, serialized);
        return;
    } catch {
        // QuotaExceededError or storage limit; fall back to persisting active project only
    }
    try {
        const activeProj = projects.find(p => p.id === activeProjectId) || projects[0] || null;
        if (!activeProj) return;
        const activeProjectToSave = _cloneProjectForPendingSnapshot(activeProj);
        const fallbackSerialized = JSON.stringify({
            savedAt,
            seq,
            activeProjectId: activeProj.id,
            activeOnly: true,
            project: activeProjectToSave,
            workers: workersList,
        });
        localStorage.setItem(PENDING_AUTOSAVE_KEY, fallbackSerialized);
    } catch {
        // localStorage unavailable or still over quota; IndexedDB write below still executes
    }
}

function flushPendingAutoSave() {
    if (window.isShareReadOnly?.()) return;
    if (autoSaveTimeout === null && !_hasPendingAutoSave) return;
    if (autoSaveTimeout === null && _lastFlushedAutosaveSeq === _pendingAutosaveSeq) return;
    if (autoSaveTimeout !== null) {
        clearTimeout(autoSaveTimeout);
        autoSaveTimeout = null;
    }
    const savedAt = Date.now();
    const currentProject = projects.find(p => p.id === activeProjectId);
    if (currentProject) {
        if (!currentProject.data) currentProject.data = {};
        currentProject.data._localModified = savedAt;
        if (currentProject.type === 'moodinfinite') {
            if (typeof syncActiveMoodboard === 'function') syncActiveMoodboard();
            currentProject.data.cameraOffset = cameraOffset;
            currentProject.data.cameraZoom = cameraZoom;
        }
    }
    const flushSeq = ++_pendingAutosaveSeq;
    const workersList = typeof getSharedWorkers === 'function' ? getSharedWorkers() : [];
    _writePendingAutosaveSnapshot(flushSeq, workersList, savedAt);
    saveToBrowser();
    _lastFlushedAutosaveSeq = _pendingAutosaveSeq;
}

window.addEventListener('pagehide', flushPendingAutoSave);
window.addEventListener('beforeunload', flushPendingAutoSave);
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
        flushPendingAutoSave();
    }
});

function _isSafeImportedImageRef(val, allowedCache = null) {
    if (typeof val !== 'string') return false;
    const trimmed = val.trim();
    if (!trimmed) return false;
    // Allow strict base64 data:image/* URIs only (base64 alphabet cannot contain CSS/HTML injection chars)
    if (/^data:image\/(png|jpeg|jpg|webp|gif|avif|bmp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
        return true;
    }
    // Block CSS injection characters, HTML/script tokens, multi-layer url() tricks, and all URI schemes
    if (/["'()<>\\;]/.test(trimmed) || /url\s*\(/i.test(trimmed)) return false;
    if (trimmed.includes(':') || trimmed.startsWith('//')) return false;
    // Allow clean internal cache IDs only
    if (/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
        if (allowedCache && typeof allowedCache === 'object') {
            return Object.prototype.hasOwnProperty.call(allowedCache, trimmed);
        }
        return true;
    }
    return false;
}
window._isSafeImportedImageRef = _isSafeImportedImageRef;

function _isSafeInlineImageDataUrl(val) {
    return typeof val === 'string' && _isSafeImportedImageRef(val) && val.trim().toLowerCase().startsWith('data:image/');
}

function _isSafeInlineVideoDataUrl(val) {
    return typeof val === 'string' && /^data:video\/(mp4|webm|ogg);base64,[A-Za-z0-9+/=\s]+$/i.test(val.trim());
}

function _isSafeImportedCacheKey(val, allowedCache = null) {
    if (typeof val !== 'string') return false;
    const trimmed = val.trim();
    if (!trimmed) return false;
    if (trimmed === '__proto__' || trimmed === 'constructor' || trimmed === 'prototype') return false;
    if (!/^[a-zA-Z0-9._-]+$/.test(trimmed)) return false;
    if (allowedCache && typeof allowedCache === 'object') {
        return Object.prototype.hasOwnProperty.call(allowedCache, trimmed);
    }
    return true;
}

function _isUnsafeExternalMediaUrl(val) {
    if (typeof val !== 'string') return true;
    const trimmed = val.trim();
    if (!trimmed) return true;
    return !_isSafeInlineVideoDataUrl(trimmed);
}

function _sanitizeImportedItems(list, allowedImageCache = null, allowedVideoCache = null) {
    if (!Array.isArray(list)) return;
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        if (item.type === 'image') {
            if (item.imgSrc !== undefined && !_isSafeInlineImageDataUrl(item.imgSrc)) delete item.imgSrc;
            if (item.imageSrc !== undefined && !_isSafeInlineImageDataUrl(item.imageSrc)) delete item.imageSrc;
            if (item.src !== undefined && !_isSafeInlineImageDataUrl(item.src)) delete item.src;
            if (typeof item.img === 'string' && !_isSafeInlineImageDataUrl(item.img)) delete item.img;
            if (item.imageId !== undefined && !_isSafeImportedImageRef(item.imageId, allowedImageCache)) delete item.imageId;
        } else if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
            for (const cell of Object.values(item.cells)) {
                if (!cell || typeof cell !== 'object') continue;
                if (cell.imgSrc !== undefined && !_isSafeInlineImageDataUrl(cell.imgSrc)) delete cell.imgSrc;
                if (cell.imageId !== undefined && !_isSafeImportedImageRef(cell.imageId, allowedImageCache)) delete cell.imageId;
            }
        } else if (item.type === 'video') {
            if (item.videoSrc !== undefined) {
                if (_isSafeInlineVideoDataUrl(item.videoSrc)) {
                    item.videoSrc = item.videoSrc.trim();
                } else {
                    delete item.videoSrc;
                }
            }
            if (item.videoId !== undefined) {
                if (_isSafeImportedCacheKey(item.videoId, allowedVideoCache)) {
                    item.videoId = item.videoId.trim();
                } else {
                    delete item.videoId;
                }
            }
        } else if (item.type === 'group' && Array.isArray(item.items)) {
            _sanitizeImportedItems(item.items, allowedImageCache, allowedVideoCache);
        }
    }
}

function _sanitizeImportedBoardData(data, allowedImageCache = null, allowedVideoCache = null) {
    if (!data || typeof data !== 'object') return;
    if (Array.isArray(data.items)) {
        _sanitizeImportedItems(data.items, allowedImageCache, allowedVideoCache);
    }
    if (data.data && Array.isArray(data.data.items)) {
        _sanitizeImportedItems(data.data.items, allowedImageCache, allowedVideoCache);
    }
    if (Array.isArray(data.frames)) {
        for (const frame of data.frames) {
            if (frame && frame.image != null && !_isSafeImportedImageRef(frame.image, allowedImageCache)) {
                frame.image = null;
            }
        }
    }
    if (Array.isArray(data.prompts)) {
        for (const prompt of data.prompts) {
            if (!prompt || typeof prompt !== 'object') continue;
            if (prompt.image1 != null && !_isSafeImportedImageRef(prompt.image1, allowedImageCache)) prompt.image1 = null;
            if (prompt.image2 != null && !_isSafeImportedImageRef(prompt.image2, allowedImageCache)) prompt.image2 = null;
        }
    }
    if (Array.isArray(data.groups)) {
        for (const group of data.groups) {
            if (!group || !Array.isArray(group.tasks)) continue;
            for (const task of group.tasks) {
                if (task && task.attachment != null && !_isSafeImportedImageRef(task.attachment, allowedImageCache)) {
                    delete task.attachment;
                }
            }
        }
    }
    if (Array.isArray(data.cards)) {
        for (const card of data.cards) {
            if (card && card.image != null && !_isSafeImportedImageRef(card.image, allowedImageCache)) {
                card.image = null;
            }
        }
    }
}

function _parseDataImageUri(dataUrl) {
    if (typeof dataUrl !== 'string') return null;
    const match = /^data:image\/([a-z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
    if (!match) return null;
    const subtype = match[1].toLowerCase();
    const extMap = {
        png: 'png',
        jpeg: 'jpg',
        jpg: 'jpg',
        webp: 'webp',
        gif: 'gif',
        avif: 'avif',
        bmp: 'bmp',
        'svg+xml': 'svg',
    };
    const ext = extMap[subtype] || 'png';
    const base64 = match[2].replace(/\s+/g, '');
    return { ext, base64 };
}

const DRAG_SCRATCH_KEYS = new Set([
    'originalX',
    'originalY',
    'originalStartX',
    'originalStartY',
    'originalEndX',
    'originalEndY',
    'originalPoints',
    'originalItems',
]);

function storageReplacer(key, val) {
    if (key === 'img' || key === 'video' || key === '_cachedBox' || key === 'iconImage' || key === '_offscreenCanvas' || key === 'isHidden' || key === '_runtime' || key === '_domElement' || key === 'route' || key === 'computedStartX' || key === 'computedStartY' || key === 'computedEndX' || key === 'computedEndY' || DRAG_SCRATCH_KEYS.has(key)) return undefined;
    if (typeof Element !== 'undefined' && val instanceof Element) return undefined;
    if (typeof OffscreenCanvas !== 'undefined' && val instanceof OffscreenCanvas) return undefined;
    return val;
}

const HISTORY_TRANSIENT_KEYS = new Set([
    'isHidden',
    '_isDirty',
    '_frameCount',
    '_hasCachedFrame',
    'iconLoading',
    'iconError',
    'computedStartX',
    'computedStartY',
    'computedEndX',
    'computedEndY',
    'route',
    'isHovered',
    ...DRAG_SCRATCH_KEYS,
]);

function historyReplacer(key, val) {
    if (HISTORY_TRANSIENT_KEYS.has(key)) return undefined;
    return storageReplacer(key, val);
}

function serializeItems(itemArray) {
    if (!Array.isArray(itemArray)) return [];
    return itemArray.map(t => {
        if (!t || typeof t !== 'object') return t;
        const e = { ...t };
        delete e._isDirty;
        delete e._cachedBox;
        delete e._runtime;
        delete e._domElement;
        delete e._offscreenCanvas;
        delete e._frameCount;
        delete e.iconImage;
        delete e.iconLoading;
        delete e.iconError;
        delete e.isHovered;
        delete e.route;
        delete e.computedStartX;
        delete e.computedStartY;
        delete e.computedEndX;
        delete e.computedEndY;
        DRAG_SCRATCH_KEYS.forEach(k => { delete e[k]; });
        if (e.type === 'text' && e.ganttLink && typeof e.ganttLink === 'object') {
            const resolved = _resolveGanttLinkDisplay(t);
            e.ganttLink = { ...e.ganttLink };
            if (resolved.liveTask) {
                e.title = resolved.title;
                e.text = resolved.text;
                e.color = resolved.color;
                e.ganttLink.cachedTitle = resolved.title;
                e.ganttLink.cachedText = resolved.text;
                e.ganttLink.cachedColor = resolved.color;
                e.ganttLink.cachedStatus = resolved.status;
            } else {
                if (!e.title && e.ganttLink.cachedTitle != null && e.ganttLink.cachedTitle !== '') {
                    e.title = String(e.ganttLink.cachedTitle);
                }
                if (!e.text && e.ganttLink.cachedText != null && e.ganttLink.cachedText !== '') {
                    e.text = String(e.ganttLink.cachedText);
                }
                if (!e.color && typeof e.ganttLink.cachedColor === 'string' && e.ganttLink.cachedColor) {
                    e.color = e.ganttLink.cachedColor;
                }
            }
        }
        if (e.type === 'image') delete e.img;
        else if (e.type === 'video') {
            delete e.video;
            delete e.videoSrc;
        }
        else if (e.type === 'group' && Array.isArray(e.items)) e.items = serializeItems(e.items);
        else if (e.type === 'grid' && e.cells && typeof e.cells === 'object') {
            const cleanCells = {};
            for (const [key, cell] of Object.entries(e.cells)) {
                if (!cell || !cell.imageId) continue;
                const copy = { ...cell };
                delete copy.img;
                delete copy.imgSrc;
                cleanCells[key] = copy;
            }
            e.cells = cleanCells;
        }
        return e;
    });
}

function sanitizeStoredGenMeta(item) {
    if (!item || typeof item !== 'object' || item.genMeta == null) {
        if (item && item.genMeta === null) delete item.genMeta;
        return;
    }
    if (!window.GenMeta || typeof window.GenMeta.sanitizeGenMeta !== 'function') return;
    const clean = window.GenMeta.sanitizeGenMeta(item.genMeta);
    if (clean) item.genMeta = clean;
    else delete item.genMeta;
}

function createGridCellImageElement(imageId, fallbackSrc = '') {
    const img = new Image();
    img.onload = () => requestUpdate();
    const src = (imageId && globalImageCache[imageId]) || fallbackSrc || '';
    if (_isSafeInlineImageDataUrl(src)) img.src = src.trim();
    return img;
}

function restoreGridCells(item) {
    if (!item || item.type !== 'grid' || !item.cells || typeof item.cells !== 'object') return;
    for (const [key, cell] of Object.entries(item.cells)) {
        if (!cell || (!cell.imageId && !cell.imgSrc)) {
            delete item.cells[key];
            continue;
        }
        cell.fit = cell.fit === 'contain' ? 'contain' : 'cover';
        cell.img = createGridCellImageElement(cell.imageId, cell.imgSrc || '');
        delete cell.imgSrc;
    }
}

function _normalizeHydratedNode(item) {
    if (!item || typeof item !== 'object') return item;
    if (item.type === 'moodtone') {
        if (window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager.ensureData === 'function') {
            window.MoodtoneNodeManager.ensureData(item);
        }
    } else if (item.type === 'genNode') {
        if (window.ComfyGenNodeManager && typeof window.ComfyGenNodeManager.ensureData === 'function') {
            window.ComfyGenNodeManager.ensureData(item);
        } else {
            // Boot-order fallback if deferred ES module comfy-gen-node.js has not evaluated yet
            if (!Number.isFinite(item.x)) item.x = 0;
            if (!Number.isFinite(item.y)) item.y = 0;
            if (!Number.isFinite(item.width) || item.width <= 0) item.width = 340;
            if (!Number.isFinite(item.height) || item.height <= 0) item.height = 420;
            if (!Number.isFinite(item.rotation)) item.rotation = 0;
            if (!Number.isFinite(item.scaleX)) item.scaleX = 1;
            if (!Number.isFinite(item.scaleY)) item.scaleY = 1;
            if (typeof item.workflowId !== 'string' || !item.workflowId.trim()) item.workflowId = 'moss-image-t2i';
            item.prompt = item.prompt == null ? '' : String(item.prompt);
            item.negativePrompt = item.negativePrompt == null ? '' : String(item.negativePrompt);
            if (typeof item.size !== 'string' || !/^\d+x\d+$/.test(item.size)) item.size = '1024x1024';
            if (item.seedMode !== 'fixed' && item.seedMode !== 'random') item.seedMode = 'random';
            const nSeed = (typeof item.seed !== 'boolean') ? Number(item.seed) : NaN;
            item.seed = (item.seed == null || item.seed === '' || !Number.isFinite(nSeed))
                ? 0
                : (((Math.trunc(nSeed) % 0x100000000) + 0x100000000) % 0x100000000);
            const nBatch = parseInt(item.batchCount, 10);
            item.batchCount = (Number.isFinite(nBatch) && nBatch >= 1) ? nBatch : 1;
            if (typeof item.outputMode !== 'string' || !item.outputMode) item.outputMode = 'add';
            if (!Array.isArray(item.outputs)) item.outputs = [];
        }
        delete item._runtime;
    }
    return item;
}

function restoreImages(itemArray) {
    if (!Array.isArray(itemArray)) return;
    itemArray.forEach(t => {
        if (!t || typeof t !== 'object') return;
        if (t.type === 'image') {
            const img = new Image();
            img.onload = () => requestUpdate();
            const candidateSrc = (t.imageId && globalImageCache[t.imageId])
                ? globalImageCache[t.imageId]
                : (t.imgSrc || (typeof t.img === 'string' && t.img) || '');
            if (_isSafeInlineImageDataUrl(candidateSrc)) {
                img.src = candidateSrc.trim();
            }
            t.img = img;
            sanitizeStoredGenMeta(t);
        } else if (t.type === 'video') {
            const video = document.createElement('video');
            video.loop = true;
            const muted = t.isMuted !== false;
            video.muted = muted;
            t.isMuted = muted;
            video.playsInline = true;
            video.addEventListener('play', () => { registerVideoFrameCallback(video); });
            t.isPlaying = t.isPlaying !== false;
            t.video = video;
        } else if (t.type === 'grid' && t.cells) {
            restoreGridCells(t);
        } else if (t.type === 'moodtone' || t.type === 'genNode') {
            _normalizeHydratedNode(t);
        } else if (t.type === 'group' && Array.isArray(t.items)) {
            restoreImages(t.items);
        }
    });
}

function _restoreProjectItemsAndAlignHistory(proj) {
    if (!proj || proj.type !== 'moodinfinite' || !proj.data || !Array.isArray(proj.data.items)) return;
    const hasCurrentSnap = Array.isArray(proj.data.historyStack)
        && proj.data.historyIndex >= 0
        && proj.data.historyIndex < proj.data.historyStack.length;
    const beforeSig = hasCurrentSnap ? JSON.stringify(proj.data.items, historyReplacer) : null;
    restoreImages(proj.data.items);
    if (beforeSig !== null && proj.data.historyStack[proj.data.historyIndex] === beforeSig) {
        proj.data.historyStack[proj.data.historyIndex] = JSON.stringify(proj.data.items, historyReplacer);
    }
}

function releaseVideoSrc(video) {
    if (!video) return;
    if (video.src) {
        if (video.src.startsWith('blob:')) {
            try { URL.revokeObjectURL(video.src); } catch (_) { }
        }
        video.removeAttribute('src');
        video.load();
    }
    video._hasFrameCallback = false;
}

function ensureVideoSrc(item) {
    if (!item || !item.video) return;
    const desiredMuted = item.isMuted !== false;
    if (item.video.muted !== desiredMuted) {
        item.video.muted = desiredMuted;
    }
    if (item.video.src) return;
    if (item.videoId && typeof item.videoId === 'string' && Object.prototype.hasOwnProperty.call(globalVideoCache, item.videoId)) {
        const videoData = globalVideoCache[item.videoId];
        if (typeof Blob !== 'undefined' && videoData instanceof Blob) {
            item.video.src = URL.createObjectURL(videoData);
            return;
        }
        if (_isSafeInlineVideoDataUrl(videoData)) {
            item.video.src = videoData.trim();
            return;
        }
    }
    if (_isSafeInlineVideoDataUrl(item.videoSrc)) {
        item.video.src = item.videoSrc.trim();
    } else if (typeof item.videoSrc === 'string' && item.videoSrc.startsWith('blob:')) {
        item.video.src = item.videoSrc;
    }
}

function pauseAndReleaseVideos(itemList) {
    if (!Array.isArray(itemList)) return;
    itemList.forEach(item => {
        if (!item) return;
        if (item.type === 'video' && item.video) {
            if (!item.video.paused) item.video.pause();
            releaseVideoSrc(item.video);
        } else if (item.type === 'group' && Array.isArray(item.items)) {
            pauseAndReleaseVideos(item.items);
        }
    });
}

function pruneUnusedMediaCaches() {
    const usedImages = new Set();
    const usedVideos = new Set();

    const scanItems = (arr) => {
        if (!Array.isArray(arr)) return;
        for (const it of arr) {
            if (!it) continue;
            if (it.type === 'image' && it.imageId) usedImages.add(it.imageId);
            else if (it.type === 'video' && it.videoId) usedVideos.add(it.videoId);
            else if (it.type === 'grid' && it.cells && typeof it.cells === 'object') {
                for (const cell of Object.values(it.cells)) {
                    if (cell && cell.imageId) usedImages.add(cell.imageId);
                }
            } else if (it.type === 'group' && Array.isArray(it.items)) scanItems(it.items);
        }
    };

    for (const p of projects) {
        if (!p || !p.data) continue;
        if (p.type === 'moodinfinite') {
            scanItems(p.id === activeProjectId ? items : p.data.items);
            if (Array.isArray(p.data.historyStack)) {
                for (const snap of p.data.historyStack) {
                    if (typeof snap !== 'string') continue;
                    try { scanItems(JSON.parse(snap)); } catch (_) { }
                }
            }
        } else if (p.type === 'moodgantt' && Array.isArray(p.data.groups)) {
            for (const g of p.data.groups) {
                for (const t of g?.tasks || []) {
                    if (t && t.attachment && typeof t.attachment === 'string' && globalImageCache[t.attachment]) {
                        usedImages.add(t.attachment);
                    }
                }
            }
        }
    }

    for (const id of Object.keys(globalImageCache)) {
        if (!usedImages.has(id)) {
            delete globalImageCache[id];
            if (window._webpBlobCache) delete window._webpBlobCache[id];
            _mediaCacheDirty.image = true;
        }
    }
    for (const id of Object.keys(globalVideoCache)) {
        if (!usedVideos.has(id)) {
            delete globalVideoCache[id];
            _mediaCacheDirty.video = true;
        }
    }
}

function saveToBrowser() {
    if (window.isShareReadOnly()) return Promise.resolve();
    clearTimeout(autoSaveTimeout);
    autoSaveTimeout = null;
    _hasPendingAutoSave = true;
    const saveSeq = ++_pendingAutosaveSeq;
    if (activeProjectId) {
        const currentProject = projects.find(p => p.id === activeProjectId);
        if (currentProject) {
            if (!currentProject.data) currentProject.data = {};
            currentProject.data._localModified = Date.now();
            if (currentProject.type === 'moodinfinite') {
                currentProject.data.items = items;
                currentProject.data.cameraOffset = cameraOffset;
                currentProject.data.cameraZoom = cameraZoom;
                currentProject.data.historyStack = historyStack;
                currentProject.data.historyIndex = historyIndex;
            }
        }
    }
    let projectsToSave;
    try {
        projectsToSave = projects.map(p => JSON.parse(JSON.stringify(p, storageReplacer)));
    } catch (err) {
        console.error('saveToBrowser failed', err);
        return Promise.resolve();
    }

    if (!window.localforage || typeof window.localforage.setItem !== 'function') {
        return Promise.resolve();
    }
    const imgSig = getCacheSignature(globalImageCache);
    const vidSig = getCacheSignature(globalVideoCache);
    const writes = [
        window.localforage.setItem('moodinfinite_projects', projectsToSave),
        window.localforage.setItem('moodinfinite_active_tab', activeProjectId),
        window.localforage.setItem('moodinfinite_workers', getSharedWorkers()),
    ];
    if (_mediaCacheDirty.image || imgSig !== _lastSavedImageCacheSig) {
        writes.push(
            window.localforage.setItem('moodinfinite_cache', globalImageCache).then(() => {
                _mediaCacheDirty.image = false;
                _lastSavedImageCacheSig = imgSig;
            })
        );
    }
    if (_mediaCacheDirty.video || vidSig !== _lastSavedVideoCacheSig) {
        writes.push(
            window.localforage.setItem('moodinfinite_video_cache', globalVideoCache).then(() => {
                _mediaCacheDirty.video = false;
                _lastSavedVideoCacheSig = vidSig;
            })
        );
    }
    return Promise.all(writes).then(() => {
        if (_pendingAutosaveSeq === saveSeq && autoSaveTimeout === null) {
            _hasPendingAutoSave = false;
            try {
                localStorage.removeItem(PENDING_AUTOSAVE_KEY);
            } catch {
                // ignore storage errors
            }
        }
    }).catch(err => {
        console.error('saveToBrowser IndexedDB write failed', err);
        if (typeof showToast === 'function') {
            showToast('Failed to save locally (storage full or unavailable).', 'error');
        }
    });
}


const genericIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg>`;
const platformData = {
    midjourney: { name: 'Midjourney', icon: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m8 3l4 8l5-5l5 15H2z"/></svg>` },
    dalle3: { name: 'DALL-E 3', icon: genericIcon },
    chatgpt: { name: 'ChatGPT', icon: genericIcon },
    sd3: { name: 'Stable Diffusion 3', icon: genericIcon },
    flux: { name: 'Flux', icon: genericIcon },
    runway: { name: 'Runway Gen-3', icon: genericIcon },
    luma: { name: 'Luma Dream Machine', icon: genericIcon },
    kling: { name: 'Kling AI', icon: genericIcon },
    sora: { name: 'OpenAI Sora', icon: genericIcon },
    minimax: { name: 'Hailuo Minimax', icon: genericIcon },
    pika: { name: 'Pika', icon: genericIcon },
    veo: { name: 'Google Veo', icon: genericIcon },
    leonardo: { name: 'Leonardo AI', icon: genericIcon },
    hunyuan: { name: 'Hunyuan Video', icon: genericIcon },
    wanvideo: { name: 'Wan Video', icon: genericIcon },
    ltk: { name: 'LTK', icon: genericIcon },
    mochi: { name: 'Mochi', icon: genericIcon },
    nanobanana2: { name: 'Nano banana 2', icon: genericIcon },
    seedream: { name: 'Seedream', icon: genericIcon },
    haiper: { name: 'Haiper', icon: genericIcon },
    genmo: { name: 'Genmo', icon: genericIcon },
    others: { name: '- Others', icon: genericIcon }
};

function updateScrollIndicators() {
    if (!tabsList) return;
    const container = tabsList.closest('.tabs-list-container');
    const hasOverflow = tabsList.scrollWidth > tabsList.clientWidth + 1;
    const scrollBuffer = 1;
    const canLeft = hasOverflow && tabsList.scrollLeft > scrollBuffer;
    const canRight = hasOverflow && tabsList.scrollLeft < (tabsList.scrollWidth - tabsList.clientWidth - scrollBuffer);
    if (leftScrollIndicator) {
        leftScrollIndicator.classList.toggle('visible', canLeft);
        leftScrollIndicator.setAttribute('aria-hidden', canLeft ? 'false' : 'true');
    }
    if (rightScrollIndicator) {
        rightScrollIndicator.classList.toggle('visible', canRight);
        rightScrollIndicator.setAttribute('aria-hidden', canRight ? 'false' : 'true');
    }
    if (container) {
        container.classList.toggle('can-scroll-left', canLeft);
        container.classList.toggle('can-scroll-right', canRight);
    }
}

function scrollActiveTabIntoView() {
    if (!tabsList || activeProjectId == null) return;
    const activeTab = tabsList.querySelector(`.tab-item[data-id="${activeProjectId}"]`) || tabsList.querySelector('.tab-item.active');
    if (!activeTab) {
        updateScrollIndicators();
        return;
    }
    const listRect = tabsList.getBoundingClientRect();
    if (listRect.width <= 0) {
        updateScrollIndicators();
        return;
    }
    const tabRect = activeTab.getBoundingClientRect();
    const maxScroll = Math.max(0, tabsList.scrollWidth - tabsList.clientWidth);
    if (!activeTab.previousElementSibling && tabRect.left < listRect.left) {
        tabsList.scrollLeft = 0;
    } else if (!activeTab.nextElementSibling && tabRect.right > listRect.right) {
        tabsList.scrollLeft = maxScroll;
    } else if (tabRect.left < listRect.left) {
        tabsList.scrollLeft = Math.max(0, tabsList.scrollLeft - (listRect.left - tabRect.left));
    } else if (tabRect.right > listRect.right) {
        tabsList.scrollLeft = Math.min(maxScroll, tabsList.scrollLeft + (tabRect.right - listRect.right));
    }
    updateScrollIndicators();
}

// ── TAB SWITCHER ──
let isTabSwitcherOpen = false;
let tabSwitcherSelectedIndex = -1;

function showTabSwitcher() {
    isTabSwitcherOpen = true;
    const overlay = document.getElementById('tab-switcher-overlay');
    const modal = document.getElementById('tab-switcher-modal');
    if (!overlay || !modal) return;
    modal.innerHTML = '';
    
    if (projects.length === 0) return;
    
    const currentIdx = projects.findIndex(p => p.id === activeProjectId);
    tabSwitcherSelectedIndex = (currentIdx + 1) % projects.length;
    
    projects.forEach((proj, idx) => {
        const item = document.createElement('div');
        item.className = 'tab-switcher-item' + (idx === tabSwitcherSelectedIndex ? ' active' : '');
        item.dataset.index = idx;
        
        const iconDiv = document.createElement('div');
        iconDiv.className = 'tab-switcher-icon';
        
        let iconStr = 'lucide:layout-template';
        if (proj.type === 'moodgantt') iconStr = 'lucide:bar-chart-horizontal';
        else if (proj.type === 'storyflow') iconStr = 'lucide:layout-dashboard';
        else if (proj.type === 'doc') iconStr = 'lucide:file-text';
        
        iconDiv.innerHTML = `<iconify-icon icon="${iconStr}" width="18" height="18"></iconify-icon>`;
        
        const details = document.createElement('div');
        details.className = 'tab-switcher-details';
        
        const name = document.createElement('span');
        name.className = 'tab-switcher-name';
        name.textContent = proj.name;
        
        const type = document.createElement('span');
        type.className = 'tab-switcher-type';
        type.textContent = proj.type === 'storyflow' ? 'Moodflow'
            : proj.type === 'moodgantt' ? 'Moodgantt'
            : proj.type;
        
        details.append(name, type);
        item.append(iconDiv, details);
        
        item.addEventListener('mouseenter', () => {
            tabSwitcherSelectedIndex = idx;
            updateTabSwitcherSelection();
        });
        item.addEventListener('click', () => {
            tabSwitcherSelectedIndex = idx;
            executeTabSwitch();
        });
        
        modal.appendChild(item);
    });
    
    overlay.style.display = 'flex';
}

function updateTabSwitcherSelection() {
    const modal = document.getElementById('tab-switcher-modal');
    if (!modal) return;
    const items = modal.querySelectorAll('.tab-switcher-item');
    items.forEach((item, idx) => {
        if (idx === tabSwitcherSelectedIndex) {
            item.classList.add('active');
            item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        } else {
            item.classList.remove('active');
        }
    });
}

function cycleTabSwitcher() {
    if (!isTabSwitcherOpen || projects.length === 0) return;
    tabSwitcherSelectedIndex = (tabSwitcherSelectedIndex + 1) % projects.length;
    updateTabSwitcherSelection();
}

function cycleTabSwitcherReverse() {
    if (!isTabSwitcherOpen || projects.length === 0) return;
    tabSwitcherSelectedIndex = (tabSwitcherSelectedIndex - 1 + projects.length) % projects.length;
    updateTabSwitcherSelection();
}

function executeTabSwitch() {
    if (!isTabSwitcherOpen) return;
    const proj = projects[tabSwitcherSelectedIndex];
    if (proj) {
        switchTab(proj.id);
    }
    closeTabSwitcher();
}

function closeTabSwitcher() {
    isTabSwitcherOpen = false;
    const overlay = document.getElementById('tab-switcher-overlay');
    if (overlay) overlay.style.display = 'none';
}

function nextProjectId() {
    let id = Date.now();
    while (projects.some(p => p.id === id)) id += 1;
    return id;
}

function createNewProject(type) {
    const newId = nextProjectId();
    let newProject;
    if (type === 'moodinfinite') {
        const projectCount = projects.filter(p => p.type === 'moodinfinite').length;
        newProject = {
            id: newId,
            type: 'moodinfinite',
            name: `Board ${projectCount + 1}`,
            data: {
                items: [],
                cameraOffset: { x: window.innerWidth / 2, y: (window.innerHeight - 48) / 2 },
                cameraZoom: 1,
                historyStack: ["[]"],
                historyIndex: 0,
                canvasBackgroundColor: defaultCanvasBg,
                accentColor: defaultAccent,
                gridColor: defaultGridColor
            }
        };
    } else if (type === 'storyflow') {
        const projectCount = projects.filter(p => p.type === 'storyflow').length;
        newProject = {
            id: newId,
            type: 'storyflow',
            name: `Story ${projectCount + 1}`,
            data: {
                frames: [],
                canvasBackgroundColor: defaultCanvasBg
            }
        };
    } else if (type === 'moodgantt') {
        const gcnt = projects.filter(p => p.type === 'moodgantt').length;
        const gToday = ganttFormatDate(ganttToday());
        const gEnd   = ganttFormatDate(ganttAddMonths(ganttToday(), 6));
        newProject = { id: newId, type: 'moodgantt', name: `Plan ${gcnt + 1}`,
            data: { zoomLevel: 'week', viewStartDate: gToday, viewEndDate: gEnd, groups: [], workers: getSharedWorkers().slice(), canvasBackgroundColor: defaultCanvasBg, accentColor: defaultAccent, gridColor: defaultGridColor } };
    } else {
        const projectCount = projects.filter(p => p.type === 'moodprompt').length;
        newProject = {
            id: newId,
            type: 'moodprompt',
            name: `Prompts ${projectCount + 1}`,
            uiState: { filterPlatform: 'all', searchQuery: '' },
            data: {
                prompts: [],
                canvasBackgroundColor: defaultCanvasBg,
            }
        };
    }
    projects.push(newProject);
    renderTabs();
    switchTab(newId);
    if (window.__moodinfiniteBootReady === true) {
        window.MoodMetrics?.track?.('board_create', { boardType: newProject.type });
    }
}

function migrateLegacyProject(project) {
    if (!project || typeof project !== 'object') return false;
    if (project.type === 'colorseeker') {
        const d = project.data || {};
        const mtWidth = 660;
        const mtHeight = 360;
        const offsetX = window.innerWidth / 2;
        const offsetY = (window.innerHeight - 48) / 2;
        const mtItem = window.MoodtoneNodeManager
            ? window.MoodtoneNodeManager.createItem({
                x: Math.round(-mtWidth / 2),
                y: Math.round(-mtHeight / 2),
                width: mtWidth,
                height: mtHeight,
                mode: d.mode || 'shades',
                baseColor: d.baseColor || accentColor || '#d4a359',
                colors: Array.isArray(d.colors) ? d.colors.slice() : null,
                lockedColors: Array.isArray(d.lockedColors) ? d.lockedColors.slice() : [],
            })
            : {
                id: 'moodtone_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
                type: 'moodtone',
                x: Math.round(-mtWidth / 2),
                y: Math.round(-mtHeight / 2),
                width: mtWidth,
                height: mtHeight,
                rotation: 0,
                isPinned: false,
                opacity: 1,
                scaleX: 1,
                scaleY: 1,
                mode: d.mode || 'shades',
                baseColor: d.baseColor || '#d4a359',
                colors: Array.isArray(d.colors) ? d.colors.slice() : generatePalette(d.baseColor || '#d4a359', d.mode || 'shades', d.lockedColors),
                lockedColors: Array.isArray(d.lockedColors) ? d.lockedColors.slice() : [],
            };
        project.type = 'moodinfinite';
        project.data = {
            items: [mtItem],
            cameraOffset: { x: offsetX, y: offsetY },
            cameraZoom: 1,
            historyStack: [JSON.stringify([mtItem])],
            historyIndex: 0,
            canvasBackgroundColor: d.canvasBackgroundColor || defaultCanvasBg,
            accentColor: accentColor || defaultAccent,
            gridColor: gridColor || defaultGridColor,
        };
        return true;
    }
    if (project.type === 'moodlist') {
        const d = project.data || {};
        const cards = Array.isArray(d.cards) ? d.cards : [];
        const convertedItems = [];
        const colW = 260;
        const gapX = 28;
        const gapY = 28;
        const cols = 3;
        cards.forEach((card, idx) => {
            if (!card) return;
            const col = idx % cols;
            const row = Math.floor(idx / cols);
            const rows = (card.items || []).map(it => ({
                text: (it && it.text ? String(it.text) : 'Item') + (it && it.due ? ` (${it.due})` : ''),
                completed: !!(it && it.checked),
                indent: it && it.indent ? 1 : 0,
            }));
            if (!rows.length) rows.push({ text: 'Item 1', completed: false, indent: 0 });
            const cardX = col * (colW + gapX) - 416;
            const cardY = row * (220 + gapY) - 180;
            const itemObj = {
                id: card.id || ('group_' + Date.now() + '_' + idx),
                type: 'textList',
                title: card.title || 'Untitled',
                items: rows,
                text: rows.map(r => r.text).join('\n'),
                color: (card.color && /^#[0-9a-f]{3,6}$/i.test(card.color)) ? card.color : '#2E2923',
                fontSize: 15,
                fontFamily: 'Nunito',
                textAlign: 'left',
                fontWeight: 'bold',
                fontStyle: 'normal',
                x: cardX,
                y: cardY,
                width: colW,
                height: Math.max(140, 64 + rows.length * 24),
                rotation: 0,
                isPinned: !!card.pinned,
                opacity: 1,
                scaleX: 1,
                scaleY: 1,
            };
            convertedItems.push(itemObj);

            if (card.image != null && _isSafeImportedImageRef(card.image, globalImageCache)) {
                const rawImgRef = String(card.image).trim();
                let imageId = null;
                let safeDataUrl = null;
                if (Object.prototype.hasOwnProperty.call(globalImageCache, rawImgRef) && _isSafeInlineImageDataUrl(globalImageCache[rawImgRef])) {
                    imageId = rawImgRef;
                    safeDataUrl = globalImageCache[rawImgRef].trim();
                } else if (_isSafeInlineImageDataUrl(rawImgRef)) {
                    safeDataUrl = rawImgRef;
                    imageId = ensureImageInCache(safeDataUrl);
                }
                if (imageId && safeDataUrl) {
                    const imgH = 160;
                    convertedItems.push({
                        id: 'img_ml_' + Date.now() + '_' + idx + '_' + Math.random().toString(36).slice(2, 6),
                        type: 'image',
                        imageId,
                        caption: card.title ? String(card.title) : '',
                        x: cardX,
                        y: cardY - imgH - 12,
                        width: colW,
                        height: imgH,
                        originalWidth: colW,
                        originalHeight: imgH,
                        rotation: 0,
                        isPinned: !!card.pinned,
                        opacity: 1,
                        scaleX: 1,
                        scaleY: 1,
                    });
                }
            }
        });
        restoreImages(convertedItems);
        project.type = 'moodinfinite';
        project.data = {
            items: convertedItems,
            cameraOffset: { x: window.innerWidth / 2, y: (window.innerHeight - 48) / 2 },
            cameraZoom: 1,
            historyStack: [JSON.stringify(convertedItems, historyReplacer)],
            historyIndex: 0,
            canvasBackgroundColor: d.canvasBackgroundColor || defaultCanvasBg,
            accentColor: accentColor || defaultAccent,
            gridColor: gridColor || defaultGridColor,
        };
        return true;
    }
    return false;
}

function switchTab(projectId, options) {
    const force = !!(options && options.force);
    if (activeProjectId === projectId && !force) {
        scrollActiveTabIntoView();
        return;
    }

    stopStoryflowAnimatic();
    stopStoryflowFullscreen();
    closeGenMetaPanel();
    clearGridCellHover();
    dragOverGridCell = null;
    touchGridTapCandidate = null;
    hoveredFlowNode = null;
    isPointerOnFlowOverlay = false;
    hoveredTextList = null;
    hoveredListControl = null;
    isPointerOnTextListOverlay = false;
    if (typeof closeTextListQuickAdd === 'function') closeTextListQuickAdd({ restoreToolbar: false });
    if (typeof finishTextListInlineEdit === 'function' && activeInlineListEdit) finishTextListInlineEdit(true);
    if (typeof syncGridCellOverlay === 'function') syncGridCellOverlay();
    if (typeof syncFlowNodeOverlay === 'function') syncFlowNodeOverlay();
    if (typeof syncTextListOverlay === 'function') syncTextListOverlay();

    // Commit an open note, comment, or list before the board is copied.
    // Otherwise the item stays isHidden and the in-progress text is dropped.
    if (currentlyEditingText) {
        if (items.includes(currentlyEditingText)) {
            finishEditingText();
        } else {
            currentlyEditingText = null;
            if (noteEditorOverlay) noteEditorOverlay.style.display = 'none';
            if (textEditor) textEditor.style.display = 'none';
        }
    }

    // A same-id refresh already wrote the incoming board. Copying globals
    // here would put the previous board's items and camera back.
    if (activeProjectId && activeProjectId !== projectId) {
        const currentProject = projects.find(p => p.id === activeProjectId);
        if (currentProject && currentProject.type === 'moodinfinite') {
            currentProject.data.items = items;
            currentProject.data.cameraOffset = cameraOffset;
            currentProject.data.cameraZoom = cameraZoom;
            currentProject.data.historyStack = historyStack;
            currentProject.data.historyIndex = historyIndex;
            currentProject.data.canvasBackgroundColor = canvasBackgroundColor;
            currentProject.data.accentColor = accentColor;
            currentProject.data.gridColor = gridColor;
            currentProject.data.showGrid = showGrid;
            currentProject.data.snapToGrid = snapToGrid;
            currentProject.data.showDropShadow = showDropShadow;
            currentProject.data.gridSize = gridSize;
            currentProject.data.gridOpacity = gridOpacity;

            // Pause all playing videos in the project we are leaving
            const pauseAllVideos = (itemList) => {
                if (!Array.isArray(itemList)) return;
                itemList.forEach(item => {
                    if (!item || typeof item !== 'object') return;
                    if (item.type === 'video' && item.video && !item.video.paused) {
                        item.video.pause();
                    } else if (item.type === 'group' && Array.isArray(item.items)) {
                        pauseAllVideos(item.items);
                    }
                });
            };
            pauseAllVideos(items);
        }
    }

    activeProjectId = projectId;
    const newActiveProject = projects.find(p => p.id === projectId);

    if (!newActiveProject) return;

    canvasBackgroundColor = newActiveProject.data.canvasBackgroundColor || '#121110';
    accentColor = newActiveProject.data.accentColor || '#D4A359';
    gridColor = newActiveProject.data.gridColor || '#F4F1EA';

    if (newActiveProject.type === 'moodinfinite') {
        if (!newActiveProject.data || typeof newActiveProject.data !== 'object') newActiveProject.data = {};
        if (!Array.isArray(newActiveProject.data.items)) newActiveProject.data.items = [];
        if (!newActiveProject.data.cameraOffset || typeof newActiveProject.data.cameraOffset !== 'object') {
            newActiveProject.data.cameraOffset = { x: window.innerWidth / 2, y: (window.innerHeight - 48) / 2 };
        }
        if (typeof newActiveProject.data.cameraZoom !== 'number' || !Number.isFinite(newActiveProject.data.cameraZoom) || newActiveProject.data.cameraZoom <= 0) {
            newActiveProject.data.cameraZoom = 1;
        }
        if (!Array.isArray(newActiveProject.data.historyStack)) {
            newActiveProject.data.historyStack = [JSON.stringify(newActiveProject.data.items, historyReplacer)];
            newActiveProject.data.historyIndex = 0;
        } else if (typeof newActiveProject.data.historyIndex !== 'number' || !Number.isFinite(newActiveProject.data.historyIndex)) {
            newActiveProject.data.historyIndex = newActiveProject.data.historyStack.length - 1;
        }
        items = newActiveProject.data.items;
        cameraOffset = newActiveProject.data.cameraOffset;
        cameraZoom = newActiveProject.data.cameraZoom;
        historyStack = newActiveProject.data.historyStack;
        historyIndex = newActiveProject.data.historyIndex;
        currentProjectName = newActiveProject.name;
        moodinfiniteContainer.style.display = 'block';
        moodpromptContainer.style.display = 'none';
        if (storyflowContainer) storyflowContainer.style.display = 'none';
        const storyflowMinimap = document.getElementById('storyflow-minimap');
        if (storyflowMinimap) storyflowMinimap.style.display = 'none';
        const ganttCont = document.getElementById('gantt-container');
        if (ganttCont) ganttCont.style.display = 'none';
        resizeCanvas();
    } else if (newActiveProject.type === 'storyflow') {
        moodinfiniteContainer.style.display = 'none';
        moodpromptContainer.style.display = 'none';
        if (storyflowContainer) storyflowContainer.style.display = 'flex';
        const storyflowMinimap = document.getElementById('storyflow-minimap');
        if (storyflowMinimap) storyflowMinimap.style.display = 'flex';
        const ganttCont = document.getElementById('gantt-container');
        if (ganttCont) ganttCont.style.display = 'none';
        renderStoryflowView(newActiveProject);
    } else if (newActiveProject.type === 'moodgantt') {
        moodinfiniteContainer.style.display = 'none';
        if (storyflowContainer) storyflowContainer.style.display = 'none';
        const sfm2 = document.getElementById('storyflow-minimap');
        if (sfm2) sfm2.style.display = 'none';
        moodpromptContainer.style.display = 'none';
        const ganttCont = document.getElementById('gantt-container');
        if (ganttCont) ganttCont.style.display = 'flex';
        ganttCloseDetail();
        renderGanttView(newActiveProject);
    } else {
        moodinfiniteContainer.style.display = 'none';
        if (storyflowContainer) storyflowContainer.style.display = 'none';
        const storyflowMinimap = document.getElementById('storyflow-minimap');
        if (storyflowMinimap) storyflowMinimap.style.display = 'none';
        const ganttCont2 = document.getElementById('gantt-container');
        if (ganttCont2) ganttCont2.style.display = 'none';
        const mpUiState = getMoodpromptUiState(newActiveProject);
        moodpromptFilterPlatform = mpUiState.filterPlatform;
        moodpromptSearchQuery = mpUiState.searchQuery;
        moodpromptContainer.style.display = 'flex';
        renderMoodpromptView(newActiveProject);
    }
    if (window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager.syncAllNodes === 'function') {
        window.MoodtoneNodeManager.syncAllNodes();
    }
    window.MoodMetrics?.track?.('board_view', { boardType: newActiveProject.type, projectId: newActiveProject.id });

    if (savePngBtn) {
        if (newActiveProject.type === 'storyflow') {
            savePngBtn.title = "Export as PDF";
        } else {
            savePngBtn.title = "Export as PNG (Shift+S)";
        }
    }

    const exportSheetBtnEl = document.getElementById('export-sheet-btn');
    if (exportSheetBtnEl) {
        exportSheetBtnEl.style.display = newActiveProject.type === 'storyflow' ? '' : 'none';
    }

    const copyToClipboardBtnEl = document.getElementById('copy-to-clipboard-btn');
    if (copyToClipboardBtnEl) {
        copyToClipboardBtnEl.style.display = newActiveProject.type === 'storyflow' ? 'none' : '';
    }

    // Reset all interaction states to prevent cross-tab contamination
    selectedItems = [];
    isDragging = false;
    isMovingItems = false;
    isSelectingBox = false;
    activeGizmo = null;
    isTransforming = false;
    isTransformingArrow = false;
    clearHoverStates();
    isDrawing = false;
    isConnectionMode = false;
    connectionSourceItem = null;
    currentlyEditingText = false;
    ctx.setLineDash([]); // Prevent any dashed line leakage
    updateSelectionToolbar();

    applySettingsToUI();
    mobileTabsPopup.style.display = 'none'; // Hide popup on tab switch

    document.querySelectorAll('.tab-item').forEach(t => {
        t.classList.toggle('active', t.dataset.id == projectId);
    });
    scrollActiveTabIntoView();
    scheduleAutoSave();
    requestUpdate();
    syncGenMetaSearchVisibility();
    updateUndoRedoButtonState();

    if (window.CloudSync && typeof window.CloudSync.updateIndicator === 'function') {
        window.CloudSync.updateIndicator();
    }
    if (window.MoodShare && typeof window.MoodShare.onActiveTabChanged === 'function') {
        window.MoodShare.onActiveTabChanged(newActiveProject);
    }
}

function closeTab(projectId, event) {
    if (event) event.stopPropagation();
    projectPendingClose = projectId;
    if (event && event.shiftKey) {
        actuallyCloseTab();
    } else {
        if (closeBoardModalOverlay) closeBoardModalOverlay.style.display = 'flex';
    }
}

function actuallyCloseTab() {
    if (projectPendingClose === null) return;
    const projectId = projectPendingClose;
    const index = projects.findIndex(p => p.id === projectId);
    if (index > -1) {
        const closingProject = projects[index];
        const wasActive = activeProjectId === projectId;
        if (closingProject && closingProject.type === 'moodinfinite') {
            pauseAndReleaseVideos(wasActive ? items : closingProject.data?.items);
        }
        projects.splice(index, 1);
        pruneUnusedMediaCaches();
        if (wasActive) {
            if (projects.length > 0) {
                const newActiveIndex = Math.max(0, index - 1);
                activeProjectId = null;
                switchTab(projects[newActiveIndex].id);
            } else {
                createNewProject('moodinfinite');
                projectPendingClose = null;
                if (closeBoardModalOverlay) closeBoardModalOverlay.style.display = 'none';
                scheduleAutoSave();
                return;
            }
        }
        renderTabs();
    }
    projectPendingClose = null;
    if (closeBoardModalOverlay) closeBoardModalOverlay.style.display = 'none';
    scheduleAutoSave();
}

function hideCloseBoardModal() {
    projectPendingClose = null;
    if (closeBoardModalOverlay) closeBoardModalOverlay.style.display = 'none';
}

function updateTabName(projectId, newName) {
    const project = projects.find(p => p.id === projectId);
    if (project) {
        project.name = newName;
        if (project.type === 'moodinfinite' && project.id === activeProjectId) {
            currentProjectName = newName;
        }
        const tab = document.querySelector(`.tab-item[data-id='${projectId}']`);
        if (tab) {
            tab.title = newName;
            const nameSpan = tab.querySelector('.tab-name');
            if (nameSpan) {
                nameSpan.textContent = newName;
                nameSpan.title = newName;
                nameSpan.style.display = '';
            }
            const nameInput = tab.querySelector('.tab-name-input');
            if (nameInput) {
                nameInput.value = newName;
                nameInput.style.display = 'none';
            }
        }
        scheduleAutoSave();
    }
}

function duplicateProject(projectId) {
    const source = projects.find(p => p.id.toString() === String(projectId));
    if (!source || !source.data) return null;
    if (source.type === 'moodinfinite' && source.id === activeProjectId) {
        source.data.items = items;
        source.data.cameraOffset = cameraOffset;
        source.data.cameraZoom = cameraZoom;
        source.data.historyStack = historyStack;
        source.data.historyIndex = historyIndex;
    }
    const copy = JSON.parse(JSON.stringify(source, storageReplacer));
    _stripSyncMetadata(copy.data);
    _restoreProjectItemsAndAlignHistory(copy);
    copy.id = nextProjectId();
    copy.name = getDeduplicatedTabName(source.name);
    copy.pinned = false;
    const idx = projects.findIndex(p => p.id === source.id);
    projects.splice(idx + 1, 0, copy);
    renderTabs();
    switchTab(copy.id);
    showToast('Board duplicated.');
    return copy.id;
}

function renderTabs() {
    const currentActive = activeProjectId;
    tabsList.innerHTML = '';
    projects.forEach(project => {
        const tab = document.createElement('div');
        tab.className = 'tab-item';
        tab.classList.toggle('active', project.id === currentActive);
        tab.classList.toggle('pinned', !!project.pinned);
        tab.dataset.id = project.id;
        tab.draggable = true;
        tab.title = project.name;

        const icon = document.createElement('span');
        icon.className = 'tab-icon';
        icon.innerHTML = project.type === 'moodinfinite'
            ? `<iconify-icon icon="lucide:image" width="16" height="16"></iconify-icon>`
            : project.type === 'storyflow'
                ? `<iconify-icon icon="lucide:clapperboard" width="16" height="16"></iconify-icon>`
                : project.type === 'moodgantt'
                    ? `<iconify-icon icon="lucide:gantt-chart" width="16" height="16"></iconify-icon>`
                    : `<iconify-icon icon="lucide:pen-tool" width="16" height="16"></iconify-icon>`;

        const nameSpan = document.createElement('span');
        nameSpan.className = 'tab-name';
        nameSpan.textContent = project.name;
        nameSpan.title = project.name;

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'tab-name-input';
        nameInput.value = project.name;

        const closeBtn = document.createElement('button');
        closeBtn.className = 'tab-close-btn';
        closeBtn.innerHTML = '&times;';
        closeBtn.onclick = (e) => closeTab(project.id, e);

        tab.appendChild(icon);
        tab.appendChild(nameSpan);
        tab.appendChild(nameInput);
        tab.appendChild(closeBtn);

        let clickTimeout = null;
        const startEditing = () => {
            clearTimeout(clickTimeout);
            nameSpan.style.display = 'none';
            nameInput.style.display = 'block';
            nameInput.focus();
            nameInput.select();
        };

        const finishEditing = () => {
            const newName = nameInput.value.trim();
            if (newName && newName !== project.name) {
                updateTabName(project.id, newName);
                nameSpan.textContent = newName;
            } else {
                nameInput.value = project.name;
                nameSpan.textContent = project.name;
            }
            nameSpan.title = project.name;
            tab.title = project.name;
            nameInput.style.display = 'none';
            nameSpan.style.display = '';
        };

        tab.addEventListener('click', (e) => {
            if (e.target === nameInput) return;
            clearTimeout(clickTimeout);
            clickTimeout = setTimeout(() => { switchTab(project.id); }, 200);
        });

        tab.addEventListener('dblclick', (e) => {
            if (e.target !== nameInput) { clearTimeout(clickTimeout); startEditing(); }
        });

        nameInput.addEventListener('blur', finishEditing);
        nameInput.addEventListener('keydown', e => {
            if (e.key === 'Enter') nameInput.blur();
            else if (e.key === 'Escape') { nameInput.value = project.name; nameInput.blur(); }
        });
        nameInput.onclick = e => e.stopPropagation();

        tab.addEventListener('contextmenu', e => {
            e.preventDefault();
            document.querySelectorAll('#context-menu, #tab-context-menu').forEach(m => m.style.display = 'none');
            const menu = document.getElementById('tab-context-menu');
            menu.dataset.tabId = project.id;
            const pinLabel = document.querySelector('#pin-tab-btn .menu-label');
            if (pinLabel) {
                pinLabel.textContent = project.pinned ? 'Unpin' : 'Pin to Start';
            }
            const renameBtn = document.getElementById('rename-tab-btn');
            if (renameBtn) {
                renameBtn.style.display = project.pinned ? 'none' : '';
            }
            showAndPositionMenu(menu, e);
        });

        tab.addEventListener('dragstart', (e) => {
            if (e.dataTransfer) {
                e.dataTransfer.setData('text/plain', project.id.toString());
                e.dataTransfer.effectAllowed = 'move';
            }
            tab.classList.add('dragging');
            setTimeout(() => { tab.classList.add('dragging'); }, 0);
        });

        tab.addEventListener('dragend', () => {
            if (typeof stopTabDragAutoScroll === 'function') stopTabDragAutoScroll();
            const draggingElem = document.querySelector('.tab-item.dragging');
            if (draggingElem) { draggingElem.classList.remove('dragging'); }
        });

        tabsList.appendChild(tab);
    });
    scrollActiveTabIntoView();
    setTimeout(scrollActiveTabIntoView, 0);
}

let moodpromptFilterPlatform = 'all';
let moodpromptSearchQuery = '';
let moodpromptDraggedId = null;
let _promptIdSeq = 0;

function generatePromptId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return 'prompt_' + crypto.randomUUID();
    }
    _promptIdSeq += 1;
    return `prompt_${Date.now()}_${_promptIdSeq}_${Math.random().toString(36).slice(2, 8)}`;
}

function getMoodpromptUiState(project) {
    if (!project) return { filterPlatform: 'all', searchQuery: '' };
    if (!project.uiState || typeof project.uiState !== 'object') {
        project.uiState = { filterPlatform: 'all', searchQuery: '' };
    }
    if (typeof project.uiState.filterPlatform !== 'string') project.uiState.filterPlatform = 'all';
    if (typeof project.uiState.searchQuery !== 'string') project.uiState.searchQuery = '';
    return project.uiState;
}

function addUniquePromptTags(prompt, rawTags) {
    if (!prompt) return false;
    if (!Array.isArray(prompt.tags)) prompt.tags = [];
    const seen = new Set(prompt.tags.map(t => String(t || '').trim().toLowerCase()).filter(Boolean));
    let added = false;
    (rawTags || []).forEach(raw => {
        const clean = String(raw || '').trim();
        const norm = clean.toLowerCase();
        if (!clean || seen.has(norm)) return;
        seen.add(norm);
        prompt.tags.push(clean);
        added = true;
    });
    return added;
}

async function copyTextToClipboardSafe(text) {
    const str = String(text ?? '');
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(str);
            return true;
        } catch (_) {
            return false;
        }
    }
    const previousFocus = document.activeElement;
    const field = document.createElement('textarea');
    field.value = str;
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none;';
    document.body.appendChild(field);
    field.select();
    try {
        return Boolean(document.execCommand('copy'));
    } catch (_) {
        return false;
    } finally {
        field.remove();
        if (previousFocus && typeof previousFocus.focus === 'function') {
            try { previousFocus.focus({ preventScroll: true }); } catch (_) {}
        }
    }
}

function clearMoodpromptDropIndicator(listEl) {
    const scope = listEl || document;
    scope.querySelectorAll('.prompt-drop-indicator').forEach(el => el.remove());
    scope.querySelectorAll('.prompt-card.drag-over-before, .prompt-card.drag-over-after').forEach(el => {
        el.classList.remove('drag-over-before', 'drag-over-after');
    });
}

function resolveMoodpromptDropTarget(promptList, e) {
    const cards = Array.from(promptList.querySelectorAll('.prompt-card'));
    if (!cards.length) return null;
    const directCard = e.target && e.target.closest ? e.target.closest('.prompt-card') : null;
    if (directCard && promptList.contains(directCard)) {
        const rect = directCard.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        const position = e.clientY < midY ? 'before' : 'after';
        return { targetCard: directCard, targetId: directCard.dataset.promptId, position };
    }
    for (const card of cards) {
        const rect = card.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (e.clientY < midY) {
            return { targetCard: card, targetId: card.dataset.promptId, position: 'before' };
        }
    }
    const lastCard = cards[cards.length - 1];
    return { targetCard: lastCard, targetId: lastCard.dataset.promptId, position: 'after' };
}

function openLightbox(src) {
    if (!_isSafeInlineImageDataUrl(src)) return;
    let overlay = document.getElementById('image-lightbox-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'image-lightbox-overlay';
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div id="image-lightbox-modal" class="app-modal" style="width: auto; max-width: 90vw; height: auto; max-height: 90vh; padding: 1rem; position: relative;">
                <button id="close-lightbox-btn" class="modal-button cancel" style="position: absolute; top: -10px; right: -10px; width: 30px; height: 30px; padding: 0; border-radius: 50%; display: flex; align-items: center; justify-content: center; z-index: 10;">&times;</button>
                <img id="lightbox-img" src="" alt="Enlarged image preview" style="max-width: 100%; max-height: calc(90vh - 2rem); object-fit: contain; display: block;">
            </div>
        `;
        document.body.appendChild(overlay);
        overlay.querySelector('#close-lightbox-btn').onclick = () => overlay.style.display = 'none';
        overlay.onclick = (e) => { if (e.target === overlay) overlay.style.display = 'none'; };
    }
    overlay.querySelector('#lightbox-img').src = src.trim();
    overlay.style.display = 'flex';
}

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveVariables(text, project) {
    if (!text || !project || !project.data || !project.data.variables) return text;
    let resolved = text;
    Object.entries(project.data.variables).forEach(([key, val]) => {
        if (!key) return;
        const regex = new RegExp(`\\{\\{${escapeRegExp(key)}\\}\\}`, 'g');
        const replacement = val == null ? '' : String(val);
        resolved = resolved.replace(regex, () => replacement);
    });
    return resolved;
}

function openVariableManager(project) {
    if (window.isShareReadOnly()) return;
    if (!project.data.variables) project.data.variables = {};
    
    let overlay = document.getElementById('variable-manager-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'variable-manager-overlay';
        overlay.className = 'modal-overlay';
        document.body.appendChild(overlay);
    }
    overlay.onclick = (e) => {
        if (e.target === overlay) overlay.style.display = 'none';
    };
    
    const renderContent = () => {
        overlay.innerHTML = '';
        const modal = document.createElement('div');
        modal.className = 'app-modal';
        modal.style.cssText = 'width: 500px; max-width: 90vw;';

        const title = document.createElement('h2');
        title.textContent = 'Variable Manager';

        const desc = document.createElement('p');
        desc.style.cssText = 'color: var(--text-color-light); font-size: 0.9rem; margin-bottom: 1rem;';
        desc.textContent = 'Define variables to use across all prompts in this project. Use {{variable_name}} in your text.';

        const listEl = document.createElement('div');
        listEl.id = 'var-list';
        listEl.style.cssText = 'display: flex; flex-direction: column; gap: 0.5rem; margin-bottom: 1rem; max-height: 300px; overflow-y: auto;';

        const updateVars = () => {
            const newVars = {};
            listEl.querySelectorAll('.var-row').forEach(row => {
                const kInput = row.querySelector('.var-key');
                const vInput = row.querySelector('.var-val');
                const k = (kInput?.value || '').trim().replace(/[{}]/g, '');
                if (k) newVars[k] = vInput?.value ?? '';
            });
            project.data.variables = newVars;
            saveToBrowser();
        };

        Object.entries(project.data.variables).forEach(([key, val]) => {
            const row = document.createElement('div');
            row.className = 'var-row';
            row.style.cssText = 'display: flex; gap: 0.5rem;';

            const keyInput = document.createElement('input');
            keyInput.type = 'text';
            keyInput.className = 'form-input var-key';
            keyInput.value = key;
            keyInput.placeholder = 'Name (e.g. subject)';
            keyInput.style.width = '30%';
            keyInput.onchange = updateVars;

            const valInput = document.createElement('input');
            valInput.type = 'text';
            valInput.className = 'form-input var-val';
            valInput.value = val ?? '';
            valInput.placeholder = 'Value';
            valInput.style.flexGrow = '1';
            valInput.onchange = updateVars;

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'modal-button cancel delete-var-btn';
            delBtn.style.padding = '0.5rem';
            delBtn.textContent = '×';
            delBtn.onclick = () => {
                const currentKey = keyInput.value.trim().replace(/[{}]/g, '');
                delete project.data.variables[currentKey];
                delete project.data.variables[key];
                saveToBrowser();
                renderContent();
            };

            row.append(keyInput, valInput, delBtn);
            listEl.appendChild(row);
        });

        const addBtn = document.createElement('button');
        addBtn.id = 'add-var-btn';
        addBtn.type = 'button';
        addBtn.className = 'modal-button';
        addBtn.style.cssText = 'width: 100%; margin-bottom: 1rem;';
        addBtn.innerHTML = '<iconify-icon icon="lucide:plus"></iconify-icon> Add Variable';
        addBtn.onclick = () => {
            let idx = 1;
            while (`var${idx}` in project.data.variables) idx++;
            project.data.variables[`var${idx}`] = '';
            saveToBrowser();
            renderContent();
        };

        const btns = document.createElement('div');
        btns.className = 'modal-buttons';
        const closeBtn = document.createElement('button');
        closeBtn.id = 'close-var-btn';
        closeBtn.type = 'button';
        closeBtn.className = 'modal-button confirm';
        closeBtn.textContent = 'Done';
        closeBtn.onclick = () => { overlay.style.display = 'none'; };
        btns.appendChild(closeBtn);

        modal.append(title, desc, listEl, addBtn, btns);
        overlay.appendChild(modal);
    };
    
    renderContent();
    overlay.style.display = 'flex';
}

function getTagColor(tag) {
    const lowerTag = tag.toLowerCase();
    const styleKeywords = ['style', 'art', 'cinematic', 'anime', 'painting', 'drawing', 'render', 'unreal', 'octane', 'photography'];
    const charKeywords = ['character', 'boy', 'girl', 'man', 'woman', 'concept', 'sheet', 'pose'];
    const lightKeywords = ['light', 'dark', 'sun', 'shadow', 'bright', 'neon', 'glow'];
    
    if (styleKeywords.some(k => lowerTag.includes(k))) return { bg: 'rgba(66, 158, 255, 0.15)', border: 'var(--switch-bg-checked)' }; // Blue
    if (charKeywords.some(k => lowerTag.includes(k))) return { bg: 'rgba(34, 197, 94, 0.15)', border: '#22c55e' }; // Green
    if (lightKeywords.some(k => lowerTag.includes(k))) return { bg: 'rgba(234, 179, 8, 0.15)', border: '#eab308' }; // Yellow
    return { bg: 'rgba(255, 255, 255, 0.1)', border: 'var(--border-color)' }; // Default
}

function updateTagsDatalist(project) {
    let datalist = document.getElementById('moodprompt-tags-list');
    if (!datalist) {
        datalist = document.createElement('datalist');
        datalist.id = 'moodprompt-tags-list';
        document.body.appendChild(datalist);
    }
    const allTags = new Set();
    if (project && project.data && project.data.prompts) {
        project.data.prompts.forEach(p => {
            if (p.tags) p.tags.forEach(t => allTags.add(t));
        });
    }
    datalist.innerHTML = '';
    Array.from(allTags).sort().forEach(tag => {
        const option = document.createElement('option');
        option.value = tag;
        datalist.appendChild(option);
    });
}

function renderMoodpromptView(project) {
    updateTagsDatalist(project);
    const ro = window.isShareReadOnly();
    const uiState = getMoodpromptUiState(project);
    moodpromptFilterPlatform = uiState.filterPlatform;
    moodpromptSearchQuery = uiState.searchQuery;
    
    let topBar = moodpromptContainer.querySelector('.moodprompt-top-bar');
    let scrollArea = moodpromptContainer.querySelector('.moodprompt-scroll-area');

    if (!topBar || !scrollArea) {
        moodpromptContainer.innerHTML = '';
        
        topBar = document.createElement('div');
        topBar.className = 'moodprompt-top-bar';

        // 1. Add Prompt Item
        const addBtnItem = document.createElement('div');
        addBtnItem.id = 'moodprompt-add-btn';
        addBtnItem.className = 'stats-item';
        addBtnItem.style.cursor = 'pointer';
        addBtnItem.innerHTML = `<iconify-icon icon="lucide:plus-circle" width="16" height="16"></iconify-icon> <span>Add New Prompt</span>`;
        addBtnItem.onclick = () => {
            if (window.isShareReadOnly()) return;
            const currentProject = projects.find(p => p.id === activeProjectId) || project;
            currentProject.data.prompts.push({ id: generatePromptId(), title: 'New Prompt', platform: 'midjourney', mediaType: 'image', image1: null, image2: null, text: '', tags: [] });
            renderMoodpromptView(currentProject);
            saveToBrowser();
        };

        // 2. Filter Item
        const filterItem = document.createElement('div');
        filterItem.className = 'stats-item';
        filterItem.innerHTML = `<iconify-icon icon="lucide:layers" width="16" height="16"></iconify-icon>`;
        const filterSelect = document.createElement('select');
        filterSelect.className = 'bar-input';
        const allOption = document.createElement('option');
        allOption.value = 'all';
        allOption.textContent = 'All Providers';
        filterSelect.appendChild(allOption);
        Object.keys(platformData).forEach(key => {
            const option = document.createElement('option');
            option.value = key;
            option.textContent = platformData[key].name;
            filterSelect.appendChild(option);
        });
        filterSelect.value = uiState.filterPlatform;
        filterSelect.onchange = (e) => {
            const currentProject = projects.find(p => p.id === activeProjectId) || project;
            const st = getMoodpromptUiState(currentProject);
            st.filterPlatform = e.target.value;
            moodpromptFilterPlatform = st.filterPlatform;
            renderMoodpromptView(currentProject);
        };
        filterItem.appendChild(filterSelect);

        // 3. Search Item
        const searchItem = document.createElement('div');
        searchItem.className = 'stats-item';
        searchItem.innerHTML = `<iconify-icon icon="lucide:search" width="16" height="16"></iconify-icon>`;
        const searchInput = document.createElement('input');
        searchInput.type = 'text';
        searchInput.className = 'bar-input';
        searchInput.placeholder = 'Search prompts...';
        searchInput.value = uiState.searchQuery;
        searchInput.oninput = (e) => {
            const currentProject = projects.find(p => p.id === activeProjectId) || project;
            const st = getMoodpromptUiState(currentProject);
            st.searchQuery = e.target.value;
            moodpromptSearchQuery = st.searchQuery;
            renderMoodpromptView(currentProject);
        };
        searchInput.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || !searchInput.value) return;
            e.preventDefault();
            e.stopPropagation();
            searchInput.value = '';
            const currentProject = projects.find(p => p.id === activeProjectId) || project;
            const st = getMoodpromptUiState(currentProject);
            st.searchQuery = '';
            moodpromptSearchQuery = '';
            renderMoodpromptView(currentProject);
        });
        searchItem.appendChild(searchInput);

        // 4. Prompt Count Badge
        const countItem = document.createElement('div');
        countItem.className = 'moodprompt-count-badge stats-item';
        countItem.id = 'moodprompt-count-badge';

        // 5. Copy All Prompts
        const copyAllBtnItem = document.createElement('div');
        copyAllBtnItem.id = 'moodprompt-copy-all-btn';
        copyAllBtnItem.className = 'stats-item';
        copyAllBtnItem.style.cursor = 'pointer';
        copyAllBtnItem.innerHTML = `<iconify-icon icon="lucide:copy" width="16" height="16"></iconify-icon> <span>Copy All</span>`;
        copyAllBtnItem.onclick = () => {
            const currentProject = projects.find(p => p.id === activeProjectId) || project;
            copyBoardPlainText(currentProject);
        };

        // 5b. Collapse All / Expand All Prompts
        const collapseAllBtnItem = document.createElement('button');
        collapseAllBtnItem.type = 'button';
        collapseAllBtnItem.id = 'moodprompt-collapse-all-btn';
        collapseAllBtnItem.className = 'stats-item moodprompt-collapse-all-btn';
        collapseAllBtnItem.style.cursor = 'pointer';
        collapseAllBtnItem.title = 'Collapse all';
        collapseAllBtnItem.setAttribute('aria-label', 'Collapse all');
        collapseAllBtnItem.innerHTML = `<iconify-icon icon="lucide:chevrons-up" width="16" height="16"></iconify-icon> <span>Collapse all</span>`;
        collapseAllBtnItem.onclick = () => {
            const currentProject = projects.find(p => p.id === activeProjectId) || project;
            if (!currentProject || !currentProject.data || !Array.isArray(currentProject.data.prompts)) return;
            currentProject.data.prompts.forEach(p => { p.collapsed = true; });
            renderMoodpromptView(currentProject);
            saveToBrowser();
        };

        const expandAllBtnItem = document.createElement('button');
        expandAllBtnItem.type = 'button';
        expandAllBtnItem.id = 'moodprompt-expand-all-btn';
        expandAllBtnItem.className = 'stats-item moodprompt-expand-all-btn';
        expandAllBtnItem.style.cursor = 'pointer';
        expandAllBtnItem.title = 'Expand all';
        expandAllBtnItem.setAttribute('aria-label', 'Expand all');
        expandAllBtnItem.innerHTML = `<iconify-icon icon="lucide:chevrons-down" width="16" height="16"></iconify-icon> <span>Expand all</span>`;
        expandAllBtnItem.onclick = () => {
            const currentProject = projects.find(p => p.id === activeProjectId) || project;
            if (!currentProject || !currentProject.data || !Array.isArray(currentProject.data.prompts)) return;
            currentProject.data.prompts.forEach(p => { p.collapsed = false; });
            renderMoodpromptView(currentProject);
            saveToBrowser();
        };

        // 6. Variables Item
        const varBtnItem = document.createElement('div');
        varBtnItem.id = 'moodprompt-vars-btn';
        varBtnItem.className = 'stats-item';
        varBtnItem.style.cursor = 'pointer';
        varBtnItem.style.marginLeft = 'auto';
        varBtnItem.innerHTML = `<iconify-icon icon="lucide:braces" width="16" height="16"></iconify-icon> <span>Variables</span>`;
        varBtnItem.onclick = () => {
            if (window.isShareReadOnly()) return;
            const currentProject = projects.find(p => p.id === activeProjectId) || project;
            openVariableManager(currentProject);
        };

        topBar.append(addBtnItem, filterItem, searchItem, countItem, copyAllBtnItem, collapseAllBtnItem, expandAllBtnItem, varBtnItem);
        moodpromptContainer.appendChild(topBar);

        scrollArea = document.createElement('div');
        scrollArea.className = 'moodprompt-scroll-area';
        moodpromptContainer.appendChild(scrollArea);
    }

    const mpAddBtn = topBar.querySelector('#moodprompt-add-btn');
    if (mpAddBtn) mpAddBtn.hidden = ro;
    const mpVarsBtn = topBar.querySelector('#moodprompt-vars-btn');
    if (mpVarsBtn) mpVarsBtn.hidden = ro;

    let promptList = scrollArea.querySelector('.prompt-list');
    if (!promptList) {
        promptList = document.createElement('div');
        promptList.className = 'prompt-list';
        scrollArea.appendChild(promptList);

        promptList.addEventListener('dragover', (e) => {
            e.preventDefault();
            if (window.isShareReadOnly()) return;
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            const resolved = resolveMoodpromptDropTarget(promptList, e);
            if (!resolved) {
                clearMoodpromptDropIndicator(promptList);
                return;
            }
            const { targetCard, targetId, position } = resolved;
            promptList.querySelectorAll('.prompt-card.drag-over-before, .prompt-card.drag-over-after').forEach(el => {
                el.classList.remove('drag-over-before', 'drag-over-after');
            });
            targetCard.classList.add(position === 'before' ? 'drag-over-before' : 'drag-over-after');

            let indicator = promptList.querySelector('.prompt-drop-indicator');
            if (!indicator) {
                indicator = document.createElement('div');
                indicator.className = 'prompt-drop-indicator';
            }
            indicator.dataset.targetId = String(targetId || '');
            indicator.dataset.position = position;
            if (position === 'before') {
                promptList.insertBefore(indicator, targetCard);
            } else {
                promptList.insertBefore(indicator, targetCard.nextSibling);
            }
        });
        promptList.addEventListener('dragleave', (e) => {
            if (!e.relatedTarget || !promptList.contains(e.relatedTarget)) {
                clearMoodpromptDropIndicator(promptList);
            }
        });
        promptList.addEventListener('dragend', () => {
            moodpromptDraggedId = null;
            clearMoodpromptDropIndicator(promptList);
            promptList.querySelectorAll('.prompt-card.dragging').forEach(el => el.classList.remove('dragging'));
        });
        promptList.addEventListener('drop', (e) => {
            e.preventDefault();
            if (window.isShareReadOnly()) return;
            const currentProject = projects.find(p => p.id === activeProjectId) || project;
            const transferId = e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
            const draggedId = transferId || moodpromptDraggedId || '';
            const indicator = promptList.querySelector('.prompt-drop-indicator');
            const dropTargetCard = e.target && e.target.closest ? e.target.closest('.prompt-card') : null;

            let targetId = '';
            let position = 'before';

            if (e.clientY > 0) {
                const resolved = resolveMoodpromptDropTarget(promptList, e);
                if (resolved) {
                    targetId = resolved.targetId;
                    position = resolved.position;
                }
            } else if (indicator && indicator.dataset.targetId) {
                targetId = indicator.dataset.targetId;
                position = indicator.dataset.position || 'before';
            } else if (dropTargetCard) {
                targetId = dropTargetCard.dataset.promptId;
                position = 'before';
            } else {
                const cards = promptList.querySelectorAll('.prompt-card');
                if (cards.length) {
                    targetId = cards[cards.length - 1].dataset.promptId;
                    position = 'after';
                }
            }

            clearMoodpromptDropIndicator(promptList);
            moodpromptDraggedId = null;

            if (!targetId || !draggedId) return;
            const prompts = currentProject.data.prompts;
            const oldIndex = prompts.findIndex(p => String(p.id) === String(draggedId));
            if (oldIndex < 0) return;
            if (String(prompts[oldIndex].id) === String(targetId)) {
                renderMoodpromptView(currentProject);
                return;
            }
            const [movedPrompt] = prompts.splice(oldIndex, 1);
            const newIndex = prompts.findIndex(p => String(p.id) === String(targetId));
            if (newIndex < 0) {
                prompts.push(movedPrompt);
            } else {
                const insertIndex = position === 'after' ? newIndex + 1 : newIndex;
                prompts.splice(insertIndex, 0, movedPrompt);
            }
            renderMoodpromptView(currentProject);
            saveToBrowser();
        });
    }

    const mpFilterSelect = topBar.querySelector('select.bar-input');
    if (mpFilterSelect && mpFilterSelect.value !== uiState.filterPlatform) {
        mpFilterSelect.value = uiState.filterPlatform;
    }
    const mpSearchInput = topBar.querySelector('input.bar-input');
    if (mpSearchInput && mpSearchInput.value !== uiState.searchQuery) {
        mpSearchInput.value = uiState.searchQuery;
    }

    promptList.innerHTML = '';
    const activePlatformFilter = uiState.filterPlatform;
    const normalizedQuery = uiState.searchQuery.trim().toLowerCase();
    const filteredPrompts = project.data.prompts.filter(p => {
        const matchesPlatform = activePlatformFilter === 'all' || p.platform === activePlatformFilter;
        const platformName = (platformData[p.platform] && platformData[p.platform].name || '').toLowerCase();
        const matchesSearch = !normalizedQuery ||
            (p.title || '').toLowerCase().includes(normalizedQuery) ||
            (p.text || '').toLowerCase().includes(normalizedQuery) ||
            platformName.includes(normalizedQuery) ||
            (p.tags && p.tags.some(t => String(t).toLowerCase().includes(normalizedQuery)));
        return matchesPlatform && matchesSearch;
    });

    const countBadgeEl = document.getElementById('moodprompt-count-badge');
    if (countBadgeEl) {
        countBadgeEl.textContent = `${filteredPrompts.length} prompt${filteredPrompts.length === 1 ? '' : 's'}`;
    }

    filteredPrompts.forEach((prompt, index) => {
        if (!prompt.id) prompt.id = generatePromptId();
        promptList.appendChild(createPromptCard(project, prompt, index));
    });

    if (!filteredPrompts.length) {
        const empty = document.createElement('div');
        empty.id = 'moodprompt-empty-guide';
        empty.className = 'board-empty-guide';
        const title = document.createElement('p');
        title.className = 'board-empty-title';
        const detail = document.createElement('p');
        if (!project.data.prompts.length) {
            title.textContent = 'No prompts yet';
            detail.textContent = ro ? 'No prompt cards yet.' : 'Add a prompt card to write and organize a generation prompt.';
            empty.append(title, detail);
            if (!ro) {
                const addBtn = document.createElement('button');
                addBtn.id = 'moodprompt-empty-add';
                addBtn.type = 'button';
                addBtn.textContent = 'Add a prompt';
                addBtn.onclick = () => {
                    const currentProject = projects.find(p => p.id === activeProjectId) || project;
                    currentProject.data.prompts.push({ id: generatePromptId(), title: 'New Prompt', platform: 'midjourney', mediaType: 'image', image1: null, image2: null, text: '', tags: [] });
                    renderMoodpromptView(currentProject);
                    saveToBrowser();
                };
                empty.append(addBtn);
            }
        } else {
            title.textContent = 'No prompts match';
            detail.textContent = 'Nothing matches this provider or tag search.';
            empty.append(title, detail);
        }
        promptList.appendChild(empty);
    }
}

function createPromptCard(project, prompt, index) {
    const ro = window.isShareReadOnly();
    const card = document.createElement('div');
    card.className = 'prompt-card';
    card.draggable = !ro;
    card.dataset.promptId = String(prompt.id);

    let dragBlockedByControl = false;
    const isInteractiveDragBlock = (target) => {
        if (!(target instanceof Element)) return false;
        return !!target.closest('textarea, input, select, button, .image-upload-slot, .prompt-tag');
    };
    if (!ro) {
        card.addEventListener('mousedown', (e) => {
            if (isInteractiveDragBlock(e.target)) {
                dragBlockedByControl = true;
                card.draggable = false;
            } else {
                dragBlockedByControl = false;
                card.draggable = true;
            }
        });
        card.addEventListener('mouseup', () => {
            dragBlockedByControl = false;
            card.draggable = true;
        });
        card.addEventListener('mouseleave', () => {
            if (!card.classList.contains('dragging')) {
                dragBlockedByControl = false;
                card.draggable = true;
            }
        });
        card.addEventListener('dragstart', (e) => {
            if (dragBlockedByControl || isInteractiveDragBlock(e.target)) {
                e.preventDefault();
                return;
            }
            moodpromptDraggedId = String(prompt.id);
            if (e.dataTransfer) {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', String(prompt.id));
            }
            card.classList.add('dragging');
        });
        card.addEventListener('dragend', () => {
            moodpromptDraggedId = null;
            dragBlockedByControl = false;
            card.draggable = true;
            card.classList.remove('dragging');
            clearMoodpromptDropIndicator(card.parentElement);
        });
    }

    const header = document.createElement('div');
    header.className = 'prompt-header';
    const titleContainer = document.createElement('div');
    titleContainer.style.display = 'flex';
    titleContainer.style.alignItems = 'center';
    titleContainer.style.width = '100%';
    titleContainer.style.minWidth = '0';

    const dragHandle = document.createElement('span');
    dragHandle.className = 'prompt-drag-handle';
    dragHandle.title = 'Drag to reorder';
    dragHandle.setAttribute('aria-hidden', 'true');
    dragHandle.hidden = ro;
    dragHandle.innerHTML = `<iconify-icon icon="lucide:grip-vertical" width="16" height="16"></iconify-icon>`;

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'tab-add-btn prompt-collapse-btn';

    const numberSpan = document.createElement('span');
    numberSpan.className = 'prompt-number';
    numberSpan.textContent = `${index + 1}.`;
    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    titleInput.className = 'prompt-title-input';
    titleInput.value = prompt.title;
    titleInput.readOnly = ro;
    const rememberTitle = (e) => {
        if (ro) return;
        prompt.title = e.target.value;
        scheduleAutoSave();
    };
    titleInput.addEventListener('input', rememberTitle);
    titleInput.addEventListener('change', rememberTitle);
    titleContainer.append(dragHandle, collapseBtn, numberSpan, titleInput);
    const controls = document.createElement('div');
    controls.className = 'prompt-controls';
    const platformSelectWrapper = document.createElement('div');
    platformSelectWrapper.className = 'platform-select-wrapper';
    const platformSelect = document.createElement('select');
    platformSelect.className = 'platform-select';
    platformSelect.disabled = ro;
    Object.keys(platformData).forEach(key => {
        const option = document.createElement('option');
        option.value = key;
        option.textContent = platformData[key].name;
        if (key === prompt.platform) option.selected = true;
        platformSelect.appendChild(option);
    });
    const updateIcon = () => { if (platformData[platformSelect.value]) { platformSelectWrapper.style.setProperty('--icon-url', `url('data:image/svg+xml;utf8,${encodeURIComponent(platformData[platformSelect.value].icon)}')`); } };
    updateIcon();
    platformSelect.onchange = (e) => { if (ro) return; prompt.platform = e.target.value; updateIcon(); scheduleAutoSave(); };
    platformSelectWrapper.appendChild(platformSelect);
    const mediaToggle = document.createElement('div');
    mediaToggle.className = 'media-type-toggle';
    const imgBtn = document.createElement('button');
    imgBtn.textContent = 'Image';
    imgBtn.className = `media-type-btn ${prompt.mediaType === 'image' ? 'active' : ''}`;
    imgBtn.disabled = ro;
    const vidBtn = document.createElement('button');
    vidBtn.textContent = 'Video';
    vidBtn.className = `media-type-btn ${prompt.mediaType === 'video' ? 'active' : ''}`;
    vidBtn.disabled = ro;
    mediaToggle.append(imgBtn, vidBtn);
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'tab-add-btn prompt-delete-btn';
    deleteBtn.title = 'Delete Prompt';
    deleteBtn.hidden = ro;
    deleteBtn.innerHTML = `<iconify-icon icon="lucide:trash-2" width="18" height="18"></iconify-icon>`;
    deleteBtn.onclick = () => {
        if (ro) return;
        const promptLabel = (prompt.title || 'Untitled Prompt').trim();
        openConfirmationModal({
            title: 'Delete Prompt?',
            message: `Are you sure you want to delete "${promptLabel}"? This action cannot be undone.`,
            confirmLabel: 'Yes, Delete',
            onConfirm: () => {
                const currentProject = projects.find(p => p.id === activeProjectId) || project;
                const idx = currentProject.data.prompts.indexOf(prompt);
                if (idx < 0) return;
                currentProject.data.prompts.splice(idx, 1);
                renderMoodpromptView(currentProject);
                scheduleAutoSave();
            }
        });
    };
    
    const previousBtn = document.createElement('button');
    previousBtn.type = 'button';
    previousBtn.className = 'prompt-previous-btn';
    previousBtn.textContent = 'Previous';
    previousBtn.title = 'Put back the previous prompt text';
    previousBtn.hidden = ro || prompt.previous == null;

    const duplicateBtn = document.createElement('button');
    duplicateBtn.type = 'button';
    duplicateBtn.className = 'tab-add-btn prompt-duplicate-btn';
    duplicateBtn.title = 'Duplicate Prompt';
    duplicateBtn.hidden = ro;
    duplicateBtn.innerHTML = `<iconify-icon icon="lucide:copy-plus" width="18" height="18"></iconify-icon>`;
    duplicateBtn.onclick = () => {
        if (ro) return;
        const currentProject = projects.find(p => p.id === activeProjectId) || project;
        const cloned = JSON.parse(JSON.stringify(prompt));
        cloned.id = generatePromptId();
        cloned.title = prompt.title ? `${prompt.title} (Copy)` : 'Copy';
        const targetIdx = currentProject.data.prompts.indexOf(prompt);
        if (targetIdx !== -1) {
            currentProject.data.prompts.splice(targetIdx + 1, 0, cloned);
        } else {
            currentProject.data.prompts.push(cloned);
        }
        renderMoodpromptView(currentProject);
        scheduleAutoSave();
    };

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'tab-add-btn prompt-copy-btn';
    copyBtn.title = 'Copy Prompt';
    copyBtn.innerHTML = `<iconify-icon icon="lucide:copy" width="18" height="18"></iconify-icon>`;
    copyBtn.onclick = async () => {
        const finalPrompt = resolveVariables(prompt.text, project);
        const markCopied = () => {
            document.querySelectorAll('.prompt-copied').forEach((node) => node.remove());
            const tag = document.createElement('span');
            tag.className = 'prompt-copied';
            tag.textContent = 'Copied';
            copyBtn.appendChild(tag);
        };
        const ok = await copyTextToClipboardSafe(finalPrompt);
        if (ok) {
            markCopied();
            showToast('Copied to clipboard!');
        } else {
            document.querySelectorAll('.prompt-copied').forEach((node) => node.remove());
            showToast('Failed to copy prompt to clipboard.', 'error');
        }
    };
    
    const body = document.createElement('div');
    body.className = 'prompt-body';
    const imagesContainer = document.createElement('div');
    imagesContainer.className = 'prompt-images';
    const imgSlot1 = createImageSlot(project, prompt, 1);
    const imgSlot2 = createImageSlot(project, prompt, 2);
    imagesContainer.append(imgSlot1, imgSlot2);
    const promptText = document.createElement('textarea');
    promptText.className = 'prompt-text-area';
    promptText.placeholder = ro ? '' : 'Enter your AI prompt here...';
    promptText.value = prompt.text;
    promptText.style.height = '150px';
    promptText.readOnly = ro;
    
    const textWrapper = document.createElement('div');
    textWrapper.style.position = 'relative';
    textWrapper.style.flexGrow = '1';
    textWrapper.style.display = 'flex';
    textWrapper.style.flexDirection = 'column';
    
    const expandBtn = document.createElement('button');
    expandBtn.className = 'tab-add-btn';
    expandBtn.style.position = 'absolute';
    expandBtn.style.bottom = '10px';
    expandBtn.style.right = '10px';
    expandBtn.style.background = 'rgba(0,0,0,0.6)';
    expandBtn.style.backdropFilter = 'blur(4px)';
    expandBtn.style.WebkitBackdropFilter = 'blur(4px)';
    expandBtn.style.padding = '4px 6px';
    expandBtn.title = 'Expand/Collapse';
    expandBtn.innerHTML = `<iconify-icon icon="lucide:maximize-2" width="16" height="16"></iconify-icon>`;
    
    let isExpanded = false;
    expandBtn.onclick = () => {
        isExpanded = !isExpanded;
        if (isExpanded) {
            promptText.style.height = 'auto';
            promptText.style.height = promptText.scrollHeight + 'px';
            expandBtn.innerHTML = `<iconify-icon icon="lucide:minimize-2" width="16" height="16"></iconify-icon>`;
        } else {
            promptText.style.height = '150px';
            expandBtn.innerHTML = `<iconify-icon icon="lucide:maximize-2" width="16" height="16"></iconify-icon>`;
        }
    };
    
    let sessionText = prompt.text || '';
    promptText.addEventListener('focus', () => {
        sessionText = prompt.text || '';
    });
    promptText.oninput = (e) => {
        if (ro) return;
        prompt.text = e.target.value;
        scheduleAutoSave();
        if (isExpanded) {
            promptText.style.height = 'auto';
            promptText.style.height = promptText.scrollHeight + 'px';
        }
    };
    promptText.addEventListener('blur', () => {
        if (ro) return;
        const next = promptText.value;
        if (next === sessionText) return;
        prompt.previous = sessionText;
        sessionText = next;
        previousBtn.hidden = false;
        scheduleAutoSave();
    });
    const counterBadge = document.createElement('div');
    counterBadge.className = 'prompt-counter-badge';
    const updateCounter = () => {
        const text = promptText.value || '';
        const chars = text.length;
        const words = text.trim() ? text.trim().split(/\s+/).length : 0;
        counterBadge.textContent = `${chars} chars · ${words} words`;
    };
    updateCounter();
    promptText.addEventListener('input', updateCounter);

    previousBtn.onclick = () => {
        if (ro || prompt.previous == null) return;
        const current = prompt.text || '';
        prompt.text = prompt.previous;
        prompt.previous = current;
        sessionText = prompt.text || '';
        promptText.value = prompt.text || '';
        previousBtn.hidden = false;
        updateCounter();
        scheduleAutoSave();
    };

    textWrapper.append(promptText, counterBadge, expandBtn);
    const setMediaType = (type, persist) => {
        if (ro && persist) return;
        prompt.mediaType = type;
        imgBtn.classList.toggle('active', type === 'image');
        vidBtn.classList.toggle('active', type === 'video');
        imgSlot2.style.display = 'flex';
        if (persist) scheduleAutoSave();
    };
    imgBtn.onclick = () => setMediaType('image', true);
    vidBtn.onclick = () => setMediaType('video', true);
    setMediaType(prompt.mediaType, false);
    const tagsWrapper = document.createElement('div');
    tagsWrapper.className = 'prompt-tags-wrapper';
    
    const tagsList = document.createElement('div');
    tagsList.className = 'prompt-tags-list';
    
    const renderTags = () => {
        tagsList.innerHTML = '';
        const tags = prompt.tags || [];
        tags.forEach((tag, tIndex) => {
            const tagEl = document.createElement('span');
            tagEl.className = 'prompt-tag';
            tagEl.textContent = tag;
            const colors = getTagColor(tag);
            tagEl.style.background = colors.bg;
            tagEl.style.borderColor = colors.border;
            if (!ro) {
                const removeBtn = document.createElement('iconify-icon');
                removeBtn.setAttribute('icon', 'lucide:x');
                removeBtn.style.cursor = 'pointer';
                removeBtn.onclick = () => {
                    prompt.tags.splice(tIndex, 1);
                    scheduleAutoSave();
                    renderTags();
                    updateTagsDatalist(project);
                };
                tagEl.appendChild(removeBtn);
            }
            tagsList.appendChild(tagEl);
        });
    };
    renderTags();
    
    const tagInput = document.createElement('input');
    tagInput.type = 'text';
    tagInput.className = 'prompt-tag-input';
    tagInput.placeholder = 'Add tag... (comma separated)';
    tagInput.setAttribute('list', 'moodprompt-tags-list');
    tagInput.hidden = ro;
    tagInput.oninput = (e) => {
        if (ro) return;
        if (e.target.value.includes(',')) {
            const newTags = e.target.value.split(',').map(t => t.trim()).filter(t => t);
            e.target.value = '';
            if (addUniquePromptTags(prompt, newTags)) {
                scheduleAutoSave();
                renderTags();
                updateTagsDatalist(project);
            }
        }
    };
    tagInput.onkeydown = (e) => {
        if (ro) return;
        if (e.key === 'Enter') {
            e.preventDefault();
            if (e.isComposing || e.keyCode === 229) return;
            const val = e.target.value.trim();
            e.target.value = '';
            if (val && addUniquePromptTags(prompt, [val])) {
                scheduleAutoSave();
                renderTags();
                updateTagsDatalist(project);
            }
        }
    };
    
    tagsWrapper.append(tagsList, tagInput);

    controls.append(platformSelectWrapper, mediaToggle, previousBtn, duplicateBtn, copyBtn, deleteBtn);
    header.append(titleContainer, controls);

    body.style.flexDirection = 'column';
    const contentRow = document.createElement('div');
    contentRow.className = 'prompt-content-row';
    contentRow.append(imagesContainer, textWrapper);
    
    body.append(contentRow, tagsWrapper);

    const applyCollapsedState = () => {
        const isCollapsed = !!prompt.collapsed;
        card.classList.toggle('collapsed', isCollapsed);
        card.dataset.collapsed = isCollapsed ? 'true' : 'false';
        body.hidden = isCollapsed;
        body.style.display = isCollapsed ? 'none' : 'flex';
        collapseBtn.title = isCollapsed ? 'Expand card' : 'Collapse card';
        collapseBtn.setAttribute('aria-label', isCollapsed ? 'Expand card' : 'Collapse card');
        collapseBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
        collapseBtn.innerHTML = `<iconify-icon icon="${isCollapsed ? 'lucide:chevron-right' : 'lucide:chevron-down'}" width="18" height="18"></iconify-icon>`;
    };
    const toggleCollapsed = () => {
        prompt.collapsed = !prompt.collapsed;
        applyCollapsedState();
        saveToBrowser();
    };
    collapseBtn.onclick = (e) => {
        e.stopPropagation();
        toggleCollapsed();
    };
    header.addEventListener('click', (e) => {
        if (e.target.closest('input, select, button, textarea, .media-type-toggle, .platform-select-wrapper, .prompt-drag-handle')) return;
        toggleCollapsed();
    });
    applyCollapsedState();

    card.append(header, body);
    return card;
}

function createImageSlot(project, prompt, slotNumber) {
    const ro = window.isShareReadOnly();
    const slot = document.createElement('div');
    slot.className = 'image-upload-slot';
    const prop = `image${slotNumber}`;
    const resolvedImg = (typeof prompt[prop] === 'string' && globalImageCache[prompt[prop]])
        ? globalImageCache[prompt[prop]]
        : prompt[prop];
    const hasValidImg = _isSafeInlineImageDataUrl(resolvedImg);
    if (hasValidImg) {
        const safeImgSrc = resolvedImg.trim();
        const img = document.createElement('img');
        img.alt = prompt.title ? `Image for ${prompt.title}` : `Slot ${slotNumber} image`;
        img.dataset.src = safeImgSrc;
        img.className = 'lazy-load';
        imageLazyObserver.observe(img);
        slot.appendChild(img);
        
        const zoomBtn = document.createElement('div');
        zoomBtn.className = 'slot-action-btn zoom-btn';
        zoomBtn.title = 'Zoom';
        zoomBtn.innerHTML = '<iconify-icon icon="lucide:zoom-in"></iconify-icon>';
        zoomBtn.onclick = (e) => { e.stopPropagation(); openLightbox(safeImgSrc); };
        
        const replaceBtn = document.createElement('div');
        replaceBtn.className = 'slot-action-btn replace-btn';
        replaceBtn.title = 'Replace Image';
        replaceBtn.hidden = ro;
        replaceBtn.innerHTML = '<iconify-icon icon="lucide:refresh-cw"></iconify-icon>';
        replaceBtn.onclick = (e) => {
            e.stopPropagation();
            if (ro) return;
            choosePromptImage((dataUrl) => {
                prompt[prop] = dataUrl;
                renderMoodpromptView(project);
                saveToBrowser();
            });
        };

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'slot-action-btn remove-btn';
        removeBtn.title = 'Remove Image';
        removeBtn.setAttribute('aria-label', 'Remove Image');
        removeBtn.hidden = ro;
        removeBtn.innerHTML = '<iconify-icon icon="lucide:trash-2"></iconify-icon>';
        removeBtn.onclick = (e) => {
            e.stopPropagation();
            e.preventDefault();
            if (ro) return;
            prompt[prop] = null;
            renderMoodpromptView(project);
            saveToBrowser();
        };
        
        slot.appendChild(zoomBtn);
        slot.appendChild(replaceBtn);
        slot.appendChild(removeBtn);
    } else {
        const placeholder = document.createElement('div');
        placeholder.className = 'placeholder';
        placeholder.textContent = ro ? `Image ${slotNumber}` : `+ Add Image ${slotNumber}`;
        slot.appendChild(placeholder);
    }
    slot.onclick = (e) => {
        if (e.target.closest('.slot-action-btn')) return;
        if (ro) {
            if (hasValidImg) openLightbox(resolvedImg.trim());
            return;
        }
        choosePromptImage((dataUrl) => {
            prompt[prop] = dataUrl;
            renderMoodpromptView(project);
            saveToBrowser();
        });
    };

    // Drag & Drop
    slot.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (ro) return;
        slot.classList.add('drag-over');
    });

    slot.addEventListener('dragleave', (e) => {
        e.preventDefault();
        e.stopPropagation();
        slot.classList.remove('drag-over');
    });

    slot.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        slot.classList.remove('drag-over');
        if (ro) return;
        const file = e.dataTransfer.files[0];
        handleImageFile(file, (dataUrl) => {
            prompt[prop] = dataUrl;
            renderMoodpromptView(project);
            saveToBrowser();
        });
    });

    return slot;
}

function choosePromptImage(onData) {
    if (!promptImageInput) return;
    promptImageInput.value = '';
    promptImageInput.onchange = (ev) => {
        const file = ev.target.files && ev.target.files[0];
        promptImageInput.value = '';
        promptImageInput.onchange = null;
        handleImageFile(file, onData);
    };
    promptImageInput.click();
}

function renderMobileTabsPopup() {
    if (!mobileTabsPopup) return;
    mobileTabsPopup.innerHTML = '';
    if (projects.length === 0) {
        mobileTabsPopup.innerHTML = '<div class="mobile-tab-item" style="justify-content: center; color: var(--text-color-light);">No boards open.</div>';
    }

    projects.forEach(project => {
        const item = document.createElement('div');
        item.className = 'mobile-tab-item';
        item.classList.toggle('active', project.id === activeProjectId);
        item.dataset.type = project.type;

        const iconName = project.type === 'moodinfinite' ? 'lucide:image'
            : project.type === 'storyflow' ? 'lucide:clapperboard'
            : project.type === 'moodgantt' ? 'lucide:gantt-chart'
            : 'lucide:pen-tool';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'mobile-tab-name';
        nameSpan.textContent = project.name;

        const iconSpan = document.createElement('span');
        iconSpan.className = 'mobile-tab-icon';
        iconSpan.innerHTML = `<iconify-icon icon="${iconName}" width="16" height="16"></iconify-icon>`;

        const dupBtn = document.createElement('button');
        dupBtn.type = 'button';
        dupBtn.className = 'mobile-tab-dup-btn';
        dupBtn.title = 'Duplicate';
        dupBtn.setAttribute('aria-label', 'Duplicate');
        dupBtn.innerHTML = '<iconify-icon icon="lucide:copy-plus" width="16" height="16"></iconify-icon>';
        dupBtn.onclick = (e) => {
            e.stopPropagation();
            duplicateProject(project.id);
            renderMobileTabsPopup();
            mobileTabsPopup.style.display = 'block';
        };

        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'tab-close-btn';
        deleteBtn.innerHTML = '&times;';
        deleteBtn.onclick = (e) => {
            e.stopPropagation();
            closeTab(project.id, e);
            renderMobileTabsPopup();
        };

        item.appendChild(iconSpan);
        item.appendChild(nameSpan);
        item.appendChild(dupBtn);
        item.appendChild(deleteBtn);

        item.onclick = () => {
            switchTab(project.id);
            toggleMobileTabsPopup();
        };
        mobileTabsPopup.appendChild(item);
    });
}

function toggleMobileTabsPopup() {
    if (!mobileTabsPopup) return;
    const isVisible = mobileTabsPopup.style.display === 'block';
    if (isVisible) {
        mobileTabsPopup.style.display = 'none';
    } else {
        renderMobileTabsPopup(); // Re-render every time it opens
        mobileTabsPopup.style.display = 'block';
    }
}

// Initial event listeners moved to setupEventListeners()

const canvas = document.getElementById('moodboard-canvas');
window.canvas = canvas;
const ctx = canvas.getContext('2d');
window.ctx = ctx;
const imageInput = document.getElementById('image-input');
const videoInput = document.getElementById('video-input');
const projectInput = document.getElementById('project-input');
const addImageBtn = document.getElementById('add-image-btn');
const addVideoBtn = document.getElementById('add-video-btn');
const videoPlayAllBtn = document.getElementById('video-play-all-btn');
const videoPauseAllBtn = document.getElementById('video-pause-all-btn');
const videoToolsContainer = document.getElementById('video-tools-container');
const videoPlayPauseBtn = document.getElementById('video-play-pause-btn');
const videoMuteBtn = document.getElementById('video-mute-btn');
const imageCaptionContainer = document.getElementById('image-caption-container');
const imageCaptionInput = document.getElementById('image-caption-input');
if (imageCaptionInput) {
    let captionEditOpen = false;
    imageCaptionInput.addEventListener('focus', () => {
        captionEditOpen = false;
    });
    imageCaptionInput.addEventListener('input', () => {
        if (selectedItems.length !== 1 || selectedItems[0].type !== 'image') return;
        if (!captionEditOpen) {
            saveStateForUndo();
            captionEditOpen = true;
        }
        selectedItems[0].caption = imageCaptionInput.value;
        selectedItems[0]._isDirty = true;
        scheduleAutoSave();
        requestUpdate();
    });
    imageCaptionInput.addEventListener('change', () => {
        if (selectedItems.length !== 1 || selectedItems[0].type !== 'image') return;
        saveStateForUndo();
        captionEditOpen = false;
    });
}
const addTextBtn = document.getElementById('add-text-btn');
const addCommentBtn = document.getElementById('add-comment-btn');
const addArrowBtn = document.getElementById('add-arrow-btn');
const addBoxBtn = document.getElementById('add-box-btn');
const addCircleBtn = document.getElementById('add-circle-btn');
const addMeasureBtn = document.getElementById('add-measure-btn');
const addGridBtn = document.getElementById('add-grid-btn');
const addTextListBtn = document.getElementById('add-text-list-btn') || document.getElementById('add-textList-btn');
const addCounterBtn = document.getElementById('add-counter-btn');
const drawBtn = document.getElementById('draw-btn');
const alignBtn = document.getElementById('align-btn');
const contextMenu = document.getElementById('context-menu');
const tabContextMenu = document.getElementById('tab-context-menu');
const sfContextMenu = document.getElementById('storyflow-context-menu');
const ganttContextMenu = document.getElementById('gantt-context-menu');
const showGridToggle = document.getElementById('show-grid-toggle');
const snapGridToggle = document.getElementById('snap-grid-toggle');
const dropShadowToggle = document.getElementById('drop-shadow-toggle');
const showNotificationsToggle = document.getElementById('show-notifications-toggle');
const gridSizeSlider = document.getElementById('grid-size-slider');
const gridSizeValue = document.getElementById('grid-size-value');
const gridOpacitySlider = document.getElementById('grid-opacity-slider');
const gridOpacityValue = document.getElementById('grid-opacity-value');
const deleteItemBtn = document.getElementById('delete-item-btn');
const savePngBtn = document.getElementById('save-png-btn');
const printBtn = document.getElementById('print-btn');
const saveProjectBtn = document.getElementById('save-project-btn');
const loadProjectBtn = document.getElementById('load-project-btn');
const bgColorPicker = document.getElementById('bg-color-picker');
const accentColorPicker = document.getElementById('accent-color-picker');
const gridColorPicker = document.getElementById('grid-color-picker');
const toolbarAccentColorPicker = document.getElementById('toolbar-accent-color-picker');
const textEditor = document.getElementById('text-editor');
const itemColorToolContainer = document.getElementById('item-color-tool-container');
const itemColorPicker = document.getElementById('item-color-picker');
const selectionToolbar = document.getElementById('selection-toolbar');
const toggleBoxStyleBtn = document.getElementById('toggle-box-style-btn');
const scaleBtn = document.getElementById('scale-btn');
const rotateBtn = document.getElementById('rotate-btn');
const resetTransformBtn = document.getElementById('reset-transform-btn');
const flipHorizontalBtn = document.getElementById('flip-horizontal-btn');
const flipVerticalBtn = document.getElementById('flip-vertical-btn');
const pinBtn = document.getElementById('pin-btn');
const duplicateSelectionBtn = document.getElementById('duplicate-selection-btn');
const exportSelectionPngBtn = document.getElementById('export-selection-png-btn');
const contextExportSelectionBtn = document.getElementById('context-export-selection-btn');
const deleteSelectionBtn = document.getElementById('delete-selection-btn');
const bringFrontBtn = document.getElementById('bring-front-btn');
const sendBackBtn = document.getElementById('send-back-btn');
const confirmationModalOverlay = document.getElementById('confirmation-modal-overlay');
const confirmNewBtn = document.getElementById('confirm-new-btn');
const cancelNewBtn = document.getElementById('cancel-new-btn');
const opacitySliderContainer = document.getElementById('opacity-slider-container');
const opacitySeparator = document.getElementById('opacity-separator');
const itemOpacitySlider = document.getElementById('item-opacity-slider');
const itemOpacityValue = document.getElementById('item-opacity-value');
const paletteBtn = document.getElementById('palette-btn');
const palettePanel = document.getElementById('palette-panel');
function syncPaletteButton() {
    if (!paletteBtn) return;
    paletteBtn.setAttribute('aria-haspopup', 'true');
    const open = !!(palettePanel && palettePanel.classList.contains('open'));
    paletteBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
}
function closePalettePopup(returnFocus) {
    if (!palettePanel) return;
    const wasOpen = palettePanel.classList.contains('open');
    palettePanel.classList.remove('open');
    syncPaletteButton();
    if (wasOpen && returnFocus && paletteBtn) paletteBtn.focus();
}
function markPaletteOpen() {
    if (!palettePanel) return;
    palettePanel.classList.add('open');
    syncPaletteButton();
}
syncPaletteButton();
const newBoardPanel = document.getElementById('new-board-panel');
function syncNewBoardButton() {
    if (!addMoodinfiniteTabBtn) return;
    addMoodinfiniteTabBtn.setAttribute('aria-haspopup', 'menu');
    const open = !!(newBoardPanel && newBoardPanel.classList.contains('open'));
    addMoodinfiniteTabBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
}
function closeNewBoardPanel(returnFocus) {
    if (!newBoardPanel) return;
    const wasOpen = newBoardPanel.classList.contains('open');
    newBoardPanel.classList.remove('open');
    syncNewBoardButton();
    if (wasOpen && returnFocus && addMoodinfiniteTabBtn) addMoodinfiniteTabBtn.focus();
}
function markNewBoardPanelOpen() {
    if (!newBoardPanel) return;
    newBoardPanel.classList.add('open');
    syncNewBoardButton();
}
function positionNewBoardPanel() {
    if (!addMoodinfiniteTabBtn || !newBoardPanel) return;
    const buttonRect = addMoodinfiniteTabBtn.getBoundingClientRect();
    const screenPadding = 8;
    const topPos = Math.max(screenPadding, Math.round(buttonRect.bottom + 8));
    const bottomReserve = window.innerWidth <= 768
        ? (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bottom-toolbar-height')) || 66) + 24
        : screenPadding;
    const maxPanelHeight = Math.max(120, Math.floor(window.innerHeight - topPos - bottomReserve));
    newBoardPanel.style.maxHeight = `${maxPanelHeight}px`;
    newBoardPanel.style.overflowY = 'auto';
    newBoardPanel.style.top = `${topPos}px`;
    newBoardPanel.style.left = `0px`;
    const panelWidth = newBoardPanel.offsetWidth;
    const newLeft = Math.max(screenPadding, Math.min(buttonRect.left, window.innerWidth - panelWidth - screenPadding));
    newBoardPanel.style.left = `${newLeft}px`;
}
function openNewBoardPanel({ focusFirst = true } = {}) {
    if (!addMoodinfiniteTabBtn || !newBoardPanel) return;
    closePalettePopup(false);
    if (contextMenu) contextMenu.style.display = 'none';
    if (tabContextMenu) tabContextMenu.style.display = 'none';
    if (sfContextMenu) sfContextMenu.style.display = 'none';
    if (iconPickerPanel) iconPickerPanel.style.display = 'none';
    markNewBoardPanelOpen();
    positionNewBoardPanel();
    if (focusFirst) {
        const firstItem = newBoardPanel.querySelector('[role="menuitem"]');
        if (firstItem) firstItem.focus();
    }
}
syncNewBoardButton();
const eyedropperBtn = document.getElementById('eyedropper-btn');
const groupBtn = document.getElementById('group-btn');
const groupOrderedBtn = document.getElementById('group-ordered-btn');
const connectBtn = document.getElementById('connect-btn');
const ungroupBtn = document.getElementById('ungroup-btn');
const textToolsContainer = document.getElementById('text-tools-container');
const iconToolsContainer = document.getElementById('icon-tools-container');
const commentIconBtn = document.getElementById('comment-icon-btn');
const iconPickerPanel = document.getElementById('icon-picker-panel');
const gridToolsContainer = document.getElementById('grid-tools-container');
const measureToolsContainer = document.getElementById('measure-tools-container');
const gridRowsInput = document.getElementById('grid-rows-input');
const gridColsInput = document.getElementById('grid-cols-input');
const measureUnitSelect = document.getElementById('measure-unit-select');
const fontFamilySelect = document.getElementById('font-family-select');
const textAlignLeftBtn = document.getElementById('text-align-left-btn');
const textAlignCenterBtn = document.getElementById('text-align-center-btn');
const textAlignRightBtn = document.getElementById('text-align-right-btn');
const textStyleBoldBtn = document.getElementById('text-style-bold-btn');
const textStyleItalicBtn = document.getElementById('text-style-italic-btn');
const openHelpBtn = document.getElementById('open-help-btn');
const helpModalOverlay = document.getElementById('help-modal-overlay');
const closeHelpBtn = document.getElementById('close-help-btn');
const selectToolBtn = document.getElementById('select-tool-btn');
const downloadImageBtn = document.getElementById('download-image-btn');
const contextConnectBtn = document.getElementById('context-connect-btn');
const downloadSeparator = document.getElementById('download-separator');
const addLinkBtn = document.getElementById('add-link-btn');
const inputModalOverlay = document.getElementById('input-modal-overlay');
const inputModalTitle = document.getElementById('input-modal-title');
const linkUrlInput = document.getElementById('link-url-input');
const linkTitleInput = document.getElementById('link-title-input');
const cancelInputBtn = document.getElementById('cancel-input-btn');
const confirmInputBtn = document.getElementById('confirm-input-btn');
const linkToolsContainer = document.getElementById('link-tools-container');
const editLinkBtn = document.getElementById('edit-link-btn');
const openLinkBtn = document.getElementById('open-link-btn');
const mobileContextBtn = document.getElementById('mobile-context-btn');
const noteEditorOverlay = document.getElementById('note-editor-overlay');
const noteTitleInput = document.getElementById('note-title-input');
const noteBodyInput = document.getElementById('note-body-input');
const cancelNoteBtn = document.getElementById('cancel-note-btn');
const confirmNoteBtn = document.getElementById('confirm-note-btn');
const noteFmtBtns = document.querySelectorAll('.note-fmt-btn');
const noteBgColorInput = document.getElementById('note-bg-color-input');
const noteBgColorWrapper = document.getElementById('note-bg-color-wrapper');
const centerSelectedBtn = document.getElementById('center-selected-btn');
const gridCellOverlay = document.getElementById('grid-cell-overlay');
const gridCellImageInput = document.getElementById('grid-cell-image-input');
const flowNodeOverlay = document.getElementById('flow-node-overlay');
const textlistOverlay = document.getElementById('textlist-overlay');
const textlistAddTitleBtn = document.getElementById('textlist-add-title-btn');
const textlistTitleForm = document.getElementById('textlist-title-form');
const textlistTitleInput = document.getElementById('textlist-title-input');
const textlistAddBtn = document.getElementById('textlist-add-btn');
const textlistQuickAddForm = document.getElementById('textlist-quick-add-form');
const textlistQuickAddInput = document.getElementById('textlist-quick-add-input');
const textlistInlineEditForm = document.getElementById('textlist-inline-edit-form');
const textlistInlineEditInput = document.getElementById('textlist-inline-edit-input');
const textlistToolsContainer = document.getElementById('textlist-tools-container');
const connectorToolsContainer = document.getElementById('connector-tools-container');
const connectorLabelInput = document.getElementById('connector-label-input');
const connectorArrowBtn = document.getElementById('connector-arrow-btn');
const boxShapeContainer = document.getElementById('box-shape-container');

let cameraOffset = { x: 0, y: 0 }, cameraZoom = 1;
let items = [], selectedItems = [];
let genMetaQuery = '';
let genMetaField = 'all';
let genMetaPanelItemId = null;
let genMetaReturnFocus = null;
let genShareReturnFocus = null;
let globalImageCache = {}; // Cache for image source data
let globalVideoCache = {}; // Cache for video files (Blobs or URLs)
let _webpBlobCache = {};   // In-memory cache for WebP compressed blobs: imageId -> WebP Blob
window.globalImageCache = globalImageCache;
window.globalVideoCache = globalVideoCache;
window._webpBlobCache = _webpBlobCache;
try {
    Object.defineProperty(window, 'cameraZoom', {
        get() { return cameraZoom; },
        set(v) { cameraZoom = v; if (typeof syncCanvasChrome === 'function') syncCanvasChrome(); },
        configurable: true,
    });
} catch (_) {}
let historyStack, historyIndex;

const MAX_ZOOM = 5, MIN_ZOOM = 0.1, SCROLL_SENSITIVITY = 0.0005;
let isDragging = false, dragStart = { x: 0, y: 0 };
let isRearrangingList = false, rearrangingListObj = null, rearrangingItemIndex = -1;
let clipboard = [];
let internalClipboardTimestamp = 0;
let isMovingItems = false, moveStart = { x: 0, y: 0 };
let currentTool = null, isDrawing = false;
let _pickingForElement = null; // 'color' or 'bgColor'
let defaultCanvasBg = '#121110', defaultAccent = '#D4A359', defaultGridColor = '#F4F1EA';
const COLORABLE_ITEM_TYPES = ['box', 'circle', 'text', 'measure', 'comment', 'link', 'textList', 'connector', 'arrow', 'stroke', 'counter'];
let _activeConfirmCallback = null;
let canvasBackgroundColor = defaultCanvasBg, accentColor = defaultAccent, gridColor = defaultGridColor;
let isConnectionMode = false;
let connectionSourceItem = null;
let activeGizmo = null, isTransforming = false, isTransformingArrow = false;
let transformingHandle = null, transformStart = { x: 0, y: 0 }, originalItemState = null;
let hoveredGizmo = null, hoveredArrowHandle = null;
let isSelectingBox = false, selectionBox = { startX: 0, startY: 0, endX: 0, endY: 0 };
let currentlyEditingText = null;
let hoveredItem = null;
let hoveredGridCell = null;
let dragOverGridCell = null;
let pendingGridCellTarget = null;
let isPointerOnGridOverlay = false;
let isTouchGridCellActive = false;
let touchGridTapCandidate = null;
let touchMoveStartScreen = null;
function clearGridCellHover() {
    hoveredGridCell = null;
    isTouchGridCellActive = false;
    isPointerOnGridOverlay = false;
}
let hoveredFlowNode = null;
let isPointerOnFlowOverlay = false;
let hoveredTextList = null;
let hoveredListControl = null;
let isPointerOnTextListOverlay = false;
let activeQuickAddList = null;
let activeQuickAddMode = 'item'; // 'item' | 'title'
let activeInlineListEdit = null;
let isDraggingConnector = false, tempConnector = null, hoveredPort = null, hoveredConnector = null;
let showGrid = true, snapToGrid = true, showDropShadow = true, showNotifications = true;
let gridSize = 50, gridOpacity = 0.05;
let currentProjectName = 'moodinfinite';
const HISTORY_LIMIT = 50;
let needsUpdate = true;
let rafId = 0;
// True while a mouse or touch button is down. Firefox does not present canvas
// frames that were painted from requestAnimationFrame during that time.
let pointerHeld = false;
let presentedDrawTimer = 0;

function scheduleFrame() {
    if (!rafId && typeof gameLoop === 'function') {
        rafId = requestAnimationFrame(gameLoop);
    }
}

function requestUpdate() {
    needsUpdate = true;
    if (pointerHeld) schedulePresentedDraw();
    else scheduleFrame();
}

function schedulePresentedDraw() {
    if (presentedDrawTimer) return;
    presentedDrawTimer = setTimeout(flushPresentedDraw, 0);
}

function flushPresentedDraw() {
    presentedDrawTimer = 0;
    if (!needsUpdate && !hasPlayingVideoInViewport()) return;
    needsUpdate = false;
    draw();
    if (needsUpdate && pointerHeld) schedulePresentedDraw();
}

function setPointerHeldFromEvent(e) {
    if (e && typeof e.buttons === 'number') pointerHeld = e.buttons !== 0;
    else pointerHeld = false;
}

function getLuminance(hex) {
    if (typeof hex !== 'string' || !hex) return 0;
    hex = hex.replace('#', '').trim();
    if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
    if (!/^[0-9a-fA-F]{6}$/.test(hex)) return 0;
    const r = parseInt(hex.substring(0, 2), 16) / 255;
    const g = parseInt(hex.substring(2, 4), 16) / 255;
    const b = parseInt(hex.substring(4, 6), 16) / 255;
    const a = [r, g, b].map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    return a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.722;
}

function getDarkMineralInk(bgHex, { dark = '#121110', light = '#F4F1EA' } = {}) {
    if (typeof getContrastTextColor === 'function') {
        return getContrastTextColor(bgHex) === '#000000' ? dark : light;
    }
    return getLuminance(bgHex) > 0.179 ? dark : light;
}
window.getDarkMineralInk = getDarkMineralInk;

const commentIcons = {
    'none': '',
    'star': '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z"></path>',
    'eyedropper': '<path d="m12 9l-8.414 8.414A2 2 0 0 0 3 18.828v1.344a2 2 0 0 1-.586 1.414A2 2 0 0 1 3.828 21h1.344a2 2 0 0 0 1.414-.586L15 12"></path><path d="m18 9l.4.4a1 1 0 1 1-3 3l-3.8-3.8a1 1 0 1 1 3-3l.4.4l3.4-3.4a1 1 0 1 1 3 3zM2 22l.414-.414"></path>',
    'sparkles': '<path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594zM20 2v4m2-2h-4"></path><circle cx="4" cy="20" r="2"></circle>',
    'cursor': '<path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"></path>',
    'info': '<circle cx="12" cy="12" r="10"></circle><path d="M12 16v-4m0-4h.01"></path>'
};

let svgCache = {};
function getIconImage(icon, color) {
    const key = icon + color;
    if (svgCache[key]) return svgCache[key];
    const svgStr = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${commentIcons[icon]}</svg>`;
    const img = new Image();
    img.onload = () => requestUpdate();
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgStr);
    svgCache[key] = img;
    return img;
}

const colorPalettes = [
    { bg: '#121110', accent: '#D4A359', grid: '#F4F1EA' }, { bg: '#f8f9fa', accent: '#007bff', grid: '#ced4da' },
    { bg: '#fdf6e3', accent: '#cb4b16', grid: '#93a1a1' }, { bg: '#002b36', accent: '#268bd2', grid: '#586e75' },
    { bg: '#2e3440', accent: '#88c0d0', grid: '#4c566a' }, { bg: '#282a36', accent: '#ff79c6', grid: '#44475a' },
    { bg: '#282828', accent: '#fabd2f', grid: '#504945' }, { bg: '#191724', accent: '#eb6f92', grid: '#555169' },
    { bg: '#2c3d33', accent: '#a7c957', grid: '#6a7d6d' }, { bg: '#bfbfbf', accent: '#fe345c', grid: '#000000' },
    { bg: '#121110', accent: '#2589BD', grid: '#F4F1EA' }
];

function getDragAfterElement(container, x) {
    const draggableElements = [...container.querySelectorAll('.tab-item:not(.dragging)')];
    return draggableElements.reduce((closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = x - box.left - box.width / 2;
        if (offset < 0 && offset > closest.offset) {
            return { offset: offset, element: child };
        } else {
            return closest;
        }
    }, { offset: Number.NEGATIVE_INFINITY }).element;
}

let tabDragAutoScrollTimer = null;
let tabDragAutoScrollDir = 0;
let tabDragLastClientX = null;
const TAB_DRAG_EDGE_ZONE = 40;
const TAB_DRAG_SCROLL_STEP = 10;
const TAB_DRAG_SCROLL_INTERVAL_MS = 16;

function getEffectiveTabDragClientX(e) {
    if (!e) return 0;
    const target = e.target instanceof Element ? e.target : null;
    const rightInd = target && target.closest ? target.closest('#scroll-right-indicator, .scroll-indicator.right') : null;
    if (rightInd) {
        const r = rightInd.getBoundingClientRect();
        return (e.clientX !== 0 || e.clientY !== 0) ? Math.max(e.clientX, r.right - 2) : (r.right - 2);
    }
    const leftInd = target && target.closest ? target.closest('#scroll-left-indicator, .scroll-indicator.left') : null;
    if (leftInd) {
        const r = leftInd.getBoundingClientRect();
        return (e.clientX !== 0 || e.clientY !== 0) ? Math.min(e.clientX, r.left + 2) : (r.left + 2);
    }
    if (e.clientX !== 0 || e.clientY !== 0) {
        return e.clientX;
    }
    if (target) {
        const r = target.getBoundingClientRect();
        if (r.width > 0) return r.left + r.width / 2;
    }
    return e.clientX || 0;
}

function updateDraggedTabPosition(clientX) {
    if (!tabsList) return;
    const draggingTab = document.querySelector('.tab-item.dragging');
    if (!draggingTab) return;
    const afterElement = getDragAfterElement(tabsList, clientX);
    if (afterElement == null) {
        tabsList.appendChild(draggingTab);
    } else if (afterElement !== draggingTab) {
        tabsList.insertBefore(draggingTab, afterElement);
    }
}

function stopTabDragAutoScroll() {
    tabDragAutoScrollDir = 0;
    tabDragLastClientX = null;
    if (tabDragAutoScrollTimer !== null) {
        clearInterval(tabDragAutoScrollTimer);
        tabDragAutoScrollTimer = null;
    }
}

function stepTabDragAutoScroll() {
    if (!tabsList || !tabDragAutoScrollDir) {
        stopTabDragAutoScroll();
        return;
    }
    const draggingTab = document.querySelector('.tab-item.dragging');
    if (!draggingTab) {
        stopTabDragAutoScroll();
        return;
    }
    const maxScroll = Math.max(0, tabsList.scrollWidth - tabsList.clientWidth);
    if (maxScroll > 0) {
        const nextScroll = Math.max(0, Math.min(maxScroll, tabsList.scrollLeft + tabDragAutoScrollDir * TAB_DRAG_SCROLL_STEP));
        if (nextScroll !== tabsList.scrollLeft) {
            tabsList.scrollLeft = nextScroll;
            updateScrollIndicators();
        }
    }
    if (typeof tabDragLastClientX === 'number' && !isNaN(tabDragLastClientX)) {
        updateDraggedTabPosition(tabDragLastClientX);
    }
}

function startTabDragAutoScroll(dir, clientX) {
    if (typeof clientX === 'number' && !isNaN(clientX)) {
        tabDragLastClientX = clientX;
    }
    if (!dir) {
        stopTabDragAutoScroll();
        return;
    }
    tabDragAutoScrollDir = dir;
    if (tabDragAutoScrollTimer === null) {
        tabDragAutoScrollTimer = setInterval(stepTabDragAutoScroll, TAB_DRAG_SCROLL_INTERVAL_MS);
    }
}

function getTabDragAutoScrollDir(e, clientX) {
    const target = e && e.target instanceof Element ? e.target : null;
    if (target && target.closest) {
        if (target.closest('#scroll-left-indicator, .scroll-indicator.left')) return -1;
        if (target.closest('#scroll-right-indicator, .scroll-indicator.right')) return 1;
    }
    const container = (tabsList && tabsList.closest('.tabs-list-container')) || tabsList;
    if (!container) return 0;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    if (clientX <= rect.left + TAB_DRAG_EDGE_ZONE) return -1;
    if (clientX >= rect.right - TAB_DRAG_EDGE_ZONE) return 1;
    return 0;
}

function handleTabDragOver(e) {
    e.preventDefault();
    if (e._tabDragOverHandled) return;
    e._tabDragOverHandled = true;
    const draggingTab = document.querySelector('.tab-item.dragging');
    if (!draggingTab || !tabsList) return;
    if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'move';
    }
    const clientX = getEffectiveTabDragClientX(e);
    updateDraggedTabPosition(clientX);
    const dir = getTabDragAutoScrollDir(e, clientX);
    if (dir !== 0) {
        startTabDragAutoScroll(dir, clientX);
    } else {
        stopTabDragAutoScroll();
    }
}

function commitTabDrop(e) {
    e.preventDefault();
    stopTabDragAutoScroll();
    if (e._tabDropCommitted) return;
    const draggingTab = document.querySelector('.tab-item.dragging');
    const rawData = e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
    const parsedData = parseInt(rawData, 10);
    const t = !isNaN(parsedData) ? parsedData : (draggingTab ? parseInt(draggingTab.dataset.id, 10) : NaN);
    if (isNaN(t) || !projects.some(p => p.id === t)) return;
    e._tabDropCommitted = true;
    if (draggingTab) {
        draggingTab.classList.remove('dragging');
    }
    const o = Array.from(tabsList.querySelectorAll('.tab-item')).map(el => parseInt(el.dataset.id));
    projects.sort((a, b) => o.indexOf(a.id) - o.indexOf(b.id));
    projects.sort((a, b) => {
        if (a.pinned && !b.pinned) return -1;
        if (!a.pinned && b.pinned) return 1;
        return 0;
    });
    renderTabs();
    scheduleAutoSave();
}
function showAndPositionMenu(menu, event) { menu.style.display = 'block'; const menuWidth = menu.offsetWidth, menuHeight = menu.offsetHeight, screenWidth = window.innerWidth, screenHeight = window.innerHeight, padding = 8; let left = event.clientX, top = event.clientY; if (left + menuWidth > screenWidth - padding) { left = screenWidth - menuWidth - padding } if (top + menuHeight > screenHeight - padding) { top = screenHeight - menuHeight - padding } left = Math.max(padding, left); top = Math.max(padding, top); menu.style.left = `${left}px`; menu.style.top = `${top}px` }

function saveSettings() {
    try {
        const savedSettings = localStorage.getItem('moodinfinite-settings');
        let settings = {};
        try {
            if (savedSettings) settings = JSON.parse(savedSettings);
        } catch (e) {}
        delete settings.baseStyle;
        delete settings.showUiBlur;
        Object.assign(settings, { showGrid, snapToGrid, showDropShadow, showNotifications, gridSize, gridOpacity });
        localStorage.setItem('moodinfinite-settings', JSON.stringify(settings));
    } catch (error) { console.error("Could not save settings to localStorage:", error); }
}

function loadSettings() {
    try {
        const savedSettings = localStorage.getItem('moodinfinite-settings');
        if (savedSettings) {
            const settings = JSON.parse(savedSettings);
            showGrid = settings.showGrid ?? showGrid;
            snapToGrid = settings.snapToGrid ?? snapToGrid;
            showDropShadow = settings.showDropShadow ?? showDropShadow;
            showNotifications = settings.showNotifications ?? showNotifications;
            gridSize = settings.gridSize ?? gridSize;
            gridOpacity = settings.gridOpacity ?? gridOpacity;
            defaultCanvasBg = settings.defaultCanvasBg ?? defaultCanvasBg;
            defaultAccent = settings.defaultAccent ?? defaultAccent;
            defaultGridColor = settings.defaultGridColor ?? defaultGridColor;
            canvasBackgroundColor = defaultCanvasBg;
            accentColor = defaultAccent;
            gridColor = defaultGridColor;
        }
    } catch (error) { console.error("Could not load settings from localStorage:", error); }
}

function saveDefaultTheme() {
    defaultCanvasBg = canvasBackgroundColor;
    defaultAccent = accentColor;
    defaultGridColor = gridColor;
    const savedSettings = localStorage.getItem('moodinfinite-settings');
    let settings = {};
    try {
        if (savedSettings) settings = JSON.parse(savedSettings);
    } catch(e) {}
    settings.defaultCanvasBg = defaultCanvasBg;
    settings.defaultAccent = defaultAccent;
    settings.defaultGridColor = defaultGridColor;
    localStorage.setItem('moodinfinite-settings', JSON.stringify(settings));
    showToast("Current theme set as default for new boards.");
}

function applySettingsToUI() {
    showGridToggle.checked = showGrid;
    snapGridToggle.checked = snapToGrid;
    dropShadowToggle.checked = showDropShadow;
    showNotificationsToggle.checked = showNotifications;
    gridSizeSlider.value = gridSize;
    gridSizeValue.textContent = `${gridSize}px`;
    gridOpacitySlider.value = gridOpacity;
    gridOpacityValue.textContent = `${Math.round(gridOpacity * 100)}%`;
    updateUIColors();
}

function setupEventListeners() {
    tabsList.addEventListener('dragover', handleTabDragOver);
    tabsList.addEventListener('drop', commitTabDrop);
    tabsList.addEventListener('dragleave', (e) => {
        const container = tabsList.closest('.tabs-list-container');
        if (e.relatedTarget && ((container && container.contains(e.relatedTarget)) || tabsList.contains(e.relatedTarget))) return;
        stopTabDragAutoScroll();
    });
    document.addEventListener('dragend', stopTabDragAutoScroll);
    document.addEventListener('drop', stopTabDragAutoScroll);
    const nativeScrollLeftDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollLeft');
    if (tabsList && nativeScrollLeftDesc && nativeScrollLeftDesc.get && nativeScrollLeftDesc.set) {
        let updatingScrollLeft = false;
        Object.defineProperty(tabsList, 'scrollLeft', {
            configurable: true,
            enumerable: true,
            get() {
                return nativeScrollLeftDesc.get.call(this);
            },
            set(val) {
                nativeScrollLeftDesc.set.call(this, val);
                if (!updatingScrollLeft) {
                    updatingScrollLeft = true;
                    try {
                        updateScrollIndicators();
                    } finally {
                        updatingScrollLeft = false;
                    }
                }
            }
        });
    }
    const bindHorizontalWheel = (el) => {
        if (!el) return;
        el.addEventListener('wheel', (e) => {
            if (e.defaultPrevented) return;
            const ox = getComputedStyle(el).overflowX;
            if (ox === 'hidden' || ox === 'clip' || ox === 'visible') return;
            if (el.scrollWidth > el.clientWidth) {
                const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
                if (delta !== 0) {
                    e.preventDefault();
                    el.scrollLeft += delta;
                    if (el === tabsList) updateScrollIndicators();
                }
            }
        }, { passive: false });
    };
    bindHorizontalWheel(tabsList);
    const tabsListContainer = document.querySelector('.tabs-list-container');
    if (tabsListContainer && tabsList) {
        tabsListContainer.addEventListener('dragover', handleTabDragOver);
        tabsListContainer.addEventListener('drop', commitTabDrop);
        tabsListContainer.addEventListener('dragleave', (e) => {
            if (e.relatedTarget && tabsListContainer.contains(e.relatedTarget)) return;
            stopTabDragAutoScroll();
        });
        tabsListContainer.addEventListener('wheel', (e) => {
            if (e.defaultPrevented) return;
            if (tabsList.scrollWidth > tabsList.clientWidth) {
                const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
                if (delta !== 0) {
                    e.preventDefault();
                    tabsList.scrollLeft += delta;
                    updateScrollIndicators();
                }
            }
        }, { passive: false });
    }
    bindHorizontalWheel(document.querySelector('#tabs-bar > .h-scroll-track'));
    bindHorizontalWheel(document.querySelector('#left-bar > .h-scroll-track'));

    if (tabsList) {
        let isTabPointerDown = false;
        let isTabDragScrolling = false;
        let suppressNextTabClick = false;
        let tabDragStartX = 0;
        let tabDragStartScrollLeft = 0;
        const TAB_DRAG_SCROLL_THRESHOLD = 5;

        tabsList.addEventListener('mousedown', (e) => {
            if (e.button !== 0 && e.button !== 1) return;
            if (e.target.closest('.tab-item') || e.target.closest('.tab-close-btn') || e.target.closest('.tab-name-input')) return;
            if (tabsList.scrollWidth <= tabsList.clientWidth) return;
            isTabPointerDown = true;
            isTabDragScrolling = false;
            tabDragStartX = e.clientX;
            tabDragStartScrollLeft = tabsList.scrollLeft;
        });

        tabsList.addEventListener('dragstart', (e) => {
            if (e.target.closest('.tab-item')) {
                isTabPointerDown = false;
                isTabDragScrolling = false;
                tabsList.classList.remove('dragging-scroll');
            }
        });

        window.addEventListener('mousemove', (e) => {
            if (!isTabPointerDown) return;
            if (document.querySelector('.tab-item.dragging')) {
                isTabPointerDown = false;
                isTabDragScrolling = false;
                tabsList.classList.remove('dragging-scroll');
                return;
            }
            const dx = e.clientX - tabDragStartX;
            if (!isTabDragScrolling && Math.abs(dx) > TAB_DRAG_SCROLL_THRESHOLD) {
                isTabDragScrolling = true;
                tabsList.classList.add('dragging-scroll');
            }
            if (isTabDragScrolling) {
                tabsList.scrollLeft = tabDragStartScrollLeft - dx;
                updateScrollIndicators();
            }
        });

        window.addEventListener('mouseup', () => {
            if (!isTabPointerDown) return;
            if (isTabDragScrolling) {
                suppressNextTabClick = true;
                setTimeout(() => { suppressNextTabClick = false; }, 50);
            }
            isTabPointerDown = false;
            isTabDragScrolling = false;
            tabsList.classList.remove('dragging-scroll');
        });

        tabsList.addEventListener('click', (e) => {
            if (suppressNextTabClick) {
                suppressNextTabClick = false;
                e.stopPropagation();
                e.preventDefault();
            }
        }, true);
    }

    if (leftScrollIndicator) {
        const scrollLeftByStep = () => {
            if (!tabsList) return;
            tabsList.scrollLeft -= 180;
            updateScrollIndicators();
        };
        leftScrollIndicator.addEventListener('click', scrollLeftByStep);
        leftScrollIndicator.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                scrollLeftByStep();
            }
        });
        leftScrollIndicator.addEventListener('dragover', handleTabDragOver);
        leftScrollIndicator.addEventListener('drop', commitTabDrop);
        leftScrollIndicator.addEventListener('dragleave', (e) => {
            if (e.relatedTarget && leftScrollIndicator.contains(e.relatedTarget)) return;
            stopTabDragAutoScroll();
        });
    }
    if (rightScrollIndicator) {
        const scrollRightByStep = () => {
            if (!tabsList) return;
            tabsList.scrollLeft += 180;
            updateScrollIndicators();
        };
        rightScrollIndicator.addEventListener('click', scrollRightByStep);
        rightScrollIndicator.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                scrollRightByStep();
            }
        });
        rightScrollIndicator.addEventListener('dragover', handleTabDragOver);
        rightScrollIndicator.addEventListener('drop', commitTabDrop);
        rightScrollIndicator.addEventListener('dragleave', (e) => {
            if (e.relatedTarget && rightScrollIndicator.contains(e.relatedTarget)) return;
            stopTabDragAutoScroll();
        });
    }
    tabsList.addEventListener('dblclick', e => { if (e.target === tabsList) createNewProject('moodinfinite'); });
    tabsList.addEventListener('scroll', updateScrollIndicators);
    window.addEventListener('resize', updateScrollIndicators);
    const tabObserver = new ResizeObserver(updateScrollIndicators);
    tabObserver.observe(tabsList);
    if (tabsListContainer) tabObserver.observe(tabsListContainer);

    if (addMoodinfiniteTabBtn) {
        addMoodinfiniteTabBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (newBoardPanel && newBoardPanel.classList.contains('open')) {
                closeNewBoardPanel(false);
            } else {
                openNewBoardPanel({ focusFirst: true });
            }
        });
        addMoodinfiniteTabBtn.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                openNewBoardPanel({ focusFirst: true });
            }
        });
    }
    if (addMoodpromptTabBtn) addMoodpromptTabBtn.addEventListener('click', () => createNewProject('moodprompt'));
    if (addStoryflowTabBtn) addStoryflowTabBtn.addEventListener('click', () => createNewProject('storyflow'));
    const addMoodtoneBtn = document.getElementById('add-moodtone-btn');
    if (addMoodtoneBtn) {
        addMoodtoneBtn.addEventListener('click', () => {
            if (window.MoodtoneNodeManager) window.MoodtoneNodeManager.createAtCenter();
        });
    }

    const copyBtn = document.getElementById('copy-to-clipboard-btn');
    const renameTabBtn = document.getElementById('rename-tab-btn');
    const closeContextTabBtn = document.getElementById('close-context-tab-btn');

    if (copyBtn) copyBtn.addEventListener('click', copyToClipboard);
    if (renameTabBtn) renameTabBtn.addEventListener('click', () => {
        const id = tabContextMenu.dataset.tabId;
        if (id) {
            const project = projects.find(p => p.id.toString() === id.toString());
            if (project && project.pinned) {
                tabContextMenu.style.display = 'none';
                return;
            }
            const tab = document.querySelector(`.tab-item[data-id='${id}']`);
            if (tab && !tab.classList.contains('pinned')) {
                const nameSpan = tab.querySelector('.tab-name'), nameInput = tab.querySelector('.tab-name-input');
                if (nameSpan) nameSpan.style.display = 'none';
                if (nameInput) {
                    nameInput.style.display = 'block';
                    nameInput.focus();
                    nameInput.select();
                }
            }
        }
        tabContextMenu.style.display = 'none';
    });
    const duplicateTabBtn = document.getElementById('duplicate-tab-btn');
    if (duplicateTabBtn) duplicateTabBtn.addEventListener('click', () => {
        const id = tabContextMenu.dataset.tabId;
        if (id) duplicateProject(id);
        tabContextMenu.style.display = 'none';
    });
    if (closeContextTabBtn) closeContextTabBtn.addEventListener('click', () => {
        const e = tabContextMenu.dataset.tabId;
        if (e) { closeTab(parseInt(e)) }
        tabContextMenu.style.display = 'none'
    });

    const sendTabToStartBtn = document.getElementById('send-tab-to-start-btn');
    const sendTabToLastBtn = document.getElementById('send-tab-to-last-btn');
    const pinTabBtn = document.getElementById('pin-tab-btn');

    if (pinTabBtn) pinTabBtn.addEventListener('click', () => {
        const id = tabContextMenu.dataset.tabId;
        if (id) {
            const project = projects.find(p => p.id.toString() === id.toString());
            if (project) {
                project.pinned = !project.pinned;
                projects.sort((a, b) => {
                    if (a.pinned && !b.pinned) return -1;
                    if (!a.pinned && b.pinned) return 1;
                    return 0;
                });
                renderTabs();
                saveToBrowser();
                showToast(project.pinned ? 'Tab pinned to start.' : 'Tab unpinned.');
            }
        }
        tabContextMenu.style.display = 'none';
    });

    if (sendTabToStartBtn) sendTabToStartBtn.addEventListener('click', () => {
        const id = tabContextMenu.dataset.tabId;
        if (id) {
            const idx = projects.findIndex(p => p.id.toString() === id.toString());
            if (idx > 0) {
                const [moved] = projects.splice(idx, 1);
                projects.unshift(moved);
                renderTabs();
                saveToBrowser();
                showToast('Tab moved to start.');
            }
        }
        tabContextMenu.style.display = 'none';
    });

    if (sendTabToLastBtn) sendTabToLastBtn.addEventListener('click', () => {
        const id = tabContextMenu.dataset.tabId;
        if (id) {
            const idx = projects.findIndex(p => p.id.toString() === id.toString());
            if (idx !== -1 && idx < projects.length - 1) {
                const [moved] = projects.splice(idx, 1);
                projects.push(moved);
                renderTabs();
                saveToBrowser();
                showToast('Tab moved to last.');
            }
        }
        tabContextMenu.style.display = 'none';
    });

    const sfAddLeftBtn = document.getElementById('sf-add-left-btn');
    const sfAddRightBtn = document.getElementById('sf-add-right-btn');
    const sfDeleteBtn = document.getElementById('sf-delete-btn');
    const sfDuplicateBtn = document.getElementById('sf-duplicate-btn');
    const sfClearBtn = document.getElementById('sf-clear-btn');
    const sfSendStartBtn = document.getElementById('sf-send-start-btn');
    const sfSendLastBtn = document.getElementById('sf-send-last-btn');
    const sfMoveLeftBtn = document.getElementById('sf-move-left-btn');
    const sfMoveRightBtn = document.getElementById('sf-move-right-btn');
    const sfDownloadImgBtn = document.getElementById('sf-download-img-btn');

    const getSfContext = () => {
        const frameIndex = parseInt(sfContextMenu.dataset.frameIndex);
        const proj = projects.find(p => p.id === activeProjectId);
        return { frameIndex, proj };
    };
    const closeSfMenu = () => { sfContextMenu.style.display = 'none'; };

    if (sfAddLeftBtn) sfAddLeftBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex)) {
            proj.data.frames.splice(frameIndex, 0, { title: '', description: '', image: null, meta: { duration: "5", camera: "" } });
            renderStoryflowView(proj); saveToBrowser(); showToast('Frame added to the left.');
        }
        closeSfMenu();
    });

    if (sfAddRightBtn) sfAddRightBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex)) {
            proj.data.frames.splice(frameIndex + 1, 0, { title: '', description: '', image: null, meta: { duration: "5", camera: "" } });
            renderStoryflowView(proj); saveToBrowser(); showToast('Frame added to the right.');
        }
        closeSfMenu();
    });

    if (sfDuplicateBtn) sfDuplicateBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex)) {
            const original = proj.data.frames[frameIndex];
            const copy = JSON.parse(JSON.stringify(original));
            proj.data.frames.splice(frameIndex + 1, 0, copy);
            renderStoryflowView(proj); saveToBrowser(); showToast('Frame duplicated.');
        }
        closeSfMenu();
    });

    if (sfClearBtn) sfClearBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex)) {
            proj.data.frames[frameIndex] = { title: '', description: '', image: null, meta: { duration: "5", camera: "" } };
            renderStoryflowView(proj); saveToBrowser(); showToast('Frame cleared.');
        }
        closeSfMenu();
    });

    if (sfSendStartBtn) sfSendStartBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex) && frameIndex > 0) {
            const [frame] = proj.data.frames.splice(frameIndex, 1);
            proj.data.frames.unshift(frame);
            renderStoryflowView(proj); saveToBrowser(); showToast('Frame moved to start.');
        }
        closeSfMenu();
    });

    if (sfSendLastBtn) sfSendLastBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex) && frameIndex < proj.data.frames.length - 1) {
            const [frame] = proj.data.frames.splice(frameIndex, 1);
            proj.data.frames.push(frame);
            renderStoryflowView(proj); saveToBrowser(); showToast('Frame moved to last.');
        }
        closeSfMenu();
    });

    if (sfMoveLeftBtn) sfMoveLeftBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex) && frameIndex > 0) {
            const frames = proj.data.frames;
            [frames[frameIndex - 1], frames[frameIndex]] = [frames[frameIndex], frames[frameIndex - 1]];
            renderStoryflowView(proj); saveToBrowser(); showToast('Frame moved left.');
        }
        closeSfMenu();
    });

    if (sfMoveRightBtn) sfMoveRightBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex) && frameIndex < proj.data.frames.length - 1) {
            const frames = proj.data.frames;
            [frames[frameIndex], frames[frameIndex + 1]] = [frames[frameIndex + 1], frames[frameIndex]];
            renderStoryflowView(proj); saveToBrowser(); showToast('Frame moved right.');
        }
        closeSfMenu();
    });

    if (sfDownloadImgBtn) sfDownloadImgBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex)) {
            const frame = proj.data.frames[frameIndex];
            if (frame && frame.image) {
                const a = document.createElement('a');
                a.href = frame.image;
                const frameNum = frameIndex + 1;
                const title = frame.title ? frame.title.replace(/[^a-z0-9]/gi, '_').toLowerCase() : `frame_${frameNum}`;
                a.download = `${title}.png`;
                a.click();
                showToast(`Downloading frame ${frameNum} image.`);
            } else {
                showToast('No image on this frame.');
            }
        }
        closeSfMenu();
    });

    if (sfDeleteBtn) sfDeleteBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex)) {
            proj.data.frames.splice(frameIndex, 1);
            renderStoryflowView(proj); saveToBrowser(); showToast('Frame deleted.');
        }
        closeSfMenu();
    });

    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('mouseup', onMouseUp);
canvas.addEventListener('mouseleave', clearHoverStates);
    canvas.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); });
    canvas.addEventListener('mousemove', onMouseMove);
    // Middle-button pan. Capture runs before Firefox/Linux autoscroll, and
    // setPointerCapture keeps the drag if the default action still takes the target.
    canvas.addEventListener('pointerdown', e => {
        if (e.button !== 1) return;
        e.preventDefault();
        pointerHeld = true;
        try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* already released */ }
        beginCanvasPan(e);
    }, true);
    canvas.addEventListener('pointermove', e => {
        if (!isDragging || (e.buttons & 4) === 0) return;
        applyCanvasPan(e);
    });
    canvas.addEventListener('pointerup', e => {
        if (e.button !== 1) return;
        endCanvasPan();
        setPointerHeldFromEvent(e);
    });
    const handleGlobalPointerCancel = (e) => {
        endCanvasPan();
        pointerHeld = false;
        if (isMovingItems || isTransforming || isTransformingArrow || isDrawing || isSelectingBox || isDraggingConnector || isRearrangingList) {
            onMouseUp({
                button: 0,
                type: 'pointercancel',
                buttons: 0,
                clientX: (e && Number.isFinite(e.clientX)) ? e.clientX : 0,
                clientY: (e && Number.isFinite(e.clientY)) ? e.clientY : 0,
            });
        }
    };
    canvas.addEventListener('pointercancel', handleGlobalPointerCancel);
    window.addEventListener('pointercancel', handleGlobalPointerCancel);
    canvas.addEventListener('dblclick', onDoubleClick);
    canvas.addEventListener('wheel', e => { e.preventDefault(); adjustZoom(e, -e.deltaY * SCROLL_SENSITIVITY) });
    canvas.addEventListener('contextmenu', onContextMenu);
    canvas.addEventListener('touchstart', onTouchStart, { passive: !1 });
    canvas.addEventListener('touchend', onTouchEnd, { passive: !1 });
    canvas.addEventListener('touchmove', onTouchMove, { passive: !1 });
    canvas.addEventListener('touchcancel', onTouchEnd, { passive: !1 });

    window.addEventListener('resize', resizeCanvas);
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);

    document.getElementById('undo-btn')?.addEventListener('click', () => undoLastAction());
    document.getElementById('redo-btn')?.addEventListener('click', () => redoLastAction());
    document.getElementById('gen-meta-search')?.addEventListener('submit', (e) => {
        e.preventDefault();
    });

    document.addEventListener('click', e => {
        if (contextMenu && !contextMenu.contains(e.target)) contextMenu.style.display = 'none';
        if (tabContextMenu && !tabContextMenu.contains(e.target)) tabContextMenu.style.display = 'none';
        if (sfContextMenu && !sfContextMenu.contains(e.target)) sfContextMenu.style.display = 'none';
        if (mobileTabsPopup && mobileTabsPopup.style.display === 'block' && !mobileTabsPopup.contains(e.target) && e.target !== mobileTabsBtn && !mobileTabsBtn.contains(e.target)) {
            mobileTabsPopup.style.display = 'none'
        }
        if (palettePanel && palettePanel.classList.contains('open') && !palettePanel.contains(e.target) && e.target !== paletteBtn && !paletteBtn.contains(e.target)) {
            closePalettePopup(false);
        }
        if (newBoardPanel && newBoardPanel.classList.contains('open') && !newBoardPanel.contains(e.target) && e.target !== addMoodinfiniteTabBtn && (!addMoodinfiniteTabBtn || !addMoodinfiniteTabBtn.contains(e.target))) {
            closeNewBoardPanel(false);
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' && e.key !== 'Esc') return;

        let closed = false;

        const ganttCtx = document.getElementById('gantt-context-menu');
        const cloudUserMenu = document.getElementById('cloud-user-menu');
        const isVisibleEl = (el) => Boolean(el && getComputedStyle(el).display !== 'none');

        // Context menus & popups
        if (isVisibleEl(contextMenu)) {
            contextMenu.style.display = 'none';
            closed = true;
        }
        if (isVisibleEl(tabContextMenu)) {
            tabContextMenu.style.display = 'none';
            closed = true;
        }
        if (isVisibleEl(sfContextMenu)) {
            sfContextMenu.style.display = 'none';
            closed = true;
        }
        if (isVisibleEl(ganttCtx)) {
            ganttCtx.style.display = 'none';
            closed = true;
        }
        if (mobileTabsPopup && mobileTabsPopup.style.display === 'block') {
            mobileTabsPopup.style.display = 'none';
            if (mobileTabsBtn) mobileTabsBtn.focus();
            closed = true;
        }
        if (palettePanel && palettePanel.classList.contains('open')) {
            closePalettePopup(true);
            closed = true;
        }
        if (newBoardPanel && newBoardPanel.classList.contains('open')) {
            closeNewBoardPanel(true);
            closed = true;
        }
        if (iconPickerPanel && iconPickerPanel.style.display === 'flex') {
            iconPickerPanel.style.display = 'none';
            closed = true;
        }
        if (cloudUserMenu && cloudUserMenu.classList.contains('open')) {
            cloudUserMenu.classList.remove('open');
            closed = true;
        }

        // Modals & overlays
        const imageLightbox = document.getElementById('image-lightbox-overlay');
        const storyflowLightbox = document.getElementById('storyflow-lightbox');
        const deleteGroupModal = document.getElementById('delete-group-modal-overlay');
        const ganttWorkersModal = document.getElementById('gantt-workers-modal-overlay');
        const cloudPickerOverlay = document.getElementById('cloud-picker-overlay');
        const cloudConflictOverlay = document.getElementById('cloud-conflict-overlay');
        const cloudDeleteOverlay = document.getElementById('cloud-delete-confirm-overlay');
        const ganttDetailPanel = document.getElementById('gantt-detail-panel');

        if (imageLightbox && imageLightbox.style.display === 'flex') {
            imageLightbox.style.display = 'none';
            closed = true;
        }
        if (storyflowLightbox && storyflowLightbox.classList.contains('open')) {
            if (typeof window.closeStoryLightbox === 'function') {
                window.closeStoryLightbox();
            } else if (typeof window.closeLightbox === 'function') {
                window.closeLightbox();
            } else {
                storyflowLightbox.classList.remove('open');
            }
            closed = true;
        }
        if (helpModalOverlay && helpModalOverlay.style.display === 'flex') {
            helpModalOverlay.style.display = 'none';
            closed = true;
        }
        if (assetLibraryOverlay && assetLibraryOverlay.style.display === 'flex') {
            assetLibraryOverlay.style.display = 'none';
            closed = true;
        }
        const variableManagerOverlay = document.getElementById('variable-manager-overlay');
        if (variableManagerOverlay && variableManagerOverlay.style.display === 'flex') {
            variableManagerOverlay.style.display = 'none';
            closed = true;
        }
        if (inputModalOverlay && inputModalOverlay.style.display === 'flex') {
            hideLinkInputModal();
            closed = true;
        }
        if (confirmationModalOverlay && confirmationModalOverlay.style.display === 'flex') {
            hideConfirmationModal();
            closed = true;
        }
        if (closeBoardModalOverlay && closeBoardModalOverlay.style.display === 'flex') {
            hideCloseBoardModal();
            closed = true;
        }
        if (deleteGroupModal && deleteGroupModal.style.display === 'flex') {
            deleteGroupModal.style.display = 'none';
            closed = true;
        }
        if (ganttWorkersModal && ganttWorkersModal.style.display === 'flex') {
            ganttWorkersModal.style.display = 'none';
            closed = true;
        }
        if (cloudDeleteOverlay && cloudDeleteOverlay.style.display !== 'none') {
            if (window.CloudSync?.cancelActiveModal) {
                window.CloudSync.cancelActiveModal('cloud-delete-confirm-overlay');
            } else {
                document.getElementById('cloud-delete-cancel-btn')?.click();
                cloudDeleteOverlay.style.display = 'none';
            }
            closed = true;
        } else if (cloudConflictOverlay && cloudConflictOverlay.style.display !== 'none') {
            if (window.CloudSync?.cancelActiveModal) {
                window.CloudSync.cancelActiveModal('cloud-conflict-overlay');
            } else {
                document.getElementById('cloud-conflict-cancel')?.click();
                cloudConflictOverlay.style.display = 'none';
            }
            closed = true;
        } else if (cloudPickerOverlay && cloudPickerOverlay.style.display !== 'none') {
            if (window.CloudSync?.cancelActiveModal) {
                window.CloudSync.cancelActiveModal('cloud-picker-overlay');
            } else {
                document.getElementById('cloud-picker-cancel')?.click();
                cloudPickerOverlay.style.display = 'none';
            }
            closed = true;
        }
        if (noteEditorOverlay && noteEditorOverlay.style.display === 'flex') {
            cancelNoteEditing();
            closed = true;
        }
        if (ganttDetailPanel && ganttDetailPanel.classList.contains('open')) {
            ganttCloseDetail();
            closed = true;
        }
        const genMetaPanel = document.getElementById('gen-meta-panel');
        if (genMetaPanel && !genMetaPanel.hidden) {
            closeGenMetaPanel();
            closed = true;
        }
        const genShareOverlay = document.getElementById('gen-share-overlay');
        if (!closed && genShareOverlay && genShareOverlay.style.display !== 'none') {
            closeGenShareDialog();
            closed = true;
        }
        const genSearchInput = document.getElementById('gen-meta-search-input');
        if (!closed && genMetaQuery && genSearchInput && (document.activeElement === genSearchInput || !isTextEntryTarget(document.activeElement))) {
            clearGenMetaSearch();
            closed = true;
        }

        if (closed) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
        }
    }, true);

    if (closeAssetLibraryBtn) closeAssetLibraryBtn.addEventListener('click', () => assetLibraryOverlay.style.display = 'none');
    if (assetLibraryOverlay) assetLibraryOverlay.addEventListener('click', (e) => { if (e.target === assetLibraryOverlay) assetLibraryOverlay.style.display = 'none'; });

    document.addEventListener('touchstart', e => {
        if (contextMenu && !contextMenu.contains(e.target)) contextMenu.style.display = 'none';
        if (tabContextMenu && !tabContextMenu.contains(e.target)) tabContextMenu.style.display = 'none';
        if (sfContextMenu && !sfContextMenu.contains(e.target)) sfContextMenu.style.display = 'none';
        if (palettePanel && palettePanel.classList.contains('open') && !palettePanel.contains(e.target) && e.target !== paletteBtn && !paletteBtn.contains(e.target)) {
            closePalettePopup(false);
        }
        if (newBoardPanel && newBoardPanel.classList.contains('open') && !newBoardPanel.contains(e.target) && e.target !== addMoodinfiniteTabBtn && (!addMoodinfiniteTabBtn || !addMoodinfiniteTabBtn.contains(e.target))) {
            closeNewBoardPanel(false);
        }
        if (iconPickerPanel && iconPickerPanel.style.display === 'flex' && !iconPickerPanel.contains(e.target) && e.target !== commentIconBtn && !commentIconBtn.contains(e.target)) {
            iconPickerPanel.style.display = 'none'
        }
        if (isTouchGridCellActive && gridCellOverlay && !gridCellOverlay.contains(e.target) && e.target !== canvas && (!selectionToolbar || !selectionToolbar.contains(e.target))) {
            clearGridCellHover();
            syncGridCellOverlay();
        }
    }, { capture: true, passive: true });

    window.addEventListener('paste', handlePaste);

    // Prevent global middle-click paste/autoscroll behavior (typical on Linux).
    // Capture phase so the default action is cancelled before it steals the drag.
    window.addEventListener('mousedown', e => { if (e.button === 1) e.preventDefault(); }, true);
    window.addEventListener('mouseup', e => {
        if (e.button === 1) {
            e.preventDefault();
            endCanvasPan();
        }
        setPointerHeldFromEvent(e);
    }, true);
    window.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); }, true);
    window.addEventListener('mousemove', e => {
        if (isDragging && (e.buttons & 4)) applyCanvasPan(e);
    }, true);
    window.addEventListener('blur', () => {
        pointerHeld = false;
        endCanvasPan();
    });

    canvas.addEventListener('dragover', handleDragOver);
    canvas.addEventListener('dragleave', handleDragLeave);
    canvas.addEventListener('drop', handleDrop);
    setupGridCellOverlayListeners();
    setupFlowNodeOverlayListeners();
    setupTextListOverlayListeners();

    if (openHelpBtn) openHelpBtn.addEventListener('click', () => helpModalOverlay.style.display = 'flex');
    if (closeHelpBtn) closeHelpBtn.addEventListener('click', () => helpModalOverlay.style.display = 'none');
    if (helpModalOverlay) helpModalOverlay.addEventListener('click', e => { if (e.target === helpModalOverlay) { helpModalOverlay.style.display = 'none' } });

    if (savePngBtn) savePngBtn.addEventListener('click', saveAsPng);
    if (printBtn) printBtn.addEventListener('click', prepareAndPrint);
    const exportSheetBtn = document.getElementById('export-sheet-btn');
    if (exportSheetBtn) exportSheetBtn.addEventListener('click', () => {
        const activeProject = projects.find(p => p.id === activeProjectId);
        if (!activeProject || activeProject.type !== 'storyflow') {
            showToast('Export as Sheet is only available for Moodflow boards.', 'error');
            return;
        }
        exportMoodflowAsSheet(activeProject);
    });
    if (saveProjectBtn) saveProjectBtn.addEventListener('click', saveProject);
    if (loadProjectBtn) loadProjectBtn.addEventListener('click', () => projectInput.click());
    setupGenMetaUi();

    if (paletteBtn) paletteBtn.addEventListener('click', () => {
        if (palettePanel.classList.contains('open')) {
            closePalettePopup(false);
        } else {
            closeNewBoardPanel(false);
            const buttonRect = paletteBtn.getBoundingClientRect();
            palettePanel.style.top = `${buttonRect.bottom + 8}px`;
            palettePanel.style.left = `0px`;
            markPaletteOpen();
            const panelWidth = palettePanel.offsetWidth;
            const panelHeight = palettePanel.offsetHeight;
            const screenPadding = 8;
            const newLeft = Math.max(screenPadding, Math.min(buttonRect.right - panelWidth, window.innerWidth - panelWidth - screenPadding));
            const newTop = Math.max(screenPadding, Math.min(buttonRect.bottom + 8, window.innerHeight - panelHeight - screenPadding));
            palettePanel.style.left = `${newLeft}px`;
            palettePanel.style.top = `${newTop}px`;
            const firstOption = palettePanel.querySelector('.palette-option');
            if (firstOption) firstOption.focus();
        }
    });

    if (addImageBtn) addImageBtn.addEventListener('click', () => imageInput.click());
    if (imageInput) imageInput.addEventListener('change', handleImageUpload);
    if (addVideoBtn) addVideoBtn.addEventListener('click', () => videoInput.click());
    if (videoInput) videoInput.addEventListener('change', handleVideoUpload);
    if (videoPlayAllBtn) {
        videoPlayAllBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            let changed = false;
            const process = (itemList) => {
                if (!Array.isArray(itemList)) return;
                itemList.forEach(item => {
                    if (!item || typeof item !== 'object') return;
                    if (item.type === 'video' && item.video) {
                        ensureVideoSrc(item);
                        item.video.play().catch(e => console.log("Autoplay prevented:", e));
                        item.isPlaying = true;
                        changed = true;
                    } else if (item.type === 'group' && Array.isArray(item.items)) {
                        process(item.items);
                    }
                });
            };
            process(items);
            if (changed) {
                updateSelectionToolbar();
                requestUpdate();
                saveStateForUndo();
            }
        });
    }
    if (videoPauseAllBtn) {
        videoPauseAllBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            let changed = false;
            const process = (itemList) => {
                if (!Array.isArray(itemList)) return;
                itemList.forEach(item => {
                    if (!item || typeof item !== 'object') return;
                    if (item.type === 'video' && item.video) {
                        item.video.pause();
                        item.isPlaying = false;
                        changed = true;
                    } else if (item.type === 'group' && Array.isArray(item.items)) {
                        process(item.items);
                    }
                });
            };
            process(items);
            if (changed) {
                updateSelectionToolbar();
                requestUpdate();
                saveStateForUndo();
            }
        });
    }
    if (projectInput) projectInput.addEventListener('change', handleProjectUpload);
    if (mobileTabsBtn) mobileTabsBtn.addEventListener('click', toggleMobileTabsPopup);
    if (connectBtn) {
        connectBtn.addEventListener('pointerdown', (ev) => {
            ev.stopPropagation();
            toggleConnectionMode();
        });
    }
    if (contextConnectBtn) {
        contextConnectBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            toggleConnectionMode();
        });
    }
    if (mobileContextBtn) mobileContextBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const fakeEvent = {
            preventDefault: () => { },
            clientX: window.innerWidth / 2,
            clientY: window.innerHeight / 2,
            isFake: true
        };
        onContextMenu(fakeEvent);
    });

    const closeToolGroup = (group, { keepClickOpen = false, dismissHover = false } = {}) => {
        if (!group) return;
        if (group._flyoutCloseTimer) {
            clearTimeout(group._flyoutCloseTimer);
            group._flyoutCloseTimer = null;
        }
        group.classList.remove('flyout-hover-open');
        if (!keepClickOpen) group.classList.remove('flyout-open');
        if (dismissHover && (group.matches(':hover') || group.matches(':focus-within'))) {
            group.classList.add('flyout-dismissed');
        } else if (!group.matches(':hover') && !group.matches(':focus-within')) {
            group.classList.remove('flyout-dismissed');
        }
    };
    window._closeAllToolGroupFlyouts = (exceptGroup = null, opts = {}) => {
        document.querySelectorAll('#left-bar .tool-group').forEach((g) => {
            if (g !== exceptGroup) closeToolGroup(g, opts);
        });
    };

    document.querySelectorAll('#left-bar .tool-group').forEach((group) => {
        group.addEventListener('mouseenter', () => {
            if (group._flyoutCloseTimer) {
                clearTimeout(group._flyoutCloseTimer);
                group._flyoutCloseTimer = null;
            }
            group.classList.remove('flyout-dismissed');
            window._closeAllToolGroupFlyouts(group, { keepClickOpen: true });
            group.classList.add('flyout-hover-open');
            positionToolGroupFlyout(group);
        });
        group.addEventListener('mouseleave', () => {
            group.classList.remove('flyout-dismissed');
            if (group._flyoutCloseTimer) clearTimeout(group._flyoutCloseTimer);
            group._flyoutCloseTimer = setTimeout(() => {
                group.classList.remove('flyout-hover-open');
                group._flyoutCloseTimer = null;
            }, 140);
        });
        group.addEventListener('focusin', () => positionToolGroupFlyout(group));
        group.addEventListener('focusout', (e) => {
            if (!group.contains(e.relatedTarget) && !group.matches(':hover')) {
                group.classList.remove('flyout-dismissed');
            }
        });
        if (typeof MutationObserver !== 'undefined') {
            const mo = new MutationObserver(() => {
                if (group.classList.contains('flyout-open') || group.classList.contains('flyout-hover-open')) {
                    positionToolGroupFlyout(group);
                }
            });
            mo.observe(group, { attributes: true, attributeFilter: ['class'] });
        }
    });
    const leftBarEl = document.getElementById('left-bar');
    const leftBarTrackEl = document.querySelector('#left-bar > .h-scroll-track');
    const repositionAllFlyouts = () => {
        document.querySelectorAll('#left-bar .tool-group').forEach((g) => positionToolGroupFlyout(g));
    };
    if (leftBarEl) leftBarEl.addEventListener('scroll', repositionAllFlyouts, { passive: true });
    if (leftBarTrackEl) leftBarTrackEl.addEventListener('scroll', repositionAllFlyouts, { passive: true });
    window.addEventListener('resize', repositionAllFlyouts);
    repositionAllFlyouts();

    document.body.addEventListener('click', (e) => {
        const leftBar = document.getElementById('left-bar');
        if (!leftBar || !leftBar.contains(e.target)) {
            window._closeAllToolGroupFlyouts();
            return;
        }
        const flyout = e.target.closest('#left-bar .tool-group-flyout');
        const btn = e.target.closest('#left-bar .tool-button');
        const group = e.target.closest('#left-bar .tool-group');
        if (group && !flyout) {
            group.classList.remove('flyout-dismissed');
            const willOpen = !group.classList.contains('flyout-open');
            window._closeAllToolGroupFlyouts(group);
            group.classList.toggle('flyout-open', willOpen);
            if (willOpen) positionToolGroupFlyout(group);
            return;
        }
        if (!btn) return;
        if (btn.id === 'add-arrow-btn') setCurrentTool('arrow');
        else if (btn.id === 'add-text-btn') setCurrentTool('text');
        else if (btn.id === 'add-comment-btn') setCurrentTool('comment');
        else if (btn.id === 'add-link-btn') setCurrentTool('link');
        else if (btn.id === 'add-box-btn') setCurrentTool('box');
        else if (btn.id === 'add-circle-btn') setCurrentTool('circle');
        else if (btn.id === 'add-measure-btn') setCurrentTool('measure');
        else if (btn.id === 'add-grid-btn') setCurrentTool('grid');
        else if (btn.id === 'add-text-list-btn' || btn.id === 'add-textList-btn') setCurrentTool('textList');
        else if (btn.id === 'add-counter-btn') setCurrentTool('counter');
        else if (btn.id === 'draw-btn') setCurrentTool('draw');
        else if (btn.id === 'eyedropper-btn') setCurrentTool('eyedropper');
        else if (btn.id === 'select-tool-btn') setCurrentTool(null);
        if (flyout && document.activeElement && flyout.contains(document.activeElement) && document.activeElement.blur) {
            document.activeElement.blur();
        }
        window._closeAllToolGroupFlyouts(null, { dismissHover: true });
    });

    if (alignBtn) alignBtn.addEventListener('click', autoAlignSelection);
    const alignGridBtn = document.getElementById('align-grid-btn');
    if (alignGridBtn) alignGridBtn.addEventListener('click', autoAlignSelection);
    const alignRowBtn = document.getElementById('align-row-btn');
    if (alignRowBtn) alignRowBtn.addEventListener('click', alignHorizontalRow);
    const alignColBtn = document.getElementById('align-col-btn');
    if (alignColBtn) alignColBtn.addEventListener('click', alignVerticalColumn);
    const alignLeftBtn = document.getElementById('align-left-btn');
    if (alignLeftBtn) alignLeftBtn.addEventListener('click', alignLeft);
    const alignCenterHBtn = document.getElementById('align-center-h-btn');
    if (alignCenterHBtn) alignCenterHBtn.addEventListener('click', alignCenterH);
    const alignRightBtn = document.getElementById('align-right-btn');
    if (alignRightBtn) alignRightBtn.addEventListener('click', alignRight);
    const alignTopBtn = document.getElementById('align-top-btn');
    if (alignTopBtn) alignTopBtn.addEventListener('click', alignTop);
    const alignMiddleVBtn = document.getElementById('align-middle-v-btn');
    if (alignMiddleVBtn) alignMiddleVBtn.addEventListener('click', alignMiddleV);
    const alignBottomBtn = document.getElementById('align-bottom-btn');
    if (alignBottomBtn) alignBottomBtn.addEventListener('click', alignBottom);
    const distributeHBtn = document.getElementById('distribute-h-btn');
    if (distributeHBtn) distributeHBtn.addEventListener('click', distributeHorizontally);
    const distributeVBtn = document.getElementById('distribute-v-btn');
    if (distributeVBtn) distributeVBtn.addEventListener('click', distributeVertically);

    const centerViewBtn = document.getElementById('center-view-btn');
    if (centerViewBtn) centerViewBtn.addEventListener('click', centerView);
    if (centerSelectedBtn) centerSelectedBtn.addEventListener('click', focusOnSelection);

    if (showGridToggle) showGridToggle.addEventListener('change', e => { showGrid = e.target.checked; saveSettings(); requestUpdate(); });
    if (snapGridToggle) snapGridToggle.addEventListener('change', e => { snapToGrid = e.target.checked; saveSettings() });
    if (dropShadowToggle) dropShadowToggle.addEventListener('change', e => { showDropShadow = e.target.checked; saveSettings(); requestUpdate(); });
    if (showNotificationsToggle) showNotificationsToggle.addEventListener('change', e => { showNotifications = e.target.checked; saveSettings() });

    if (gridSizeSlider) gridSizeSlider.addEventListener('input', e => { gridSize = parseInt(e.target.value); gridSizeValue.textContent = `${gridSize}px`; saveSettings(); requestUpdate(); });
    if (gridOpacitySlider) gridOpacitySlider.addEventListener('input', e => { gridOpacity = parseFloat(e.target.value); gridOpacityValue.textContent = `${Math.round(gridOpacity * 100)}%`; saveSettings(); requestUpdate(); });

    if (deleteItemBtn) deleteItemBtn.addEventListener('click', deleteSelectedItems);

    const updateColor = (key, value) => {
        const proj = projects.find(p => p.id === activeProjectId);
        if (proj) {
            proj.data[key] = value;
            if (key === 'canvasBackgroundColor') canvasBackgroundColor = value;
            else if (key === 'accentColor') accentColor = value;
            else if (key === 'gridColor') gridColor = value;
            updateUIColors();
            requestUpdate();
            scheduleAutoSave();
        }
    };

    if (bgColorPicker) bgColorPicker.addEventListener('input', e => updateColor('canvasBackgroundColor', e.target.value));
    if (accentColorPicker) accentColorPicker.addEventListener('input', e => updateColor('accentColor', e.target.value));
    if (toolbarAccentColorPicker) toolbarAccentColorPicker.addEventListener('input', e => updateColor('accentColor', e.target.value));
    if (gridColorPicker) gridColorPicker.addEventListener('input', e => updateColor('gridColor', e.target.value));

    if (itemOpacitySlider) {
        itemOpacitySlider.addEventListener('input', e => {
            const t = parseFloat(e.target.value);
            selectedItems.forEach(e => { e.opacity = t });
            itemOpacityValue.textContent = `${Math.round(t * 100)}%`;
            requestUpdate();
        });
        itemOpacitySlider.addEventListener('change', () => { saveStateForUndo() });
    }

    if (toggleBoxStyleBtn) toggleBoxStyleBtn.addEventListener('click', toggleBoxStyle);
    if (videoPlayPauseBtn) {
        videoPlayPauseBtn.addEventListener('click', () => {
            if (selectedItems.length === 1 && selectedItems[0].type === 'video') {
                const item = selectedItems[0];
                if (item.video) {
                    if (item.video.paused) {
                        ensureVideoSrc(item);
                        item.video.play().catch(e => console.log(e));
                        item.isPlaying = true;
                    } else {
                        item.video.pause();
                        item.isPlaying = false;
                    }
                    updateSelectionToolbar();
                    requestUpdate();
                }
            }
        });
    }
    if (videoMuteBtn) {
        videoMuteBtn.addEventListener('click', () => {
            if (selectedItems.length === 1 && selectedItems[0].type === 'video') {
                const item = selectedItems[0];
                if (item.video) {
                    item.video.muted = !item.video.muted;
                    item.isMuted = item.video.muted;
                    updateSelectionToolbar();
                    saveStateForUndo();
                    requestUpdate();
                }
            }
        });
    }
    if (groupBtn) groupBtn.addEventListener('click', groupSelectedItems);
    if (groupOrderedBtn) groupOrderedBtn.addEventListener('click', groupOrderedItems);
    if (ungroupBtn) ungroupBtn.addEventListener('click', ungroupSelectedItems);

    if (scaleBtn) scaleBtn.addEventListener('click', () => setActiveGizmo('scale'));
    if (rotateBtn) rotateBtn.addEventListener('click', () => setActiveGizmo('rotate'));
    if (resetTransformBtn) resetTransformBtn.addEventListener('click', resetItemTransform);
    if (flipHorizontalBtn) flipHorizontalBtn.addEventListener('click', flipHorizontal);
    if (flipVerticalBtn) flipVerticalBtn.addEventListener('click', flipVertical);
    if (pinBtn) pinBtn.addEventListener('click', togglePin);
    if (duplicateSelectionBtn) duplicateSelectionBtn.addEventListener('click', duplicateItems);
    if (exportSelectionPngBtn) exportSelectionPngBtn.addEventListener('click', exportSelectionAsPng);
    if (contextExportSelectionBtn) contextExportSelectionBtn.addEventListener('click', () => {
        exportSelectionAsPng();
        if (contextMenu) contextMenu.style.display = 'none';
    });
    if (deleteSelectionBtn) deleteSelectionBtn.addEventListener('click', deleteSelectedItems);
    if (bringFrontBtn) bringFrontBtn.addEventListener('click', bringSelectedToFront);
    if (sendBackBtn) sendBackBtn.addEventListener('click', sendSelectedToBack);

    if (fontFamilySelect) fontFamilySelect.addEventListener('change', setTextFontFamily);
    if (textAlignLeftBtn) textAlignLeftBtn.addEventListener('click', () => setTextAlign('left'));
    if (textAlignCenterBtn) textAlignCenterBtn.addEventListener('click', () => setTextAlign('center'));
    if (textAlignRightBtn) textAlignRightBtn.addEventListener('click', () => setTextAlign('right'));
    if (textStyleBoldBtn) textStyleBoldBtn.addEventListener('click', toggleTextStyleBold);
    if (textStyleItalicBtn) textStyleItalicBtn.addEventListener('click', toggleTextStyleItalic);

    if (gridRowsInput) gridRowsInput.addEventListener('change', e => updateGridDimension('rows', e.target.value));
    if (gridColsInput) gridColsInput.addEventListener('change', e => updateGridDimension('cols', e.target.value));

    if (measureUnitSelect) measureUnitSelect.addEventListener('change', updateMeasureUnit);

    if (textEditor) {
        textEditor.addEventListener('blur', finishEditingText);
        textEditor.addEventListener('input', autoResizeTextEditor);
        textEditor.addEventListener('keydown', e => {
            const commitBoxOrCircle = (e.key === 'Enter' && !e.shiftKey && currentlyEditingText && (currentlyEditingText.type === 'box' || currentlyEditingText.type === 'circle'));
            if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) || commitBoxOrCircle) {
                e.preventDefault();
                finishEditingText();
            }
        });
    }

    if (itemColorPicker) {
        itemColorPicker.addEventListener('input', e => {
            if (selectedItems.length === 1 && COLORABLE_ITEM_TYPES.includes(selectedItems[0].type)) {
                selectedItems[0].color = e.target.value;
                selectedItems[0]._isDirty = true;
                requestUpdate();
            }
        });
        itemColorPicker.addEventListener('change', () => {
            if (selectedItems.length === 1 && COLORABLE_ITEM_TYPES.includes(selectedItems[0].type)) {
                saveStateForUndo();
            }
        });
    }

    if (boxShapeContainer) {
        boxShapeContainer.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-box-shape]');
            if (!btn) return;
            const nextShape = btn.dataset.boxShape;
            let changed = false;
            selectedItems.forEach(item => {
                if (item.type === 'box' && (item.shape || 'rect') !== nextShape) {
                    item.shape = nextShape;
                    item._isDirty = true;
                    changed = true;
                }
            });
            if (changed) {
                updateSelectionToolbar();
                saveStateForUndo();
                requestUpdate();
            }
        });
    }

    if (connectorLabelInput) {
        let connLabelEditOpen = false;
        connectorLabelInput.addEventListener('focus', () => {
            connLabelEditOpen = false;
        });
        connectorLabelInput.addEventListener('input', () => {
            if (selectedItems.length !== 1 || selectedItems[0].type !== 'connector') return;
            if (!connLabelEditOpen) {
                saveStateForUndo();
                connLabelEditOpen = true;
            }
            selectedItems[0].label = connectorLabelInput.value;
            scheduleAutoSave();
            requestUpdate();
        });
        connectorLabelInput.addEventListener('change', () => {
            if (selectedItems.length !== 1 || selectedItems[0].type !== 'connector') return;
            saveStateForUndo();
            connLabelEditOpen = false;
        });
        connectorLabelInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                connectorLabelInput.blur();
            }
        });
    }

    if (connectorArrowBtn) {
        connectorArrowBtn.addEventListener('click', () => {
            if (selectedItems.length !== 1 || selectedItems[0].type !== 'connector') return;
            const conn = selectedItems[0];
            const cur = conn.arrow || 'end';
            conn.arrow = cur === 'end' ? 'both' : (cur === 'both' ? 'none' : 'end');
            updateSelectionToolbar();
            saveStateForUndo();
            requestUpdate();
        });
    }

    if (noteBgColorInput) {
        noteBgColorInput.addEventListener('input', e => {
            if (selectedItems.length === 1 && selectedItems[0].type === 'text') {
                selectedItems[0].bgColor = e.target.value;
                selectedItems[0]._isDirty = true;
                requestUpdate();
            }
        });
        noteBgColorInput.addEventListener('change', () => {
            if (selectedItems.length === 1 && selectedItems[0].type === 'text') {
                saveStateForUndo();
            }
        });
    }

    const itemColorEyedropper = document.getElementById('item-color-eyedropper');
    if (itemColorEyedropper) {
        itemColorEyedropper.addEventListener('click', async () => {
            if (window.EyeDropper) {
                const eyeDropper = new EyeDropper();
                try {
                    const result = await eyeDropper.open();
                    const hexColor = result.sRGBHex;
                    if (selectedItems.length === 1 && COLORABLE_ITEM_TYPES.includes(selectedItems[0].type)) {
                        selectedItems[0].color = hexColor;
                        selectedItems[0]._isDirty = true;
                        if (itemColorPicker) itemColorPicker.value = hexColor;
                        saveStateForUndo();
                        requestUpdate();
                    }
                } catch (e) {
                    console.log("EyeDropper closed or cancelled");
                }
            } else {
                _pickingForElement = 'color';
                setCurrentTool('eyedropper');
            }
        });
    }

    const noteBgEyedropper = document.getElementById('note-bg-eyedropper');
    if (noteBgEyedropper) {
        noteBgEyedropper.addEventListener('click', async () => {
            if (window.EyeDropper) {
                const eyeDropper = new EyeDropper();
                try {
                    const result = await eyeDropper.open();
                    const hexColor = result.sRGBHex;
                    if (selectedItems.length === 1 && selectedItems[0].type === 'text') {
                        selectedItems[0].bgColor = hexColor;
                        if (noteBgColorInput) noteBgColorInput.value = hexColor;
                        saveStateForUndo();
                        requestUpdate();
                    }
                } catch (e) {
                    console.log("EyeDropper closed or cancelled");
                }
            } else {
                _pickingForElement = 'bgColor';
                setCurrentTool('eyedropper');
            }
        });
    }

    if (confirmNewBtn) {
        confirmNewBtn.addEventListener('click', () => {
            const cb = _activeConfirmCallback || resetBoard;
            hideConfirmationModal();
            cb();
        });
    }
    if (cancelNewBtn) cancelNewBtn.addEventListener('click', hideConfirmationModal);
    if (confirmationModalOverlay) {
        confirmationModalOverlay.addEventListener('click', (e) => {
            if (e.target === confirmationModalOverlay) hideConfirmationModal();
        });
    }

    if (confirmCloseBtn) confirmCloseBtn.addEventListener('click', actuallyCloseTab);
    if (cancelCloseBtn) cancelCloseBtn.addEventListener('click', hideCloseBoardModal);
    if (closeBoardModalOverlay) {
        closeBoardModalOverlay.addEventListener('click', (e) => {
            if (e.target === closeBoardModalOverlay) hideCloseBoardModal();
        });
    }

    if (downloadImageBtn) downloadImageBtn.addEventListener('click', downloadSourceImage);

    // Modal confirmation is handled at the end of the file
    // Ctrl/Cmd+Shift+O (Group Ordered) is handled safely inside handleKeyDown()


    const iconOptions = ['none', 'star', 'eyedropper', 'sparkles', 'cursor', 'info'];
    iconOptions.forEach(icon => {
        const btn = document.createElement('button');
        btn.className = 'icon-picker-btn';
        btn.dataset.icon = icon;
        if (icon === 'none') {
            btn.innerHTML = `<iconify-icon icon="lucide:ban" width="18" height="18"></iconify-icon><span>None</span>`;
        } else {
            const lucideMap = {
                'star': 'lucide:star',
                'eyedropper': 'lucide:pipette',
                'sparkles': 'lucide:sparkles',
                'cursor': 'lucide:mouse-pointer-2',
                'info': 'lucide:info'
            };
            btn.innerHTML = `<iconify-icon icon="${lucideMap[icon]}" width="18" height="18"></iconify-icon>`;
        }
        btn.onclick = () => {
            if (selectedItems.length === 1 && selectedItems[0].type === 'comment') {
                selectedItems[0].icon = icon;
                updateCommentDimensions(selectedItems[0]);
                saveStateForUndo();
            }
            iconPickerPanel.style.display = 'none';
        };
        iconPickerPanel.appendChild(btn);
    });

    commentIconBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const isVisible = iconPickerPanel.style.display === 'flex';
        if (isVisible) {
            iconPickerPanel.style.display = 'none';
            return;
        }
        const rect = commentIconBtn.getBoundingClientRect();
        iconPickerPanel.style.display = 'flex';
        const panelWidth = iconPickerPanel.offsetWidth;
        const panelHeight = iconPickerPanel.offsetHeight;
        const screenPadding = 8;
        const clampedLeft = Math.max(screenPadding, Math.min(rect.left, window.innerWidth - panelWidth - screenPadding));
        const clampedTop = Math.max(screenPadding, Math.min(rect.bottom + 5, window.innerHeight - panelHeight - screenPadding));
        iconPickerPanel.style.left = `${clampedLeft}px`;
        iconPickerPanel.style.top = `${clampedTop}px`;
    });

    document.addEventListener('click', (e) => {
        if (iconPickerPanel.style.display === 'flex' && !iconPickerPanel.contains(e.target) && e.target !== commentIconBtn && !commentIconBtn.contains(e.target)) {
            iconPickerPanel.style.display = 'none';
        }
    });
}

function positionToolGroupFlyout(group) {
    if (!group) return;
    const flyout = group.querySelector(':scope > .tool-group-flyout') || group.querySelector('.tool-group-flyout');
    const leftBar = document.getElementById('left-bar');
    if (!flyout || !leftBar) return;

    const wasHidden = getComputedStyle(flyout).display === 'none';
    if (wasHidden) {
        flyout.style.visibility = 'hidden';
        flyout.style.display = 'flex';
    }

    flyout.style.position = 'fixed';
    flyout.style.transform = 'none';
    flyout.style.animation = 'none';
    flyout.style.right = 'auto';

    const leftBarRect = leftBar.getBoundingClientRect();
    const groupRect = group.getBoundingClientRect();
    const flyoutRect = flyout.getBoundingClientRect();
    const flyoutWidth = flyoutRect.width || flyout.offsetWidth || 130;
    const flyoutHeight = flyoutRect.height || flyout.offsetHeight || 48;
    const pad = 8;

    if (window.innerWidth > 768) {
        const desiredLeft = Math.max(pad, Math.min(leftBarRect.right + pad, window.innerWidth - flyoutWidth - pad));
        const maxTop = Math.max(pad, window.innerHeight - flyoutHeight - pad);
        const desiredTop = Math.max(pad, Math.min(groupRect.top, maxTop));

        flyout.style.bottom = 'auto';
        flyout.style.left = `${desiredLeft}px`;
        flyout.style.top = `${desiredTop}px`;

        const checkRect = flyout.getBoundingClientRect();
        const dx = checkRect.left - desiredLeft;
        const dy = checkRect.top - desiredTop;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
            flyout.style.left = `${desiredLeft - dx}px`;
            flyout.style.top = `${desiredTop - dy}px`;
        }

        const finalRect = flyout.getBoundingClientRect();
        const bridgeW = Math.max(16, Math.ceil(finalRect.left - groupRect.right) + 2);
        const bridgeTop = Math.min(0, Math.floor(groupRect.top - finalRect.top));
        const bridgeBottom = Math.min(0, Math.floor(finalRect.bottom - groupRect.bottom));
        flyout.style.setProperty('--flyout-bridge-w', `${bridgeW}px`);
        flyout.style.setProperty('--flyout-bridge-top', `${bridgeTop}px`);
        flyout.style.setProperty('--flyout-bridge-bottom', `${bridgeBottom}px`);
    } else {
        const desiredBottomOffset = Math.max(pad, window.innerHeight - leftBarRect.top + pad);
        const maxLeft = Math.max(pad, window.innerWidth - flyoutWidth - pad);
        const centeredLeft = groupRect.left + (groupRect.width - flyoutWidth) / 2;
        const desiredLeft = Math.max(pad, Math.min(centeredLeft, maxLeft));

        flyout.style.top = 'auto';
        flyout.style.bottom = `${desiredBottomOffset}px`;
        flyout.style.left = `${desiredLeft}px`;

        const desiredViewportBottom = Math.min(window.innerHeight - pad, Math.max(flyoutHeight + pad, window.innerHeight - desiredBottomOffset));
        const checkRect = flyout.getBoundingClientRect();
        const dx = checkRect.left - desiredLeft;
        const dBottom = checkRect.bottom - desiredViewportBottom;
        if (Math.abs(dx) > 0.5 || Math.abs(dBottom) > 0.5) {
            flyout.style.left = `${desiredLeft - dx}px`;
            flyout.style.bottom = `${desiredBottomOffset + dBottom}px`;
        }

        const finalRect = flyout.getBoundingClientRect();
        const bridgeH = Math.max(20, Math.ceil(groupRect.top - finalRect.bottom) + 4);
        flyout.style.setProperty('--flyout-bridge-h', `${bridgeH}px`);
    }

    if (wasHidden) {
        flyout.style.display = '';
        flyout.style.visibility = '';
    }
}
function resizeCanvas() {
    if (!activeProjectId || projects.find(e => e.id === activeProjectId)?.type !== 'moodinfinite') return;
    const t = document.getElementById('content-area');
    if (!t || !canvas) return;
    const o = canvas.width, a = canvas.height, i = t.clientWidth, r = t.clientHeight;
    // A hidden board reports 0×0. Writing that into the canvas leaves a blank board after the next show.
    if (i < 1 || r < 1) return;
    if (o === i && a === r) return;
    if (!cameraZoom || isNaN(cameraZoom)) cameraZoom = 1;
    cameraOffset.x -= (i - o) / (2 * cameraZoom);
    cameraOffset.y -= (r - a) / (2 * cameraZoom);
    canvas.width = i;
    canvas.height = r;
    requestUpdate();
}
function registerVideoFrameCallback(video) {
    if (video._hasFrameCallback) return;
    if (video.requestVideoFrameCallback) {
        video._hasFrameCallback = true;
        const cb = () => {
            if (!video.paused && video.src) {
                requestUpdate();
                video.requestVideoFrameCallback(cb);
            } else {
                video._hasFrameCallback = false;
            }
        };
        video.requestVideoFrameCallback(cb);
    }
}

function hasPlayingVideoInViewport() {
    if (!activeProjectId) return false;
    const activeProject = projects.find(p => p.id === activeProjectId);
    if (!activeProject || activeProject.type !== 'moodinfinite') return false;

    const checkVideoList = (list) => list.some(e => {
        if (!e) return false;
        if (e.type === 'group' && Array.isArray(e.items)) return checkVideoList(e.items);
        if (e.type !== 'video' || !e.video || e.video.paused) return false;

        if (e.video.requestVideoFrameCallback) {
            registerVideoFrameCallback(e.video);
            return false;
        }

        const padding = 50 / cameraZoom;
        const vStart = screenToWorld({ x: -padding, y: -padding });
        const vEnd = screenToWorld({ x: canvas.width + padding, y: canvas.height + padding });
        if (!vStart || !vEnd) return false;

        const minX = Math.min(vStart.x, vEnd.x);
        const maxX = Math.max(vStart.x, vEnd.x);
        const minY = Math.min(vStart.y, vEnd.y);
        const maxY = Math.max(vStart.y, vEnd.y);

        const box = getItemBoundingBox(e);
        return !(box.x + box.width < minX || box.x > maxX ||
                 box.y + box.height < minY || box.y > maxY);
    });

    return checkVideoList(items);
}

function gameLoop() {
    rafId = 0;
    if (needsUpdate || hasPlayingVideoInViewport()) {
        if (pointerHeld) {
            schedulePresentedDraw();
        } else {
            draw();
            needsUpdate = false;
        }
    }
    if (needsUpdate || hasPlayingVideoInViewport()) {
        scheduleFrame();
    }
}

function moodboardHasImageCard(list) {
    if (!Array.isArray(list)) return false;
    for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item) continue;
        if (item.type === 'image') return true;
        if (item.type === 'group' && moodboardHasImageCard(item.items)) return true;
    }
    return false;
}

function syncGenMetaSearchVisibility() {
    const form = document.getElementById('gen-meta-search');
    if (!form) return;
    const project = projects.find((entry) => entry && entry.id === activeProjectId);
    const show = !window.isShareReadOnly() && !!(project && project.type === 'moodinfinite' && moodboardHasImageCard(items));
    form.hidden = !show;
    if (!show && form.contains(document.activeElement)) {
        const fallback = document.getElementById('select-tool-btn');
        if (fallback && typeof fallback.focus === 'function') fallback.focus();
    }
}

function getEffectiveZoom(targetCtx) {
    return (targetCtx === ctx) ? (cameraZoom || 1) : 1;
}

function syncToolActiveOverlays() {
    const active = currentTool !== null;
    const mtOverlay = document.getElementById('moodtone-nodes-overlay');
    if (mtOverlay) mtOverlay.classList.toggle('tool-active', active);
    const genOverlay = document.getElementById('comfy-gen-nodes-overlay');
    if (genOverlay) genOverlay.classList.toggle('tool-active', active);
}

function draw() {
    if (!activeProjectId || projects.find(e => e.id === activeProjectId)?.type !== 'moodinfinite') {
        syncGenMetaSearchVisibility();
        return;
    }

    // Culling: Calculate visible viewport in world coordinates
    const padding = 50 / cameraZoom; // Extra margin to prevent flickering
    const vStart = screenToWorld({ x: -padding, y: -padding });
    const vEnd = screenToWorld({ x: canvas.width + padding, y: canvas.height + padding });
    const viewport = {
        minX: (vStart && vEnd) ? Math.min(vStart.x, vEnd.x) : -1e9,
        minY: (vStart && vEnd) ? Math.min(vStart.y, vEnd.y) : -1e9,
        maxX: (vStart && vEnd) ? Math.max(vStart.x, vEnd.x) : 1e9,
        maxY: (vStart && vEnd) ? Math.max(vStart.y, vEnd.y) : 1e9
    };

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    try {
    ctx.setLineDash([]); // Ensure line dash is reset at the start of each frame
    if (cameraZoom === 0 || isNaN(cameraZoom)) cameraZoom = 1;
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.scale(cameraZoom, cameraZoom);
    ctx.translate(-canvas.width / 2 + cameraOffset.x, -canvas.height / 2 + cameraOffset.y);
    if (showGrid) drawGrid();

    const selectedSet = new Set(selectedItems);
    const drawItem = (e) => {
        if (!e || e.isHidden) return;
        let saved = false;
        try {
            // Culling Check. Reuse the box cached on the item when geometry has not changed
            // so a steady camera frame does not recompute trigonometry for every item.
            // Reroute bounds depend on cameraZoom, so those always go through getItemBoundingBox.
            if (e.type !== 'connector') {
                const canUseCachedBox =
                    e.type !== 'reroute' &&
                    e.type !== 'text' &&
                    !_hasLiveGanttLink(e) &&
                    !(e.type === 'group' && _groupHasTextDescendant(e)) &&
                    e._cachedBox &&
                    !e._isDirty;
                const box = canUseCachedBox ? e._cachedBox : getItemBoundingBox(e);
                if (box.x + box.width < viewport.minX || box.x > viewport.maxX ||
                    box.y + box.height < viewport.minY || box.y > viewport.maxY) {
                    if (e.type === 'video' && e.video) {
                        if (!e.video.paused) {
                            e.video.pause();
                        }
                        const viewportWidth = viewport.maxX - viewport.minX;
                        const viewportHeight = viewport.maxY - viewport.minY;
                        const farThresholdX = viewportWidth * 2;
                        const farThresholdY = viewportHeight * 2;
                        if (box.x + box.width < viewport.minX - farThresholdX || box.x > viewport.maxX + farThresholdX ||
                            box.y + box.height < viewport.minY - farThresholdY || box.y > viewport.maxY + farThresholdY) {
                            releaseVideoSrc(e.video);
                        }
                    } else if (e.type === 'group' && Array.isArray(e.items)) {
                        const viewportWidth = viewport.maxX - viewport.minX;
                        const viewportHeight = viewport.maxY - viewport.minY;
                        const farThresholdX = viewportWidth * 2;
                        const farThresholdY = viewportHeight * 2;
                        if (box.x + box.width < viewport.minX - farThresholdX || box.x > viewport.maxX + farThresholdX ||
                            box.y + box.height < viewport.minY - farThresholdY || box.y > viewport.maxY + farThresholdY) {
                            pauseAndReleaseVideos(e.items);
                        }
                    }
                    return;
                } else if (e.type === 'video' && e.video) {
                    if (cameraZoom < 0.15) {
                        if (!e.video.paused) e.video.pause();
                    } else {
                        ensureVideoSrc(e);
                        if (e.video.paused && e.isPlaying) {
                            e.video.play().catch(err => {});
                        }
                    }
                }
            }

            ctx.save();
            saved = true;
            ctx.globalAlpha = e.opacity ?? 1;

            if (showDropShadow && selectedSet.has(e)) {
                ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
                ctx.shadowBlur = 15 / cameraZoom;
                ctx.shadowOffsetX = 4 / cameraZoom;
                ctx.shadowOffsetY = 4 / cameraZoom;
            }

            if (e.type === 'image') drawImageItem(ctx, e);
            else if (e.type === 'video') drawVideoItem(ctx, e);
            else if (e.type === 'arrow') drawArrow(ctx, e);
            else if (e.type === 'text') drawTextItem(ctx, e);
            else if (e.type === 'box') drawBoxItem(ctx, e);
            else if (e.type === 'circle') drawCircleItem(ctx, e);
            else if (e.type === 'measure') drawMeasureItem(ctx, e);
            else if (e.type === 'stroke') drawStrokeItem(ctx, e);
            else if (e.type === 'grid') drawGridItem(ctx, e);
            else if (e.type === 'group') drawGroupItem(ctx, e);
            else if (e.type === 'comment') drawCommentItem(ctx, e);
            else if (e.type === 'link') drawLinkItem(ctx, e);
            else if (e.type === 'textList') drawTextListItem(ctx, e);
            else if (e.type === 'counter') drawCounterItem(ctx, e);
            else if (e.type === 'reroute') drawRerouteItem(ctx, e);
            else if (e.type === 'connector') drawConnectorItem(e);
            else if (e.type === 'genNode') {
                // DOM overlay renders interactive node; fallback to canvas on PNG export or zoomed far out (< 0.25).
                if ((typeof isExportingPng !== 'undefined' && isExportingPng) || (typeof isExportingToPng !== 'undefined' && isExportingToPng) || ctx !== window.ctx || (cameraZoom || 1) < 0.25) {
                    if (window.ComfyGenNodeManager) {
                        window.ComfyGenNodeManager.drawGenNodeOnCanvas(ctx, e);
                    }
                }
            } else if (e.type === 'moodtone') {
                if ((typeof isExportingPng !== 'undefined' && isExportingPng) || (typeof isExportingToPng !== 'undefined' && isExportingToPng) || ctx !== window.ctx || (cameraZoom || 1) < 0.25) {
                    if (window.MoodtoneNodeManager) {
                        window.MoodtoneNodeManager.drawMoodtoneOnCanvas(ctx, e);
                    }
                }
            }

            ctx.restore();
            saved = false;
        } catch (err) {
            console.error("Error drawing item:", e, err);
            if (saved) ctx.restore();
        }
    };

    // One walk, then the overlay layers, instead of four full scans.
    const laterConnectors = [];
    const laterLinks = [];
    const laterComments = [];
    for (let i = 0; i < items.length; i++) {
        const e = items[i];
        if (!e) continue;
        if (e.type === 'connector') laterConnectors.push(e);
        else if (e.type === 'link') laterLinks.push(e);
        else if (e.type === 'comment') laterComments.push(e);
        else drawItem(e);
    }
    for (let i = 0; i < laterConnectors.length; i++) drawItem(laterConnectors[i]);
    for (let i = 0; i < laterLinks.length; i++) drawItem(laterLinks[i]);
    for (let i = 0; i < laterComments.length; i++) drawItem(laterComments[i]);

    selectedItems.forEach(e => { drawSelection(e) });

    if (typeof isDraggingConnector !== 'undefined' && isDraggingConnector && typeof tempConnector !== 'undefined' && tempConnector) {
        drawConnectorItem(tempConnector);
    }

    if (hoveredItem && (!isDragging || (typeof isDraggingConnector !== 'undefined' && isDraggingConnector))) {
        // GenNodes have square ports on their DOM element, so skip drawing default canvas circles
        if (hoveredItem.type !== 'genNode') {
            const ports = getItemPorts(hoveredItem);
            ports.forEach(p => {
                ctx.beginPath();
                ctx.arc(p.x, p.y, 6 / cameraZoom, 0, Math.PI * 2);
                ctx.fillStyle = canvasBackgroundColor;
                ctx.fill();
                ctx.lineWidth = 2 / cameraZoom;
                ctx.strokeStyle = accentColor;
                ctx.stroke();
            });
        }
    }

    if (typeof hoveredPort !== 'undefined' && hoveredPort) {
        if (hoveredPort.item && hoveredPort.item.type === 'genNode') {
            const size = 12 / cameraZoom;
            ctx.beginPath();
            ctx.rect(hoveredPort.x - size / 2, hoveredPort.y - size / 2, size, size);
            ctx.fillStyle = accentColor;
            ctx.fill();
        } else {
            ctx.beginPath();
            ctx.arc(hoveredPort.x, hoveredPort.y, 8 / cameraZoom, 0, Math.PI * 2);
            ctx.fillStyle = accentColor;
            ctx.fill();
        }
    }

    if (isSelectingBox) drawSelectionBox();

    // Update toolbar position every frame to stay in sync with camera and moving items
    if (selectedItems.length > 0 && selectionToolbar.style.display === 'flex') {
        updateToolbarPosition();
    }

    } finally {
        ctx.restore();
    }
    syncCanvasChrome();
}

function syncCanvasChrome() {
    const zoomEl = document.getElementById('canvas-zoom-readout');
    if (zoomEl) {
        const label = Math.round((cameraZoom || 1) * 100) + '%';
        if (zoomEl.textContent !== label) zoomEl.textContent = label;
    }
    const guide = document.getElementById('canvas-empty-guide');
    if (guide) {
        const show = items.length === 0;
        if (guide.hidden === show) guide.hidden = !show;
        guide.classList.toggle('tool-active', Boolean(currentTool));
    }
    syncGenMetaSearchVisibility();
    syncCanvasMinimap();
    syncGridCellOverlay();
    syncFlowNodeOverlay();
    if (typeof syncTextListOverlay === 'function') syncTextListOverlay();
    if (window.ComfyGenNodeManager && typeof window.ComfyGenNodeManager.syncAllNodes === 'function') {
        window.ComfyGenNodeManager.syncAllNodes();
    }
    if (window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager.syncAllNodes === 'function') {
        window.MoodtoneNodeManager.syncAllNodes();
    }
    syncToolActiveOverlays();
}

let minimapFrame = null;
let _lastToolbarCssCache = { bottom: '', width: '', right: '' };

function updateMobileBottomToolbarHeight() {
    const bar = document.getElementById('left-bar');
    if (!bar) return;
    const rect = bar.getBoundingClientRect();
    if (window.innerWidth <= 768) {
        if (rect.height > 0) {
            const val = `${Math.ceil(rect.height)}px`;
            if (_lastToolbarCssCache.bottom !== val) {
                _lastToolbarCssCache.bottom = val;
                document.documentElement.style.setProperty('--bottom-toolbar-height', val);
            }
        }
        return;
    }
    if (rect.width > 0) {
        const wVal = `${Math.ceil(rect.width)}px`;
        const rVal = `${Math.ceil(rect.right)}px`;
        if (_lastToolbarCssCache.width !== wVal) {
            _lastToolbarCssCache.width = wVal;
            document.documentElement.style.setProperty('--left-toolbar-width', wVal);
        }
        if (_lastToolbarCssCache.right !== rVal) {
            _lastToolbarCssCache.right = rVal;
            document.documentElement.style.setProperty('--left-toolbar-right', rVal);
        }
    }
}

const H_SCROLL_HINT_EPS = 2;
const hScrollHintPairs = [
    ['#tabs-bar', '#tabs-bar > .h-scroll-track'],
    ['#left-bar', '#left-bar > .h-scroll-track'],
];

function hScrollCanScroll(el) {
    if (!el) return false;
    const ox = getComputedStyle(el).overflowX;
    if (ox === 'hidden' || ox === 'clip' || ox === 'visible') return false;
    return el.scrollWidth - el.clientWidth > H_SCROLL_HINT_EPS;
}

function hScrollScroller(host, track) {
    if (hScrollCanScroll(track)) return track;
    if (hScrollCanScroll(host)) return host;
    return track || host;
}

// Flex tracks drop padding-inline-end, so a ::after spacer keeps the last control
// reachable. That spacer is part of scrollWidth but is not more content.
function hScrollEndPadding(el) {
    if (!el) return 0;
    const own = parseFloat(getComputedStyle(el).paddingRight) || 0;
    const pseudo = getComputedStyle(el, '::after');
    if (!pseudo || pseudo.content === 'none' || pseudo.content === 'normal') return own;
    if (pseudo.position === 'absolute' || pseudo.position === 'fixed') return own;
    const width = parseFloat(pseudo.width);
    if (!Number.isFinite(width) || width <= 0) return own;
    const margin = (parseFloat(pseudo.marginLeft) || 0) + (parseFloat(pseudo.marginRight) || 0);
    return own + width + margin;
}

function updateHScrollOverflowHints() {
    const allowHints = window.innerWidth <= 768;
    for (const [hostSel, trackSel] of hScrollHintPairs) {
        const host = document.querySelector(hostSel);
        if (!host) continue;
        if (!allowHints) {
            host.classList.remove('can-scroll-left', 'can-scroll-right');
            continue;
        }
        const scroller = hScrollScroller(host, document.querySelector(trackSel));
        if (!scroller || scroller.scrollWidth <= scroller.clientWidth + 1) {
            host.classList.remove('can-scroll-left', 'can-scroll-right');
            continue;
        }
        const sl = scroller.scrollLeft;
        const limit = scroller.scrollWidth - hScrollEndPadding(scroller);
        host.classList.toggle('can-scroll-left', sl > H_SCROLL_HINT_EPS);
        host.classList.toggle('can-scroll-right', sl + scroller.clientWidth < limit - H_SCROLL_HINT_EPS);
    }
}

function initHScrollOverflowHints() {
    const seen = new Set();
    const watch = (el) => {
        if (!el || seen.has(el)) return;
        seen.add(el);
        el.addEventListener('scroll', updateHScrollOverflowHints, { passive: true });
        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(updateHScrollOverflowHints);
            ro.observe(el);
            for (const child of el.children) ro.observe(child);
        }
    };
    for (const [hostSel, trackSel] of hScrollHintPairs) {
        watch(document.querySelector(hostSel));
        watch(document.querySelector(trackSel));
    }
    window.addEventListener('resize', updateHScrollOverflowHints);
    updateHScrollOverflowHints();
}

function syncCanvasMinimap() {
    const root = document.getElementById('canvas-minimap');
    const map = document.getElementById('canvas-minimap-map');
    const view = document.getElementById('canvas-minimap-viewport');
    if (!root || !map || !view || !canvas) return;
    if (!items.length) {
        minimapFrame = null;
        if (!root.hidden) root.hidden = true;
        return;
    }
    if (root.hidden) root.hidden = false;

    const tl = screenToWorld({ x: 0, y: 0 });
    const br = screenToWorld({ x: canvas.width, y: canvas.height });
    let minX = Math.min(tl.x, br.x);
    let minY = Math.min(tl.y, br.y);
    let maxX = Math.max(tl.x, br.x);
    let maxY = Math.max(tl.y, br.y);
    for (let i = 0; i < items.length; i++) {
        const box = items[i] && items[i]._cachedBox;
        if (!box) continue;
        if (box.x < minX) minX = box.x;
        if (box.y < minY) minY = box.y;
        const right = box.x + box.width;
        const bottom = box.y + box.height;
        if (right > maxX) maxX = right;
        if (bottom > maxY) maxY = bottom;
    }
    const worldW = Math.max(1, maxX - minX);
    const worldH = Math.max(1, maxY - minY);
    minimapFrame = { minX, minY, worldW, worldH };
    const mw = map.width;
    const mh = map.height;
    const mctx = map.getContext('2d');
    mctx.clearRect(0, 0, mw, mh);
    mctx.fillStyle = accentColor || '#D4A359';
    for (let i = 0; i < items.length; i++) {
        const box = items[i] && items[i]._cachedBox;
        if (!box || box.width <= 0 || box.height <= 0) continue;
        const x = ((box.x - minX) / worldW) * mw;
        const y = ((box.y - minY) / worldH) * mh;
        const w = Math.max(1.5, (box.width / worldW) * mw);
        const h = Math.max(1.5, (box.height / worldH) * mh);
        mctx.fillRect(x, y, w, h);
    }
    const pad = 4;
    const vx = ((Math.min(tl.x, br.x) - minX) / worldW) * mw;
    const vy = ((Math.min(tl.y, br.y) - minY) / worldH) * mh;
    const vw = (Math.abs(br.x - tl.x) / worldW) * mw;
    const vh = (Math.abs(br.y - tl.y) / worldH) * mh;
    view.style.left = (pad + vx) + 'px';
    view.style.top = (pad + vy) + 'px';
    view.style.width = Math.max(6, vw) + 'px';
    view.style.height = Math.max(6, vh) + 'px';
}

function panCanvasToWorldPoint(world) {
    if (!world || !canvas) return;
    cameraOffset.x = canvas.width / 2 - world.x;
    cameraOffset.y = canvas.height / 2 - world.y;
    requestUpdate();
}

function worldPointOnMinimap(clientX, clientY, frame) {
    const map = document.getElementById('canvas-minimap-map');
    if (!map || !frame) return null;
    const rect = map.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const u = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const v = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    return { x: frame.minX + u * frame.worldW, y: frame.minY + v * frame.worldH };
}

const canvasMinimap = document.getElementById('canvas-minimap');
if (canvasMinimap) {
    let dragFrame = null;
    canvasMinimap.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !minimapFrame) return;
        e.preventDefault();
        e.stopPropagation();
        dragFrame = minimapFrame;
        canvasMinimap.setPointerCapture(e.pointerId);
        panCanvasToWorldPoint(worldPointOnMinimap(e.clientX, e.clientY, dragFrame));
    });
    canvasMinimap.addEventListener('pointermove', (e) => {
        if (!dragFrame) return;
        panCanvasToWorldPoint(worldPointOnMinimap(e.clientX, e.clientY, dragFrame));
    });
    const endMinimapDrag = () => { dragFrame = null; };
    canvasMinimap.addEventListener('pointerup', endMinimapDrag);
    canvasMinimap.addEventListener('pointercancel', endMinimapDrag);
    window.addEventListener('resize', () => {
        updateMobileBottomToolbarHeight();
        updateHScrollOverflowHints();
        if (newBoardPanel && newBoardPanel.classList.contains('open')) positionNewBoardPanel();
    });
    if (typeof ResizeObserver !== 'undefined') {
        const leftBar = document.getElementById('left-bar');
        if (leftBar) {
            new ResizeObserver(() => {
                updateMobileBottomToolbarHeight();
                updateHScrollOverflowHints();
            }).observe(leftBar);
        }
    }
    updateMobileBottomToolbarHeight();
    initHScrollOverflowHints();
}

function syncSnapIndicator(active, shiftKey) {
    const el = document.getElementById('canvas-snap-indicator');
    if (!el) return;
    if (!active) {
        if (!el.hidden) el.hidden = true;
        return;
    }
    const snapping = shiftKey ? !snapToGrid : snapToGrid;
    const text = snapping
        ? (shiftKey ? 'Snap on (Shift)' : 'Snap on')
        : (shiftKey ? 'Snap off (Shift)' : 'Snap off');
    if (el.hidden) el.hidden = false;
    if (el.textContent !== text) el.textContent = text;
}

function resetCanvasZoom() {
    const mid = { x: canvas.width / 2, y: canvas.height / 2 };
    const before = screenToWorld(mid);
    cameraZoom = 1;
    const after = screenToWorld(mid);
    cameraOffset.x += after.x - before.x;
    cameraOffset.y += after.y - before.y;
    syncCanvasChrome();
    requestUpdate();
}

const canvasZoomReadout = document.getElementById('canvas-zoom-readout');
if (canvasZoomReadout) canvasZoomReadout.addEventListener('click', resetCanvasZoom);

const canvasFitViewBtn = document.getElementById('canvas-fit-view-btn');
if (canvasFitViewBtn) {
    canvasFitViewBtn.addEventListener('click', () => {
        focusOnSelection();
        syncCanvasChrome();
    });
}

const CANVAS_TEMPLATES = [
    { id: 'moodboard', label: 'Moodboard', icon: 'lucide:layout-dashboard' },
    { id: 'flowchart', label: 'Flowchart', icon: 'lucide:git-branch' },
    { id: 'image-grid', label: 'Image grid', icon: 'lucide:layout-grid' },
    { id: 'mindmap', label: 'Mind map', icon: 'lucide:network' },
    { id: 'creative-brief', label: 'Creative brief', icon: 'lucide:file-text' },
    { id: 'kanban', label: 'Kanban', icon: 'lucide:columns-3' },
    { id: 'color-palette', label: 'Color palette', icon: 'lucide:swatch-book' },
];

function applyCanvasTemplate(kind) {
    if (window.isShareReadOnly()) return;
    const project = projects.find(p => p.id === activeProjectId);
    if (!project || project.type !== 'moodinfinite' || items.length) return;
    const accent = accentColor || '#D4A359';
    const stamp = Date.now();
    const mid = screenToWorld({ x: canvas.width / 2, y: canvas.height / 2 });
    const ox = mid.x - 300;
    const oy = mid.y - 90;
    const base = { rotation: 0, isPinned: false, opacity: 1, scaleX: 1, scaleY: 1 };
    let next = [];
    if (kind === 'moodboard') {
        next = [
            { ...base, id: stamp + '-note', type: 'text', text: 'Collect references here', title: 'Mood', x: ox, y: oy, width: 220, height: 150, fontSize: 16, fontFamily: 'Nunito', color: accent },
            { ...base, id: stamp + '-phrase', type: 'comment', text: 'A feeling or phrase', x: ox + 260, y: oy + 20, width: 200, height: 110, fontSize: 16, fontFamily: 'Nunito', textAlign: 'left', fontWeight: 'bold', fontStyle: 'normal', color: '#f5d76e', icon: 'none' },
            { ...base, id: stamp + '-swatch', type: 'box', color: accent, x: ox + 500, y: oy + 20, width: 120, height: 120, style: 'fill' },
        ];
    } else if (kind === 'flowchart') {
        const startId = stamp + '-start';
        const decisionId = stamp + '-decision';
        const publishId = stamp + '-publish';
        const iterateId = stamp + '-iterate';
        next = [
            { ...base, id: startId, type: 'box', shape: 'pill', style: 'fill', color: accent, text: 'Start', fontSize: 15, fontFamily: 'Nunito', x: mid.x - 340, y: mid.y - 30, width: 140, height: 60 },
            { ...base, id: decisionId, type: 'box', shape: 'diamond', style: 'outline', color: accent, text: 'Approved?', fontSize: 14, fontFamily: 'Nunito', x: mid.x - 94, y: mid.y - 52, width: 156, height: 104 },
            { ...base, id: publishId, type: 'box', shape: 'rect', style: 'fill', color: accent, text: 'Publish', fontSize: 15, fontFamily: 'Nunito', x: mid.x + 174, y: mid.y - 114, width: 156, height: 64 },
            { ...base, id: iterateId, type: 'box', shape: 'rect', style: 'outline', color: accent, text: 'Iterate', fontSize: 15, fontFamily: 'Nunito', x: mid.x + 174, y: mid.y + 50, width: 156, height: 64 },
            { id: stamp + '-link-1', type: 'connector', sourceId: startId, sourcePort: 'right', targetId: decisionId, targetPort: 'left', color: accent, arrow: 'end' },
            { id: stamp + '-link-2', type: 'connector', sourceId: decisionId, sourcePort: 'top', targetId: publishId, targetPort: 'left', color: accent, arrow: 'end', label: 'Yes' },
            { id: stamp + '-link-3', type: 'connector', sourceId: decisionId, sourcePort: 'bottom', targetId: iterateId, targetPort: 'left', color: accent, arrow: 'end', label: 'No' },
        ];
    } else if (kind === 'image-grid') {
        next = [
            { ...base, id: stamp + '-grid', type: 'grid', color: accent, x: ox + 80, y: oy, width: 420, height: 280, rows: 2, cols: 3 },
        ];
    } else if (kind === 'mindmap') {
        const coreId = stamp + '-core';
        const conceptId = stamp + '-concept';
        const refsId = stamp + '-refs';
        const styleId = stamp + '-style';
        const nextId = stamp + '-next';
        next = [
            { ...base, id: coreId, type: 'box', shape: 'pill', style: 'fill', color: accent, text: 'Core Idea', fontSize: 16, fontFamily: 'Nunito', x: mid.x - 85, y: mid.y - 32, width: 170, height: 64 },
            { ...base, id: conceptId, type: 'box', shape: 'rect', style: 'outline', color: accent, text: 'Concept', fontSize: 15, fontFamily: 'Nunito', x: mid.x - 340, y: mid.y - 140, width: 160, height: 58 },
            { ...base, id: refsId, type: 'box', shape: 'rect', style: 'outline', color: accent, text: 'References', fontSize: 15, fontFamily: 'Nunito', x: mid.x - 340, y: mid.y + 82, width: 160, height: 58 },
            { ...base, id: styleId, type: 'box', shape: 'rect', style: 'outline', color: accent, text: 'Style', fontSize: 15, fontFamily: 'Nunito', x: mid.x + 180, y: mid.y - 140, width: 160, height: 58 },
            { ...base, id: nextId, type: 'box', shape: 'rect', style: 'outline', color: accent, text: 'Next Steps', fontSize: 15, fontFamily: 'Nunito', x: mid.x + 180, y: mid.y + 82, width: 160, height: 58 },
            { id: stamp + '-mm-1', type: 'connector', sourceId: coreId, sourcePort: 'left', targetId: conceptId, targetPort: 'right', color: accent, arrow: 'none' },
            { id: stamp + '-mm-2', type: 'connector', sourceId: coreId, sourcePort: 'left', targetId: refsId, targetPort: 'right', color: accent, arrow: 'none' },
            { id: stamp + '-mm-3', type: 'connector', sourceId: coreId, sourcePort: 'right', targetId: styleId, targetPort: 'left', color: accent, arrow: 'none' },
            { id: stamp + '-mm-4', type: 'connector', sourceId: coreId, sourcePort: 'right', targetId: nextId, targetPort: 'left', color: accent, arrow: 'none' },
        ];
    } else if (kind === 'creative-brief') {
        const deliverables = [
            { text: 'Key visual frames', completed: false },
            { text: 'Color & type refs', completed: false },
            { text: 'Client sign-off', completed: false },
        ];
        const swatchColors = ['#3A342C', '#1E4E68', accent, '#F4F1EA'];
        next = [
            { ...base, id: stamp + '-brief', type: 'text', title: 'Creative Brief', text: '**Goal:** Define visual direction\n**Audience:** Primary target\n**Tone:** Bold, tactile, clear', bgColor: '#24201B', color: accent, fontSize: 14, fontFamily: 'Nunito', x: mid.x - 360, y: mid.y - 180, width: 250, height: 220 },
            { ...base, id: stamp + '-deliverables', type: 'textList', title: 'Deliverables', items: deliverables, text: deliverables.map(i => i.text).join('\n'), color: '#2E2923', fontSize: 14, fontFamily: 'Nunito', textAlign: 'left', fontWeight: 'bold', fontStyle: 'normal', x: mid.x - 360, y: mid.y + 56, width: 250, height: 140 },
            { ...base, id: stamp + '-refs', type: 'grid', color: accent, x: mid.x - 86, y: mid.y - 180, width: 446, height: 280, rows: 2, cols: 2 },
            ...swatchColors.map((col, idx) => ({
                ...base,
                id: `${stamp}-swatch-${idx + 1}`,
                type: 'box',
                shape: 'rect',
                style: 'fill',
                color: col,
                x: mid.x - 86 + idx * 116,
                y: mid.y + 132,
                width: 96,
                height: 64,
            })),
        ];
    } else if (kind === 'kanban') {
        const columns = [
            {
                key: 'todo',
                title: 'To Do',
                color: '#2E2923',
                x: mid.x - 384,
                items: [
                    { text: 'Research references', completed: false },
                    { text: 'Draft layout', completed: false },
                    { text: 'Gather assets', completed: false },
                ],
            },
            {
                key: 'doing',
                title: 'In Progress',
                color: '#1E4E68',
                x: mid.x - 122,
                items: [
                    { text: 'Hero exploration', completed: false },
                    { text: 'Color & type pass', completed: false },
                ],
            },
            {
                key: 'done',
                title: 'Done',
                color: '#294A38',
                x: mid.x + 140,
                items: [
                    { text: 'Kickoff notes', completed: true },
                    { text: 'Project folder', completed: true },
                ],
            },
        ];
        next = columns.map(col => ({
            ...base,
            id: `${stamp}-${col.key}`,
            type: 'textList',
            title: col.title,
            items: col.items,
            text: col.items.map(i => i.text).join('\n'),
            color: col.color,
            fontSize: 15,
            fontFamily: 'Nunito',
            textAlign: 'left',
            fontWeight: 'bold',
            fontStyle: 'normal',
            x: col.x,
            y: mid.y - 115,
            width: 244,
            height: 230,
        }));
    } else if (kind === 'color-palette') {
        const mtWidth = 660;
        const mtHeight = 360;
        const mtNode = window.MoodtoneNodeManager
            ? window.MoodtoneNodeManager.createItem({
                id: stamp + '-moodtone',
                x: Math.round(mid.x - mtWidth / 2),
                y: Math.round(mid.y - mtHeight / 2),
                width: mtWidth,
                height: mtHeight,
                mode: 'shades',
                baseColor: accent,
            })
            : {
                ...base,
                id: stamp + '-moodtone',
                type: 'moodtone',
                x: Math.round(mid.x - mtWidth / 2),
                y: Math.round(mid.y - mtHeight / 2),
                width: mtWidth,
                height: mtHeight,
                mode: 'shades',
                baseColor: accent,
                colors: generatePalette(accent, 'shades', []),
                lockedColors: [null, null, null, null, null],
            };
        next = [mtNode];
    } else {
        return;
    }
    if (!Array.isArray(historyStack) || !historyStack.length || historyStack[historyIndex] !== JSON.stringify(items, historyReplacer)) {
        saveStateForUndo();
    }
    next.forEach(item => {
        if (item && item.type === 'text') normalizeTextNoteDimensions(item, { preserveLargerHeight: true });
        items.push(item);
    });
    syncCanvasChrome();
    draw();
    saveStateForUndo();
    syncCanvasChrome();
    requestUpdate();
}

function createNewMoodinfiniteBoard(templateKind = '') {
    createNewProject('moodinfinite');
    if (templateKind) {
        applyCanvasTemplate(templateKind);
    }
}

const canvasTemplatePicker = document.getElementById('canvas-template-picker');
if (canvasTemplatePicker) {
    canvasTemplatePicker.addEventListener('click', (event) => {
        const button = event.target.closest('[data-template]');
        if (!button) return;
        applyCanvasTemplate(button.dataset.template);
    });
}

function drawSelection(e) {
    if (!e || e.type === 'genNode' || e.type === 'moodtone' || e.type === 'connector') return;
    if (e.type === 'reroute') {
        ctx.save();
        try {
            ctx.strokeStyle = accentColor;
            ctx.lineWidth = 2 / cameraZoom;
            ctx.beginPath();
            ctx.arc(e.x, e.y, 12 / cameraZoom, 0, Math.PI * 2);
            ctx.stroke();
        } finally {
            ctx.restore();
        }
        return;
    }
    if (selectedItems.length > 1) {
        drawSelectionOutline(e);
        return;
    }
    if ((e.type === 'arrow' || e.type === 'measure') && !e.isPinned) {
        const t = 8 / cameraZoom, o = invertColor(canvasBackgroundColor);
        ctx.save();
        try {
            ctx.fillStyle = o;
            ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
            ctx.shadowBlur = 4 / cameraZoom;
            ctx.beginPath();
            ctx.arc(e.startX, e.startY, t, 0, Math.PI * 2);
            ctx.fill();
            if (hoveredArrowHandle === 'start') {
                ctx.strokeStyle = accentColor;
                ctx.lineWidth = 2 / cameraZoom;
                ctx.stroke();
            }
            ctx.beginPath();
            ctx.arc(e.endX, e.endY, t, 0, Math.PI * 2);
            ctx.fill();
            if (hoveredArrowHandle === 'end') {
                ctx.strokeStyle = accentColor;
                ctx.lineWidth = 2 / cameraZoom;
                ctx.stroke();
            }
        } finally {
            ctx.restore();
        }
        return;
    }
    if (e.type === 'stroke') {
        if (!isDrawing) drawSelectionOutline(e);
        return;
    }
    const frame = _getItemSelectionFrame(e);
    ctx.save();
    try {
        ctx.translate(frame.cx, frame.cy);
        ctx.rotate(frame.rot);
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 2 / cameraZoom;
        ctx.strokeRect(frame.left, frame.top, frame.width, frame.height);
        if (activeGizmo && !e.isPinned) {
            const handleColor = invertColor(canvasBackgroundColor);
            const radius = 8 / cameraZoom;
            ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
            ctx.shadowBlur = 4 / cameraZoom;
            ctx.fillStyle = handleColor;
            ctx.strokeStyle = handleColor;
            if (activeGizmo === 'scale') {
                ctx.beginPath();
                ctx.arc(frame.right, frame.bottom, radius, 0, Math.PI * 2);
                ctx.fill();
                if (hoveredGizmo === 'scale') {
                    ctx.strokeStyle = accentColor;
                    ctx.lineWidth = 2 / cameraZoom;
                    ctx.stroke();
                }
            } else if (activeGizmo === 'rotate') {
                const stemTop = frame.top - 20 / cameraZoom;
                ctx.beginPath();
                ctx.moveTo(frame.right, frame.top);
                ctx.lineTo(frame.right, stemTop);
                ctx.stroke();
                ctx.beginPath();
                ctx.arc(frame.right, stemTop, radius, 0, Math.PI * 2);
                ctx.fill();
                if (hoveredGizmo === 'rotate') {
                    ctx.strokeStyle = accentColor;
                    ctx.lineWidth = 2 / cameraZoom;
                    ctx.stroke();
                }
            }
        }
    } finally {
        ctx.restore();
    }
}
function drawSelectionOutline(e) { ctx.save(); try { const t = getItemBoundingBox(e); ctx.strokeStyle = accentColor; ctx.lineWidth = 2 / cameraZoom; ctx.setLineDash([6 / cameraZoom, 4 / cameraZoom]); ctx.strokeRect(t.x, t.y, t.width, t.height); } finally { ctx.restore(); } }
function drawSelectionBox() {
    ctx.save();
    try {
        ctx.fillStyle = hexToRgba(accentColor, .1);
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 1 / cameraZoom;
        ctx.setLineDash([]);
        const { x: e, y: t, width: o, height: a } = getNormalizedSelectionBox();
        ctx.fillRect(e, t, o, a);
        ctx.strokeRect(e, t, o, a);
    } finally {
        ctx.restore();
    }
}
function drawGrid() { const e = (0 - canvas.width / 2) / cameraZoom - cameraOffset.x + canvas.width / 2, t = (0 - canvas.height / 2) / cameraZoom - cameraOffset.y + canvas.height / 2, o = (canvas.width - canvas.width / 2) / cameraZoom - cameraOffset.x + canvas.width / 2, a = (canvas.height - canvas.height / 2) / cameraZoom - cameraOffset.y + canvas.height / 2, i = Math.floor(e / gridSize) * gridSize, r = Math.floor(t / gridSize) * gridSize; ctx.save(); try { ctx.globalAlpha = gridOpacity; ctx.beginPath(); ctx.strokeStyle = gridColor; ctx.lineWidth = 1 / cameraZoom; ctx.setLineDash([]); for (let s = i; s < o; s += gridSize) { ctx.moveTo(s, t); ctx.lineTo(s, a) } for (let s = r; s < a; s += gridSize) { ctx.moveTo(e, s); ctx.lineTo(o, s) } ctx.stroke(); } finally { ctx.restore(); } }
function drawArrow(ctx, item) {
    if (!ctx || !item) return;
    const dx = item.endX - item.startX;
    const dy = item.endY - item.startY;
    const angle = Math.atan2(dy, dx);
    const headLength = 20; 
    const lineWidth = 4;
    const innerDist = headLength * 0.6; 
    
    const tipX = item.endX;
    const tipY = item.endY;
    const rightBaseX = tipX - headLength * Math.cos(angle - Math.PI / 6);
    const rightBaseY = tipY - headLength * Math.sin(angle - Math.PI / 6);
    const innerBaseX = tipX - innerDist * Math.cos(angle);
    const innerBaseY = tipY - innerDist * Math.sin(angle);
    const leftBaseX = tipX - headLength * Math.cos(angle + Math.PI / 6);
    const leftBaseY = tipY - headLength * Math.sin(angle + Math.PI / 6);
    const safeColor = (typeof item.color === 'string' && item.color) ? item.color : accentColor;
    
    ctx.save();
    try {
        ctx.strokeStyle = safeColor;
        ctx.fillStyle = safeColor;
        ctx.lineWidth = lineWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        
        ctx.beginPath();
        ctx.moveTo(item.startX, item.startY);
        ctx.lineTo(innerBaseX, innerBaseY);
        ctx.stroke();
        
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(rightBaseX, rightBaseY);
        ctx.lineTo(innerBaseX, innerBaseY);
        ctx.lineTo(leftBaseX, leftBaseY);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
    } finally {
        ctx.restore();
    }
}
function _coerceNoteStr(val) {
    return val == null ? '' : String(val);
}

function _hasLiveGanttLink(item) {
    if (!item || typeof item !== 'object') return false;
    if (item.type === 'text') return !!(item.ganttLink && typeof item.ganttLink === 'object');
    if (item.type === 'group' && Array.isArray(item.items)) {
        return item.items.some(_hasLiveGanttLink);
    }
    return false;
}

function _groupHasTextDescendant(item) {
    if (!item || item.type !== 'group' || !Array.isArray(item.items)) return false;
    for (let i = 0; i < item.items.length; i++) {
        const child = item.items[i];
        if (!child) continue;
        if (child.type === 'text') return true;
        if (child.type === 'group' && _groupHasTextDescendant(child)) return true;
    }
    return false;
}

function _captureTextBoxMeta(item) {
    return {
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height,
        rotation: item.rotation || 0,
        scaleX: item.scaleX || 1,
        scaleY: item.scaleY || 1,
        fontSize: item.fontSize,
        fontFamily: item.fontFamily,
        title: item.title,
        text: item.text,
        fontsStatus: (typeof document !== 'undefined' && document.fonts) ? document.fonts.status : '',
    };
}

function _isTextBoxCacheValid(item, box) {
    const m = box && box._textMeta;
    if (!m) return false;
    const fontsStatus = (typeof document !== 'undefined' && document.fonts) ? document.fonts.status : '';
    return m.x === item.x &&
        m.y === item.y &&
        m.width === item.width &&
        m.height === item.height &&
        m.rotation === (item.rotation || 0) &&
        m.scaleX === (item.scaleX || 1) &&
        m.scaleY === (item.scaleY || 1) &&
        m.fontSize === item.fontSize &&
        m.fontFamily === item.fontFamily &&
        m.title === item.title &&
        m.text === item.text &&
        m.fontsStatus === fontsStatus;
}

function _resolveGanttLinkDisplay(item) {
    const fallbackColor = (typeof accentColor === 'string' && accentColor) ? accentColor : '#D4A359';
    if (!item || !item.ganttLink || typeof item.ganttLink !== 'object') {
        const rawColor = (item && typeof item.color === 'string' && item.color) ? item.color : fallbackColor;
        return {
            title: _coerceNoteStr(item && item.title),
            text: _coerceNoteStr(item && item.text),
            color: rawColor,
            status: '',
            badge: '',
            liveTask: null,
        };
    }
    const p = Array.isArray(projects)
        ? projects.find(proj => proj && String(proj.id) === String(item.ganttLink.projectId) && proj.type === 'moodgantt')
        : null;
    let task = null;
    if (p && p.data && Array.isArray(p.data.groups)) {
        for (const g of p.data.groups) {
            if (!g || !Array.isArray(g.tasks)) continue;
            task = g.tasks.find(t => t && String(t.id) === String(item.ganttLink.taskId));
            if (task) break;
        }
    }
    if (task) {
        const rawName = _coerceNoteStr(task.name);
        const liveTitle = rawName !== '' ? rawName : 'Untitled Task';
        const liveStatus = _coerceNoteStr(task.status);
        const rawProgress = (typeof task.progress !== 'boolean') ? Number(task.progress) : NaN;
        const liveProgress = Number.isFinite(rawProgress) ? rawProgress : 0;
        const liveAssignee = _coerceNoteStr(task.assignee);
        const liveStart = _coerceNoteStr(task.startDate);
        const liveEnd = _coerceNoteStr(task.endDate);
        const liveText = `**Status:** ${liveStatus || 'None'}\n**Progress:** ${liveProgress}%\n**Assignee:** ${liveAssignee || 'Unassigned'}\n**Dates:** ${liveStart || 'TBD'} to ${liveEnd || 'TBD'}`;
        let liveColor = fallbackColor;
        if (task.status === 'done') liveColor = '#D4A359';
        else if (task.status === 'blocked') liveColor = '#E8A0A0';
        else if (task.status === 'review') liveColor = '#2589BD';
        return {
            title: liveTitle,
            text: liveText,
            color: liveColor,
            status: liveStatus,
            badge: '',
            liveTask: task,
        };
    }
    // Non-destructive snapshot fallback: preserve cached text without mutating item during render
    const hasOwnTitle = item.title != null && item.title !== '';
    const hasOwnText = item.text != null && item.text !== '';
    const snapColor =
        (typeof item.color === 'string' && item.color) ? item.color
        : ((typeof item.ganttLink.cachedColor === 'string' && item.ganttLink.cachedColor) ? item.ganttLink.cachedColor : fallbackColor);
    return {
        title: hasOwnTitle ? _coerceNoteStr(item.title) : _coerceNoteStr(item.ganttLink.cachedTitle),
        text: hasOwnText ? _coerceNoteStr(item.text) : _coerceNoteStr(item.ganttLink.cachedText),
        color: snapColor,
        status: _coerceNoteStr(item.ganttLink.cachedStatus),
        badge: p ? 'Task removed' : 'Snapshot · Offline',
        liveTask: null,
    };
}

function _measureTextNoteLayout(measureCtx, item, displayTitle, displayText, renderW) {
    const pX = 15;
    const rawRenderW = (typeof renderW !== 'boolean') ? Number(renderW) : NaN;
    const safeRenderW = (Number.isFinite(rawRenderW) && rawRenderW > 0) ? rawRenderW : 120;
    const innerW = Math.max(10, safeRenderW - pX * 2);
    const safeFont = item && item.fontFamily ? String(item.fontFamily).replace(/'/g, '') : 'Nunito';
    const rawSize = (item && typeof item.fontSize !== 'boolean') ? Number(item.fontSize) : NaN;
    const baseSize = (Number.isFinite(rawSize) && rawSize > 0) ? rawSize : 14;
    const safeTitle = displayTitle == null ? '' : String(displayTitle);
    const safeText = displayText == null ? '' : String(displayText);

    if (!measureCtx) {
        return {
            pX,
            innerW,
            safeFont,
            baseSize,
            titleLines: [],
            parsedBodyLines: [],
            necessaryHeight: 120,
        };
    }

    measureCtx.save();
    try {
        let relY = 35; // Top padding matching card layout

        let titleLines = [];
        if (safeTitle.trim() !== '') {
            measureCtx.font = `bold 24px '${safeFont}', sans-serif`;
            titleLines = wrapText(measureCtx, safeTitle, innerW);
            relY += titleLines.length * 32 + 10;
        }

        const rawLines = safeText.replace(/\r/g, '').split('\n');
        const parsedBodyLines = rawLines.map(line => {
            let cleanText = line.trimStart();
            let lineScale = 1.0;
            let isHeadingBold = false;
            let isBullet = false;
            let isPrimary = false;

            if (cleanText.startsWith('# ')) {
                lineScale = 1.4;
                isHeadingBold = true;
                cleanText = cleanText.substring(2);
                isPrimary = true;
            } else if (cleanText.startsWith('## ')) {
                lineScale = 1.25;
                isHeadingBold = true;
                cleanText = cleanText.substring(3);
                isPrimary = true;
            } else if (cleanText.startsWith('### ')) {
                lineScale = 1.1;
                isHeadingBold = true;
                cleanText = cleanText.substring(4);
                isPrimary = true;
            } else if (cleanText.startsWith('- ')) {
                isBullet = true;
                cleanText = '•  ' + cleanText.substring(2);
            } else if (cleanText.startsWith('* ')) {
                isBullet = true;
                cleanText = '•  ' + cleanText.substring(2);
            }

            const finalSize = baseSize * lineScale;
            const lineHeight = finalSize * 1.5;
            const bulletIndent = isBullet ? 15 : 0;
            const weightStr = isHeadingBold ? 'bold ' : '';
            measureCtx.font = `${weightStr}${finalSize}px '${safeFont}', sans-serif`;
            const wrappedLines = wrapText(measureCtx, cleanText, Math.max(10, innerW - bulletIndent));
            const consumedH = wrappedLines.length * lineHeight;
            relY += consumedH;
            return {
                wrappedLines,
                finalSize,
                lineHeight,
                bulletIndent,
                isHeadingBold,
                isPrimary,
                consumedH,
            };
        });

        return {
            pX,
            innerW,
            safeFont,
            baseSize,
            titleLines,
            parsedBodyLines,
            necessaryHeight: Math.ceil(relY + 15),
        };
    } finally {
        measureCtx.restore();
    }
}

function _getTextNoteRenderDims(item, explicitCtx) {
    // Strictly pure & read-only: NEVER mutate item or item.ganttLink.
    const resolved = _resolveGanttLinkDisplay(item);
    const rawW = (item && item.width != null && typeof item.width !== 'boolean') ? Number(item.width) : NaN;
    const rawH = (item && item.height != null && typeof item.height !== 'boolean') ? Number(item.height) : NaN;
    const modelW = (Number.isFinite(rawW) && rawW > 0) ? rawW : 120;
    const modelH = (Number.isFinite(rawH) && rawH > 0) ? rawH : 120;
    const renderW = Math.max(120, modelW);
    const measureCtx = explicitCtx !== undefined
        ? explicitCtx
        : ((typeof canvas !== 'undefined' && canvas && typeof canvas.getContext === 'function')
            ? canvas.getContext('2d')
            : (typeof ctx !== 'undefined' ? ctx : null));
    const layout = _measureTextNoteLayout(measureCtx, item, resolved.title, resolved.text, renderW);
    const renderH = Math.max(modelH, layout.necessaryHeight);
    return { modelW, modelH, renderW, renderH, layout, resolved };
}

function _getItemSelectionFrame(item) {
    if (!item || typeof item !== 'object') {
        return { cx: 0, cy: 0, rot: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, modelW: 0, modelH: 0, renderW: 0, renderH: 0 };
    }
    const rot = (typeof item.rotation !== 'boolean' && Number.isFinite(Number(item.rotation))) ? Number(item.rotation) : 0;
    const itemX = (typeof item.x !== 'boolean' && Number.isFinite(Number(item.x))) ? Number(item.x) : 0;
    const itemY = (typeof item.y !== 'boolean' && Number.isFinite(Number(item.y))) ? Number(item.y) : 0;
    if (item.type === 'text') {
        const { modelW, modelH, renderW, renderH } = _getTextNoteRenderDims(item);
        const sx = (typeof item.scaleX !== 'boolean' && Number.isFinite(Number(item.scaleX)) && Number(item.scaleX) !== 0) ? Number(item.scaleX) : 1;
        const sy = (typeof item.scaleY !== 'boolean' && Number.isFinite(Number(item.scaleY)) && Number(item.scaleY) !== 0) ? Number(item.scaleY) : 1;
        const xA = (-modelW / 2) * sx;
        const xB = (-modelW / 2 + renderW) * sx;
        const yA = (-modelH / 2) * sy;
        const yB = (-modelH / 2 + renderH) * sy;
        const left = Math.min(xA, xB);
        const right = Math.max(xA, xB);
        const top = Math.min(yA, yB);
        const bottom = Math.max(yA, yB);
        return {
            cx: itemX + modelW / 2,
            cy: itemY + modelH / 2,
            rot,
            left,
            top,
            right,
            bottom,
            width: right - left,
            height: bottom - top,
            modelW,
            modelH,
            renderW,
            renderH,
        };
    }
    if (item.type === 'group' && Array.isArray(item.items) && item.items.length > 0 && _groupHasTextDescendant(item)) {
        const modelW = (typeof item.width !== 'boolean' && Number.isFinite(Number(item.width))) ? Number(item.width) : 0;
        const modelH = (typeof item.height !== 'boolean' && Number.isFinite(Number(item.height))) ? Number(item.height) : 0;
        const sx = (typeof item.scaleX !== 'boolean' && Number.isFinite(Number(item.scaleX)) && Number(item.scaleX) !== 0) ? Number(item.scaleX) : 1;
        const sy = (typeof item.scaleY !== 'boolean' && Number.isFinite(Number(item.scaleY)) && Number(item.scaleY) !== 0) ? Number(item.scaleY) : 1;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (let i = 0; i < item.items.length; i++) {
            const child = item.items[i];
            if (!child || typeof child !== 'object') continue;
            const cb = getItemBoundingBox(child);
            const xA = (cb.x - modelW / 2) * sx;
            const xB = (cb.x + cb.width - modelW / 2) * sx;
            const yA = (cb.y - modelH / 2) * sy;
            const yB = (cb.y + cb.height - modelH / 2) * sy;
            minX = Math.min(minX, xA, xB);
            maxX = Math.max(maxX, xA, xB);
            minY = Math.min(minY, yA, yB);
            maxY = Math.max(maxY, yA, yB);
        }
        if (Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(maxX) && Number.isFinite(maxY)) {
            const frameW = Math.max(1, maxX - minX);
            const frameH = Math.max(1, maxY - minY);
            return {
                cx: itemX + modelW / 2,
                cy: itemY + modelH / 2,
                rot,
                left: minX,
                top: minY,
                right: maxX,
                bottom: maxY,
                width: frameW,
                height: frameH,
                modelW,
                modelH,
                renderW: frameW / Math.abs(sx),
                renderH: frameH / Math.abs(sy),
            };
        }
    }
    const w = (typeof item.width !== 'boolean' && Number.isFinite(Number(item.width))) ? Number(item.width) : 0;
    const h = (typeof item.height !== 'boolean' && Number.isFinite(Number(item.height))) ? Number(item.height) : 0;
    return {
        cx: itemX + w / 2,
        cy: itemY + h / 2,
        rot,
        left: -w / 2,
        top: -h / 2,
        right: w / 2,
        bottom: h / 2,
        width: w,
        height: h,
        modelW: w,
        modelH: h,
        renderW: w,
        renderH: h,
    };
}

function normalizeTextNoteDimensions(item, { preserveLargerHeight = true, padding = 0 } = {}) {
    if (!item || item.type !== 'text') return item;
    const measureCtx = (typeof canvas !== 'undefined' && canvas && typeof canvas.getContext === 'function')
        ? canvas.getContext('2d')
        : (typeof ctx !== 'undefined' ? ctx : null);
    if (!measureCtx) return item;
    const resolved = _resolveGanttLinkDisplay(item);
    const rawW = (typeof item.width !== 'boolean') ? Number(item.width) : NaN;
    const nextWidth = Math.max(120, (Number.isFinite(rawW) && rawW > 0) ? rawW : 220);
    const layout = _measureTextNoteLayout(measureCtx, item, resolved.title, resolved.text, nextWidth);
    const safePadding = Number.isFinite(Number(padding)) ? Number(padding) : 0;
    const minHeight = Math.max(120, layout.necessaryHeight + safePadding);
    const rawH = (typeof item.height !== 'boolean') ? Number(item.height) : NaN;
    const currentHeight = (Number.isFinite(rawH) && rawH > 0) ? rawH : 0;
    const nextHeight = preserveLargerHeight ? Math.max(currentHeight, minHeight) : minHeight;
    if (item.width !== nextWidth || item.height !== nextHeight) {
        item.width = nextWidth;
        item.height = nextHeight;
        item._isDirty = true;
        delete item._cachedBox;
    }
    return item;
}

function drawTextItem(ctx, item) {
    // Strictly read-only during draw(): NEVER mutate item or item.ganttLink here.
    if (!ctx || !item) return;
    const { modelW, modelH, renderW, renderH, layout, resolved } = _getTextNoteRenderDims(item, ctx);
    const displayColor = resolved.color;
    const ganttStatusBadge = resolved.badge;

    const itemX = Number.isFinite(Number(item.x)) ? Number(item.x) : 0;
    const itemY = Number.isFinite(Number(item.y)) ? Number(item.y) : 0;
    const rot = Number.isFinite(Number(item.rotation)) ? Number(item.rotation) : 0;
    const sx = (typeof item.scaleX !== 'boolean' && Number.isFinite(Number(item.scaleX)) && Number(item.scaleX) !== 0) ? Number(item.scaleX) : 1;
    const sy = (typeof item.scaleY !== 'boolean' && Number.isFinite(Number(item.scaleY)) && Number(item.scaleY) !== 0) ? Number(item.scaleY) : 1;
    const bgColor = (typeof item.bgColor === 'string' && item.bgColor.trim()) ? item.bgColor : '#ffffff';

    ctx.save();
    try {
        const cx = itemX + modelW / 2;
        const cy = itemY + modelH / 2;
        ctx.translate(cx, cy);
        ctx.rotate(rot);
        ctx.scale(sx, sy);
        ctx.globalAlpha = item.opacity ?? 1;

        // Post-it Card Rendering (sharp square corners, flat surface)
        const x = -modelW / 2;
        const y = -modelH / 2;

        // Card Background (uses local renderW/renderH without mutating item)
        ctx.fillStyle = bgColor;
        ctx.fillRect(x, y, renderW, renderH);

        ctx.shadowBlur = 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;

        // Accent Header Strip
        ctx.fillStyle = displayColor;
        ctx.fillRect(x, y, renderW, 12);

        // Content Drawing — Smart Color Logic
        const isDark = getLuminance(bgColor) < 0.5;
        const textPrimary = isDark ? '#F4F1EA' : '#121110';
        const textSecondary = isDark ? '#B8AFA0' : '#574F45';

        const pX = layout.pX;
        let currY = y + 35; // Increased top padding

        if (ganttStatusBadge) {
            ctx.save();
            try {
                ctx.font = `600 10px 'Plus Jakarta Sans', sans-serif`;
                const bPadX = 6;
                const bH = 16;
                const bW = Math.min(renderW - pX * 2, ctx.measureText(ganttStatusBadge).width + bPadX * 2);
                const bX = x + renderW - pX - bW;
                const bY = y + 16;
                ctx.fillStyle = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(18,17,16,0.08)';
                ctx.fillRect(bX, bY, bW, bH);
                ctx.fillStyle = textSecondary;
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                ctx.fillText(ganttStatusBadge, bX + bPadX, bY + bH / 2);
            } finally {
                ctx.restore();
            }
        }

        // Title Section
        if (layout.titleLines.length > 0) {
            ctx.fillStyle = textPrimary;
            ctx.font = `bold 24px '${layout.safeFont}', sans-serif`;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';

            const titleAlign = item.textAlign || 'left';
            const titleInner = layout.innerW;
            layout.titleLines.forEach(line => {
                let titleX = x + pX;
                if (titleAlign === 'center' || titleAlign === 'right') {
                    const titleW = ctx.measureText(line).width;
                    titleX = titleAlign === 'right'
                        ? x + pX + Math.max(0, titleInner - titleW)
                        : x + pX + Math.max(0, (titleInner - titleW) / 2);
                }
                ctx.textAlign = 'left';
                ctx.fillText(line, titleX, currY);
                currY += 32; // Slightly more line height for title
            });
            currY += 10;
        }

        // Body Section (Markdown Lite)
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';

        const bodyAlign = item.textAlign || 'left';
        layout.parsedBodyLines.forEach(parsed => {
            const color = parsed.isPrimary ? textPrimary : textSecondary;
            parsed.wrappedLines.forEach((lineText, lineIdx) => {
                let drawX = x + pX + parsed.bulletIndent;
                if (bodyAlign === 'center' || bodyAlign === 'right') {
                    const lineWidth = measureInlineFormattedText(ctx, lineText, parsed.finalSize, layout.safeFont, parsed.isHeadingBold);
                    const inner = Math.max(0, layout.innerW - parsed.bulletIndent);
                    drawX = bodyAlign === 'right'
                        ? x + pX + parsed.bulletIndent + Math.max(0, inner - lineWidth)
                        : x + pX + parsed.bulletIndent + Math.max(0, (inner - lineWidth) / 2);
                }
                drawInlineFormattedText(
                    ctx,
                    lineText,
                    drawX,
                    currY + (lineIdx * parsed.lineHeight),
                    parsed.finalSize,
                    layout.safeFont,
                    parsed.isHeadingBold,
                    color
                );
            });
            currY += parsed.consumedH;
        });
    } finally {
        ctx.restore();
    }
}

function measureInlineFormattedText(ctx, text, size, fontFamily, forceBold) {
    if (!ctx) return 0;
    const safeText = text == null ? '' : String(text);
    const safeSize = (typeof size !== 'boolean' && Number.isFinite(Number(size)) && Number(size) > 0) ? Number(size) : 14;
    const safeFont = fontFamily ? String(fontFamily).replace(/'/g, '') : 'Nunito';
    const regex = /(\*\*.*?\*\*|\*.*?\*|`.*?`|[^*`]+|[*`])/g;
    const matches = safeText ? safeText.match(regex) : null;
    if (!matches) {
        ctx.font = `${forceBold ? 'bold ' : ''}${safeSize}px '${safeFont}', sans-serif`;
        return ctx.measureText(safeText).width;
    }
    let width = 0;
    matches.forEach(part => {
        let isItalic = false;
        let isBold = forceBold;
        let isCode = false;
        let content = part;
        let currentSize = safeSize;
        if (part.length >= 4 && part.startsWith('**') && part.endsWith('**')) {
            isBold = true;
            content = part.slice(2, -2);
        } else if (part.length >= 2 && part.startsWith('*') && part.endsWith('*')) {
            isItalic = true;
            content = part.slice(1, -1);
        } else if (part.length >= 2 && part.startsWith('`') && part.endsWith('`')) {
            isCode = true;
            currentSize = safeSize * 0.85;
            content = part.slice(1, -1);
        }
        let fontStr = '';
        if (isItalic) fontStr += 'italic ';
        if (isBold) fontStr += 'bold ';
        fontStr += `${currentSize}px `;
        fontStr += isCode ? "'Source Code Pro', monospace" : `'${safeFont}', sans-serif`;
        ctx.font = fontStr.trim();
        width += ctx.measureText(content).width;
    });
    return width;
}

function renderMarkdownLine(ctx, text, x, y, maxWidth, baseSize, fontFamily, primaryColor, secondaryColor, align) {
    let cleanText = text.trimStart();
    let lineScale = 1.0;
    let isHeadingBold = false;
    let isBullet = false;
    let color = secondaryColor;

    if (cleanText.startsWith('# ')) {
        lineScale = 1.4;
        isHeadingBold = true;
        cleanText = cleanText.substring(2);
        color = primaryColor;
    } else if (cleanText.startsWith('## ')) {
        lineScale = 1.25;
        isHeadingBold = true;
        cleanText = cleanText.substring(3);
        color = primaryColor;
    } else if (cleanText.startsWith('### ')) {
        lineScale = 1.1;
        isHeadingBold = true;
        cleanText = cleanText.substring(4);
        color = primaryColor;
    } else if (cleanText.startsWith('- ')) {
        isBullet = true;
        cleanText = '•  ' + cleanText.substring(2);
    } else if (cleanText.startsWith('* ')) {
        // Also support * for bullets!
        isBullet = true;
        cleanText = '•  ' + cleanText.substring(2);
    }

    const finalSize = baseSize * lineScale;
    const lineHeight = finalSize * 1.5;

    // Indent bullets
    const bulletIndent = isBullet ? 15 : 0;

    // MEASURE CAREFULLY: Set font before wrapping
    const weightStr = isHeadingBold ? 'bold ' : '';
    const safeFont = fontFamily ? fontFamily.replace(/'/g, "") : 'Nunito';
    ctx.font = `${weightStr}${finalSize}px '${safeFont}', sans-serif`;

    const wrappedLines = wrapText(ctx, cleanText, maxWidth - bulletIndent);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    wrappedLines.forEach((lineText, lineIdx) => {
        let drawX = x + bulletIndent;
        if (align === 'center' || align === 'right') {
            const lineWidth = measureInlineFormattedText(ctx, lineText, finalSize, safeFont, isHeadingBold);
            const inner = Math.max(0, maxWidth - bulletIndent);
            drawX = align === 'right'
                ? x + bulletIndent + Math.max(0, inner - lineWidth)
                : x + bulletIndent + Math.max(0, (inner - lineWidth) / 2);
        }
        drawInlineFormattedText(ctx, lineText, drawX, y + (lineIdx * lineHeight), finalSize, safeFont, isHeadingBold, color);
    });

    return wrappedLines.length * lineHeight;
}

function drawInlineFormattedText(ctx, text, x, y, size, fontFamily, forceBold, defaultColor) {
    if (!ctx) return;
    const safeText = text == null ? '' : String(text);
    const safeSize = (typeof size !== 'boolean' && Number.isFinite(Number(size)) && Number(size) > 0) ? Number(size) : 14;
    const safeFont = fontFamily ? String(fontFamily).replace(/'/g, '') : 'Nunito';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const regex = /(\*\*.*?\*\*|\*.*?\*|`.*?`|[^*`]+|[*`])/g;
    const matches = safeText.match(regex);
    if (!matches) {
        ctx.fillText(safeText, x, y);
        return;
    }

    let currentX = x;

    matches.forEach(part => {
        let isItalic = false;
        let isBold = forceBold;
        let isCode = false;
        let color = defaultColor;
        let content = part;
        let currentSize = safeSize;

        if (part.length >= 4 && part.startsWith('**') && part.endsWith('**')) {
            isBold = true;
            content = part.slice(2, -2);
        } else if (part.length >= 2 && part.startsWith('*') && part.endsWith('*')) {
            isItalic = true;
            content = part.slice(1, -1);
        } else if (part.length >= 2 && part.startsWith('`') && part.endsWith('`')) {
            isCode = true;
            currentSize = safeSize * 0.85;
            color = accentColor;
            content = part.slice(1, -1);

            ctx.save();
            try {
                ctx.font = `${currentSize}px 'Source Code Pro', monospace`;
                const w = ctx.measureText(content).width;
                ctx.fillStyle = 'rgba(0,0,0,0.15)';
                const bgH = currentSize * 1.35;
                const bgY = y - (currentSize * 0.15);
                ctx.fillRect(currentX - 2, bgY, w + 4, bgH);
            } finally {
                ctx.restore();
            }
        }

        // Build a perfectly compliant CSS font string! No 'normal' keyword.
        let fontStr = '';
        if (isItalic) fontStr += 'italic ';
        if (isBold) fontStr += 'bold ';
        fontStr += `${currentSize}px `;
        fontStr += isCode ? "'Source Code Pro', monospace" : `'${safeFont}', sans-serif`;

        ctx.font = fontStr.trim();
        ctx.fillStyle = color;
        ctx.fillText(content, currentX, y);
        currentX += ctx.measureText(content).width;
    });
}

function wrapText(ctx, text, maxWidth) {
    const safeText = text == null ? '' : String(text);
    if (!ctx) return [safeText];
    const words = safeText.split(' ');
    const lines = [];
    let currentLine = words[0];

    for (let i = 1; i < words.length; i++) {
        const word = words[i];
        const width = ctx.measureText(currentLine + " " + word).width;
        if (width < maxWidth) {
            currentLine += " " + word;
        } else {
            lines.push(currentLine);
            currentLine = word;
        }
    }
    lines.push(currentLine);
    return lines;
}

function drawShapeLabel(e, t, maxWidthFactor = 0.84) {
    if (!e || !t || t.text == null || currentlyEditingText === t) return;
    const rawText = String(t.text);
    if (!rawText.trim()) return;
    const isFilled = !t.style || t.style === 'fill';
    const safeColor = (typeof t.color === 'string' && t.color) ? t.color : accentColor;
    const textColor = isFilled
        ? getDarkMineralInk(safeColor)
        : getDarkMineralInk(canvasBackgroundColor);
    const rawFs = (typeof t.fontSize !== 'boolean') ? Number(t.fontSize) : NaN;
    const fontSize = (Number.isFinite(rawFs) && rawFs > 0) ? rawFs : 15;
    const fontFamily = (typeof t.fontFamily === 'string' && t.fontFamily) ? t.fontFamily : 'Nunito';
    const maxW = Math.max(24, Math.abs(Number(t.width) || 0) * maxWidthFactor);
    const lineHeight = fontSize * 1.3;

    e.save();
    try {
        e.shadowColor = 'transparent';
        e.fillStyle = textColor;
        e.font = `bold ${fontSize}px '${fontFamily}', sans-serif`;
        e.textAlign = 'center';
        e.textBaseline = 'middle';

        const paragraphs = rawText.replace(/\r/g, '').split('\n');
        const lines = [];
        paragraphs.forEach(p => {
            if (!p.trim()) {
                lines.push('');
            } else {
                wrapText(e, p, maxW).forEach(l => lines.push(l));
            }
        });
        const totalH = lines.length * lineHeight;
        const startY = -totalH / 2 + lineHeight / 2;
        lines.forEach((line, idx) => {
            e.fillText(line, 0, startY + idx * lineHeight);
        });
    } finally {
        e.restore();
    }
}

function drawBoxItem(e, t) {
    if (!e || !t) return;
    e.save();
    try {
        const w = Number(t.width) || 0;
        const h = Number(t.height) || 0;
        const o = (Number(t.x) || 0) + w / 2, a = (Number(t.y) || 0) + h / 2;
        e.translate(o, a);
        e.rotate(Number(t.rotation) || 0);
        e.scale(t.scaleX || 1, t.scaleY || 1);
        const hw = w / 2;
        const hh = h / 2;
        const shape = t.shape || 'rect';
        const isLive = (e === window.ctx);
        const zoom = isLive ? (cameraZoom || 1) : 1;
        const safeColor = (typeof t.color === 'string' && t.color) ? t.color : accentColor;
        const hasText = t.text != null && String(t.text).trim().length > 0;

        e.beginPath();
        if (shape === 'diamond') {
            e.moveTo(0, -hh);
            e.lineTo(hw, 0);
            e.lineTo(0, hh);
            e.lineTo(-hw, 0);
            e.closePath();
        } else if (shape === 'pill') {
            const aw = Math.abs(w);
            const ah = Math.abs(h);
            const r = Math.min(aw / 2, ah / 2);
            const x0 = -aw / 2;
            const y0 = -ah / 2;
            e.moveTo(x0 + r, y0);
            e.lineTo(x0 + aw - r, y0);
            e.arcTo(x0 + aw, y0, x0 + aw, y0 + r, r);
            e.lineTo(x0 + aw, y0 + ah - r);
            e.arcTo(x0 + aw, y0 + ah, x0 + aw - r, y0 + ah, r);
            e.lineTo(x0 + r, y0 + ah);
            e.arcTo(x0, y0 + ah, x0, y0 + ah - r, r);
            e.lineTo(x0, y0 + r);
            e.arcTo(x0, y0, x0 + r, y0, r);
            e.closePath();
        } else {
            e.rect(-hw, -hh, w, h);
        }

        if (!t.style || t.style === 'fill') {
            e.fillStyle = safeColor;
            e.fill();
        } else {
            if (hasText) {
                e.save();
                try {
                    e.shadowColor = 'transparent';
                    e.fillStyle = hexToRgba(canvasBackgroundColor, 0.92);
                    e.fill();
                } finally {
                    e.restore();
                }
            }
            e.strokeStyle = safeColor;
            e.lineWidth = 4 / zoom;
            e.stroke();
        }

        if (hasText) {
            e.clip();
            const factor = shape === 'diamond' ? 0.58 : (shape === 'pill' ? 0.78 : 0.86);
            drawShapeLabel(e, t, factor);
        }
    } finally {
        e.restore();
    }
}

function drawCircleItem(e, t) {
    if (!e || !t) return;
    e.save();
    try {
        const w = Number(t.width) || 0;
        const h = Number(t.height) || 0;
        const o = (Number(t.x) || 0) + w / 2, a = (Number(t.y) || 0) + h / 2, i = Math.abs(w) / 2, r = Math.abs(h) / 2;
        e.translate(o, a);
        e.rotate(Number(t.rotation) || 0);
        e.scale(t.scaleX || 1, t.scaleY || 1);
        const isLive = (e === window.ctx);
        const zoom = isLive ? (cameraZoom || 1) : 1;
        const safeColor = (typeof t.color === 'string' && t.color) ? t.color : accentColor;
        const hasText = t.text != null && String(t.text).trim().length > 0;
        e.beginPath();
        e.ellipse(0, 0, i, r, 0, 0, Math.PI * 2);
        if (!t.style || t.style === "fill") {
            e.fillStyle = safeColor;
            e.fill();
        } else {
            if (hasText) {
                e.save();
                try {
                    e.shadowColor = 'transparent';
                    e.fillStyle = hexToRgba(canvasBackgroundColor, 0.92);
                    e.fill();
                } finally {
                    e.restore();
                }
            }
            e.strokeStyle = safeColor;
            e.lineWidth = 4 / zoom;
            e.stroke();
        }
        if (hasText) {
            e.clip();
            drawShapeLabel(e, t, 0.74);
        }
    } finally {
        e.restore();
    }
}
function drawCommentItem(e, t) {
    if (!e || !t) return;
    e.save();
    try {
        const o = t.x + t.width / 2, a = t.y + t.height / 2;
        e.translate(o, a);
        e.rotate(t.rotation || 0);
        e.scale(t.scaleX || 1, t.scaleY || 1);
        e.globalAlpha = t.opacity ?? 1;
        e.fillStyle = (typeof t.color === 'string' && t.color) ? t.color : accentColor;
        e.fillRect(-t.width / 2, -t.height / 2, t.width, t.height);
        const lum = getLuminance(t.color);
        const textColor = lum > 0.5 ? '#111111' : '#ffffff';
        e.fillStyle = textColor;
        const i = t.fontStyle || 'normal', r = t.fontWeight || 'bold', s = t.fontFamily || 'Nunito';
        const fs = (typeof t.fontSize !== 'boolean' && Number.isFinite(Number(t.fontSize)) && Number(t.fontSize) > 0) ? Number(t.fontSize) : 16;
        e.font = `${i} ${r} ${fs}px '${s}', sans-serif`;
        let iconOffset = 0;
        if (t.icon && t.icon !== 'none') {
            const img = getIconImage(t.icon, textColor);
            const iconSize = fs * 1.2;
            iconOffset = iconSize + 10;
            if (img.complete && img.naturalWidth !== 0) {
                e.drawImage(img, -t.width / 2 + 15, -iconSize / 2, iconSize, iconSize);
            }
        }
        e.textAlign = t.textAlign || 'left';
        e.textBaseline = 'top';
        const l = String(t.text ?? '').split('\n');
        const h = fs * 1.4;
        let m = 0;
        if (e.textAlign === 'left') { m = -t.width / 2 + 15 + iconOffset; }
        else if (e.textAlign === 'right') { m = t.width / 2 - 15; }
        else { m = iconOffset / 2; }
        l.forEach((txt, idx) => {
            const yLineStart = -(l.length * h) / 2 + idx * h;
            const yTextTop = yLineStart + (h - fs) / 2;
            e.fillText(txt, m, yTextTop);
        });
    } finally {
        e.restore();
    }
}

function drawImageItem(ctx, item) {
    if (!ctx || !item || !item.img) return;
    const zoom = getEffectiveZoom(ctx);
    ctx.save();
    try {
        const centerX = item.x + item.width / 2;
        const centerY = item.y + item.height / 2;
        ctx.translate(centerX, centerY);
        ctx.rotate(item.rotation || 0);
        ctx.scale(item.scaleX || 1, item.scaleY || 1);
        ctx.globalAlpha = (item.opacity ?? 1) * genMetaDimFactor(item);
        try {
            ctx.drawImage(item.img, -item.width / 2, -item.height / 2, item.width, item.height);
        } catch (e) {
            // Fallback
        }
        if (genMetaQueryActive() && genMetaDimFactor(item) === 1) {
            ctx.globalAlpha = 1;
            ctx.lineWidth = 3 / zoom;
            ctx.strokeStyle = accentColor;
            ctx.strokeRect(-item.width / 2, -item.height / 2, item.width, item.height);
        }

        const rawLabel = (item.caption != null && item.caption !== '') ? item.caption : item.label;
        const labelText = (rawLabel != null && rawLabel !== '') ? String(rawLabel) : '';
        if (labelText) {
            ctx.font = `bold ${14 / zoom}px 'Plus Jakarta Sans', sans-serif`;
            const textMetrics = ctx.measureText(labelText);
            const padding = 6 / zoom;
            const labelWidth = textMetrics.width + padding * 2;
            const labelHeight = 20 / zoom;
            const labelX = -item.width / 2 + 10 / zoom;
            const labelY = -item.height / 2 + 10 / zoom;

            ctx.fillStyle = accentColor;
            ctx.fillRect(labelX, labelY, labelWidth, labelHeight);

            ctx.fillStyle = contrastInk(accentColor);
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(labelText, labelX + padding, labelY + labelHeight / 2);
        }
    } finally {
        ctx.restore();
    }
}

function drawVideoItem(ctx, item) {
    if (!ctx || !item || (!item.video && !item._offscreenCanvas)) return;
    const zoom = getEffectiveZoom(ctx);
    const isLiveCanvas = (ctx === window.ctx);
    ctx.save();
    try {
    const centerX = item.x + item.width / 2;
    const centerY = item.y + item.height / 2;
    ctx.translate(centerX, centerY);
    ctx.rotate(item.rotation || 0);
    ctx.scale(item.scaleX || 1, item.scaleY || 1);
    ctx.globalAlpha = item.opacity ?? 1;

    const isLoaded = !!(item.video && item.video.readyState >= 2);

    try {
        if (isLoaded) {
            let shouldDrawFrame = true;
            if (isLiveCanvas && !item.video.paused && zoom < 0.4) {
                item._frameCount = (item._frameCount || 0) + 1;
                const skipFactor = zoom < 0.25 ? 3 : 2;
                if (item._frameCount % skipFactor !== 0) {
                    shouldDrawFrame = false;
                }
            }

            if (shouldDrawFrame) {
                ctx.drawImage(item.video, -item.width / 2, -item.height / 2, item.width, item.height);
                if (isLiveCanvas && zoom < 0.4) {
                    if (!item._offscreenCanvas) {
                        item._offscreenCanvas = document.createElement('canvas');
                    }
                    if (item._offscreenCanvas.width !== item.width || item._offscreenCanvas.height !== item.height) {
                        item._offscreenCanvas.width = item.width;
                        item._offscreenCanvas.height = item.height;
                    }
                    const oCtx = item._offscreenCanvas.getContext('2d');
                    oCtx.drawImage(item.video, 0, 0, item.width, item.height);
                    item._hasCachedFrame = true;
                }
            } else if (item._hasCachedFrame && item._offscreenCanvas) {
                ctx.drawImage(item._offscreenCanvas, -item.width / 2, -item.height / 2, item.width, item.height);
            } else {
                ctx.drawImage(item.video, -item.width / 2, -item.height / 2, item.width, item.height);
            }
            
            // Draw overlay if paused
            if (item.video.paused) {
                ctx.fillStyle = 'rgba(18, 17, 16, 0.55)';
                ctx.fillRect(-item.width / 2, -item.height / 2, item.width, item.height);
                
                // Draw a circular play button
                const btnRadius = Math.min(item.width, item.height) * 0.15;
                ctx.fillStyle = 'rgba(36, 32, 27, 0.85)';
                ctx.strokeStyle = '#D4A359';
                ctx.lineWidth = 2 / zoom;
                ctx.beginPath();
                ctx.arc(0, 0, btnRadius, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
                
                // Play triangle
                ctx.fillStyle = '#F4F1EA';
                ctx.beginPath();
                const triSize = btnRadius * 0.4;
                ctx.moveTo(-triSize * 0.3, -triSize * 0.6);
                ctx.lineTo(triSize * 0.7, 0);
                ctx.lineTo(-triSize * 0.3, triSize * 0.6);
                ctx.closePath();
                ctx.fill();
            }
        } else if (item._offscreenCanvas) {
            ctx.drawImage(item._offscreenCanvas, -item.width / 2, -item.height / 2, item.width, item.height);
        } else {
            // Draw loading placeholder
            ctx.fillStyle = '#121110';
            ctx.fillRect(-item.width / 2, -item.height / 2, item.width, item.height);
            
            // Sharp border
            ctx.strokeStyle = '#7A6E60';
            ctx.lineWidth = 1 / zoom;
            ctx.strokeRect(-item.width / 2, -item.height / 2, item.width, item.height);
            
            // Draw a loading icon/spinner (pulsing circle)
            const pulseRadius = Math.min(item.width, item.height) * 0.12;
            const time = Date.now() / 1000;
            const pulse = Math.abs(Math.sin(time * 2));
            
            // Outer pulsing ring
            ctx.fillStyle = `rgba(212, 163, 89, ${0.1 + pulse * 0.15})`;
            ctx.beginPath();
            ctx.arc(0, 0, pulseRadius * (1 + pulse * 0.2), 0, Math.PI * 2);
            ctx.fill();
            
            // Inner core spinning arc
            ctx.strokeStyle = 'rgba(212, 163, 89, 0.85)';
            ctx.lineWidth = 3 / zoom;
            ctx.beginPath();
            ctx.arc(0, 0, pulseRadius, time * 5, time * 5 + Math.PI * 1.5);
            ctx.stroke();
            
            // Loading text or video symbol
            ctx.fillStyle = '#B8AFA0';
            ctx.font = `${11 / zoom}px 'Plus Jakarta Sans', sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('LOADING', 0, pulseRadius + 22 / zoom);

            // Only keep spinner animating when a valid source is actually loading
            if (isLiveCanvas && item.video && item.video.src && !item.video.error && item.video.networkState !== HTMLMediaElement.NETWORK_NO_SOURCE) {
                requestUpdate();
            }
        }
    } catch (e) {
        // Fallback
    }

    if (item.label != null && item.label !== '') {
        const labelText = String(item.label);
        ctx.font = `bold ${14 / zoom}px 'Plus Jakarta Sans', sans-serif`;
        const textMetrics = ctx.measureText(labelText);
        const padding = 6 / zoom;
        const labelWidth = textMetrics.width + padding * 2;
        const labelHeight = 20 / zoom;
        const labelX = -item.width / 2 + 10 / zoom;
        const labelY = -item.height / 2 + 10 / zoom;

        ctx.fillStyle = accentColor;
        ctx.fillRect(labelX, labelY, labelWidth, labelHeight);

        ctx.fillStyle = contrastInk(accentColor);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(labelText, labelX + padding, labelY + labelHeight / 2);
    }
    } finally {
        ctx.restore();
    }
}

function drawMeasureItem(ctx, item) {
    if (!ctx || !item) return;
    const PIXELS_PER_INCH = 96, PIXELS_PER_CM = PIXELS_PER_INCH / 2.54;
    const zoom = getEffectiveZoom(ctx);
    const safeColor = (typeof item.color === 'string' && item.color) ? item.color : accentColor;
    ctx.save();
    try {
        ctx.strokeStyle = safeColor;
        ctx.fillStyle = safeColor;
        ctx.lineWidth = 1.5 / zoom; // Slightly thinner main line
        ctx.lineCap = 'round';

        const x1 = item.startX;
        const y1 = item.startY;
        const x2 = item.endX;
        const y2 = item.endY;

        const dx = x2 - x1;
        const dy = y2 - y1;
        const angle = Math.atan2(dy, dx);
        const lengthPx = Math.hypot(dx, dy);
        const tickLength = 10 / zoom; // Length of the diagonal ticks

        // Draw Main Line
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        // Draw Start Tick (angled)
        ctx.save();
        try {
            ctx.translate(x1, y1);
            ctx.rotate(angle); // Align with the main line
            ctx.rotate(-Math.PI * 3 / 4); // Rotate -135 degrees for the tick angle
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(tickLength, 0);
            ctx.lineWidth = 2 / zoom; // Make ticks slightly bolder
            ctx.stroke();
        } finally {
            ctx.restore();
        }

        // Draw End Tick (angled)
        ctx.save();
        try {
            ctx.translate(x2, y2);
            ctx.rotate(angle); // Align with the main line
            ctx.rotate(Math.PI * 3 / 4); // Rotate +135 degrees for the tick angle
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(tickLength, 0);
            ctx.lineWidth = 2 / zoom; // Make ticks slightly bolder
            ctx.stroke();
        } finally {
            ctx.restore();
        }

        // --- Text Calculation and Drawing ---
        let dist, unitLabel = (typeof item.unit === 'string' && item.unit) ? item.unit : 'px';
        switch (unitLabel) {
            case 'cm': dist = lengthPx / PIXELS_PER_CM; break;
            case 'in': dist = lengthPx / PIXELS_PER_INCH; break;
            default: dist = lengthPx;
        }
        const text = `${dist.toFixed(1)} ${unitLabel}`;
        const midX = (x1 + x2) / 2;
        const midY = (y1 + y2) / 2;

        ctx.font = `${14 / zoom}px 'Plus Jakarta Sans', sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom'; // Place text slightly above the line

        ctx.save();
        try {
            ctx.translate(midX, midY);
            let textAngle = angle;
            // Adjust angle so text is always readable (mostly horizontal)
            if (textAngle < -Math.PI / 2 || textAngle > Math.PI / 2) {
                textAngle += Math.PI;
            }
            ctx.rotate(textAngle);
            // Add a small background rectangle for readability
            const textWidth = ctx.measureText(text).width;
            const textHeight = 16 / zoom; // Approximate height
            ctx.fillStyle = canvasBackgroundColor; // Use background color
            ctx.globalAlpha = 0.7; // Semi-transparent
            ctx.fillRect(-textWidth / 2 - 4 / zoom, -textHeight - 4 / zoom, textWidth + 8 / zoom, textHeight + 4 / zoom);
            ctx.globalAlpha = 1.0; // Reset alpha
            ctx.fillStyle = safeColor; // Text color
            ctx.fillText(text, 0, -5 / zoom); // Offset text slightly above the line
        } finally {
            ctx.restore();
        }
        // --- End Text Drawing ---
    } finally {
        ctx.restore(); // Restore initial context state
    }
}

function ensureImageInCache(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string') return null;
    const existingId = Object.keys(globalImageCache).find(k => globalImageCache[k] === dataUrl);
    if (existingId) return existingId;
    const id = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
    globalImageCache[id] = dataUrl;
    markMediaCacheDirty('image');
    return id;
}

function getGridDimensions(item) {
    return {
        rows: Math.max(1, parseInt(item?.rows, 10) || 1),
        cols: Math.max(1, parseInt(item?.cols, 10) || 1)
    };
}

function getGridCellAtPosition(item, worldPos) {
    if (!item || item.type !== 'grid' || !worldPos || !item.width || !item.height) return null;
    const sx = item.scaleX || 1;
    const sy = item.scaleY || 1;
    if (!sx || !sy) return null;
    const cx = item.x + item.width / 2;
    const cy = item.y + item.height / 2;
    const dx = worldPos.x - cx;
    const dy = worldPos.y - cy;
    const rot = -(item.rotation || 0);
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const rx = (dx * cos - dy * sin) / sx;
    const ry = (dx * sin + dy * cos) / sy;
    const localX = rx + item.width / 2;
    const localY = ry + item.height / 2;
    if (localX < 0 || localX >= item.width || localY < 0 || localY >= item.height) return null;
    const { rows, cols } = getGridDimensions(item);
    const col = Math.min(cols - 1, Math.max(0, Math.floor((localX / item.width) * cols)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor((localY / item.height) * rows)));
    return { item, row, col, key: `${row},${col}` };
}

function getGridCellScreenMetrics(item, row, col) {
    if (!item || item.type !== 'grid' || !item.width || !item.height) return null;
    const { rows, cols } = getGridDimensions(item);
    if (row < 0 || row >= rows || col < 0 || col >= cols) return null;
    const sx = item.scaleX || 1;
    const sy = item.scaleY || 1;
    const cellW = item.width / cols;
    const cellH = item.height / rows;
    const localCenterX = (-item.width / 2 + (col + 0.5) * cellW) * sx;
    const localCenterY = (-item.height / 2 + (row + 0.5) * cellH) * sy;
    const rot = item.rotation || 0;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const worldCenter = {
        x: item.x + item.width / 2 + (localCenterX * cos - localCenterY * sin),
        y: item.y + item.height / 2 + (localCenterX * sin + localCenterY * cos)
    };
    const screen = worldToScreen(worldCenter);
    const zoom = cameraZoom || 1;
    return {
        x: screen.x,
        y: screen.y,
        cellScreenW: Math.abs(cellW * sx) * zoom,
        cellScreenH: Math.abs(cellH * sy) * zoom
    };
}

function setGridCellImage(gridItem, row, col, dataUrl, opts = {}) {
    if (!gridItem || gridItem.type !== 'grid' || typeof dataUrl !== 'string' || !dataUrl) return;
    const imageId = ensureImageInCache(dataUrl);
    if (!imageId) return;
    const key = `${row},${col}`;
    if (!gridItem.cells || typeof gridItem.cells !== 'object') gridItem.cells = {};
    const prevFit = gridItem.cells[key]?.fit === 'contain' ? 'contain' : 'cover';
    gridItem.cells[key] = {
        imageId,
        fit: prevFit,
        img: createGridCellImageElement(imageId, dataUrl)
    };
    if (!opts.skipUndo) saveStateForUndo();
    requestUpdate();
    syncGridCellOverlay();
}

function removeGridCellImage(gridItem, row, col) {
    if (!gridItem || gridItem.type !== 'grid' || !gridItem.cells) return;
    const key = `${row},${col}`;
    if (!gridItem.cells[key]) return;
    delete gridItem.cells[key];
    if (Object.keys(gridItem.cells).length === 0) delete gridItem.cells;
    saveStateForUndo();
    requestUpdate();
    syncGridCellOverlay();
}

function toggleGridCellFit(gridItem, row, col) {
    if (!gridItem || gridItem.type !== 'grid' || !gridItem.cells) return;
    const cell = gridItem.cells[`${row},${col}`];
    if (!cell || !cell.imageId) return;
    cell.fit = cell.fit === 'contain' ? 'cover' : 'contain';
    saveStateForUndo();
    requestUpdate();
    syncGridCellOverlay();
}

function getTargetGridCellForUpload(gridItem) {
    if (!gridItem || gridItem.type !== 'grid') return null;
    const { rows, cols } = getGridDimensions(gridItem);
    if (hoveredGridCell && hoveredGridCell.item === gridItem &&
        hoveredGridCell.row >= 0 && hoveredGridCell.row < rows &&
        hoveredGridCell.col >= 0 && hoveredGridCell.col < cols) {
        return { item: gridItem, row: hoveredGridCell.row, col: hoveredGridCell.col };
    }
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const cell = gridItem.cells && gridItem.cells[`${r},${c}`];
            if (!cell || !cell.imageId) {
                return { item: gridItem, row: r, col: c };
            }
        }
    }
    return { item: gridItem, row: 0, col: 0 };
}

function loadFilesIntoGridCells(gridItem, startRow, startCol, files) {
    if (!gridItem || gridItem.type !== 'grid' || !files) return Promise.resolve(false);
    const isImageFile = (f) => !!(f && (
        (f.type && f.type.startsWith('image/')) ||
        (!f.type && /\.(png|jpe?g|gif|webp|svg|avif|bmp|heic|heif)$/i.test(f.name || ''))
    ));
    const imageFiles = Array.from(files).filter(isImageFile);
    if (imageFiles.length === 0) return Promise.resolve(false);
    const { rows, cols } = getGridDimensions(gridItem);
    const totalCells = rows * cols;
    const startIndex = Math.max(0, Math.min(totalCells - 1, startRow * cols + startCol));

    const loads = imageFiles.map((file, offset) => new Promise((resolve) => {
        const idx = startIndex + offset;
        if (idx >= totalCells) return resolve(false);
        const targetRow = Math.floor(idx / cols);
        const targetCol = idx % cols;
        const reader = new FileReader();
        reader.onload = (readEv) => {
            const dataUrl = readEv.target?.result;
            if (typeof dataUrl === 'string' && dataUrl) {
                setGridCellImage(gridItem, targetRow, targetCol, dataUrl, { skipUndo: true });
                resolve(true);
            } else {
                resolve(false);
            }
        };
        reader.onerror = () => resolve(false);
        reader.readAsDataURL(file);
    }));

    return Promise.all(loads).then((results) => {
        const anyLoaded = results.some(Boolean);
        if (anyLoaded) {
            saveStateForUndo();
            requestUpdate();
            syncGridCellOverlay();
        }
        return anyLoaded;
    });
}

let _lastGridOverlayCache = {
    visible: false,
    left: '',
    top: '',
    compact: null,
    hasImg: null,
    fit: null
};

function syncGridCellOverlay() {
    if (!gridCellOverlay) return;
    if (!hoveredGridCell && gridCellOverlay.hidden) return;

    const activeProject = projects.find(p => p.id === activeProjectId);
    const modalBlocking = (
        (assetLibraryOverlay && assetLibraryOverlay.style.display === 'flex') ||
        (contextMenu && contextMenu.style.display === 'block') ||
        (helpModalOverlay && helpModalOverlay.style.display === 'flex') ||
        (inputModalOverlay && inputModalOverlay.style.display === 'flex') ||
        (noteEditorOverlay && noteEditorOverlay.style.display === 'flex')
    );
    const interactionBlocking = (
        !activeProject || activeProject.type !== 'moodinfinite' ||
        !hoveredGridCell || !hoveredGridCell.item ||
        !items.includes(hoveredGridCell.item) ||
        hoveredGridCell.item.isHidden ||
        currentTool || activeGizmo ||
        isDragging || isMovingItems || isTransforming || isTransformingArrow ||
        isDrawing || isSelectingBox || isDraggingConnector || isConnectionMode ||
        currentlyEditingText || modalBlocking
    );

    const hideOverlay = () => {
        if (!gridCellOverlay.hidden) {
            gridCellOverlay.hidden = true;
            gridCellOverlay.classList.remove('is-touch-active');
            _lastGridOverlayCache.visible = false;
        }
    };

    if (interactionBlocking) {
        hideOverlay();
        return;
    }

    const { item, row, col, key } = hoveredGridCell;
    const { rows, cols } = getGridDimensions(item);
    if (row < 0 || row >= rows || col < 0 || col >= cols) {
        clearGridCellHover();
        hideOverlay();
        return;
    }

    const metrics = getGridCellScreenMetrics(item, row, col);
    if (!metrics || (!isTouchGridCellActive && (metrics.cellScreenW < 44 || metrics.cellScreenH < 34)) ||
        metrics.x < 0 || metrics.x > canvas.clientWidth ||
        metrics.y < 0 || metrics.y > canvas.clientHeight) {
        hideOverlay();
        return;
    }

    const cell = item.cells && item.cells[key];
    const hasImg = !!(cell && cell.imageId);
    const fitMode = hasImg && cell.fit === 'contain' ? 'contain' : 'cover';
    const isCompact = hasImg || metrics.cellScreenW < 120 || metrics.cellScreenH < 56;

    if (gridCellOverlay.hidden) gridCellOverlay.hidden = false;
    gridCellOverlay.classList.toggle('is-touch-active', !!isTouchGridCellActive);
    _lastGridOverlayCache.visible = true;

    if (_lastGridOverlayCache.compact !== isCompact) {
        gridCellOverlay.classList.toggle('is-compact', isCompact);
        _lastGridOverlayCache.compact = isCompact;
    }

    if (_lastGridOverlayCache.hasImg !== hasImg || _lastGridOverlayCache.fit !== fitMode) {
        const fitBtn = gridCellOverlay.querySelector('[data-grid-action="fit"]');
        const removeBtn = gridCellOverlay.querySelector('[data-grid-action="remove"]');
        if (fitBtn) {
            fitBtn.hidden = !hasImg;
            fitBtn.title = fitMode === 'contain' ? 'Fit: Contain (click for Cover)' : 'Fit: Cover (click for Contain)';
            const iconEl = fitBtn.querySelector('iconify-icon');
            if (iconEl) iconEl.setAttribute('icon', fitMode === 'contain' ? 'lucide:maximize-2' : 'lucide:minimize-2');
        }
        if (removeBtn) {
            removeBtn.hidden = !hasImg;
        }
        _lastGridOverlayCache.hasImg = hasImg;
        _lastGridOverlayCache.fit = fitMode;
    }

    const halfW = (gridCellOverlay.offsetWidth || 110) / 2 + 8;
    const halfH = (gridCellOverlay.offsetHeight || 40) / 2 + 8;
    const padX = Math.min(canvas.clientWidth / 2, Math.max(36, halfW));
    const padY = Math.min(canvas.clientHeight / 2, Math.max(22, halfH));
    let minY = padY;
    let maxY = canvas.clientHeight - padY;
    if (isTouchGridCellActive || window.innerWidth <= 768) {
        const canvasRect = canvas.getBoundingClientRect();
        const tabsEl = document.getElementById('tabs-bar');
        if (tabsEl) {
            const tr = tabsEl.getBoundingClientRect();
            if (tr.height > 0) minY = Math.max(minY, tr.bottom - canvasRect.top + padY);
        }
        for (const el of [selectionToolbar, document.getElementById('left-bar')]) {
            if (!el) continue;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden') continue;
            const r = el.getBoundingClientRect();
            if (r.height > 0 && r.top > window.innerHeight * 0.45) {
                maxY = Math.min(maxY, r.top - canvasRect.top - padY);
            }
        }
        if (maxY < minY) {
            minY = padY;
            maxY = canvas.clientHeight - padY;
        }
    }
    const clampedX = Math.max(padX, Math.min(canvas.clientWidth - padX, metrics.x));
    const clampedY = Math.max(minY, Math.min(maxY, metrics.y));
    const leftStr = `${Math.round(clampedX)}px`;
    const topStr = `${Math.round(clampedY)}px`;

    if (_lastGridOverlayCache.left !== leftStr) {
        gridCellOverlay.style.left = leftStr;
        _lastGridOverlayCache.left = leftStr;
    }
    if (_lastGridOverlayCache.top !== topStr) {
        gridCellOverlay.style.top = topStr;
        _lastGridOverlayCache.top = topStr;
    }
}

function setupGridCellOverlayListeners() {
    if (!gridCellOverlay || gridCellOverlay._wired) return;
    gridCellOverlay._wired = true;

    gridCellOverlay.addEventListener('mouseenter', () => {
        isPointerOnGridOverlay = true;
    });

    gridCellOverlay.addEventListener('mouseleave', (e) => {
        isPointerOnGridOverlay = false;
        if (!isTouchGridCellActive && e.relatedTarget !== canvas) {
            clearHoverStates();
        }
    });

    gridCellOverlay.addEventListener('touchstart', (e) => {
        e.stopPropagation();
    }, { passive: true });

    gridCellOverlay.addEventListener('mousedown', (e) => {
        if (e.button === 1) {
            beginCanvasPan(e);
            return;
        }
        e.stopPropagation();
    });

    gridCellOverlay.addEventListener('wheel', (e) => {
        e.preventDefault();
        adjustZoom(e, -e.deltaY * SCROLL_SENSITIVITY);
    }, { passive: false });

    gridCellOverlay.addEventListener('dragover', (e) => {
        handleDragOver(e);
    });

    gridCellOverlay.addEventListener('dragleave', (e) => {
        if (e.relatedTarget === canvas || gridCellOverlay.contains(e.relatedTarget)) return;
        handleDragLeave(e);
    });

    gridCellOverlay.addEventListener('drop', (e) => {
        handleDrop(e);
    });

    gridCellOverlay.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-grid-action]');
        if (!btn || !hoveredGridCell || !hoveredGridCell.item) return;
        e.stopPropagation();
        const action = btn.dataset.gridAction;
        const target = {
            item: hoveredGridCell.item,
            row: hoveredGridCell.row,
            col: hoveredGridCell.col
        };

        if (action === 'upload') {
            if (!gridCellImageInput) return;
            pendingGridCellTarget = target;
            gridCellImageInput.value = '';
            gridCellImageInput.click();
            if (isTouchGridCellActive) {
                clearGridCellHover();
                syncGridCellOverlay();
            }
        } else if (action === 'library') {
            clearGridCellHover();
            syncGridCellOverlay();
            openAssetLibrary((imgData) => {
                if (items.includes(target.item)) {
                    setGridCellImage(target.item, target.row, target.col, imgData);
                }
            });
        } else if (action === 'fit') {
            toggleGridCellFit(target.item, target.row, target.col);
        } else if (action === 'remove') {
            removeGridCellImage(target.item, target.row, target.col);
        }
    });

    const gridAddImgBtn = document.getElementById('grid-add-image-btn');
    if (gridAddImgBtn && !gridAddImgBtn._wired) {
        gridAddImgBtn._wired = true;
        gridAddImgBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (selectedItems.length !== 1 || selectedItems[0].type !== 'grid' || !gridCellImageInput) return;
            const target = getTargetGridCellForUpload(selectedItems[0]);
            if (!target) return;
            pendingGridCellTarget = target;
            gridCellImageInput.value = '';
            gridCellImageInput.click();
            if (isTouchGridCellActive) {
                clearGridCellHover();
                syncGridCellOverlay();
            }
        });
    }

    const gridLibImgBtn = document.getElementById('grid-library-image-btn');
    if (gridLibImgBtn && !gridLibImgBtn._wired) {
        gridLibImgBtn._wired = true;
        gridLibImgBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (selectedItems.length !== 1 || selectedItems[0].type !== 'grid') return;
            const target = getTargetGridCellForUpload(selectedItems[0]);
            if (!target) return;
            clearGridCellHover();
            syncGridCellOverlay();
            openAssetLibrary((imgData) => {
                if (items.includes(target.item)) {
                    setGridCellImage(target.item, target.row, target.col, imgData);
                }
            });
        });
    }

    if (gridCellImageInput && !gridCellImageInput._wired) {
        gridCellImageInput._wired = true;
        gridCellImageInput.addEventListener('change', (e) => {
            const target = pendingGridCellTarget;
            pendingGridCellTarget = null;
            const files = e.target.files ? Array.from(e.target.files) : [];
            if (target && files.length > 0 && items.includes(target.item)) {
                loadFilesIntoGridCells(target.item, target.row, target.col, files);
            }
            gridCellImageInput.value = '';
        });
    }
}

function spawnConnectedFlowNode(sourceItem, side, dropWorldPos = null, opts = {}) {
    if (!sourceItem || !items.includes(sourceItem)) return null;
    const ports = getItemPorts(sourceItem);
    const sourcePort = ports.find(p => p.side === side) || ports[0];
    if (!sourcePort) return null;

    let nodeW = 160;
    let nodeH = 64;
    if (sourceItem.type === 'box' && sourceItem.shape !== 'diamond') {
        nodeW = Math.max(120, Math.min(220, Math.round(Math.abs(sourceItem.width || 160))));
        nodeH = Math.max(56, Math.min(120, Math.round(Math.abs(sourceItem.height || 64))));
    }

    let targetPort = 'left';
    let nodeX = 0;
    let nodeY = 0;

    if (dropWorldPos) {
        const dx = dropWorldPos.x - sourcePort.x;
        const dy = dropWorldPos.y - sourcePort.y;
        if (Math.abs(dx) >= Math.abs(dy)) {
            targetPort = dx >= 0 ? 'left' : 'right';
        } else {
            targetPort = dy >= 0 ? 'top' : 'bottom';
        }
        if (targetPort === 'left') {
            nodeX = dropWorldPos.x;
            nodeY = dropWorldPos.y - nodeH / 2;
        } else if (targetPort === 'right') {
            nodeX = dropWorldPos.x - nodeW;
            nodeY = dropWorldPos.y - nodeH / 2;
        } else if (targetPort === 'top') {
            nodeX = dropWorldPos.x - nodeW / 2;
            nodeY = dropWorldPos.y;
        } else {
            nodeX = dropWorldPos.x - nodeW / 2;
            nodeY = dropWorldPos.y - nodeH;
        }
    } else {
        targetPort = { right: 'left', left: 'right', top: 'bottom', bottom: 'top' }[side] || 'left';
        const dir = connectorPortDirection(side, sourceItem);
        const gap = 96;
        const portToCenterX = Math.abs(dir.x) >= Math.abs(dir.y) ? dir.x * (nodeW / 2) : 0;
        const portToCenterY = Math.abs(dir.y) > Math.abs(dir.x) ? dir.y * (nodeH / 2) : 0;
        let candCx = sourcePort.x + dir.x * gap + portToCenterX;
        let candCy = sourcePort.y + dir.y * gap + portToCenterY;

        const isVertical = Math.abs(dir.y) > Math.abs(dir.x);
        const step = isVertical ? (nodeW + 36) : (nodeH + 36);
        const collides = (cx, cy) => items.some(it => {
            if (!it || (it.type !== 'box' && it.type !== 'circle') || it.id === sourceItem.id) return false;
            const icx = it.x + (it.width || 0) / 2;
            const icy = it.y + (it.height || 0) / 2;
            return Math.abs(icx - cx) < nodeW * 0.6 && Math.abs(icy - cy) < nodeH * 0.6;
        });

        let attempts = 0;
        while (collides(candCx, candCy) && attempts < 6) {
            attempts++;
            const sign = attempts % 2 === 1 ? 1 : -1;
            const mult = Math.ceil(attempts / 2) * sign;
            if (isVertical) {
                candCx = sourcePort.x + dir.x * gap + portToCenterX + mult * step;
            } else {
                candCy = sourcePort.y + dir.y * gap + portToCenterY + mult * step;
            }
        }
        nodeX = candCx - nodeW / 2;
        nodeY = candCy - nodeH / 2;
    }

    const nodeColor = sourceItem.color || accentColor;
    const nodeStyle = sourceItem.style || 'fill';
    const newNode = {
        id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
        type: 'box',
        shape: 'rect',
        style: nodeStyle,
        color: nodeColor,
        text: opts.defaultText !== undefined ? opts.defaultText : 'New step',
        fontSize: sourceItem.fontSize || 15,
        fontFamily: sourceItem.fontFamily || 'Nunito',
        x: Math.round(nodeX),
        y: Math.round(nodeY),
        width: nodeW,
        height: nodeH,
        rotation: 0,
        isPinned: false,
        opacity: 1,
        scaleX: 1,
        scaleY: 1
    };

    const newConn = {
        id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5) + '_c',
        type: 'connector',
        sourceId: sourceItem.id,
        sourcePort: sourcePort.side,
        targetId: newNode.id,
        targetPort: targetPort,
        color: nodeColor,
        arrow: 'end'
    };

    addItemToLayeredItems(newNode);
    addItemToLayeredItems(newConn);
    selectedItems = [newNode];
    hoveredFlowNode = null;
    isPointerOnFlowOverlay = false;
    syncFlowNodeOverlay();
    saveStateForUndo();
    updateSelectionToolbar();
    updateLeftBarState();
    requestUpdate();

    if (opts.editImmediately) {
        editText(newNode);
    }
    return { node: newNode, connector: newConn };
}

let _lastFlowOverlayCache = { visible: false, sides: {} };

function syncFlowNodeOverlay() {
    if (!flowNodeOverlay) return;
    if (!hoveredFlowNode && flowNodeOverlay.hidden) return;

    const activeProject = projects.find(p => p.id === activeProjectId);
    const modalBlocking = (
        (assetLibraryOverlay && assetLibraryOverlay.style.display === 'flex') ||
        (contextMenu && contextMenu.style.display === 'block') ||
        (helpModalOverlay && helpModalOverlay.style.display === 'flex') ||
        (inputModalOverlay && inputModalOverlay.style.display === 'flex') ||
        (noteEditorOverlay && noteEditorOverlay.style.display === 'flex')
    );
    const interactionBlocking = (
        !activeProject || activeProject.type !== 'moodinfinite' ||
        !hoveredFlowNode || !items.includes(hoveredFlowNode) ||
        hoveredFlowNode.isHidden ||
        (hoveredFlowNode.type !== 'box' && hoveredFlowNode.type !== 'circle') ||
        currentTool || activeGizmo ||
        isDragging || isMovingItems || isTransforming || isTransformingArrow ||
        isDrawing || isSelectingBox || isDraggingConnector || isConnectionMode ||
        currentlyEditingText || modalBlocking
    );

    const hideOverlay = () => {
        if (!flowNodeOverlay.hidden) {
            flowNodeOverlay.hidden = true;
            _lastFlowOverlayCache.visible = false;
        }
    };

    if (interactionBlocking) {
        hideOverlay();
        return;
    }

    const zoom = cameraZoom || 1;
    const screenW = Math.abs((hoveredFlowNode.width || 0) * (hoveredFlowNode.scaleX || 1)) * zoom;
    const screenH = Math.abs((hoveredFlowNode.height || 0) * (hoveredFlowNode.scaleY || 1)) * zoom;
    if (screenW < 48 || screenH < 36) {
        hideOverlay();
        return;
    }

    if (flowNodeOverlay.hidden) flowNodeOverlay.hidden = false;
    _lastFlowOverlayCache.visible = true;

    const ports = getItemPorts(hoveredFlowNode);
    const canvasW = canvas.clientWidth || canvas.width;
    const canvasH = canvas.clientHeight || canvas.height;
    const offsetPx = 26;

    flowNodeOverlay.querySelectorAll('[data-flow-side]').forEach(btn => {
        const side = btn.dataset.flowSide;
        const port = ports.find(p => p.side === side);
        if (!port) {
            btn.hidden = true;
            return;
        }
        const dir = connectorPortDirection(side, hoveredFlowNode);
        const sp = worldToScreen({ x: port.x, y: port.y });
        const bx = Math.round(sp.x + dir.x * offsetPx);
        const by = Math.round(sp.y + dir.y * offsetPx);
        const inView = bx >= 12 && bx <= canvasW - 12 && by >= 12 && by <= canvasH - 12;
        if (btn.hidden === inView) btn.hidden = !inView;
        if (inView) {
            const leftStr = `${bx}px`;
            const topStr = `${by}px`;
            const cached = _lastFlowOverlayCache.sides[side];
            if (!cached || cached.left !== leftStr || cached.top !== topStr) {
                btn.style.left = leftStr;
                btn.style.top = topStr;
                _lastFlowOverlayCache.sides[side] = { left: leftStr, top: topStr };
            }
        }
    });
}

function setupFlowNodeOverlayListeners() {
    if (!flowNodeOverlay || flowNodeOverlay._wired) return;
    flowNodeOverlay._wired = true;

    flowNodeOverlay.querySelectorAll('.flow-add-btn').forEach(btn => {
        btn.addEventListener('mouseenter', () => {
            isPointerOnFlowOverlay = true;
        });
        btn.addEventListener('mouseleave', (e) => {
            isPointerOnFlowOverlay = false;
            if (e.relatedTarget !== canvas && !flowNodeOverlay.contains(e.relatedTarget)) {
                clearHoverStates();
            }
        });
        btn.addEventListener('mousedown', (e) => {
            if (e.button === 1) {
                beginCanvasPan(e);
                return;
            }
            e.stopPropagation();
        });
    });

    flowNodeOverlay.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-flow-side]');
        if (!btn || !hoveredFlowNode || !items.includes(hoveredFlowNode)) return;
        e.stopPropagation();
        spawnConnectedFlowNode(hoveredFlowNode, btn.dataset.flowSide, null, { editImmediately: true });
    });
}

function getTextListBottomScreenPoint(item) {
    const cx = item.x + item.width / 2;
    const cy = item.y + item.height / 2;
    const rot = item.rotation || 0;
    const halfH = (item.height * (item.scaleY || 1)) / 2;
    const worldBottomCenter = {
        x: cx - Math.sin(rot) * halfH,
        y: cy + Math.cos(rot) * halfH,
    };
    return worldToScreen(worldBottomCenter);
}

function getTextListTopScreenPoint(item) {
    const cx = item.x + item.width / 2;
    const cy = item.y + item.height / 2;
    const rot = item.rotation || 0;
    const halfH = (item.height * (item.scaleY || 1)) / 2;
    const worldTopCenter = {
        x: cx + Math.sin(rot) * halfH,
        y: cy - Math.cos(rot) * halfH,
    };
    return worldToScreen(worldTopCenter);
}

function syncTextListOverlay() {
    if (!textlistOverlay || !textlistAddBtn || !textlistQuickAddForm) return;
    const activeProject = projects.find(p => p.id === activeProjectId);
    const modalBlocking = (
        (assetLibraryOverlay && assetLibraryOverlay.style.display === 'flex') ||
        (contextMenu && contextMenu.style.display === 'block') ||
        (helpModalOverlay && helpModalOverlay.style.display === 'flex') ||
        (inputModalOverlay && inputModalOverlay.style.display === 'flex') ||
        (noteEditorOverlay && noteEditorOverlay.style.display === 'flex')
    );

    let targetList = (activeQuickAddList && items.includes(activeQuickAddList)) ? activeQuickAddList : null;
    if (!targetList && hoveredTextList && items.includes(hoveredTextList)) {
        targetList = hoveredTextList;
    } else if (!targetList && selectedItems.length === 1 && selectedItems[0] && selectedItems[0].type === 'textList' && items.includes(selectedItems[0])) {
        targetList = selectedItems[0];
    }

    const interactionBlocking = (
        !activeProject || activeProject.type !== 'moodinfinite' ||
        !targetList || targetList.isHidden || targetList.isPinned ||
        currentTool || activeGizmo ||
        isDragging || isMovingItems || isTransforming || isTransformingArrow ||
        isDrawing || isSelectingBox || isDraggingConnector || isConnectionMode ||
        isRearrangingList || currentlyEditingText || activeInlineListEdit || modalBlocking
    );

    if (interactionBlocking) {
        if (activeQuickAddList && (!items.includes(activeQuickAddList) || !activeProject || activeProject.type !== 'moodinfinite')) {
            activeQuickAddList = null;
            activeQuickAddMode = 'item';
            if (textlistQuickAddInput) textlistQuickAddInput.value = '';
            if (textlistTitleInput) textlistTitleInput.value = '';
        }
        textlistOverlay.hidden = true;
        textlistAddBtn.hidden = true;
        textlistQuickAddForm.hidden = true;
        if (textlistAddTitleBtn) textlistAddTitleBtn.hidden = true;
        if (textlistTitleForm) textlistTitleForm.hidden = true;
        return;
    }

    const zoom = cameraZoom || 1;
    const screenW = Math.abs((targetList.width || 0) * (targetList.scaleX || 1)) * zoom;
    const screenH = Math.abs((targetList.height || 0) * (targetList.scaleY || 1)) * zoom;
    if (screenW < 72 || screenH < 36) {
        textlistOverlay.hidden = true;
        textlistAddBtn.hidden = true;
        textlistQuickAddForm.hidden = true;
        if (textlistAddTitleBtn) textlistAddTitleBtn.hidden = true;
        if (textlistTitleForm) textlistTitleForm.hidden = true;
        return;
    }

    const canvasW = canvas.clientWidth || canvas.width;
    const canvasH = canvas.clientHeight || canvas.height;
    const sp = getTextListBottomScreenPoint(targetList);
    const topSp = getTextListTopScreenPoint(targetList);
    const bottomInView = !(sp.x < -80 || sp.x > canvasW + 80 || sp.y < 0 || sp.y > canvasH + 40);
    const topInView = !(topSp.x < -80 || topSp.x > canvasW + 80 || topSp.y < -40 || topSp.y > canvasH);
    const hasTitle = Boolean(typeof targetList.title === 'string' && targetList.title.trim());

    if (!bottomInView && !topInView) {
        textlistOverlay.hidden = true;
        textlistAddBtn.hidden = true;
        textlistQuickAddForm.hidden = true;
        if (textlistAddTitleBtn) textlistAddTitleBtn.hidden = true;
        if (textlistTitleForm) textlistTitleForm.hidden = true;
        return;
    }

    textlistOverlay.hidden = false;
    const clampedX = Math.max(60, Math.min(canvasW - 60, Math.round(sp.x)));
    const clampedY = Math.max(12, Math.min(canvasH - 42, Math.round(sp.y + 8)));

    if (activeQuickAddList === targetList && activeQuickAddMode === 'title') {
        textlistAddBtn.hidden = true;
        textlistQuickAddForm.hidden = true;
        if (textlistAddTitleBtn) textlistAddTitleBtn.hidden = true;
        if (topInView && textlistTitleForm) {
            textlistTitleForm.hidden = false;
            const formW = Math.min(320, Math.max(190, Math.round(screenW)));
            const halfF = Math.round(formW / 2);
            const fx = Math.max(halfF + 12, Math.min(canvasW - halfF - 12, Math.round(topSp.x)));
            const fy = Math.max(44, Math.min(canvasH - 12, Math.round(topSp.y - 8)));
            textlistTitleForm.style.width = `${formW}px`;
            textlistTitleForm.style.left = `${fx}px`;
            textlistTitleForm.style.top = `${fy}px`;
        } else {
            if (textlistTitleForm) textlistTitleForm.hidden = true;
            textlistOverlay.hidden = true;
        }
    } else if (activeQuickAddList === targetList && activeQuickAddMode === 'item') {
        textlistAddBtn.hidden = true;
        if (textlistAddTitleBtn) textlistAddTitleBtn.hidden = true;
        if (textlistTitleForm) textlistTitleForm.hidden = true;
        if (bottomInView) {
            textlistQuickAddForm.hidden = false;
            const formW = Math.min(320, Math.max(190, Math.round(screenW)));
            const halfF = Math.round(formW / 2);
            const fx = Math.max(halfF + 12, Math.min(canvasW - halfF - 12, Math.round(sp.x)));
            const fy = Math.max(12, Math.min(canvasH - 48, Math.round(sp.y + 8)));
            textlistQuickAddForm.style.width = `${formW}px`;
            textlistQuickAddForm.style.left = `${fx}px`;
            textlistQuickAddForm.style.top = `${fy}px`;
        } else {
            textlistQuickAddForm.hidden = true;
            textlistOverlay.hidden = true;
        }
    } else {
        textlistQuickAddForm.hidden = true;
        if (textlistTitleForm) textlistTitleForm.hidden = true;
        if (bottomInView) {
            textlistAddBtn.hidden = false;
            textlistAddBtn.classList.toggle('is-compact', screenW < 140);
            textlistAddBtn.style.left = `${clampedX}px`;
            textlistAddBtn.style.top = `${clampedY}px`;
        } else {
            textlistAddBtn.hidden = true;
        }
        if (textlistAddTitleBtn) {
            if (!hasTitle && topInView) {
                const topClampedX = Math.max(60, Math.min(canvasW - 60, Math.round(topSp.x)));
                const topClampedY = Math.max(32, Math.min(canvasH - 12, Math.round(topSp.y - 8)));
                textlistAddTitleBtn.hidden = false;
                textlistAddTitleBtn.classList.toggle('is-compact', screenW < 140);
                textlistAddTitleBtn.style.left = `${topClampedX}px`;
                textlistAddTitleBtn.style.top = `${topClampedY}px`;
            } else {
                textlistAddTitleBtn.hidden = true;
            }
        }
        if (textlistAddBtn.hidden && (!textlistAddTitleBtn || textlistAddTitleBtn.hidden)) {
            textlistOverlay.hidden = true;
        }
    }
}

function openTextListQuickAdd(item) {
    if (!item || item.type !== 'textList' || item.isPinned || !textlistQuickAddForm || !textlistQuickAddInput) return;
    if (activeInlineListEdit) finishTextListInlineEdit(true);
    activeQuickAddMode = 'item';
    activeQuickAddList = item;
    hoveredTextList = item;
    selectedItems = [item];
    if (selectionToolbar) selectionToolbar.style.display = 'none';
    syncTextListOverlay();
    textlistQuickAddInput.value = '';
    textlistQuickAddInput.focus();
    requestUpdate();
}

function openTextListTitleInput(item) {
    if (!item || item.type !== 'textList' || item.isPinned || !textlistTitleForm || !textlistTitleInput) return;
    if (activeInlineListEdit) finishTextListInlineEdit(true);
    activeQuickAddMode = 'title';
    activeQuickAddList = item;
    hoveredTextList = item;
    selectedItems = [item];
    if (selectionToolbar) selectionToolbar.style.display = 'none';
    syncTextListOverlay();
    textlistTitleInput.value = item.title || '';
    textlistTitleInput.focus();
    textlistTitleInput.select();
    requestUpdate();
}

function closeTextListQuickAdd({ restoreToolbar = true, commitTitle = false } = {}) {
    const hadOpen = Boolean(activeQuickAddList);
    if (commitTitle && activeQuickAddList && activeQuickAddMode === 'title' && items.includes(activeQuickAddList)) {
        const raw = textlistTitleInput ? textlistTitleInput.value.trim() : '';
        if (raw && activeQuickAddList.title !== raw) {
            activeQuickAddList.title = raw;
            syncTextListProperty(activeQuickAddList);
            updateTextListDimensions(activeQuickAddList);
            saveStateForUndo();
        }
    }
    activeQuickAddList = null;
    activeQuickAddMode = 'item';
    if (textlistQuickAddInput) {
        if (document.activeElement === textlistQuickAddInput) textlistQuickAddInput.blur();
        textlistQuickAddInput.value = '';
    }
    if (textlistTitleInput) {
        if (document.activeElement === textlistTitleInput) textlistTitleInput.blur();
        textlistTitleInput.value = '';
    }
    if (textlistQuickAddForm) textlistQuickAddForm.hidden = true;
    if (textlistTitleForm) textlistTitleForm.hidden = true;
    syncTextListOverlay();
    if (hadOpen && restoreToolbar) {
        updateSelectionToolbar();
    }
    requestUpdate();
}

function submitTextListQuickAdd() {
    if (!activeQuickAddList || !items.includes(activeQuickAddList)) {
        closeTextListQuickAdd();
        return;
    }
    const raw = textlistQuickAddInput ? textlistQuickAddInput.value.trim() : '';
    if (!raw) {
        closeTextListQuickAdd();
        return;
    }
    if (!Array.isArray(activeQuickAddList.items)) activeQuickAddList.items = [];
    activeQuickAddList.items.push({ text: raw, completed: false, indent: 0 });
    syncTextListProperty(activeQuickAddList);
    updateTextListDimensions(activeQuickAddList);
    saveStateForUndo();
    if (textlistQuickAddInput) {
        textlistQuickAddInput.value = '';
        textlistQuickAddInput.focus();
    }
    syncTextListOverlay();
    requestUpdate();
}

function submitTextListTitle() {
    if (!activeQuickAddList || !items.includes(activeQuickAddList)) {
        closeTextListQuickAdd();
        return;
    }
    const raw = textlistTitleInput ? textlistTitleInput.value.trim() : '';
    if (raw && activeQuickAddList.title !== raw) {
        activeQuickAddList.title = raw;
        syncTextListProperty(activeQuickAddList);
        updateTextListDimensions(activeQuickAddList);
        saveStateForUndo();
    }
    closeTextListQuickAdd({ restoreToolbar: true, commitTitle: false });
}

function positionTextListInlineEditor() {
    if (!activeInlineListEdit || !textlistInlineEditForm || !textlistInlineEditInput) return;
    const { item, target, rowIndex } = activeInlineListEdit;
    const L = getTextListLayout(item);
    const zoom = cameraZoom || 1;
    let localX = L.padding;
    let localY = L.padding;
    let rowW = Math.max(90, item.width - L.padding * 2);
    let fontPx = L.fontSize;

    if (target === 'title') {
        localX = L.padding;
        localY = L.padding - 2;
        fontPx = L.fontSize * 1.2;
    } else {
        const row = (item.items || [])[rowIndex];
        const indentOffset = row ? (row.indent || 0) * L.indentSize : 0;
        const textMinX = L.padding + indentOffset + L.handleSize + L.checkboxGap + L.checkboxSize + L.deleteGap + L.deleteSize + L.textGap;
        localX = textMinX;
        localY = L.itemsStartY + rowIndex * L.rowH + (L.rowH - L.fontSize) / 2 - 2;
        rowW = Math.max(80, item.width - textMinX - L.padding);
    }

    const dx = localX - item.width / 2;
    const dy = localY - item.height / 2;
    const rot = item.rotation || 0;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const worldX = item.x + item.width / 2 + dx * cos - dy * sin;
    const worldY = item.y + item.height / 2 + dx * sin + dy * cos;
    const screen = worldToScreen({ x: worldX, y: worldY });
    const isLightCard = getDarkMineralInk(item.color || '#2E2923') === '#121110';
    const ink = isLightCard ? '#121110' : '#F4F1EA';

    textlistInlineEditForm.style.left = `${Math.round(screen.x)}px`;
    textlistInlineEditForm.style.top = `${Math.round(screen.y)}px`;
    textlistInlineEditForm.style.width = `${Math.round(Math.max(100, rowW * zoom))}px`;
    textlistInlineEditForm.style.transform = `rotate(${rot}rad)`;
    textlistInlineEditForm.style.transformOrigin = 'top left';
    textlistInlineEditInput.style.fontSize = `${Math.max(11, Math.round(fontPx * zoom))}px`;
    textlistInlineEditInput.style.fontFamily = item.fontFamily || 'Nunito';
    textlistInlineEditInput.style.fontWeight = target === 'title' ? 'bold' : (item.fontWeight || 'bold');
    textlistInlineEditInput.style.fontStyle = target === 'title' ? 'normal' : (item.fontStyle || 'normal');
    textlistInlineEditInput.style.background = isLightCard ? '#F4F1EA' : '#121110';
    textlistInlineEditInput.style.color = ink;
}

function openTextListInlineEdit(item, target, rowIndex = -1) {
    if (!item || item.type !== 'textList' || item.isPinned || !textlistInlineEditForm || !textlistInlineEditInput) return;
    if (activeQuickAddList) closeTextListQuickAdd({ restoreToolbar: false, commitTitle: true });
    if (activeInlineListEdit) finishTextListInlineEdit(true);
    const currentValue = target === 'title'
        ? (item.title == null ? '' : String(item.title))
        : ((Array.isArray(item.items) && item.items[rowIndex] && typeof item.items[rowIndex] === 'object' && item.items[rowIndex].text != null) ? String(item.items[rowIndex].text) : '');
    activeInlineListEdit = { item, target, rowIndex };
    selectedItems = [item];
    if (selectionToolbar) selectionToolbar.style.display = 'none';
    syncTextListOverlay();
    textlistInlineEditForm.hidden = false;
    positionTextListInlineEditor();
    textlistInlineEditInput.value = currentValue;
    textlistInlineEditInput.focus();
    textlistInlineEditInput.select();
    requestUpdate();
}

let _finishingInlineListEdit = false;
function finishTextListInlineEdit(commit = true) {
    if (!activeInlineListEdit || _finishingInlineListEdit) return;
    _finishingInlineListEdit = true;
    try {
        const { item, target, rowIndex } = activeInlineListEdit;
        const nextVal = textlistInlineEditInput ? textlistInlineEditInput.value.trim() : '';
        activeInlineListEdit = null;
        if (textlistInlineEditInput && document.activeElement === textlistInlineEditInput) textlistInlineEditInput.blur();
        if (textlistInlineEditForm) textlistInlineEditForm.hidden = true;
        if (commit && item && items.includes(item)) {
            if (target === 'title') {
                if (item.title !== nextVal) {
                    item.title = nextVal;
                    syncTextListProperty(item);
                    updateTextListDimensions(item);
                    saveStateForUndo();
                }
            } else if (Array.isArray(item.items) && item.items[rowIndex] && typeof item.items[rowIndex] === 'object') {
                if (nextVal === '') {
                    item.items.splice(rowIndex, 1);
                    syncTextListProperty(item);
                    updateTextListDimensions(item);
                    saveStateForUndo();
                } else if (item.items[rowIndex].text !== nextVal) {
                    item.items[rowIndex].text = nextVal;
                    syncTextListProperty(item);
                    updateTextListDimensions(item);
                    saveStateForUndo();
                }
            }
            selectedItems = [item];
        }
        updateSelectionToolbar();
        syncTextListOverlay();
        requestUpdate();
    } finally {
        _finishingInlineListEdit = false;
    }
}

function applyTextListBulkAction(kind) {
    if (selectedItems.length !== 1 || !selectedItems[0] || selectedItems[0].type !== 'textList') return;
    const item = selectedItems[0];
    if (!Array.isArray(item.items)) item.items = [];
    if (kind === 'add') {
        if (!item.isPinned) openTextListQuickAdd(item);
        return;
    }
    if (kind === 'edit-bulk') {
        if (!item.isPinned) editText(item);
        return;
    }
    if (!item.items.length) return;
    if (kind === 'toggle-all') {
        const validRows = item.items.filter(r => r && typeof r === 'object');
        if (!validRows.length) return;
        const allDone = validRows.every(r => r.completed);
        validRows.forEach(r => { r.completed = !allDone; });
        syncTextListProperty(item);
        updateSelectionToolbar();
        saveStateForUndo();
        requestUpdate();
    } else if (kind === 'clear-done') {
        const remaining = item.items.filter(r => !(r && typeof r === 'object' && r.completed));
        if (remaining.length === item.items.length) return;
        item.items = remaining;
        syncTextListProperty(item);
        updateTextListDimensions(item);
        updateSelectionToolbar();
        saveStateForUndo();
        syncTextListOverlay();
        requestUpdate();
        showToast('Completed items cleared.');
    } else if (kind === 'sort-pending') {
        const pending = item.items.filter(r => !(r && typeof r === 'object' && r.completed));
        const done = item.items.filter(r => r && typeof r === 'object' && r.completed);
        item.items = [...pending, ...done];
        syncTextListProperty(item);
        updateSelectionToolbar();
        saveStateForUndo();
        requestUpdate();
        showToast('Pending items moved to top.');
    }
}

function setupTextListOverlayListeners() {
    if (textlistOverlay && !textlistOverlay._wired) {
        textlistOverlay._wired = true;

        [textlistAddBtn, textlistQuickAddForm, textlistAddTitleBtn, textlistTitleForm].forEach(el => {
            if (!el) return;
            el.addEventListener('mouseenter', () => { isPointerOnTextListOverlay = true; });
            el.addEventListener('mouseleave', (e) => {
                isPointerOnTextListOverlay = false;
                if (e.relatedTarget !== canvas && !textlistOverlay.contains(e.relatedTarget)) {
                    clearHoverStates();
                }
            });
            el.addEventListener('mousedown', (e) => {
                if (e.button === 1) {
                    beginCanvasPan(e);
                    return;
                }
                e.stopPropagation();
            });
        });

        if (textlistAddBtn) {
            textlistAddBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const target = (hoveredTextList && items.includes(hoveredTextList))
                    ? hoveredTextList
                    : (selectedItems.length === 1 && selectedItems[0].type === 'textList' ? selectedItems[0] : null);
                if (target) openTextListQuickAdd(target);
            });
        }

        if (textlistAddTitleBtn) {
            textlistAddTitleBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const target = (hoveredTextList && items.includes(hoveredTextList))
                    ? hoveredTextList
                    : (selectedItems.length === 1 && selectedItems[0].type === 'textList' ? selectedItems[0] : null);
                if (target) openTextListTitleInput(target);
            });
        }

        if (textlistQuickAddForm) {
            textlistQuickAddForm.addEventListener('submit', (e) => {
                e.preventDefault();
                e.stopPropagation();
                submitTextListQuickAdd();
            });
        }

        if (textlistQuickAddInput) {
            textlistQuickAddInput.addEventListener('keydown', (e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (e.isComposing || e.keyCode === 229) return;
                    textlistQuickAddForm.requestSubmit();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    closeTextListQuickAdd();
                }
            });
        }

        if (textlistTitleForm) {
            textlistTitleForm.addEventListener('submit', (e) => {
                e.preventDefault();
                e.stopPropagation();
                submitTextListTitle();
            });
        }

        if (textlistTitleInput) {
            textlistTitleInput.addEventListener('keydown', (e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (e.isComposing || e.keyCode === 229) return;
                    textlistTitleForm.requestSubmit();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    closeTextListQuickAdd();
                }
            });
        }
    }

    if (textlistInlineEditForm && !textlistInlineEditForm._wired) {
        textlistInlineEditForm._wired = true;
        textlistInlineEditForm.addEventListener('mousedown', (e) => e.stopPropagation());
        textlistInlineEditForm.addEventListener('submit', (e) => {
            e.preventDefault();
            e.stopPropagation();
            finishTextListInlineEdit(true);
        });
        if (textlistInlineEditInput) {
            textlistInlineEditInput.addEventListener('keydown', (e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (e.isComposing || e.keyCode === 229) return;
                    textlistInlineEditForm.requestSubmit();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    finishTextListInlineEdit(false);
                } else if (e.key === 'Tab' && activeInlineListEdit && activeInlineListEdit.target === 'row') {
                    e.preventDefault();
                    const { item, rowIndex } = activeInlineListEdit;
                    const row = item && Array.isArray(item.items) ? item.items[rowIndex] : null;
                    if (row && typeof row === 'object') {
                        const cur = row.indent || 0;
                        row.indent = e.shiftKey ? Math.max(0, cur - 1) : Math.min(3, cur + 1);
                        updateTextListDimensions(item);
                        syncTextListProperty(item);
                        positionTextListInlineEditor();
                        requestUpdate();
                    }
                }
            });
            textlistInlineEditInput.addEventListener('blur', () => {
                finishTextListInlineEdit(true);
            });
        }
    }

    const toolbarBindings = [
        ['list-add-item-btn', 'add'],
        ['list-toggle-all-btn', 'toggle-all'],
        ['list-clear-done-btn', 'clear-done'],
        ['list-sort-pending-btn', 'sort-pending'],
        ['list-edit-bulk-btn', 'edit-bulk'],
    ];
    toolbarBindings.forEach(([id, action]) => {
        const btn = document.getElementById(id);
        if (!btn || btn._wired) return;
        btn._wired = true;
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (btn.getAttribute('aria-disabled') === 'true') return;
            applyTextListBulkAction(action);
        });
    });
}

function drawGridItem(e, t) {
    if (!e || !t || !t.width || !t.height) return;
    const { rows, cols } = getGridDimensions(t);
    const isLiveCanvas = (e === window.ctx);
    const zoom = getEffectiveZoom(e);
    const cellW = t.width / cols;
    const cellH = t.height / rows;
    const absCellW = Math.abs(cellW);
    const absCellH = Math.abs(cellH);
    const safeColor = (typeof t.color === 'string' && t.color) ? t.color : accentColor;

    e.save();
    try {
        const o = t.x + t.width / 2;
        const a = t.y + t.height / 2;
        e.translate(o, a);
        e.rotate(t.rotation || 0);
        e.scale(t.scaleX || 1, t.scaleY || 1);

        // Pass 1: Draw cell images clipped to their cell bounds
        if (t.cells && typeof t.cells === 'object' && absCellW > 0 && absCellH > 0) {
            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                    const cell = t.cells[`${r},${c}`];
                    if (!cell || !cell.imageId) continue;
                    if (!cell.img && globalImageCache[cell.imageId]) {
                        cell.img = createGridCellImageElement(cell.imageId);
                    }
                    const img = cell.img;
                    if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight) continue;

                    const cellX = -t.width / 2 + c * cellW;
                    const cellY = -t.height / 2 + r * cellH;
                    const rx = cellW >= 0 ? cellX : cellX + cellW;
                    const ry = cellH >= 0 ? cellY : cellY + cellH;
                    const natW = img.naturalWidth;
                    const natH = img.naturalHeight;
                    const imgRatio = natW / natH;
                    const cellRatio = absCellW / absCellH;

                    e.save();
                    try {
                        e.shadowColor = 'transparent';
                        e.beginPath();
                        e.rect(rx, ry, absCellW, absCellH);
                        e.clip();
                        try {
                            if (cell.fit === 'contain') {
                                let dw, dh, dx, dy;
                                if (imgRatio > cellRatio) {
                                    dw = absCellW;
                                    dh = absCellW / imgRatio;
                                    dx = rx;
                                    dy = ry + (absCellH - dh) / 2;
                                } else {
                                    dh = absCellH;
                                    dw = absCellH * imgRatio;
                                    dx = rx + (absCellW - dw) / 2;
                                    dy = ry;
                                }
                                e.drawImage(img, dx, dy, dw, dh);
                            } else {
                                let sx, sy, sw, sh;
                                if (imgRatio > cellRatio) {
                                    sh = natH;
                                    sw = natH * cellRatio;
                                    sx = (natW - sw) / 2;
                                    sy = 0;
                                } else {
                                    sw = natW;
                                    sh = natW / cellRatio;
                                    sx = 0;
                                    sy = (natH - sh) / 2;
                                }
                                e.drawImage(img, sx, sy, sw, sh, rx, ry, absCellW, absCellH);
                            }
                        } catch (_) {
                            // Skip broken image draw safely
                        }
                    } finally {
                        e.restore();
                    }
                }
            }
        }

        // Pass 2: Grid border & divider lines
        e.strokeStyle = safeColor;
        e.lineWidth = isLiveCanvas ? 2 / zoom : 2;
        e.beginPath();
        for (let c = 0; c <= cols; c++) {
            const xPos = -t.width / 2 + c * cellW;
            e.moveTo(xPos, -t.height / 2);
            e.lineTo(xPos, t.height / 2);
        }
        for (let r = 0; r <= rows; r++) {
            const yPos = -t.height / 2 + r * cellH;
            e.moveTo(-t.width / 2, yPos);
            e.lineTo(t.width / 2, yPos);
        }
        e.stroke();

        // Pass 3: Live-canvas hover & drag-over highlights (never rendered in exports)
        if (isLiveCanvas) {
            const cellScreenW = absCellW * Math.abs(t.scaleX || 1) * zoom;
            const cellScreenH = absCellH * Math.abs(t.scaleY || 1) * zoom;

            if (hoveredGridCell && hoveredGridCell.item === t && (isTouchGridCellActive || (cellScreenW >= 44 && cellScreenH >= 34))) {
                e.save();
                try {
                    e.shadowColor = 'transparent';
                    if (cellScreenW >= 44 && cellScreenH >= 44) {
                        const arm = 6 / zoom;
                        e.strokeStyle = safeColor;
                        e.lineWidth = 1.5 / zoom;
                        e.globalAlpha = (t.opacity ?? 1) * 0.25;
                        e.beginPath();
                        for (let r = 0; r < rows; r++) {
                            for (let c = 0; c < cols; c++) {
                                if (r === hoveredGridCell.row && c === hoveredGridCell.col) continue;
                                if (t.cells && t.cells[`${r},${c}`] && t.cells[`${r},${c}`].imageId) continue;
                                const cx = -t.width / 2 + (c + 0.5) * cellW;
                                const cy = -t.height / 2 + (r + 0.5) * cellH;
                                e.moveTo(cx - arm, cy);
                                e.lineTo(cx + arm, cy);
                                e.moveTo(cx, cy - arm);
                                e.lineTo(cx, cy + arm);
                            }
                        }
                        e.stroke();
                    }

                    const hr = hoveredGridCell.row;
                    const hc = hoveredGridCell.col;
                    if (hr >= 0 && hr < rows && hc >= 0 && hc < cols) {
                        const hCellX = -t.width / 2 + hc * cellW;
                        const hCellY = -t.height / 2 + hr * cellH;
                        const rx = cellW >= 0 ? hCellX : hCellX + cellW;
                        const ry = cellH >= 0 ? hCellY : hCellY + cellH;
                        const hasImg = !!(t.cells && t.cells[`${hr},${hc}`] && t.cells[`${hr},${hc}`].imageId);
                        e.globalAlpha = 1;
                        e.fillStyle = hasImg ? 'rgba(18, 17, 16, 0.42)' : hexToRgba(accentColor, 0.12);
                        e.fillRect(rx, ry, absCellW, absCellH);
                        const inset = Math.min(2 / zoom, absCellW * 0.1, absCellH * 0.1);
                        e.strokeStyle = accentColor;
                        e.lineWidth = 2 / zoom;
                        e.strokeRect(rx + inset, ry + inset, absCellW - inset * 2, absCellH - inset * 2);
                    }
                } finally {
                    e.restore();
                }
            }

            if (dragOverGridCell && dragOverGridCell.item === t) {
                const dr = dragOverGridCell.row;
                const dc = dragOverGridCell.col;
                if (dr >= 0 && dr < rows && dc >= 0 && dc < cols) {
                    const dCellX = -t.width / 2 + dc * cellW;
                    const dCellY = -t.height / 2 + dr * cellH;
                    const rx = cellW >= 0 ? dCellX : dCellX + cellW;
                    const ry = cellH >= 0 ? dCellY : dCellY + cellH;
                    const inset = Math.min(2 / zoom, absCellW * 0.1, absCellH * 0.1);
                    e.save();
                    try {
                        e.shadowColor = 'transparent';
                        e.fillStyle = hexToRgba(accentColor, 0.22);
                        e.fillRect(rx, ry, absCellW, absCellH);
                        e.strokeStyle = accentColor;
                        e.lineWidth = 2 / zoom;
                        e.setLineDash([6 / zoom, 4 / zoom]);
                        e.strokeRect(rx + inset, ry + inset, absCellW - inset * 2, absCellH - inset * 2);
                    } finally {
                        e.restore();
                    }
                }
            }
        }
    } finally {
        e.restore();
    }
}

function getTextListLayout(t) {
    const rawFs = (t && typeof t.fontSize !== 'boolean') ? Number(t.fontSize) : NaN;
    const fontSize = (Number.isFinite(rawFs) && rawFs > 0) ? rawFs : 18;
    const rowH = fontSize * 1.5;
    const padding = 15;
    const handleSize = fontSize * 0.8;
    const checkboxSize = fontSize * 1.1;
    const checkboxGap = 8;
    const deleteSize = Math.max(12, Math.round(fontSize * 0.85));
    const deleteGap = 8;
    const textGap = 8;
    const indentSize = 25;
    const titleH = (t && t.title != null && t.title !== '') ? rowH * 1.2 + 10 : 0;
    const itemsStartY = padding + titleH;
    return {
        fontSize,
        rowH,
        padding,
        handleSize,
        checkboxSize,
        checkboxGap,
        deleteSize,
        deleteGap,
        textGap,
        indentSize,
        titleH,
        itemsStartY,
    };
}

function drawTextListItem(e, t) {
    if (!e || !t) return;
    e.save();
    try {
        const w = Number(t.width) || 0;
        const h = Number(t.height) || 0;
        const o = (Number(t.x) || 0) + w / 2, a = (Number(t.y) || 0) + h / 2;
        e.translate(o, a);
        e.rotate(Number(t.rotation) || 0);
        e.scale(t.scaleX || 1, t.scaleY || 1);
        e.globalAlpha = t.opacity ?? 1;

        const baseAlpha = t.opacity ?? 1;
        const isExport = (typeof isExportingPng !== 'undefined' && isExportingPng) || (typeof isExportingToPng !== 'undefined' && isExportingToPng) || (e !== window.ctx);
        const L = getTextListLayout(t);
        const listItems = Array.isArray(t.items) ? t.items : [];
        const zoom = getEffectiveZoom(e);
        const safeColor = (typeof t.color === 'string' && t.color) ? t.color : accentColor;
        const titleStr = (t.title != null && t.title !== '') ? String(t.title) : '';

        // Draw Box & clip internal contents cleanly inside card bounds
        e.fillStyle = safeColor;
        e.fillRect(-w / 2, -h / 2, w, h);
        e.beginPath();
        e.rect(-w / 2, -h / 2, w, h);
        e.clip();

        const lum = getLuminance(safeColor);
        const textColor = getDarkMineralInk(safeColor);
        e.fillStyle = textColor;
        const i = (typeof t.fontStyle === 'string' && t.fontStyle) ? t.fontStyle : 'normal';
        const r = (typeof t.fontWeight === 'string' && t.fontWeight) ? t.fontWeight : 'bold';
        const s = (typeof t.fontFamily === 'string' && t.fontFamily) ? t.fontFamily : 'Nunito';
        e.textAlign = 'left';
        e.textBaseline = 'top';

        let currentY = -h / 2 + L.padding;
        const align = t.textAlign || 'left';
        const contentLeft = -w / 2 + L.padding;
        const contentRight = w / 2 - L.padding;
        const doneCount = listItems.filter(it => it && typeof it === 'object' && it.completed).length;
        const totalCount = listItems.length;
        const accentContrastOk = Math.abs(getLuminance(accentColor || '#D4A359') - lum) >= 0.18;
        const progressColor = accentContrastOk ? (accentColor || textColor) : textColor;

        const placeText = (text, minX, maxRight = contentRight) => {
            if (align !== 'center' && align !== 'right') return minX;
            const tw = e.measureText(String(text)).width;
            if (align === 'right') return Math.max(minX, maxRight - tw);
            return Math.max(minX, (minX + maxRight - tw) / 2);
        };

        // Draw Title + progress badge & progress bar
        if (titleStr) {
            let titleMaxRight = contentRight;
            if (totalCount > 0) {
                const badgeText = `${doneCount}/${totalCount}`;
                e.save();
                try {
                    e.font = `bold ${Math.max(10, Math.round(L.fontSize * 0.78))}px '${s}', sans-serif`;
                    const badgeW = e.measureText(badgeText).width;
                    titleMaxRight = contentRight - badgeW - 8;
                    e.fillStyle = doneCount === totalCount ? progressColor : textColor;
                    e.globalAlpha = baseAlpha * (doneCount === totalCount ? 1 : 0.72);
                    e.fillText(badgeText, contentRight - badgeW, currentY + Math.round(L.fontSize * 0.22));
                } finally {
                    e.restore();
                }
            }
            e.font = `bold ${L.fontSize * 1.2}px '${s}', sans-serif`;
            e.fillStyle = textColor;
            e.fillText(titleStr, placeText(titleStr, contentLeft, titleMaxRight), currentY);
            currentY += L.rowH * 1.2;

            // Divider + completion bar fill
            e.save();
            try {
                e.strokeStyle = textColor;
                e.globalAlpha = baseAlpha * 0.2;
                e.lineWidth = Math.max(1, 1 / zoom);
                e.beginPath();
                e.moveTo(contentLeft, currentY - 5);
                e.lineTo(contentRight, currentY - 5);
                e.stroke();
                if (totalCount > 0 && doneCount > 0) {
                    e.strokeStyle = progressColor;
                    e.globalAlpha = baseAlpha;
                    e.lineWidth = Math.max(2, 2 / zoom);
                    e.beginPath();
                    e.moveTo(contentLeft, currentY - 5);
                    e.lineTo(contentLeft + (contentRight - contentLeft) * (doneCount / totalCount), currentY - 5);
                    e.stroke();
                }
            } finally {
                e.restore();
            }
            currentY += 10;
        }

        e.font = `${i} ${r} ${L.fontSize}px '${s}', sans-serif`;
        const isListHovered = !isExport && (hoveredTextList === t || hoveredItem === t);

        if (listItems.length === 0) {
            e.save();
            try {
                e.font = `italic normal ${Math.max(12, Math.round(L.fontSize * 0.9))}px '${s}', sans-serif`;
                e.fillStyle = textColor;
                e.globalAlpha = baseAlpha * 0.52;
                e.fillText('No items yet', contentLeft, currentY + (L.rowH - L.fontSize) / 2);
            } finally {
                e.restore();
            }
            return;
        }

        listItems.forEach((item, idx) => {
            if (!item || typeof item !== 'object') return;
            const itemText = item.text == null ? '' : String(item.text);
            const safeIndent = Number.isFinite(Number(item.indent)) ? Number(item.indent) : 0;
            const indentOffset = safeIndent * L.indentSize;
            const itemY = currentY;
            const rowHover = !isExport && hoveredListControl && hoveredListControl.item === t && hoveredListControl.rowIndex === idx ? hoveredListControl : null;

            if (rowHover) {
                e.save();
                try {
                    e.fillStyle = lum > 0.5 ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.07)';
                    e.fillRect(-w / 2 + 4, itemY, w - 8, L.rowH);
                } finally {
                    e.restore();
                }
            }
            if (!isExport && isRearrangingList && rearrangingListObj === t && rearrangingItemIndex === idx) {
                e.save();
                try {
                    e.fillStyle = progressColor;
                    e.fillRect(contentLeft, itemY, contentRight - contentLeft, Math.max(2, 2 / zoom));
                } finally {
                    e.restore();
                }
            }

            // Draw Drag Handle
            const handleX = -w / 2 + L.padding + indentOffset;
            const handleY = itemY + (L.rowH - L.handleSize) / 2;
            e.save();
            try {
                e.globalAlpha = baseAlpha * (rowHover && rowHover.kind === 'handle' && !t.isPinned ? 0.9 : 0.32);
                e.strokeStyle = textColor;
                e.lineWidth = Math.max(1.5, 2 / zoom);
                for (let j = 0; j < 3; j++) {
                    const lineY = handleY + (j + 1) * (L.handleSize / 4);
                    e.beginPath();
                    e.moveTo(handleX, lineY);
                    e.lineTo(handleX + L.handleSize, lineY);
                    e.stroke();
                }
            } finally {
                e.restore();
            }

            // Draw Checkbox
            const cbX = handleX + L.handleSize + L.checkboxGap;
            const cbY = itemY + (L.rowH - L.checkboxSize) / 2;
            e.save();
            try {
                e.strokeStyle = (rowHover && rowHover.kind === 'checkbox') ? progressColor : textColor;
                e.lineWidth = (rowHover && rowHover.kind === 'checkbox' ? 2.5 : 2) / zoom;
                e.strokeRect(cbX, cbY, L.checkboxSize, L.checkboxSize);
                if (item.completed) {
                    e.beginPath();
                    e.moveTo(cbX + L.checkboxSize * 0.2, cbY + L.checkboxSize * 0.5);
                    e.lineTo(cbX + L.checkboxSize * 0.45, cbY + L.checkboxSize * 0.75);
                    e.lineTo(cbX + L.checkboxSize * 0.8, cbY + L.checkboxSize * 0.25);
                    e.stroke();
                }
            } finally {
                e.restore();
            }

            // Draw Quick Delete [×] beside Checkbox
            const deleteX = cbX + L.checkboxSize + L.deleteGap;
            const delY = itemY + (L.rowH - L.deleteSize) / 2;
            if (!isExport && !t.isPinned) {
                const isDeleteHover = !!(rowHover && rowHover.kind === 'delete');
                e.save();
                try {
                    if (isDeleteHover) {
                        e.fillStyle = lum > 0.5 ? 'rgba(185, 28, 28, 0.14)' : 'rgba(232, 160, 160, 0.18)';
                        e.fillRect(deleteX - 2, delY - 2, L.deleteSize + 4, L.deleteSize + 4);
                        e.strokeStyle = lum > 0.5 ? '#b91c1c' : '#e8a0a0';
                        e.lineWidth = Math.max(1, 1 / zoom);
                        e.strokeRect(deleteX - 2, delY - 2, L.deleteSize + 4, L.deleteSize + 4);
                    } else {
                        e.strokeStyle = textColor;
                        e.globalAlpha = baseAlpha * (isListHovered || selectedItems.includes(t) ? 0.65 : 0.35);
                    }
                    const padX = Math.max(2.5, L.deleteSize * 0.2);
                    e.lineWidth = Math.max(1.5, 1.8 / zoom);
                    e.beginPath();
                    e.moveTo(deleteX + padX, delY + padX);
                    e.lineTo(deleteX + L.deleteSize - padX, delY + L.deleteSize - padX);
                    e.moveTo(deleteX + L.deleteSize - padX, delY + padX);
                    e.lineTo(deleteX + padX, delY + L.deleteSize - padX);
                    e.stroke();
                } finally {
                    e.restore();
                }
            }

            // Draw Text right of delete slot
            e.save();
            try {
                if (item.completed) e.globalAlpha = baseAlpha * 0.5;
                e.fillStyle = textColor;
                const textMinX = deleteX + L.deleteSize + L.textGap;
                const textX = placeText(itemText, textMinX);
                e.fillText(itemText, textX, itemY + (L.rowH - L.fontSize) / 2);

                if (item.completed) {
                    const metrics = e.measureText(itemText);
                    e.strokeStyle = textColor;
                    e.beginPath();
                    e.moveTo(textX, itemY + L.rowH / 2);
                    e.lineTo(textX + metrics.width, itemY + L.rowH / 2);
                    e.stroke();
                }
            } finally {
                e.restore();
            }
            currentY += L.rowH;
        });
    } finally {
        e.restore();
    }
}
function drawStrokeItem(e, t) {
    if (!e || !t || !Array.isArray(t.points) || t.points.length < 2) return;
    const zoom = getEffectiveZoom(e);
    const safeColor = (typeof t.color === 'string' && t.color) ? t.color : accentColor;
    e.save();
    try {
        e.strokeStyle = safeColor;
        e.lineWidth = 4 / zoom;
        e.lineCap = 'round';
        e.lineJoin = 'round';
        e.beginPath();
        let started = false;
        for (let o = 0; o < t.points.length; o++) {
            const pt = t.points[o];
            if (!pt || typeof pt !== 'object') continue;
            const px = Number(pt.x), py = Number(pt.y);
            if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
            if (!started) { e.moveTo(px, py); started = true; }
            else { e.lineTo(px, py); }
        }
        if (started) e.stroke();
    } finally {
        e.restore();
    }
}
function getItemPorts(e) {
    if (!e || !['group', 'image', 'video', 'box', 'circle', 'textList', 'comment', 'text', 'reroute', 'genNode', 'moodtone'].includes(e.type)) return [];
    if (e.type === 'reroute') {
        return [
            { side: 'left', x: e.x, y: e.y, item: e },
            { side: 'right', x: e.x, y: e.y, item: e },
            { side: 'top', x: e.x, y: e.y, item: e },
            { side: 'bottom', x: e.x, y: e.y, item: e }
        ];
    }
    if (e.type === 'genNode') {
        const w = (Number.isFinite(e.width) && e.width > 0) ? e.width : 340;
        const ex = Number.isFinite(e.x) ? e.x : 0;
        const ey = Number.isFinite(e.y) ? e.y : 0;
        const domEl = typeof document !== 'undefined' ? document.getElementById(`gen-dom-${e.id}`) : null;
        const zoom = window.cameraZoom || 1;

        const wfId = typeof e.workflowId === 'string' ? e.workflowId : '';
        const isEditWf = wfId === 'qwen-image-2.1-edit';
        const isRemoveBgWf = wfId === 'qwen-image-2.1-remove-bg';
        const hasRef = isEditWf || isRemoveBgWf || (wfId.includes('edit') || wfId.includes('remove-bg'));
        const hasPrompt = !isRemoveBgWf;

        let refY = null;
        let promptY = null;
        let seedY = null;
        let nodeHeight = (Number.isFinite(e.height) && e.height > 0) ? e.height : 340;

        if (domEl) {
            const rect = domEl.getBoundingClientRect();
            if (rect.height > 0) {
                nodeHeight = rect.height / zoom;
            }
            if (hasRef) {
                const refSec = domEl.querySelector('.gen-node-refs-section');
                if (refSec && refSec.offsetParent !== null) {
                    refY = refSec.offsetTop + refSec.offsetHeight / 2;
                }
            }
            if (hasPrompt) {
                const pWrap = domEl.querySelector('.gen-node-prompt-wrap');
                if (pWrap && pWrap.offsetParent !== null) {
                    promptY = pWrap.offsetTop + pWrap.offsetHeight / 2;
                }
            }
            const sRow = domEl.querySelector('.gen-node-seed-row');
            if (sRow && sRow.offsetParent !== null) {
                seedY = sRow.offsetTop + sRow.offsetHeight / 2;
            }
        }

        // Precise fallbacks if DOM element is not mounted
        if (hasRef && refY == null) refY = 110;
        if (hasPrompt && promptY == null) promptY = hasRef ? 190 : 115;
        if (seedY == null) seedY = hasRef ? (hasPrompt ? 280 : 190) : (hasPrompt ? 195 : 120);

        const ports = [];
        if (hasRef && refY != null) {
            ports.push({ side: 'ref-in', x: ex, y: ey + refY, item: e, label: 'Image' });
        }
        if (hasPrompt && promptY != null) {
            ports.push({ side: 'prompt-in', x: ex, y: ey + promptY, item: e, label: 'Prompt' });
        }
        if (seedY != null) {
            ports.push({ side: 'seed-in', x: ex, y: ey + seedY, item: e, label: 'Seed' });
        }

        const outY = nodeHeight / 2;
        ports.push({ side: 'out', x: ex + w, y: ey + outY, item: e, label: 'Output' });

        return ports;
    }
    if (e.type === 'text') {
        const { modelW, modelH, renderW, renderH } = _getTextNoteRenderDims(e);
        const sx = (typeof e.scaleX !== 'boolean' && Number.isFinite(Number(e.scaleX)) && Number(e.scaleX) !== 0) ? Number(e.scaleX) : 1;
        const sy = (typeof e.scaleY !== 'boolean' && Number.isFinite(Number(e.scaleY)) && Number(e.scaleY) !== 0) ? Number(e.scaleY) : 1;
        const cx = (Number.isFinite(Number(e.x)) ? Number(e.x) : 0) + modelW / 2;
        const cy = (Number.isFinite(Number(e.y)) ? Number(e.y) : 0) + modelH / 2;
        const r = Number.isFinite(Number(e.rotation)) ? Number(e.rotation) : 0;
        const cos = Math.cos(r), sin = Math.sin(r);
        const left = -modelW / 2;
        const top = -modelH / 2;
        const right = left + renderW;
        const bottom = top + renderH;
        const midX = (left + right) / 2;
        const midY = (top + bottom) / 2;
        const toWorld = (ux, uy) => {
            const lx = ux * sx, ly = uy * sy;
            return { x: cx + lx * cos - ly * sin, y: cy + lx * sin + ly * cos };
        };
        const pLeft = toWorld(left, midY);
        const pRight = toWorld(right, midY);
        const pTop = toWorld(midX, top);
        const pBottom = toWorld(midX, bottom);
        return [
            { side: 'left', x: pLeft.x, y: pLeft.y, item: e },
            { side: 'right', x: pRight.x, y: pRight.y, item: e },
            { side: 'top', x: pTop.x, y: pTop.y, item: e },
            { side: 'bottom', x: pBottom.x, y: pBottom.y, item: e }
        ];
    }
    if (e.type === 'moodtone') {
        const mtDisp = (window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager._resolveDisplayData === 'function')
            ? window.MoodtoneNodeManager._resolveDisplayData(e)
            : null;
        const mw = mtDisp ? mtDisp.width : ((Number.isFinite(e.width) && e.width >= 560) ? e.width : 660);
        const mh = mtDisp ? mtDisp.height : ((Number.isFinite(e.height) && e.height >= 300) ? e.height : 360);
        const mx = mtDisp ? mtDisp.x : (Number.isFinite(e.x) ? e.x : 0);
        const my = mtDisp ? mtDisp.y : (Number.isFinite(e.y) ? e.y : 0);
        const t = mw * (e.scaleX || 1), o = mh * (e.scaleY || 1);
        const cx = mx + mw / 2, cy = my + mh / 2;
        const r = e.rotation || 0, s = Math.cos(r), n = Math.sin(r);
        return [
            { side: 'left', x: cx + (-t / 2) * s, y: cy + (-t / 2) * n, item: e },
            { side: 'right', x: cx + (t / 2) * s, y: cy + (t / 2) * n, item: e },
            { side: 'top', x: cx + (o / 2) * n, y: cy + (-o / 2) * s, item: e },
            { side: 'bottom', x: cx + (-o / 2) * n, y: cy + (o / 2) * s, item: e }
        ];
    }
    if (e.type === 'group' && Array.isArray(e.items) && e.items.length > 0 && _groupHasTextDescendant(e)) {
        const frame = _getItemSelectionFrame(e);
        const cos = Math.cos(frame.rot), sin = Math.sin(frame.rot);
        const midX = (frame.left + frame.right) / 2;
        const midY = (frame.top + frame.bottom) / 2;
        const toWorld = (lx, ly) => ({
            x: frame.cx + lx * cos - ly * sin,
            y: frame.cy + lx * sin + ly * cos
        });
        const pLeft = toWorld(frame.left, midY);
        const pRight = toWorld(frame.right, midY);
        const pTop = toWorld(midX, frame.top);
        const pBottom = toWorld(midX, frame.bottom);
        return [
            { side: 'left', x: pLeft.x, y: pLeft.y, item: e },
            { side: 'right', x: pRight.x, y: pRight.y, item: e },
            { side: 'top', x: pTop.x, y: pTop.y, item: e },
            { side: 'bottom', x: pBottom.x, y: pBottom.y, item: e }
        ];
    }
    const t = e.width * (e.scaleX || 1), o = e.height * (e.scaleY || 1);
    const cx = e.x + e.width / 2, cy = e.y + e.height / 2;
    const r = e.rotation || 0, s = Math.cos(r), n = Math.sin(r);
    return [
        { side: 'left', x: cx + (-t / 2) * s, y: cy + (-t / 2) * n, item: e },
        { side: 'right', x: cx + (t / 2) * s, y: cy + (t / 2) * n, item: e },
        { side: 'top', x: cx + (o / 2) * n, y: cy + (-o / 2) * s, item: e },
        { side: 'bottom', x: cx + (-o / 2) * n, y: cy + (o / 2) * s, item: e }
    ];
}

function createSimpleConnector(source, target) {
    saveStateForUndo();
    const portsS = getItemPorts(source);
    const portsT = getItemPorts(target);
    if (!portsS.length || !portsT.length) return;

    let minDist = Infinity;
    let bestS = 'right', bestT = 'left';

    // Intelligent target port matching for genNode
    if (target.type === 'genNode') {
        if (source.type === 'image' && portsT.some(p => p.side === 'ref-in')) {
            bestT = 'ref-in';
        } else if (['text', 'comment', 'textList'].includes(source.type) && portsT.some(p => p.side === 'prompt-in')) {
            bestT = 'prompt-in';
        } else if (source.type === 'counter' && portsT.some(p => p.side === 'seed-in')) {
            bestT = 'seed-in';
        }
    }
    if (source.type === 'genNode') {
        bestS = 'out';
    }

    portsS.forEach(ps => {
        portsT.forEach(pt => {
            if (target.type === 'genNode' && bestT !== 'left' && pt.side !== bestT) return;
            if (source.type === 'genNode' && ps.side !== 'out') return;
            const d = Math.hypot(ps.x - pt.x, ps.y - pt.y);
            if (d < minDist) {
                minDist = d;
                bestS = ps.side;
                bestT = pt.side;
            }
        });
    });

    const newConn = {
        id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
        type: 'connector',
        sourceId: source.id,
        sourcePort: bestS,
        targetId: target.id,
        targetPort: bestT,
        color: accentColor
    };
    addItemToLayeredItems(newConn);
    updateSelectionToolbar();
    updateLeftBarState();
}

function toggleConnectionMode() {
    if (selectedItems.length !== 1) {
        showToast("Select one item to start connecting.", "error");
        return;
    }
    const item = selectedItems[0];
    if (['connector', 'stroke', 'measure'].includes(item.type)) {
        showToast("Cannot start connection from this item type.", "error");
        return;
    }
    isConnectionMode = true;
    connectionSourceItem = item;
    if (connectBtn) connectBtn.classList.add('active');
    showToast("Connection mode: Tap a target item", "success");
}

function findItemAndGroupRecursively(id, arr, currentGroup = null) {
    if (!Array.isArray(arr)) return null;
    for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        if (item.id === id) return { item, group: currentGroup };
        if (item.type === 'group' && Array.isArray(item.items)) {
            const found = findItemAndGroupRecursively(id, item.items, item);
            if (found) return found;
        }
    }
    return null;
}

function getGlobalPortPos(item, side, group = null) {
    const ports = getItemPorts(item);
    let port = ports.find(p => p.side === side);
    if (!port && item.type === 'genNode') {
        if (side === 'left') port = ports.find(p => p.side === 'ref-in' || p.side === 'prompt-in' || p.side === 'seed-in');
        if (side === 'right') port = ports.find(p => p.side === 'out');
    }
    if (!port) return null;
    if (!group) return port;

    const groupCenterX = group.x + group.width / 2;
    const groupCenterY = group.y + group.height / 2;
    const relX = port.x - group.width / 2;
    const relY = port.y - group.height / 2;
    const cos = Math.cos(group.rotation || 0);
    const sin = Math.sin(group.rotation || 0);
    
    return {
        x: groupCenterX + relX * cos - relY * sin,
        y: groupCenterY + relX * sin + relY * cos,
        side: port.side,
        item: port.item
    };
}

function connectorPortDirection(side, item, group) {
    let dx = 0, dy = 0;
    if (side === 'left' || side === 'ref-in' || side === 'prompt-in' || side === 'seed-in') dx = -1;
    else if (side === 'right' || side === 'out') dx = 1;
    else if (side === 'top') dy = -1;
    else if (side === 'bottom') dy = 1;
    else return { x: 1, y: 0 };
    if (item && item.type !== 'reroute') {
        const totalRot = (item.rotation || 0) + (group ? (group.rotation || 0) : 0);
        const s = Math.cos(totalRot);
        const n = Math.sin(totalRot);
        return { x: dx * s - dy * n, y: dx * n + dy * s };
    }
    return { x: dx, y: dy };
}

function inferConnectorApproach(from, to) {
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    if (Math.abs(dx) >= Math.abs(dy)) return { x: Math.sign(dx) || 1, y: 0 };
    return { x: 0, y: Math.sign(dy) || 1 };
}

function connectorItemBounds(item, group) {
    if (!item) return { x: 0, y: 0, width: 0, height: 0 };
    const box = getItemBoundingBox(item);
    if (!group) return box;
    const corners = [
        { x: box.x, y: box.y },
        { x: box.x + box.width, y: box.y },
        { x: box.x + box.width, y: box.y + box.height },
        { x: box.x, y: box.y + box.height }
    ];
    const cx = group.x + group.width / 2;
    const cy = group.y + group.height / 2;
    const cos = Math.cos(group.rotation || 0);
    const sin = Math.sin(group.rotation || 0);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    corners.forEach(v => {
        const relX = v.x - group.width / 2;
        const relY = v.y - group.height / 2;
        const x = cx + relX * cos - relY * sin;
        const y = cy + relX * sin + relY * cos;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
    });
    return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

function buildConnectorRoute(start, startDir, end, endDir, startBox, endBox) {
    const GAP = 30;
    const norm = (dir) => {
        const len = Math.hypot(dir.x, dir.y) || 1;
        return { x: dir.x / len, y: dir.y / len };
    };
    const axisOf = (dir) => {
        if (Math.abs(dir.x) >= Math.abs(dir.y)) return { x: dir.x >= 0 ? 1 : -1, y: 0 };
        return { x: 0, y: dir.y >= 0 ? 1 : -1 };
    };
    const unitA = norm(startDir && (startDir.x || startDir.y) ? startDir : { x: 1, y: 0 });
    const unitB = norm(endDir && (endDir.x || endDir.y) ? endDir : { x: -1, y: 0 });
    const axisA = axisOf(unitA);
    const axisB = axisOf(unitB);
    const A = { x: start.x, y: start.y };
    const B = { x: end.x, y: end.y };
    const sA = { x: A.x + unitA.x * GAP, y: A.y + unitA.y * GAP };
    const sB = { x: B.x + unitB.x * GAP, y: B.y + unitB.y * GAP };
    const boxA = startBox || { x: A.x, y: A.y, width: 0, height: 0 };
    const boxB = endBox || { x: B.x, y: B.y, width: 0, height: 0 };

    let minX = Math.min(boxA.x, boxB.x, A.x, B.x, sA.x, sB.x);
    let minY = Math.min(boxA.y, boxB.y, A.y, B.y, sA.y, sB.y);
    let maxX = Math.max(boxA.x + (boxA.width || 0), boxB.x + (boxB.width || 0), A.x, B.x, sA.x, sB.x);
    let maxY = Math.max(boxA.y + (boxA.height || 0), boxB.y + (boxB.height || 0), A.y, B.y, sA.y, sB.y);
    minX -= GAP;
    minY -= GAP;
    maxX += GAP;
    maxY += GAP;

    const hitsInterior = (a, b, box) => {
        if (!box || !(box.width > 2) || !(box.height > 2)) return false;
        const x0 = box.x + 1, x1 = box.x + box.width - 1;
        const y0 = box.y + 1, y1 = box.y + box.height - 1;
        if (Math.abs(a.y - b.y) < 0.1) {
            const y = a.y;
            if (y <= y0 || y >= y1) return false;
            const lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
            return hi > x0 && lo < x1;
        }
        if (Math.abs(a.x - b.x) < 0.1) {
            const x = a.x;
            if (x <= x0 || x >= x1) return false;
            const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
            return hi > y0 && lo < y1;
        }
        return false;
    };

    const simplify = (points) => {
        const out = [{ x: points[0].x, y: points[0].y }];
        for (let i = 1; i < points.length; i++) {
            const curr = points[i];
            const prev = out[out.length - 1];
            if (Math.hypot(curr.x - prev.x, curr.y - prev.y) <= 0.1) continue;
            if (out.length >= 2) {
                const a = out[out.length - 2];
                const sameX = Math.abs(a.x - prev.x) < 0.1 && Math.abs(prev.x - curr.x) < 0.1;
                const sameY = Math.abs(a.y - prev.y) < 0.1 && Math.abs(prev.y - curr.y) < 0.1;
                if (sameX || sameY) {
                    out[out.length - 1] = { x: curr.x, y: curr.y };
                    continue;
                }
            }
            out.push({ x: curr.x, y: curr.y });
        }
        return out;
    };

    const scoreOf = (points) => {
        let length = 0;
        let penalty = 0;
        for (let i = 1; i < points.length; i++) {
            const a = points[i - 1], b = points[i];
            const dx = b.x - a.x, dy = b.y - a.y;
            if (Math.abs(dx) > 0.1 && Math.abs(dy) > 0.1) penalty += 50000;
            length += Math.abs(dx) + Math.abs(dy);
            const nearStart = Math.hypot(a.x - A.x, a.y - A.y) <= GAP + 1 && Math.hypot(b.x - A.x, b.y - A.y) <= GAP + 1;
            const nearEnd = Math.hypot(a.x - B.x, a.y - B.y) <= GAP + 1 && Math.hypot(b.x - B.x, b.y - B.y) <= GAP + 1;
            if (!nearStart && !nearEnd && (hitsInterior(a, b, boxA) || hitsInterior(a, b, boxB))) penalty += 100000;
            if (b.x < minX - 0.5 || b.x > maxX + 0.5 || b.y < minY - 0.5 || b.y > maxY + 0.5) penalty += 100000;
        }
        const first = points[1];
        if (first) {
            const dot = (first.x - A.x) * axisA.x + (first.y - A.y) * axisA.y;
            if (dot < -0.5) penalty += 100000;
        }
        const prevEnd = points[points.length - 2];
        if (prevEnd) {
            const dot = (B.x - prevEnd.x) * axisB.x + (B.y - prevEnd.y) * axisB.y;
            if (dot > 0.5) penalty += 100000;
        }
        return length + penalty + points.length;
    };

    const candidates = [];
    const add = (pts) => candidates.push(simplify(pts));
    const sameHoriz = axisA.x !== 0 && axisA.x === axisB.x;
    const sameVert = axisA.y !== 0 && axisA.y === axisB.y;
    const opposite = (axisA.x && axisA.x === -axisB.x) || (axisA.y && axisA.y === -axisB.y);

    if (opposite && axisA.x) {
        const portGap = (B.x - A.x) * axisA.x;
        if (portGap > 1) {
            const lead = Math.min(GAP, portGap / 2);
            const a1 = { x: A.x + axisA.x * lead, y: A.y };
            const b1 = { x: B.x + axisB.x * lead, y: B.y };
            const midX = (a1.x + b1.x) / 2;
            add([A, a1, { x: midX, y: a1.y }, { x: midX, y: b1.y }, b1, B]);
        }
        [minY, maxY].forEach(yOut => {
            const xA = axisA.x > 0 ? maxX : minX;
            const xB = axisB.x > 0 ? maxX : minX;
            add([A, sA, { x: xA, y: sA.y }, { x: xA, y: yOut }, { x: xB, y: yOut }, { x: xB, y: sB.y }, sB, B]);
        });
    } else if (opposite && axisA.y) {
        const portGap = (B.y - A.y) * axisA.y;
        if (portGap > 1) {
            const lead = Math.min(GAP, portGap / 2);
            const a1 = { x: A.x, y: A.y + axisA.y * lead };
            const b1 = { x: B.x, y: B.y + axisB.y * lead };
            const midY = (a1.y + b1.y) / 2;
            add([A, a1, { x: a1.x, y: midY }, { x: b1.x, y: midY }, b1, B]);
        }
        [minX, maxX].forEach(xOut => {
            const yA = axisA.y > 0 ? maxY : minY;
            const yB = axisB.y > 0 ? maxY : minY;
            add([A, sA, { x: sA.x, y: yA }, { x: xOut, y: yA }, { x: xOut, y: yB }, { x: sB.x, y: yB }, sB, B]);
        });
    } else if (sameHoriz) {
        add([A, sA, { x: sB.x, y: sA.y }, sB, B]);
        [minY, maxY].forEach(yOut => {
            add([A, sA, { x: sA.x, y: yOut }, { x: sB.x, y: yOut }, sB, B]);
        });
    } else if (sameVert) {
        add([A, sA, { x: sA.x, y: sB.y }, sB, B]);
        [minX, maxX].forEach(xOut => {
            add([A, sA, { x: xOut, y: sA.y }, { x: xOut, y: sB.y }, sB, B]);
        });
    } else if (axisA.x) {
        add([A, sA, { x: sA.x, y: sB.y }, sB, B]);
        const xOut = axisA.x > 0 ? maxX : minX;
        const yOut = axisB.y > 0 ? maxY : minY;
        add([A, sA, { x: xOut, y: sA.y }, { x: xOut, y: yOut }, { x: sB.x, y: yOut }, sB, B]);
    } else {
        add([A, sA, { x: sB.x, y: sA.y }, sB, B]);
        const yOut = axisA.y > 0 ? maxY : minY;
        const xOut = axisB.x > 0 ? maxX : minX;
        add([A, sA, { x: sA.x, y: yOut }, { x: xOut, y: yOut }, { x: xOut, y: sB.y }, sB, B]);
    }

    if (!candidates.length) add([A, sA, sB, B]);
    candidates.sort((a, b) => scoreOf(a) - scoreOf(b));
    return candidates[0];
}

function drawConnectorItem(e, renderCtx) {
    if (!e) return;
    const sourceMatch = findItemAndGroupRecursively(e.sourceId, items);
    if (!sourceMatch) return;
    const sourcePortPos = getGlobalPortPos(sourceMatch.item, e.sourcePort, sourceMatch.group);
    if (!sourcePortPos) return;

    const _numCoord = (v, fb) => (v !== null && v !== undefined && typeof v !== 'boolean' && v !== '' && Number.isFinite(Number(v))) ? Number(v) : fb;
    let endX = _numCoord(e.endX, sourcePortPos.x), endY = _numCoord(e.endY, sourcePortPos.y);
    let targetPortPos = null;
    let targetSide = null;
    let tgtMatch = null;

    if (e.targetId) {
        tgtMatch = findItemAndGroupRecursively(e.targetId, items);
        if (tgtMatch) {
            targetPortPos = getGlobalPortPos(tgtMatch.item, e.targetPort, tgtMatch.group);
            if (targetPortPos) {
                endX = targetPortPos.x;
                endY = targetPortPos.y;
                targetSide = e.targetPort;
            }
        }
    }

    e.computedStartX = sourcePortPos.x;
    e.computedStartY = sourcePortPos.y;
    e.computedEndX = endX;
    e.computedEndY = endY;

    const startDir = connectorPortDirection(e.sourcePort, sourceMatch.item, sourceMatch.group);
    const startBox = connectorItemBounds(sourceMatch.item, sourceMatch.group);
    let endDir;
    let endBox;
    if (targetPortPos && tgtMatch) {
        endDir = connectorPortDirection(targetSide, tgtMatch.item, tgtMatch.group);
        endBox = connectorItemBounds(tgtMatch.item, tgtMatch.group);
    } else {
        endDir = inferConnectorApproach({ x: sourcePortPos.x, y: sourcePortPos.y }, { x: endX, y: endY });
        endBox = { x: endX, y: endY, width: 0, height: 0 };
    }
    e.route = buildConnectorRoute(
        { x: sourcePortPos.x, y: sourcePortPos.y }, startDir,
        { x: endX, y: endY }, endDir,
        startBox, endBox
    );

    const cleanRoute = e.route;
    if (!cleanRoute || cleanRoute.length < 2) return;

    const _ctx = renderCtx || ctx;
    if (!_ctx) return;
    const isLiveCanvas = (_ctx === window.ctx);
    const zoomScale = isLiveCanvas ? (cameraZoom || 1) : 1;
    const strokeColor = (typeof e.color === 'string' && e.color) ? e.color : accentColor;
    const arrowMode = e.arrow || 'end';
    const drawEndArrow = (arrowMode === 'end' || arrowMode === 'both') && (!tgtMatch || tgtMatch.item.type !== 'reroute');
    const drawStartArrow = (arrowMode === 'both') && sourceMatch.item.type !== 'reroute';

    const headLen = 12 / zoomScale;
    const headW = 7.5 / zoomScale;
    const strokeRoute = cleanRoute.map(pt => ({ x: pt.x, y: pt.y }));

    let endArrowTip = null;
    let endArrowAngle = 0;
    if (drawEndArrow && strokeRoute.length >= 2) {
        let prevIdx = strokeRoute.length - 2;
        const tip = cleanRoute[cleanRoute.length - 1];
        while (prevIdx > 0 && Math.hypot(tip.x - cleanRoute[prevIdx].x, tip.y - cleanRoute[prevIdx].y) < 1e-3) {
            prevIdx--;
        }
        const prev = cleanRoute[prevIdx];
        const segLen = Math.hypot(tip.x - prev.x, tip.y - prev.y);
        if (segLen > 1e-3) {
            endArrowTip = tip;
            endArrowAngle = Math.atan2(tip.y - prev.y, tip.x - prev.x);
            const trim = Math.min(headLen * 0.65, segLen * 0.6);
            strokeRoute[strokeRoute.length - 1] = {
                x: tip.x - Math.cos(endArrowAngle) * trim,
                y: tip.y - Math.sin(endArrowAngle) * trim
            };
        }
    }

    let startArrowTip = null;
    let startArrowAngle = 0;
    if (drawStartArrow && strokeRoute.length >= 2) {
        let nextIdx = 1;
        const tip = cleanRoute[0];
        while (nextIdx < cleanRoute.length - 1 && Math.hypot(cleanRoute[nextIdx].x - tip.x, cleanRoute[nextIdx].y - tip.y) < 1e-3) {
            nextIdx++;
        }
        const next = cleanRoute[nextIdx];
        const segLen = Math.hypot(next.x - tip.x, next.y - tip.y);
        if (segLen > 1e-3) {
            startArrowTip = tip;
            startArrowAngle = Math.atan2(tip.y - next.y, tip.x - next.x);
            const trim = Math.min(headLen * 0.65, segLen * 0.6);
            strokeRoute[0] = {
                x: tip.x - Math.cos(startArrowAngle) * trim,
                y: tip.y - Math.sin(startArrowAngle) * trim
            };
        }
    }

    const drawArrowHead = (tip, angle) => {
        _ctx.save();
        try {
            _ctx.translate(tip.x, tip.y);
            _ctx.rotate(angle);
            _ctx.beginPath();
            _ctx.moveTo(0, 0);
            _ctx.lineTo(-headLen, -headW);
            _ctx.lineTo(-headLen, headW);
            _ctx.closePath();
            _ctx.fillStyle = strokeColor;
            _ctx.fill();
        } finally {
            _ctx.restore();
        }
    };

    const traceStrokeRoute = () => {
        _ctx.beginPath();
        _ctx.moveTo(strokeRoute[0].x, strokeRoute[0].y);
        for (let i = 1; i < strokeRoute.length; i++) {
            _ctx.lineTo(strokeRoute[i].x, strokeRoute[i].y);
        }
    };

    _ctx.save();
    try {
        traceStrokeRoute();
        _ctx.lineWidth = 4 / zoomScale;
        _ctx.strokeStyle = strokeColor;

        if (isLiveCanvas && (selectedItems.includes(e) || (typeof hoveredConnector !== 'undefined' && hoveredConnector === e))) {
            _ctx.save();
            try {
                _ctx.strokeStyle = invertColor(canvasBackgroundColor);
                _ctx.lineWidth = 8 / zoomScale;
                _ctx.stroke();
            } finally {
                _ctx.restore();
            }
        }

        _ctx.stroke();

        if (endArrowTip) drawArrowHead(endArrowTip, endArrowAngle);
        if (startArrowTip) drawArrowHead(startArrowTip, startArrowAngle);

        if (e.label && String(e.label).trim()) {
            // Compute true arc-length midpoint along cleanRoute
            let totalLen = 0;
            const segLens = [];
            for (let i = 0; i < cleanRoute.length - 1; i++) {
                const d = Math.hypot(cleanRoute[i + 1].x - cleanRoute[i].x, cleanRoute[i + 1].y - cleanRoute[i].y);
                segLens.push(d);
                totalLen += d;
            }
            let midPt = {
                x: (cleanRoute[0].x + cleanRoute[cleanRoute.length - 1].x) / 2,
                y: (cleanRoute[0].y + cleanRoute[cleanRoute.length - 1].y) / 2
            };
            if (totalLen > 0) {
                let half = totalLen / 2;
                for (let i = 0; i < segLens.length; i++) {
                    if (half <= segLens[i] || i === segLens.length - 1) {
                        const ratio = segLens[i] > 0 ? half / segLens[i] : 0;
                        midPt = {
                            x: cleanRoute[i].x + (cleanRoute[i + 1].x - cleanRoute[i].x) * ratio,
                            y: cleanRoute[i].y + (cleanRoute[i + 1].y - cleanRoute[i].y) * ratio
                        };
                        break;
                    }
                    half -= segLens[i];
                }
            }
            const labelStr = String(e.label).trim();
            const fontSize = 12 / zoomScale;
            _ctx.font = `bold ${fontSize}px 'Nunito', sans-serif`;
            const tw = _ctx.measureText(labelStr).width;
            const padX = 6 / zoomScale;
            const boxW = tw + padX * 2;
            const boxH = 18 / zoomScale;
            _ctx.save();
            try {
                _ctx.shadowColor = 'transparent';
                _ctx.fillStyle = canvasBackgroundColor || '#121110';
                _ctx.globalAlpha = 0.94;
                _ctx.fillRect(midPt.x - boxW / 2, midPt.y - boxH / 2, boxW, boxH);
                _ctx.globalAlpha = 1;
                _ctx.strokeStyle = strokeColor;
                _ctx.lineWidth = 1.25 / zoomScale;
                _ctx.strokeRect(midPt.x - boxW / 2, midPt.y - boxH / 2, boxW, boxH);
                _ctx.fillStyle = getLuminance(canvasBackgroundColor || '#121110') < 0.5 ? '#F4F1EA' : '#121110';
                _ctx.textAlign = 'center';
                _ctx.textBaseline = 'middle';
                _ctx.fillText(labelStr, midPt.x, midPt.y);
            } finally {
                _ctx.restore();
            }
        }
    } finally {
        _ctx.restore();
    }
}

function drawRerouteItem(e, t) {
    if (!e || !t) return;
    const zoom = getEffectiveZoom(e);
    const safeColor = (typeof t.color === 'string' && t.color) ? t.color : accentColor;
    e.save();
    try {
        e.translate(t.x, t.y);
        e.beginPath();
        e.arc(0, 0, 8 / zoom, 0, Math.PI * 2);
        e.fillStyle = safeColor;
        e.fill();
    } finally {
        e.restore();
    }
}

function drawCounterItem(e, t) {
    if (!e || !t) return;
    const zoom = getEffectiveZoom(e);
    const safeColor = (typeof t.color === 'string' && t.color) ? t.color : accentColor;
    e.save();
    try {
        const w = Number(t.width) || 0;
        const h = Number(t.height) || 0;
        const o = (Number(t.x) || 0) + w / 2, a = (Number(t.y) || 0) + h / 2;
        e.translate(o, a);
        e.rotate(Number(t.rotation) || 0);
        e.scale(t.scaleX || 1, t.scaleY || 1);

        const halfW = w / 2;
        const halfH = h / 2;

        e.fillStyle = hexToRgba(invertColor(canvasBackgroundColor), 0.1);
        e.strokeStyle = safeColor;
        e.lineWidth = 2 / zoom;
        e.beginPath();
        e.rect(-halfW, -halfH, w, h);
        e.fill();
        e.stroke();

        e.fillStyle = safeColor;
        const rawFs = (typeof t.fontSize !== 'boolean') ? Number(t.fontSize) : NaN;
        const fs = (Number.isFinite(rawFs) && rawFs > 0) ? rawFs : 24;
        e.font = `bold ${fs}px sans-serif`;
        e.textAlign = 'center';
        e.textBaseline = 'middle';
        e.fillText((t.value || 0).toString(), 0, 0);

        e.fillText('-', -halfW + 25, 0);
        e.fillText('+', halfW - 25, 0);
    } finally {
        e.restore();
    }
}

function drawGroupItem(e, t) {
    if (!e || !t || !Array.isArray(t.items)) return;
    e.save();
    try {
        const gw = (typeof t.width !== 'boolean' && Number.isFinite(Number(t.width))) ? Number(t.width) : 0;
        const gh = (typeof t.height !== 'boolean' && Number.isFinite(Number(t.height))) ? Number(t.height) : 0;
        const gx = (typeof t.x !== 'boolean' && Number.isFinite(Number(t.x))) ? Number(t.x) : 0;
        const gy = (typeof t.y !== 'boolean' && Number.isFinite(Number(t.y))) ? Number(t.y) : 0;
        const rot = (typeof t.rotation !== 'boolean' && Number.isFinite(Number(t.rotation))) ? Number(t.rotation) : 0;
        const sx = (typeof t.scaleX !== 'boolean' && Number.isFinite(Number(t.scaleX)) && Number(t.scaleX) !== 0) ? Number(t.scaleX) : 1;
        const sy = (typeof t.scaleY !== 'boolean' && Number.isFinite(Number(t.scaleY)) && Number(t.scaleY) !== 0) ? Number(t.scaleY) : 1;
        const o = gx + gw / 2, a = gy + gh / 2;
        e.translate(o, a);
        e.rotate(rot);
        e.scale(sx, sy);
        const isLiveCanvas = (e === window.ctx);
        t.items.forEach(o => {
            if (!o || typeof o !== 'object') return;
            const a = { ...o, x: (Number(o.x) || 0) - gw / 2, y: (Number(o.y) || 0) - gh / 2 };
            if (a.type === "arrow" || a.type === 'measure') {
                a.startX = (Number(o.startX) || 0) - gw / 2;
                a.startY = (Number(o.startY) || 0) - gh / 2;
                a.endX = (Number(o.endX) || 0) - gw / 2;
                a.endY = (Number(o.endY) || 0) - gh / 2;
            }
            if (a.type === "stroke") {
                a.points = Array.isArray(o.points)
                    ? o.points.map(pt => (pt && typeof pt === 'object' ? { x: (Number(pt.x) || 0) - gw / 2, y: (Number(pt.y) || 0) - gh / 2 } : { x: 0, y: 0 }))
                    : [];
            }
            if (o.type === "image") { drawImageItem(e, a); }
            else if (o.type === "arrow") drawArrow(e, a);
            else if (o.type === "text") drawTextItem(e, a);
            else if (o.type === "box") drawBoxItem(e, a);
            else if (o.type === 'circle') drawCircleItem(e, a);
            else if (o.type === 'measure') drawMeasureItem(e, a);
            else if (o.type === "stroke") drawStrokeItem(e, a);
            else if (o.type === "grid") drawGridItem(e, a);
            else if (o.type === "reroute") drawRerouteItem(e, a);
            else if (o.type === "comment") drawCommentItem(e, a);
            else if (o.type === "link") drawLinkItem(e, a);
            else if (o.type === "textList") drawTextListItem(e, a);
            else if (o.type === "counter") drawCounterItem(e, a);
            else if (o.type === "group") drawGroupItem(e, a);
            else if (o.type === "moodtone") {
                if (window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager.drawMoodtoneOnCanvas === 'function') {
                    window.MoodtoneNodeManager.drawMoodtoneOnCanvas(e, a);
                }
            } else if (o.type === "genNode") {
                if (window.ComfyGenNodeManager && typeof window.ComfyGenNodeManager.drawGenNodeOnCanvas === 'function') {
                    window.ComfyGenNodeManager.drawGenNodeOnCanvas(e, a);
                }
            } else if (o.type === "video") {
                if (o.video && isLiveCanvas) {
                    if ((cameraZoom || 1) < 0.15) {
                        if (!o.video.paused) o.video.pause();
                    } else {
                        ensureVideoSrc(o);
                        if (o.video.paused && o.isPlaying) {
                            o.video.play().catch(() => {});
                        }
                    }
                }
                drawVideoItem(e, a);
                o._offscreenCanvas = a._offscreenCanvas;
                o._frameCount = a._frameCount;
                o._hasCachedFrame = a._hasCachedFrame;
            }
        });
    } finally {
        e.restore();
    }
}

function handleKeyDown(e) {
    if (e.defaultPrevented) return;
    const activeEl = document.activeElement;
    if (currentlyEditingText || isTextEntryTarget(activeEl) || isTextEntryTarget(e.target)) { return; }

    if (window.isShareReadOnly()) {
        const key = e.key.toLowerCase();
        const activeProject = projects.find(p => p.id === activeProjectId);
        if (key === 'escape') {
            e.preventDefault();
            const ganttPanel = document.getElementById('gantt-detail-panel');
            if (ganttPanel && ganttPanel.classList.contains('open')) { ganttCloseDetail(); return; }
            const sfFullscreen = document.getElementById('storyflow-fullscreen');
            if (sfFullscreen && !sfFullscreen.hidden) { stopStoryflowFullscreen(); return; }
            const sfLightbox = document.getElementById('storyflow-lightbox');
            if (sfLightbox && sfLightbox.classList.contains('open')) { sfLightbox.click(); return; }
            const imgLightbox = document.getElementById('image-lightbox-overlay');
            if (imgLightbox && imgLightbox.style.display === 'flex') { imgLightbox.style.display = 'none'; return; }
            if (helpModalOverlay && helpModalOverlay.style.display === 'flex') { helpModalOverlay.style.display = 'none'; return; }
            return;
        }
        const noMod = !e.ctrlKey && !e.metaKey && !e.altKey;
        if (activeProject && activeProject.type === 'moodgantt') {
            if (key === 'home') { e.preventDefault(); ganttJumpToToday(activeProject); return; }
            if (noMod && (key === '+' || key === '=')) { e.preventDefault(); document.getElementById('gantt-zoom-in-btn')?.click(); return; }
            if (noMod && (key === '-' || key === '_')) { e.preventDefault(); document.getElementById('gantt-zoom-out-btn')?.click(); return; }
            if (key === 'arrowleft') { e.preventDefault(); ganttShiftView(activeProject, -1); return; }
            if (key === 'arrowright') { e.preventDefault(); ganttShiftView(activeProject, 1); return; }
        }
        if (activeProject && activeProject.type === 'moodinfinite') {
            if (noMod && (key === '+' || key === '=')) {
                e.preventDefault();
                if (canvas) {
                    const rect = canvas.getBoundingClientRect();
                    adjustZoom({ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }, 0.15);
                }
                return;
            }
            if (noMod && (key === '-' || key === '_')) {
                e.preventDefault();
                if (canvas) {
                    const rect = canvas.getBoundingClientRect();
                    adjustZoom({ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }, -0.15);
                }
                return;
            }
            if ((noMod && key === '0') || key === 'home') { e.preventDefault(); centerView(); return; }
            if (noMod && key === '.') { e.preventDefault(); focusOnSelection(); return; }
        }
        return;
    }

    if (e.key === 'Tab' && e.shiftKey) {
        e.preventDefault();
        if (!isTabSwitcherOpen) {
            showTabSwitcher();
        } else {
            cycleTabSwitcher();
        }
        return;
    }

    if (isTabSwitcherOpen) {
        if (e.key === 'Enter') {
            e.preventDefault();
            executeTabSwitch();
            return;
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            closeTabSwitcher();
            return;
        }
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            cycleTabSwitcher();
            return;
        }
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            cycleTabSwitcherReverse();
            return;
        }
    }

    if (e.key === 'Control' || e.key === 'Meta') {
        updateCursor(e);
    }

    const key = e.key.toLowerCase();
    const mod = e.ctrlKey || e.metaKey;

    const activeProject = projects.find(p => p.id === activeProjectId);
    // Moodgantt global keys intercept (never hijack Ctrl/Cmd/Alt browser shortcuts)
    if (activeProject && activeProject.type === 'moodgantt' && !mod && !e.altKey) {
        if (key === 'home') {
            e.preventDefault();
            ganttJumpToToday(activeProject);
            return;
        }
        if (key === '+' || key === '=') {
            e.preventDefault();
            document.getElementById('gantt-zoom-in-btn')?.click();
            return;
        }
        if (key === '-' || key === '_') {
            e.preventDefault();
            document.getElementById('gantt-zoom-out-btn')?.click();
            return;
        }
        if (e.shiftKey && key === 'g') {
            e.preventDefault();
            ganttAddGroup(activeProject);
            return;
        }
        if (e.shiftKey && key === 't') {
            e.preventDefault();
            if (activeProject.data.groups.length > 0) {
                ganttAddTask(activeProject, activeProject.data.groups[activeProject.data.groups.length - 1].id);
            } else {
                showToast('Create a group first.');
            }
            return;
        }
        if (key === 'arrowleft') {
            e.preventDefault();
            ganttShiftView(activeProject, -1);
            return;
        }
        if (key === 'arrowright') {
            e.preventDefault();
            ganttShiftView(activeProject, 1);
            return;
        }
    }

    if (key === 'escape') {
        e.preventDefault();
        const deleteOverlay = document.getElementById('delete-group-modal-overlay');
        if (deleteOverlay && deleteOverlay.style.display === 'flex') {
            deleteOverlay.style.display = 'none';
            return;
        }
        const ganttPanel = document.getElementById('gantt-detail-panel');
        if (ganttPanel && ganttPanel.classList.contains('open')) {
            ganttCloseDetail();
            return;
        }
        clearHoverStates();
        if (helpModalOverlay && helpModalOverlay.style.display === 'flex') { helpModalOverlay.style.display = 'none'; return; }
        const sfLightbox = document.getElementById('storyflow-lightbox');
        if (sfLightbox && sfLightbox.classList.contains('open')) { return; }
        const openFlyouts = document.querySelectorAll(
            '#left-bar .tool-group.flyout-open, #left-bar .tool-group.flyout-hover-open, #left-bar .tool-group:hover:not(.flyout-dismissed), #left-bar .tool-group:focus-within:not(.flyout-dismissed)'
        );
        if (openFlyouts.length > 0) {
            const lb = document.getElementById('left-bar');
            if (lb && document.activeElement && lb.contains(document.activeElement) && document.activeElement.blur) {
                document.activeElement.blur();
            }
            if (typeof window._closeAllToolGroupFlyouts === 'function') window._closeAllToolGroupFlyouts(null, { dismissHover: true });
            return;
        }
        if (activeInlineListEdit) { finishTextListInlineEdit(false); return; }
        if (activeQuickAddList) { closeTextListQuickAdd(); return; }
        if (currentTool) { setCurrentTool(null); clearHoverStates(); }
        else if (selectedItems.length > 0) { selectedItems = []; updateSelectionToolbar(); updateLeftBarState(); clearHoverStates(); }
        return;
    }
    if (mod) {
        if (e.altKey && key === 's') { e.preventDefault(); if (typeof CloudSync !== 'undefined') CloudSync.saveCurrentProject(false); return; }
        if (e.altKey && key === 'o') { e.preventDefault(); if (typeof CloudSync !== 'undefined') CloudSync.openFromDrive(); return; }
        if (!e.altKey && !e.shiftKey && key === 's') { e.preventDefault(); saveProject(); return; }
        if (!e.altKey && !e.shiftKey && key === 'o') { e.preventDefault(); projectInput.click(); return; }
    }
    if (!activeProject || activeProject.type !== 'moodinfinite') return;

    if (selectedItems.length === 1 && selectedItems[0] && selectedItems[0].type === 'moodtone' && !mod && !e.altKey && window.MoodtoneNodeManager) {
        const mtNode = selectedItems[0];
        if (e.code === 'Space' && !e.shiftKey && !pointerHeld && !isDragging) {
            e.preventDefault();
            window.MoodtoneNodeManager.randomize(mtNode);
            return;
        }
        if (key === 'l' && !e.shiftKey && window.MoodtoneNodeManager.toggleFocusedLock(mtNode)) {
            e.preventDefault();
            return;
        }
        if ((key === 'arrowleft' || key === 'arrowright') && window.MoodtoneNodeManager.hasFocusedSwatch(mtNode.id)) {
            e.preventDefault();
            window.MoodtoneNodeManager.moveFocusedSwatch(mtNode, key === 'arrowright' ? 1 : -1);
            return;
        }
    }

    if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey) {
        if (selectedItems.length === 1 && (selectedItems[0].type === 'box' || selectedItems[0].type === 'circle') && !selectedItems[0].isPinned) {
            e.preventDefault();
            editText(selectedItems[0]);
            return;
        }
    }
    if (!mod && !e.altKey && e.shiftKey && key === 'n') { e.preventDefault(); confirmNewBoard(); return; }
    if (!mod && !e.altKey && e.shiftKey && key === 'c') { e.preventDefault(); copyToClipboard(); return; }
    if (!mod && e.altKey && !e.shiftKey && key === 'g') { e.preventDefault(); setCurrentTool('grid'); return; }
    if (mod && !e.altKey) {
        if (e.shiftKey && key === 'a') { e.preventDefault(); autoAlignSelection(); return; }
        if (e.shiftKey && key === 'z') { e.preventDefault(); redoLastAction(); return; }
        if (e.shiftKey && key === 'g') { e.preventDefault(); ungroupSelectedItems(); return; }
        if (e.shiftKey && key === 'o') { e.preventDefault(); groupOrderedItems(); return; }
        if (!e.shiftKey && key === 'z') { e.preventDefault(); undoLastAction(); return; }
        if (!e.shiftKey && key === 'y') { e.preventDefault(); redoLastAction(); return; }
        if (!e.shiftKey && key === 'a') { e.preventDefault(); selectedItems = [...items]; updateSelectionToolbar(); updateLeftBarState(); return; }
        if (!e.shiftKey && key === 'i') { e.preventDefault(); const selectedIds = new Set(selectedItems.map(item => item.id)); selectedItems = items.filter(item => !selectedIds.has(item.id)); updateSelectionToolbar(); updateLeftBarState(); showToast(`Selection inverted (${selectedItems.length} items selected).`); return; }
        if (!e.shiftKey && key === 'c') { e.preventDefault(); copyItems(); return; }
        if (!e.shiftKey && key === 'x') { e.preventDefault(); cutItems(); return; }
        if (!e.shiftKey && key === 'v') { return; }
        if (!e.shiftKey && key === 'd') { e.preventDefault(); duplicateItems(); return; }
        if (!e.shiftKey && key === 'g') { e.preventDefault(); groupSelectedItems(); return; }
        // Never intercept native browser shortcuts (Cmd/Ctrl+T, N, L, R, W, etc.) or fall through to single-key tools
        return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.shiftKey && key === 's') { e.preventDefault(); saveAsPng(); return; }
    if (e.shiftKey && key === 'a') { e.preventDefault(); setCurrentTool('arrow'); return; }
    if (key === 'a' && !e.shiftKey) { e.preventDefault(); setCurrentTool(null); return; }
    if (key === 'g' && !e.shiftKey) {
        e.preventDefault();
        if (window.ComfyGenNodeManager) {
            window.ComfyGenNodeManager.createGenNodeAtCenter();
        }
        return;
    }
    if (key === 't') { e.preventDefault(); setCurrentTool('text'); return; }
    if (key === 'n') { e.preventDefault(); setCurrentTool('comment'); return; }
    if (key === 'k') { e.preventDefault(); setCurrentTool('link'); return; }
    if (key === 'l') { e.preventDefault(); setCurrentTool('textList'); return; }
    if (key === 'i') { e.preventDefault(); imageInput.click(); return; }
    if (key === 'b') { e.preventDefault(); setCurrentTool('box'); return; }
    if (key === 'c') { e.preventDefault(); setCurrentTool('circle'); return; }
    if (key === 'm') { e.preventDefault(); setCurrentTool('measure'); return; }
    if (key === 'd') { e.preventDefault(); setCurrentTool('draw'); return; }
    if (key === 'e') { e.preventDefault(); setCurrentTool('eyedropper'); return; }
    if (key === 'home') { e.preventDefault(); if (selectedItems.length === 0) { centerView(); } else { bringSelectedToFront(); } return; }
    if (key === '.') { e.preventDefault(); focusOnSelection(); return; }
    if (selectedItems.length === 0) return;
    if (key === 'h') { e.preventDefault(); flipHorizontal(); return; }
    if (key === 'v') { e.preventDefault(); flipVertical(); return; }
    if (key === 'end') { e.preventDefault(); sendSelectedToBack(); return; }
    if (key === 'pageup') { e.preventDefault(); moveSelectedUp(); return; }
    if (key === 'pagedown') { e.preventDefault(); moveSelectedDown(); return; }
    if (key === 'delete' || key === 'backspace') { e.preventDefault(); deleteSelectedItems(); return; }
    if (selectedItems.length !== 1) return;
    const item = selectedItems[0];
    if (key === 'p') { e.preventDefault(); togglePin(); requestUpdate(); return; }
    if (item.isPinned) return;
    if (key === 'r') { e.preventDefault(); setActiveGizmo('rotate'); requestUpdate(); }
    else if (key === 's') { e.preventDefault(); setActiveGizmo('scale'); requestUpdate(); }
}

function handleKeyUp(e) {
    if (e.key === 'Control' || e.key === 'Meta') {
        updateCursor(e);
    }
    if (e.key === 'Shift' && isTabSwitcherOpen) {
        executeTabSwitch();
    }
}

function onDoubleClick(e) {
    if (window.isShareReadOnly()) return;
    const t = screenToWorld(getEventLocation(e)), o = getItemAtPosition(t);
    if (o && o.type === 'grid') {
        const hit = getGridCellAtPosition(o, t);
        const cell = hit && o.cells && o.cells[hit.key];
        const imgSrc = cell && (globalImageCache[cell.imageId] || cell.img?.src);
        if (imgSrc) {
            clearGridCellHover();
            syncGridCellOverlay();
            openLightbox(imgSrc);
            return;
        }
        if (hit) {
            selectedItems = [o];
            updateSelectionToolbar();
            updateLeftBarState();
            hoveredGridCell = hit;
            isTouchGridCellActive = true;
            syncGridCellOverlay();
            requestUpdate();
            return;
        }
    }
    if (o && o.type === 'textList' && !o.isPinned) {
        if (getListTitleHit(o, t)) {
            openTextListInlineEdit(o, 'title', -1);
            return;
        }
        const rowIdx = getListRowIndexAtY(o, t);
        if (rowIdx !== -1) {
            openTextListInlineEdit(o, 'row', rowIdx);
            return;
        }
        editText(o);
        return;
    }
    if (o && (o.type === 'text' || o.type === 'comment' || o.type === 'box' || o.type === 'circle') && !o.isPinned) {
        editText(o);
        return;
    }
    if (o && o.type === 'video' && !o.isPinned) {
        if (o.video) {
            if (o.video.paused) {
                ensureVideoSrc(o);
                o.video.play().catch(e => console.log(e));
                o.isPlaying = true;
            } else {
                o.video.pause();
                o.isPlaying = false;
            }
            updateSelectionToolbar();
            requestUpdate();
        }
        return;
    }
    if (o && o.type === 'counter' && !o.isPinned) {
        if (getCounterButtonHit(o, t) === 0) {
            const newVal = prompt("Enter new counter value:", o.value || 0);
            if (newVal !== null && !isNaN(Number(newVal))) {
                o.value = Number(newVal);
                saveStateForUndo();
                requestUpdate();
            }
        }
        return;
    }

    const hoveredConn = getHoveredConnector(t);
    if (hoveredConn) {
        const rerouteNode = {
            id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
            type: 'reroute',
            x: t.x,
            y: t.y,
            width: 0,
            height: 0,
            color: accentColor,
            isPinned: false
        };
        addItemToLayeredItems(rerouteNode);

        const newConn = {
            id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5) + 1,
            type: 'connector',
            sourceId: rerouteNode.id,
            sourcePort: 'right',
            targetId: hoveredConn.targetId,
            targetPort: hoveredConn.targetPort,
            endX: hoveredConn.computedEndX,
            endY: hoveredConn.computedEndY,
            color: hoveredConn.color,
            arrow: hoveredConn.arrow || 'end'
        };
        hoveredConn.targetId = rerouteNode.id;
        hoveredConn.targetPort = 'left';

        if (newConn.targetId) {
            addItemToLayeredItems(newConn);
        }

        selectedItems = [rerouteNode];
        saveStateForUndo();
    } else if (e.isTouch) {
        onContextMenu(e);
    }
}
function getEventLocation(e) {
    if (!e) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
        x: (e.clientX || (e.touches && e.touches[0] ? e.touches[0].clientX : 0)) - rect.left,
        y: (e.clientY || (e.touches && e.touches[0] ? e.touches[0].clientY : 0)) - rect.top
    };
}
function beginCanvasPan(e) {
    if (currentlyEditingText) finishEditingText();
    if (e && e.preventDefault) e.preventDefault();
    const loc = getEventLocation(e);
    if (!isDragging) {
        isDragging = true;
        dragStart.x = loc.x / cameraZoom - cameraOffset.x;
        dragStart.y = loc.y / cameraZoom - cameraOffset.y;
        canvas.classList.add('grabbing');
    }
    requestUpdate();
}
function applyCanvasPan(e) {
    if (!isDragging) return;
    const loc = getEventLocation(e);
    cameraOffset.x = loc.x / cameraZoom - dragStart.x;
    cameraOffset.y = loc.y / cameraZoom - dragStart.y;
    requestUpdate();
}
function endCanvasPan() {
    if (!isDragging) return;
    isDragging = false;
    canvas.classList.remove('grabbing');
    requestUpdate();
}
function onMouseDown(e) {
    pointerHeld = true;
    clearGridCellHover();
    syncGridCellOverlay();
    hoveredFlowNode = null;
    isPointerOnFlowOverlay = false;
    syncFlowNodeOverlay();
    if (activeQuickAddList) closeTextListQuickAdd({ restoreToolbar: false, commitTitle: true });
    if (activeInlineListEdit) finishTextListInlineEdit(true);
    hoveredTextList = null;
    hoveredListControl = null;
    isPointerOnTextListOverlay = false;
    syncTextListOverlay();
    requestUpdate();
    if (contextMenu) contextMenu.style.display = 'none';
    if (tabContextMenu) tabContextMenu.style.display = 'none';
    if (iconPickerPanel) iconPickerPanel.style.display = 'none';
    if (palettePanel && palettePanel.classList.contains('open')) closePalettePopup(false);
    if (newBoardPanel && newBoardPanel.classList.contains('open')) closeNewBoardPanel(false);

    if (window.isShareReadOnly()) {
        if (e.button === 0 || e.button === 1) {
            window.__shareClickStart = e.button === 0 ? { x: e.clientX || 0, y: e.clientY || 0 } : null;
            beginCanvasPan(e);
        }
        return;
    }

    if (e.button === 1) {
        beginCanvasPan(e);
        return;
    }

    if (isConnectionMode) {
        const t = getEventLocation(e);
        const mouseWorld = screenToWorld(t);
        const target = getItemAtPosition(mouseWorld);

        if (target && target.id !== connectionSourceItem.id) {
            if (e.preventDefault) e.preventDefault();
            createSimpleConnector(connectionSourceItem, target);
        } else {
            showToast(target ? "Cannot connect an item to itself." : "Connection mode cancelled.");
        }

        isConnectionMode = false;
        connectionSourceItem = null;
        if (connectBtn) connectBtn.classList.remove('active');
        return;
    }

    if (currentlyEditingText) {
        finishEditingText();
        return;
    }
    const t = getEventLocation(e);
    if (!t) return;
    const o = screenToWorld(t);

    if (currentTool === 'eyedropper') {
        const pixelData = ctx.getImageData(t.x, t.y, 1, 1).data;
        const hexColor = rgbToHex(pixelData[0], pixelData[1], pixelData[2]);
        
        if (_pickingForElement && selectedItems.length === 1) {
            const item = selectedItems[0];
            if (_pickingForElement === 'bgColor' && item.type === 'text') {
                item.bgColor = hexColor;
                item._isDirty = true;
                if (noteBgColorInput) noteBgColorInput.value = hexColor;
                saveStateForUndo();
                requestUpdate();
            } else if (_pickingForElement === 'color' && COLORABLE_ITEM_TYPES.includes(item.type)) {
                item.color = hexColor;
                item._isDirty = true;
                if (itemColorPicker) itemColorPicker.value = hexColor;
                saveStateForUndo();
                requestUpdate();
            }
        } else {
            accentColor = hexColor;
            updateUIColors();
            saveSettings();
        }
        
        _pickingForElement = null;
        setCurrentTool(null);
        return;
    }

    if (e.button === 0) {
        if ((e.ctrlKey || e.metaKey) && hoveredConnector) {
            if (e.preventDefault) e.preventDefault();
            items = items.filter(i => i.id !== hoveredConnector.id);
            selectedItems = selectedItems.filter(i => i.id !== hoveredConnector.id);
            updateSelectionToolbar();
            updateLeftBarState();
            saveStateForUndo();
            return;
        }

        if (hoveredPort) {
            if ((e.ctrlKey || e.metaKey) && hoveredPort.item.type === 'reroute') {
                // Bypass connector creation to allow dragging the reroute node
            } else {
                if (e.preventDefault) e.preventDefault();
                isDraggingConnector = true;
                tempConnector = {
                    id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
                    type: 'connector',
                    sourceId: hoveredPort.item.id,
                    sourcePort: hoveredPort.side,
                    computedStartX: hoveredPort.x,
                    computedStartY: hoveredPort.y,
                    endX: o.x,
                    endY: o.y,
                    color: accentColor
                };
                selectedItems = [];
                return;
            }
        }

        // Handle Gizmos and Handles first
        if (selectedItems.length === 1) {
            const item = selectedItems[0];
            if (!item.isPinned) {
                if (item.type === 'arrow' || item.type === 'measure') {
                    const handle = getArrowHandleAtPosition(o);
                    if (handle) {
                        isTransformingArrow = true;
                        transformingHandle = handle;
                        return;
                    }
                }
                const gizmo = getGizmoAtPosition(o);
                if (gizmo) {
                    isTransforming = true;
                    originalItemState = JSON.parse(JSON.stringify(item, storageReplacer));
                    reattachImages(item, originalItemState);
                    const frame = _getItemSelectionFrame(item);
                    originalItemState.rotation = frame.rot;
                    originalItemState.centerX = frame.cx;
                    originalItemState.centerY = frame.cy;
                    originalItemState._renderW = frame.width;
                    originalItemState._renderH = frame.height;
                    originalItemState._frameLeft = frame.left;
                    originalItemState._frameTop = frame.top;
                    originalItemState.startAngle = Math.atan2(o.y - originalItemState.centerY, o.x - originalItemState.centerX);
                    originalItemState.startDist = Math.hypot(o.x - originalItemState.centerX, o.y - originalItemState.centerY);

                    if (gizmo === 'scale') {
                        const pivotOffset = { x: frame.left, y: frame.top };
                        const cos = Math.cos(originalItemState.rotation);
                        const sin = Math.sin(originalItemState.rotation);
                        const pivotX = pivotOffset.x * cos - pivotOffset.y * sin + originalItemState.centerX;
                        const pivotY = pivotOffset.x * sin + pivotOffset.y * cos + originalItemState.centerY;
                        originalItemState.pivot = { x: pivotX, y: pivotY };
                    }
                    return;
                }
            }
        }

        // Handle Tool Actions
        if (currentTool) {
            if (currentTool === 'link') {
                isDrawing = false;
                showLinkInputModal(o.x, o.y);
                return;
            }

            isDrawing = true;
            let newItem;
            if (currentTool === 'arrow') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'arrow', startX: o.x, startY: o.y, endX: o.x, endY: o.y, rotation: 0, isPinned: false, x: o.x, y: o.y, width: 0, height: 0, opacity: 1, scaleX: 1, scaleY: 1, color: accentColor };
            } else if (currentTool === 'text') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'text', text: 'Write your note here...', title: '', x: o.x, y: o.y, width: 220, height: 180, fontSize: 16, rotation: 0, isPinned: false, opacity: 1, fontFamily: 'Nunito', color: accentColor, scaleX: 1, scaleY: 1 };
                updateNoteDimensions(newItem);
            } else if (currentTool === 'comment') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'comment', text: 'Note...', x: o.x, y: o.y, width: 0, height: 0, fontSize: 16, rotation: 0, isPinned: false, opacity: 1, fontFamily: 'Nunito', textAlign: 'left', fontWeight: 'bold', fontStyle: 'normal', color: accentColor, scaleX: 1, scaleY: 1, icon: 'none' };
            } else if (currentTool === 'box') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'box', color: accentColor, x: o.x, y: o.y, width: 0, height: 0, rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1 };
                Object.defineProperty(newItem, '_drawStart', { value: { x: o.x, y: o.y }, enumerable: false, configurable: true });
            } else if (currentTool === 'circle') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'circle', color: accentColor, x: o.x, y: o.y, width: 0, height: 0, rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1 };
                Object.defineProperty(newItem, '_drawStart', { value: { x: o.x, y: o.y }, enumerable: false, configurable: true });
            } else if (currentTool === 'measure') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'measure', startX: o.x, startY: o.y, endX: o.x, endY: o.y, unit: 'px', color: accentColor, isPinned: false, x: o.x, y: o.y, width: 0, height: 0, rotation: 0, opacity: 1 };
            } else if (currentTool === 'grid') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'grid', color: accentColor, x: o.x, y: o.y, width: 0, height: 0, rotation: 0, isPinned: false, opacity: 1, rows: 3, cols: 3, scaleX: 1, scaleY: 1 };
                Object.defineProperty(newItem, '_drawStart', { value: { x: o.x, y: o.y }, enumerable: false, configurable: true });
            } else if (currentTool === 'textList') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'textList', items: [{ text: 'Item 1', completed: false }], text: 'Item 1', x: o.x, y: o.y, width: 0, height: 0, fontSize: 18, rotation: 0, isPinned: false, opacity: 1, fontFamily: 'Nunito', textAlign: 'left', fontWeight: 'bold', fontStyle: 'normal', color: accentColor, scaleX: 1, scaleY: 1 };
                updateTextListDimensions(newItem);
            } else if (currentTool === 'counter') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'counter', value: 0, x: o.x, y: o.y, width: 140, height: 60, fontSize: 24, rotation: 0, isPinned: false, opacity: 1, fontFamily: 'Nunito', color: accentColor, scaleX: 1, scaleY: 1 };
            } else if (currentTool === 'draw') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'stroke', points: [{ x: o.x, y: o.y }], color: accentColor, isPinned: false, x: o.x, y: o.y, width: 0, height: 0, opacity: 1, scaleX: 1, scaleY: 1 };
            }

            if (newItem) {
                addItemToLayeredItems(newItem);
                selectedItems = [newItem];
                // History is recorded once on mouseup. Saving here would push a zero-size
                // placeholder state that undo later resurrects as a ghost item.
                reorderSelectedToFront();
                if (['textList', 'text', 'comment', 'counter'].includes(newItem.type)) {
                    setCurrentTool(null);
                }
            }
        } else {
            // Selection / Moving logic
            const itemUnderMouse = getItemAtPosition(o);
            if (!itemUnderMouse) {
                const connHit = hoveredConnector || getHoveredConnector(o);
                if (connHit) {
                    if (e.shiftKey) {
                        const idx = selectedItems.findIndex(si => si.id === connHit.id);
                        if (idx > -1) selectedItems.splice(idx, 1);
                        else selectedItems.push(connHit);
                    } else {
                        selectedItems = [connHit];
                    }
                    updateSelectionToolbar();
                    updateLeftBarState();
                    requestUpdate();
                    return;
                }
            }
            if (itemUnderMouse && itemUnderMouse.type === 'counter') {
                const hitBtn = getCounterButtonHit(itemUnderMouse, o);
                if (hitBtn !== 0) {
                    itemUnderMouse.value = (itemUnderMouse.value || 0) + hitBtn;
                    saveStateForUndo();
                    return;
                }
            }
            if (itemUnderMouse && itemUnderMouse.type === 'link') {
                if (isLinkButtonHit(itemUnderMouse, o)) {
                    openSafeUrl(itemUnderMouse.url);
                    return;
                }
            }
            if (itemUnderMouse && itemUnderMouse.type === 'textList') {
                if (!itemUnderMouse.isPinned) {
                    const handleIndex = getHandleHitIndex(itemUnderMouse, o);
                    if (handleIndex !== -1) {
                        isRearrangingList = true;
                        rearrangingListObj = itemUnderMouse;
                        rearrangingItemIndex = handleIndex;
                        hoveredListControl = { item: itemUnderMouse, rowIndex: handleIndex, kind: 'handle' };
                        canvas.style.cursor = 'row-resize';
                        return;
                    }
                }

                const hitIndex = getCheckboxHitIndex(itemUnderMouse, o);
                if (hitIndex !== -1) {
                    itemUnderMouse.items[hitIndex].completed = !itemUnderMouse.items[hitIndex].completed;
                    syncTextListProperty(itemUnderMouse);
                    updateSelectionToolbar();
                    saveStateForUndo();
                    requestUpdate();
                    return;
                }

                const deleteIndex = getDeleteHitIndex(itemUnderMouse, o);
                if (deleteIndex !== -1) {
                    itemUnderMouse.items.splice(deleteIndex, 1);
                    syncTextListProperty(itemUnderMouse);
                    updateTextListDimensions(itemUnderMouse);
                    hoveredListControl = null;
                    updateSelectionToolbar();
                    updateToolbarPosition();
                    syncTextListOverlay();
                    saveStateForUndo();
                    showToast('Item removed.');
                    requestUpdate();
                    return;
                }
            }
            if (e.shiftKey) {
                if (itemUnderMouse) {
                    const idx = selectedItems.findIndex(si => si.id === itemUnderMouse.id);
                    if (idx > -1) selectedItems.splice(idx, 1);
                    else selectedItems.push(itemUnderMouse);
                }
            } else {
                if (itemUnderMouse) {
                    if (!selectedItems.includes(itemUnderMouse)) {
                        selectedItems = [itemUnderMouse];
                    }
                    isMovingItems = true;
                    moveStart.x = o.x;
                    moveStart.y = o.y;
                    selectedItems.forEach(si => {
                        si.originalX = si.x;
                        si.originalY = si.y;
                        if (si.type === 'arrow' || si.type === 'measure') {
                            si.originalStartX = si.startX;
                            si.originalStartY = si.startY;
                            si.originalEndX = si.endX;
                            si.originalEndY = si.endY;
                        } else if (si.type === 'stroke') {
                            si.originalPoints = Array.isArray(si.points) ? JSON.parse(JSON.stringify(si.points)) : [];
                        } else if (si.type === 'group') {
                            si.originalItems = Array.isArray(si.items) ? JSON.parse(JSON.stringify(si.items)) : [];
                            reattachImages(si, { items: si.originalItems });
                        }
                    });
                } else {
                    selectedItems = [];
                    clearHoverStates();
                    isSelectingBox = true;
                    selectionBox.startX = o.x;
                    selectionBox.startY = o.y;
                    selectionBox.endX = o.x;
                    selectionBox.endY = o.y;
                }
            }
            updateSelectionToolbar();
            updateLeftBarState();
        }
    }
    requestUpdate();
}
let _activeGenNodeDragCleanup = null;
function onMouseUp(e) {
    const isPointerCancel = !!(e && e.type === 'pointercancel');
    setPointerHeldFromEvent(isPointerCancel ? { buttons: 0 } : e);
    if (window.isShareReadOnly()) {
        if (e && e.button === 1 && e.preventDefault) e.preventDefault();
        endCanvasPan();
        const clickStart = window.__shareClickStart;
        window.__shareClickStart = null;
        if (!isPointerCancel && e && e.button === 0 && clickStart) {
            const dist = Math.hypot((e.clientX || 0) - clickStart.x, (e.clientY || 0) - clickStart.y);
            if (dist < 6) {
                const worldPos = screenToWorld(getEventLocation(e));
                const hit = getItemAtPosition(worldPos);
                if (hit && hit.type === 'link' && hit.url) {
                    openSafeUrl(hit.url);
                } else if (hit && hit.type === 'video' && hit.video) {
                    if (hit.video.paused) {
                        ensureVideoSrc(hit);
                        hit.video.play().catch(() => {});
                        hit.isPlaying = true;
                    } else {
                        hit.video.pause();
                        hit.isPlaying = false;
                    }
                    requestUpdate();
                }
            }
        }
        return;
    }
    if (e && e.button === 1) {
        if (e.preventDefault) e.preventDefault();
        endCanvasPan();
        requestUpdate();
        return;
    }
    if (isPointerCancel || (e && e.button === 0)) {
        syncSnapIndicator(false);
        if (_activeGenNodeDragCleanup) _activeGenNodeDragCleanup();
        const scrubDragScratch = () => {
            const cleanList = (list) => {
                if (!Array.isArray(list)) return;
                for (let idx = 0; idx < list.length; idx++) {
                    const si = list[idx];
                    if (si && typeof si === 'object') {
                        DRAG_SCRATCH_KEYS.forEach(k => { delete si[k]; });
                    }
                }
            };
            cleanList(selectedItems);
            cleanList(items);
        };
        if (isRearrangingList) {
            isRearrangingList = false;
            rearrangingListObj = null;
            rearrangingItemIndex = -1;
            hoveredListControl = null;
            canvas.style.cursor = 'default';
            if (!isPointerCancel) {
                const curSnap = JSON.stringify(items, historyReplacer);
                const activeSnap = (Array.isArray(historyStack) && historyIndex >= 0 && historyIndex < historyStack.length)
                    ? historyStack[historyIndex]
                    : null;
                if (curSnap !== activeSnap) saveStateForUndo();
            }
            syncTextListOverlay();
            requestUpdate();
            return;
        }
        if (isDraggingConnector) {
            isDraggingConnector = false;
            requestUpdate();
            if (!isPointerCancel && tempConnector) {
                if (tempConnector.targetId && tempConnector.targetPort &&
                    (tempConnector.sourceId !== tempConnector.targetId || tempConnector.sourcePort !== tempConnector.targetPort)) {
                    let newConnector = { ...tempConnector, arrow: tempConnector.arrow || 'end' };
                    addItemToLayeredItems(newConnector);
                    saveStateForUndo();
                } else if (!tempConnector.targetId) {
                    const srcItem = findItemAndGroupRecursively(tempConnector.sourceId, items)?.item;
                    const dragDist = Math.hypot(
                        (tempConnector.endX || 0) - (tempConnector.computedStartX || 0),
                        (tempConnector.endY || 0) - (tempConnector.computedStartY || 0)
                    );
                    if (srcItem && srcItem.type !== 'genNode' && srcItem.type !== 'reroute' &&
                        dragDist >= 48 / (cameraZoom || 1)) {
                        spawnConnectedFlowNode(
                            srcItem,
                            tempConnector.sourcePort,
                            { x: tempConnector.endX, y: tempConnector.endY },
                            { editImmediately: false }
                        );
                    }
                }
            }
            tempConnector = null;
            return;
        }
        if (isMovingItems || isPointerCancel) {
            scrubDragScratch();
        }
        if (isDrawing || isMovingItems || isTransforming || isTransformingArrow) {
            let discardedDrawing = false;
            let drawnItem = null;
            if (isDrawing) {
                const e = selectedItems[0];
                drawnItem = e;
                const tooSmallShape = e && (e.type === 'box' || e.type === 'circle' || e.type === 'grid') && (Math.abs(e.width) < 10 || Math.abs(e.height) < 10);
                const tooShortLine = e && (e.type === 'arrow' || e.type === 'measure') && Math.hypot(e.endX - e.startX, e.endY - e.startY) < 5 / cameraZoom;
                if (tooSmallShape || tooShortLine) {
                    items = items.filter(t => t.id !== e.id);
                    selectedItems = [];
                    discardedDrawing = true;
                } else if (!isPointerCancel && e && (e.type === 'text' || e.type === 'comment')) {
                    editText(e);
                } else if (e && e.type === 'grid') {
                    setCurrentTool(null);
                    updateSelectionToolbar();
                }
            }
            if (!isPointerCancel && isTransforming && activeGizmo === 'scale' && selectedItems.length === 1) {
                const transformedItem = selectedItems[0];
                const didScale = !!(originalItemState && transformedItem && (
                    transformedItem.width !== originalItemState.width ||
                    transformedItem.height !== originalItemState.height ||
                    transformedItem.x !== originalItemState.x ||
                    transformedItem.y !== originalItemState.y ||
                    transformedItem.scaleX !== originalItemState.scaleX ||
                    transformedItem.scaleY !== originalItemState.scaleY
                ));
                if (didScale && transformedItem.type === 'text') {
                    normalizeTextNoteDimensions(transformedItem, { preserveLargerHeight: true });
                }
            }
            // Nothing was created when the click never became a drag, so there is no step to record.
            if (!discardedDrawing) {
                const isNoOpInteraction = !isDrawing
                    && Array.isArray(historyStack)
                    && historyIndex >= 0
                    && historyIndex < historyStack.length
                    && JSON.stringify(items, historyReplacer) === historyStack[historyIndex];
                if (!isNoOpInteraction) saveStateForUndo();
            }
            if (isMovingItems || isTransforming || isTransformingArrow) {
                updateSelectionToolbar(); // Re-open toolbar after movement/transform
            } else if (!discardedDrawing && drawnItem && drawnItem.type === 'grid') {
                updateToolbarPosition();
            }
        }
        if (isSelectingBox) {
            isSelectingBox = false;
            if (!isPointerCancel) {
                const e = getNormalizedSelectionBox();
                selectedItems = items.filter(t => rectsIntersect(getItemBoundingBox(t), e));
                updateSelectionToolbar();
                updateLeftBarState();
            }
        }
        isDrawing = false;
        isMovingItems = false;
        isTransforming = false;
        isTransformingArrow = false;
        isSelectingBox = false;
        isDraggingConnector = false;
        tempConnector = null;
        transformingHandle = null;
        originalItemState = null;
    }
    requestUpdate();
}
function clearHoverStates(e) {
    if (e && e.type === 'mouseleave' && e.relatedTarget && (
        (gridCellOverlay && gridCellOverlay.contains(e.relatedTarget)) ||
        (flowNodeOverlay && flowNodeOverlay.contains(e.relatedTarget)) ||
        (textlistOverlay && textlistOverlay.contains(e.relatedTarget))
    )) {
        return;
    }
    let changed = false;
    if (hoveredItem !== null) { hoveredItem = null; changed = true; }
    if (hoveredGridCell !== null || isTouchGridCellActive) { clearGridCellHover(); changed = true; }
    else { isPointerOnGridOverlay = false; }
    if (hoveredFlowNode !== null) { hoveredFlowNode = null; changed = true; }
    isPointerOnFlowOverlay = false;
    if (hoveredTextList !== null) { hoveredTextList = null; changed = true; }
    if (hoveredListControl !== null) { hoveredListControl = null; changed = true; }
    isPointerOnTextListOverlay = false;
    if (hoveredPort !== null) { hoveredPort = null; changed = true; }
    if (hoveredConnector !== null) { hoveredConnector = null; changed = true; }
    if (typeof hoveredGizmo !== 'undefined' && hoveredGizmo !== null) { hoveredGizmo = null; changed = true; }
    if (typeof hoveredArrowHandle !== 'undefined' && hoveredArrowHandle !== null) { hoveredArrowHandle = null; changed = true; }
    syncGridCellOverlay();
    syncFlowNodeOverlay();
    syncTextListOverlay();
    if (changed) requestUpdate();
}
function onMouseMove(e) {
    if (window.isShareReadOnly()) {
        if (isDragging) {
            applyCanvasPan(e);
            return;
        }
        const worldPos = screenToWorld(getEventLocation(e));
        const hit = getItemAtPosition(worldPos);
        if (canvas) {
            canvas.style.cursor = (hit && (hit.type === 'link' || hit.type === 'video')) ? 'pointer' : 'grab';
        }
        return;
    }
    const prevHoveredItem = hoveredItem;
    const prevHoveredGridCell = hoveredGridCell;
    const prevHoveredFlowNode = hoveredFlowNode;
    const prevHoveredTextList = hoveredTextList;
    const prevHoveredListControl = hoveredListControl;
    const prevHoveredPort = hoveredPort;
    const prevHoveredConnector = hoveredConnector;
    const prevHoveredGizmo = hoveredGizmo;
    const prevHoveredArrowHandle = hoveredArrowHandle;

    const worldPos = screenToWorld(getEventLocation(e));
    hoveredItem = getItemAtPosition(worldPos);
    hoveredPort = getHoveredPort(worldPos);
    if (hoveredPort) {
        hoveredItem = hoveredPort.item;
    }
    hoveredConnector = getHoveredConnector(worldPos);

    const isTouchSource = !!(e && (e.isTouch || (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents)));
    if (!isTouchSource && isTouchGridCellActive) {
        isTouchGridCellActive = false;
    }
    if (!isTouchSource && hoveredItem && hoveredItem.type === 'grid' &&
        !currentTool && !hoveredPort && !hoveredGizmo && !activeGizmo &&
        !isDragging && !isMovingItems && !isTransforming && !isTransformingArrow &&
        !isDrawing && !isSelectingBox && !isDraggingConnector && !isConnectionMode &&
        !currentlyEditingText) {
        const hit = getGridCellAtPosition(hoveredItem, worldPos);
        const metrics = hit && getGridCellScreenMetrics(hit.item, hit.row, hit.col);
        hoveredGridCell = (hit && metrics && metrics.cellScreenW >= 44 && metrics.cellScreenH >= 34) ? hit : null;
    } else if (!isPointerOnGridOverlay && !isTouchGridCellActive) {
        hoveredGridCell = null;
    }

    const flowIdle = (
        !currentTool && !activeGizmo &&
        !isDragging && !isMovingItems && !isTransforming && !isTransformingArrow &&
        !isDrawing && !isSelectingBox && !isDraggingConnector && !isConnectionMode &&
        !currentlyEditingText && !activeInlineListEdit
    );
    if (flowIdle && hoveredItem && (hoveredItem.type === 'box' || hoveredItem.type === 'circle')) {
        hoveredFlowNode = hoveredItem;
    } else if (flowIdle && hoveredFlowNode && items.includes(hoveredFlowNode) && (!hoveredItem || hoveredItem === hoveredFlowNode)) {
        if (!isPointerOnFlowOverlay) {
            const box = getItemBoundingBox(hoveredFlowNode);
            const halo = 40 / (cameraZoom || 1);
            const insideHalo = (
                worldPos.x >= box.x - halo && worldPos.x <= box.x + box.width + halo &&
                worldPos.y >= box.y - halo && worldPos.y <= box.y + box.height + halo
            );
            if (!insideHalo) hoveredFlowNode = null;
        }
    } else if (!isPointerOnFlowOverlay) {
        hoveredFlowNode = null;
    }

    if (flowIdle && hoveredItem && hoveredItem.type === 'textList' && !hoveredItem.isPinned) {
        hoveredTextList = hoveredItem;
    } else if (flowIdle && hoveredTextList && items.includes(hoveredTextList) && !hoveredTextList.isPinned && (!hoveredItem || hoveredItem === hoveredTextList)) {
        if (!isPointerOnTextListOverlay && activeQuickAddList !== hoveredTextList) {
            const box = getItemBoundingBox(hoveredTextList);
            const halo = 20 / (cameraZoom || 1);
            const topHalo = 44 / (cameraZoom || 1);
            const bottomHalo = 44 / (cameraZoom || 1);
            const insideHalo = (
                worldPos.x >= box.x - halo && worldPos.x <= box.x + box.width + halo &&
                worldPos.y >= box.y - topHalo && worldPos.y <= box.y + box.height + bottomHalo
            );
            if (!insideHalo) hoveredTextList = null;
        }
    } else if (!isPointerOnTextListOverlay && (!activeQuickAddList || !items.includes(activeQuickAddList))) {
        hoveredTextList = null;
    }

    hoveredListControl = (!isRearrangingList && flowIdle && hoveredItem && hoveredItem.type === 'textList' && !hoveredPort && !hoveredGizmo)
        ? getTextListHoverControl(hoveredItem, worldPos)
        : null;

    if (isRearrangingList) {
        const overIndex = getListRowIndexAtY(rearrangingListObj, worldPos, { clamp: true });
        if (overIndex !== -1 && overIndex !== rearrangingItemIndex) {
            const itemsList = rearrangingListObj.items;
            const movedItem = itemsList.splice(rearrangingItemIndex, 1)[0];
            itemsList.splice(overIndex, 0, movedItem);
            rearrangingItemIndex = overIndex;
            hoveredListControl = { item: rearrangingListObj, rowIndex: overIndex, kind: 'handle' };
            syncTextListProperty(rearrangingListObj);
        }
        requestUpdate();
        return;
    }

    if (isMovingItems || isTransforming || isTransformingArrow || isDrawing) {
        if (selectionToolbar.style.display !== 'none') selectionToolbar.style.display = 'none';
        selectedItems.forEach(item => { item._isDirty = true; });
    }

    if (isDraggingConnector && typeof tempConnector !== 'undefined' && tempConnector) {
        tempConnector.endX = worldPos.x;
        tempConnector.endY = worldPos.y;
        tempConnector.targetId = null;
        tempConnector.targetPort = null;
        if (hoveredPort) {
            tempConnector.targetId = hoveredPort.item.id;
            tempConnector.targetPort = hoveredPort.side;
        }
        requestUpdate();
        return;
    }

    if (isSelectingBox) {
        selectionBox.endX = worldPos.x;
        selectionBox.endY = worldPos.y;
        requestUpdate();
        return;
    }
    if (isTransformingArrow && selectedItems.length === 1) {
        const item = selectedItems[0];
        if (transformingHandle === 'start') {
            item.startX = worldPos.x;
            item.startY = worldPos.y;
        } else if (transformingHandle === 'end') {
            item.endX = worldPos.x;
            item.endY = worldPos.y;
        }
        // Recalculate bounding box for arrow/measure after moving handle
        if (item.type === 'arrow' || item.type === 'measure') {
            const bbox = getItemBoundingBox(item);
            item.x = bbox.x;
            item.y = bbox.y;
            item.width = bbox.width;
            item.height = bbox.height;
        }
        requestUpdate();
        return;
    }
    if (isTransforming && selectedItems.length === 1) {
        const item = selectedItems[0];
        const centerX = originalItemState.centerX;
        const centerY = originalItemState.centerY;

        if (activeGizmo === 'rotate') {
            const currentAngle = Math.atan2(worldPos.y - centerY, worldPos.x - centerX);
            let newRotation = originalItemState.rotation + (currentAngle - originalItemState.startAngle);
            if (e.shiftKey) { // Snap rotation to 15-degree increments
                newRotation = Math.round(newRotation / (Math.PI / 12)) * (Math.PI / 12);
            }
            item.rotation = newRotation;
            delete item._cachedBox;
            item._isDirty = true;
        } else if (activeGizmo === 'scale') {
            let scaleRatio = 1;
            let groupScaleX = null;
            let groupScaleY = null;
            if (e.shiftKey) { // Free scaling
                const pivot = originalItemState.pivot;
                const rotation = originalItemState.rotation;

                const diagVec = { x: worldPos.x - pivot.x, y: worldPos.y - pivot.y };

                const cos = Math.cos(-rotation);
                const sin = Math.sin(-rotation);

                const newWidth = diagVec.x * cos - diagVec.y * sin;
                const newHeight = diagVec.x * sin + diagVec.y * cos;

                if (newWidth > 5 && newHeight > 5) { // Prevent item from becoming too small
                    if (item.type === 'group') {
                        const origFrameW = (originalItemState._renderW > 1e-4) ? originalItemState._renderW : (originalItemState.width || 1);
                        const origFrameH = (originalItemState._renderH > 1e-4) ? originalItemState._renderH : (originalItemState.height || 1);
                        const sxRatio = newWidth / origFrameW;
                        const syRatio = newHeight / origFrameH;
                        const cosR = Math.cos(rotation), sinR = Math.sin(rotation);
                        const fLeft = Number.isFinite(originalItemState._frameLeft) ? originalItemState._frameLeft : -(originalItemState.width || 0) / 2;
                        const fTop = Number.isFinite(originalItemState._frameTop) ? originalItemState._frameTop : -(originalItemState.height || 0) / 2;
                        const newModelW = (originalItemState.width || 0) * sxRatio;
                        const newModelH = (originalItemState.height || 0) * syRatio;
                        const scaledLeft = fLeft * sxRatio;
                        const scaledTop = fTop * syRatio;
                        const newCenterX = pivot.x - (scaledLeft * cosR - scaledTop * sinR);
                        const newCenterY = pivot.y - (scaledLeft * sinR + scaledTop * cosR);

                        item.width = newModelW;
                        item.height = newModelH;
                        item.x = newCenterX - newModelW / 2;
                        item.y = newCenterY - newModelH / 2;
                        groupScaleX = sxRatio;
                        groupScaleY = syRatio;
                        scaleRatio = Math.min(sxRatio, syRatio);
                    } else {
                        item.width = newWidth;
                        item.height = newHeight;

                        const newCenterX = pivot.x + diagVec.x / 2;
                        const newCenterY = pivot.y + diagVec.y / 2;

                        item.x = newCenterX - newWidth / 2;
                        item.y = newCenterY - newHeight / 2;

                        const scaleX = newWidth / originalItemState.width;
                        const scaleY = newHeight / originalItemState.height;
                        scaleRatio = Math.min(scaleX, scaleY);
                    }
                }
            } else { // Maintain aspect ratio scaling
                const pivot = originalItemState.pivot;
                const cosR = Math.cos(originalItemState.rotation);
                const sinR = Math.sin(originalItemState.rotation);
                const useRenderFrame = (originalItemState.type === 'text' || originalItemState.type === 'group') && originalItemState._renderW > 1e-4 && originalItemState._renderH > 1e-4;
                const origW = useRenderFrame ? originalItemState._renderW : originalItemState.width;
                const origH = useRenderFrame ? originalItemState._renderH : originalItemState.height;
                const origDiagVec = { x: origW * cosR - origH * sinR, y: origW * sinR + origH * cosR };
                const currentMouseVec = { x: worldPos.x - pivot.x, y: worldPos.y - pivot.y };
                const origDiagMagSq = origDiagVec.x * origDiagVec.x + origDiagVec.y * origDiagVec.y;
                const dotProduct = currentMouseVec.x * origDiagVec.x + currentMouseVec.y * origDiagVec.y;
                let ratio = 1;
                if (origDiagMagSq > 1e-4) { // Avoid division by zero
                    ratio = dotProduct / origDiagMagSq;
                }
                scaleRatio = Math.max(0.05, ratio); // Prevent zero or negative scale

                if (item.type === 'group') {
                    const fLeft = Number.isFinite(originalItemState._frameLeft) ? originalItemState._frameLeft : -(originalItemState.width || 0) / 2;
                    const fTop = Number.isFinite(originalItemState._frameTop) ? originalItemState._frameTop : -(originalItemState.height || 0) / 2;
                    const newModelW = (originalItemState.width || 0) * scaleRatio;
                    const newModelH = (originalItemState.height || 0) * scaleRatio;
                    const scaledLeft = fLeft * scaleRatio;
                    const scaledTop = fTop * scaleRatio;
                    const newCenterX = pivot.x - (scaledLeft * cosR - scaledTop * sinR);
                    const newCenterY = pivot.y - (scaledLeft * sinR + scaledTop * cosR);

                    item.width = newModelW;
                    item.height = newModelH;
                    item.x = newCenterX - newModelW / 2;
                    item.y = newCenterY - newModelH / 2;
                    groupScaleX = scaleRatio;
                    groupScaleY = scaleRatio;
                } else {
                    const newWidth = origW * scaleRatio;
                    const newHeight = origH * scaleRatio;
                    // Adjust position based on pivot
                    const newCenterX = pivot.x + origDiagVec.x * scaleRatio / 2;
                    const newCenterY = pivot.y + origDiagVec.y * scaleRatio / 2;

                    item.width = newWidth;
                    item.height = newHeight;
                    item.x = newCenterX - newWidth / 2;
                    item.y = newCenterY - newHeight / 2;
                }
            }

            // Scale internal elements if it's a group
            if (item.type === 'group') {
                const origW = originalItemState.width;
                const origH = originalItemState.height;
                const scaleX = (groupScaleX != null) ? groupScaleX : (origW ? (item.width / origW) : 1);
                const scaleY = (groupScaleY != null) ? groupScaleY : (origH ? (item.height / origH) : 1);
                if (Number.isFinite(scaleX) && Number.isFinite(scaleY) && scaleX > 0 && scaleY > 0) {
                    const scaleGroupChildren = (children, origChildren) => {
                        if (!Array.isArray(children) || !Array.isArray(origChildren)) return;
                        children.forEach((subItem, idx) => {
                            const origItem = origChildren[idx];
                            if (!subItem || !origItem) return;
                            // Scale position relative to group top-left
                            subItem.x = (Number(origItem.x) || 0) * scaleX;
                            subItem.y = (Number(origItem.y) || 0) * scaleY;
                            subItem.width = (Number(origItem.width) || 0) * scaleX;
                            subItem.height = (Number(origItem.height) || 0) * scaleY;
                            // Scale specific properties
                            if (subItem.type === 'text') {
                                const rawFont = (typeof origItem.fontSize !== 'boolean') ? Number(origItem.fontSize) : NaN;
                                const baseFontSize = (Number.isFinite(rawFont) && rawFont > 0) ? rawFont : 14;
                                subItem.fontSize = Math.max(8, baseFontSize * Math.min(scaleX, scaleY));
                            } else if (subItem.type === 'arrow' || subItem.type === 'measure') {
                                subItem.startX = (Number(origItem.startX) || 0) * scaleX;
                                subItem.startY = (Number(origItem.startY) || 0) * scaleY;
                                subItem.endX = (Number(origItem.endX) || 0) * scaleX;
                                subItem.endY = (Number(origItem.endY) || 0) * scaleY;
                            } else if (subItem.type === 'stroke' && Array.isArray(origItem.points)) {
                                subItem.points = origItem.points.map(p => (p && typeof p === 'object' ? { x: (Number(p.x) || 0) * scaleX, y: (Number(p.y) || 0) * scaleY } : { x: 0, y: 0 }));
                            } else if (subItem.type === 'group') {
                                scaleGroupChildren(subItem.items, origItem.items);
                            }
                            delete subItem._cachedBox;
                            subItem._isDirty = true;
                        });
                    };
                    scaleGroupChildren(item.items, originalItemState.items);
                }
            }
            delete item._cachedBox;
            item._isDirty = true;
        }
    } else if (isMovingItems && selectedItems.length > 0) {
        const deltaX = worldPos.x - moveStart.x;
        const deltaY = worldPos.y - moveStart.y;
        const doSnap = e.shiftKey ? !snapToGrid : snapToGrid; // Toggle snap with Shift
        syncSnapIndicator(true, !!e.shiftKey);

        let currentDeltaX = deltaX;
        let currentDeltaY = deltaY;

        const movableItems = selectedItems.filter(i => !i.isPinned);
        if (doSnap && movableItems.length > 0) {
            const anchor = movableItems[0];
            const snappedX = Math.round((anchor.originalX + deltaX) / gridSize) * gridSize;
            const snappedY = Math.round((anchor.originalY + deltaY) / gridSize) * gridSize;
            currentDeltaX = snappedX - anchor.originalX;
            currentDeltaY = snappedY - anchor.originalY;
        }

        selectedItems.forEach(item => {
            if (item.isPinned) return;

            item.x = item.originalX + currentDeltaX;
            item.y = item.originalY + currentDeltaY;

            if (item.type === 'arrow' || item.type === 'measure') {
                item.startX = item.originalStartX + currentDeltaX;
                item.startY = item.originalStartY + currentDeltaY;
                item.endX = item.originalEndX + currentDeltaX;
                item.endY = item.originalEndY + currentDeltaY;
            } else if (item.type === 'stroke' && Array.isArray(item.originalPoints)) {
                item.points = item.originalPoints.map(p => (p && typeof p === 'object' ? { x: (Number(p.x) || 0) + currentDeltaX, y: (Number(p.y) || 0) + currentDeltaY } : { x: 0, y: 0 }));
            }
        });
    } else if (isDrawing && selectedItems.length === 1) {
        const item = selectedItems[0];
        if (item.type === 'arrow' || item.type === 'measure') {
            if (e.shiftKey) { // Snap angle
                const dx = worldPos.x - item.startX;
                const dy = worldPos.y - item.startY;
                const angle = Math.atan2(dy, dx);
                const dist = Math.hypot(dx, dy);
                const snappedAngle = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4); // Snap to 45 degrees
                item.endX = item.startX + dist * Math.cos(snappedAngle);
                item.endY = item.startY + dist * Math.sin(snappedAngle);
            } else {
                item.endX = worldPos.x;
                item.endY = worldPos.y;
            }
            // Update bounding box as it's drawn
            const bbox = getItemBoundingBox(item);
            item.x = bbox.x;
            item.y = bbox.y;
            item.width = bbox.width;
            item.height = bbox.height;
        } else if (item.type === 'box' || item.type === 'circle' || item.type === 'grid') {
            const startX = item._drawStart ? item._drawStart.x : item.x;
            const startY = item._drawStart ? item._drawStart.y : item.y;
            const currentX = worldPos.x;
            const currentY = worldPos.y;

            let finalX = Math.min(startX, currentX);
            let finalY = Math.min(startY, currentY);
            let finalWidth = Math.abs(startX - currentX);
            let finalHeight = Math.abs(startY - currentY);

            if (e.shiftKey) { // Draw square/circle
                const size = Math.max(finalWidth, finalHeight);
                finalWidth = size;
                finalHeight = size;
                if (currentX < startX) { finalX = startX - size; }
                if (currentY < startY) { finalY = startY - size; }
            }

            item.x = finalX;
            item.y = finalY;
            item.width = finalWidth;
            item.height = finalHeight;

        } else if (item.type === 'stroke') {
            item.points.push({ x: worldPos.x, y: worldPos.y });
            // Update bounding box for stroke as it's drawn
            const bbox = getItemBoundingBox(item);
            item.x = bbox.x;
            item.y = bbox.y;
            item.width = bbox.width;
            item.height = bbox.height;
        }
    } else if (isDragging) {
        applyCanvasPan(e);
    }

    // Update cursor based on hover state if not dragging/drawing etc.
    let linkHoverChanged = false;
    if (!isDragging && !isMovingItems && !isTransforming && !isTransformingArrow) {
        const currentGizmo = getGizmoAtPosition(worldPos);
        const currentArrowHandle = getArrowHandleAtPosition(worldPos);

        // Reset ALL link hover states first
        items.forEach(i => {
            if (i.type === 'link' && i.isHovered) {
                i.isHovered = false;
                linkHoverChanged = true;
            }
        });

        hoveredGizmo = currentGizmo;
        hoveredArrowHandle = currentArrowHandle;
        updateCursor(e);
    }

    const activeInteraction = isDragging || isMovingItems || isTransforming || isTransformingArrow || isDrawing || isSelectingBox || isDraggingConnector;
    const gridCellChanged =
        (hoveredGridCell?.item !== prevHoveredGridCell?.item) ||
        (hoveredGridCell?.row !== prevHoveredGridCell?.row) ||
        (hoveredGridCell?.col !== prevHoveredGridCell?.col);
    const flowNodeChanged = hoveredFlowNode !== prevHoveredFlowNode;
    const textListChanged = hoveredTextList !== prevHoveredTextList;
    const listControlChanged =
        (hoveredListControl?.item !== prevHoveredListControl?.item) ||
        (hoveredListControl?.rowIndex !== prevHoveredListControl?.rowIndex) ||
        (hoveredListControl?.kind !== prevHoveredListControl?.kind);
    const hoverChanged =
        hoveredItem !== prevHoveredItem ||
        gridCellChanged ||
        flowNodeChanged ||
        textListChanged ||
        listControlChanged ||
        hoveredConnector !== prevHoveredConnector ||
        hoveredGizmo !== prevHoveredGizmo ||
        hoveredArrowHandle !== prevHoveredArrowHandle ||
        (hoveredPort?.item !== prevHoveredPort?.item || hoveredPort?.side !== prevHoveredPort?.side) ||
        linkHoverChanged;

    if (gridCellChanged) {
        syncGridCellOverlay();
    }
    if (flowNodeChanged) {
        syncFlowNodeOverlay();
    }
    if (textListChanged) {
        syncTextListOverlay();
    }

    if (activeInteraction || hoverChanged) {
        requestUpdate();
    }
}

function updateCursor(e) {
    if (hoveredConnector && (e.ctrlKey || e.metaKey)) {
        canvas.style.cursor = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="red" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><line x1="20" y1="4" x2="8.12" y2="15.88"></line><line x1="14.47" y1="14.48" x2="20" y2="20"></line><line x1="8.12" y1="8.12" x2="12" y2="12"></line></svg>') 10 10, crosshair`;
    } else if (hoveredPort && (e.ctrlKey || e.metaKey) && hoveredPort.item.type === 'reroute') {
        canvas.style.cursor = 'move';
    } else if (hoveredPort) {
        canvas.style.cursor = 'crosshair';
    } else if (hoveredConnector) {
        canvas.style.cursor = 'pointer';
    } else if (hoveredGizmo || hoveredArrowHandle) {
        canvas.style.cursor = 'pointer';
    } else if (hoveredItem) {
        if (hoveredItem.type === 'link' && isLinkButtonHit(hoveredItem, screenToWorld(getEventLocation(e)))) {
            hoveredItem.isHovered = true;
            canvas.style.cursor = 'pointer';
        } else if (hoveredItem.type === 'textList' && hoveredListControl && hoveredListControl.item === hoveredItem) {
            if (hoveredListControl.kind === 'handle' && !hoveredItem.isPinned) canvas.style.cursor = 'grab';
            else if (hoveredListControl.kind === 'checkbox' || hoveredListControl.kind === 'delete') canvas.style.cursor = 'pointer';
            else canvas.style.cursor = 'move';
        } else {
            canvas.style.cursor = 'move';
        }
    } else if (currentTool) {
        canvas.style.cursor = 'crosshair';
    } else {
        canvas.style.cursor = 'default';
    }
}
function isLinkButtonHit(item, pos) {
    if (!item || item.type !== 'link') return false;
    const btnSize = 24 / cameraZoom;
    const btnPadding = 8 / cameraZoom;
    const btnX_rel = item.width / 2 - btnSize - btnPadding;
    const btnY_rel = -btnSize / 2;
    const cx = item.x + item.width / 2;
    const cy = item.y + item.height / 2;
    const dx = pos.x - cx;
    const dy = pos.y - cy;
    const cos = Math.cos(-item.rotation);
    const sin = Math.sin(-item.rotation);
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    return rx >= btnX_rel && rx <= btnX_rel + btnSize && ry >= btnY_rel && ry <= btnY_rel + btnSize;
}
function onContextMenu(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (window.isShareReadOnly()) return;
    clearGridCellHover();
    touchGridTapCandidate = null;
    syncGridCellOverlay();
    hoveredFlowNode = null;
    isPointerOnFlowOverlay = false;
    syncFlowNodeOverlay();
    let t;
    if (e && e.isFake && selectedItems.length > 0) {
        t = selectedItems[0];
    } else {
        t = getItemAtPosition(screenToWorld(getEventLocation(e)));
    }
    if (t && !selectedItems.includes(t)) {
        selectedItems = [t];
        updateSelectionToolbar();
        updateLeftBarState()
    }
    if (selectedItems.length > 0) {
        opacitySliderContainer.style.display = 'flex';
        opacitySeparator.style.display = 'block';
        const op = selectedItems[0].opacity ?? 1;
        itemOpacitySlider.value = op;
        itemOpacityValue.textContent = `${Math.round(op * 100)}%`;
        deleteItemBtn.style.display = 'flex';
        document.getElementById('delete-separator').style.display = 'block'
    } else {
        opacitySliderContainer.style.display = 'none';
        opacitySeparator.style.display = 'none';
        deleteItemBtn.style.display = 'none';
        document.getElementById('delete-separator').style.display = 'none'
    }
    const isImg = selectedItems.length === 1 && selectedItems[0].type === 'image';
    downloadImageBtn.style.display = isImg ? 'flex' : 'none';
    downloadSeparator.style.display = isImg ? 'block' : 'none';
    const genMetaOpenBtn = document.getElementById('gen-meta-open-btn');
    if (genMetaOpenBtn) genMetaOpenBtn.style.display = isImg ? 'flex' : 'none';

    const aiEditBtn = document.getElementById('context-ai-edit-btn');
    if (aiEditBtn) aiEditBtn.style.display = isImg ? 'flex' : 'none';

    const aiRemoveBgBtn = document.getElementById('context-ai-remove-bg-btn');
    if (aiRemoveBgBtn) aiRemoveBgBtn.style.display = isImg ? 'flex' : 'none';

    const aiRegenerateBtn = document.getElementById('context-ai-regenerate-btn');
    if (aiRegenerateBtn) {
        let canRegen = false;
        if (isImg) {
            const img = selectedItems[0];
            if (img.genSourceNodeId || (img.genMeta && (img.genMeta.prompt || img.genMeta.tool))) {
                canRegen = true;
            } else if (Array.isArray(items)) {
                canRegen = items.some(c =>
                    c && c.type === 'connector' &&
                    (c.targetId === img.id || c.sourceId === img.id) &&
                    items.some(n => n && (n.id === c.sourceId || n.id === c.targetId) && n.type === 'genNode')
                );
            }
        }
        aiRegenerateBtn.style.display = canRegen ? 'flex' : 'none';
    }

    const canConnect = selectedItems.length === 1 && !['connector', 'stroke', 'measure'].includes(selectedItems[0].type);
    contextConnectBtn.style.display = canConnect ? 'flex' : 'none';

    if (contextExportSelectionBtn) {
        contextExportSelectionBtn.style.display = selectedItems.length > 0 ? 'flex' : 'none';
    }

    showAndPositionMenu(contextMenu, e)
}
function confirmNewBoard() {
    const activeProject = projects.find(p => p.id === activeProjectId);
    if (!activeProject || activeProject.type !== 'moodinfinite') return;
    if (items.length > 0) { showConfirmationModal(); } else { resetBoard(); }
}
function resetBoard() {
    const e = projects.find(e => e.id === activeProjectId);
    if (!e || e.type !== 'moodinfinite') return;
    pauseAndReleaseVideos(items);
    e.data.items = [];
    e.data.cameraOffset = { x: window.innerWidth / 2, y: (window.innerHeight - 48) / 2 };
    e.data.cameraZoom = 1;
    e.data.historyStack = [];
    e.data.historyIndex = -1;
    e.data.canvasBackgroundColor = '#121110';
    e.data.accentColor = '#D4A359';
    e.data.gridColor = '#F4F1EA';
    items = e.data.items;
    historyStack = e.data.historyStack;
    historyIndex = -1;
    pruneUnusedMediaCaches();
    switchTab(activeProjectId, { force: true });
    saveStateForUndo();
}
function openConfirmationModal({ title, message, confirmLabel, onConfirm }) {
    if (!confirmationModalOverlay) {
        if (typeof onConfirm === 'function') onConfirm();
        return;
    }
    const h2 = confirmationModalOverlay.querySelector('h2');
    const p = confirmationModalOverlay.querySelector('p');
    if (h2) h2.textContent = title || 'Are you sure?';
    if (p) p.textContent = message || 'Are you sure you want to continue?';
    if (confirmNewBtn) confirmNewBtn.textContent = confirmLabel || 'Confirm';
    _activeConfirmCallback = typeof onConfirm === 'function' ? onConfirm : null;
    confirmationModalOverlay.style.display = 'flex';
}
function showConfirmationModal() {
    openConfirmationModal({
        title: 'Create New Board?',
        message: 'All unsaved changes will be lost. Are you sure you want to continue?',
        confirmLabel: 'Yes, Clear Board',
        onConfirm: resetBoard
    });
}
function hideConfirmationModal() {
    _activeConfirmCallback = null;
    if (confirmationModalOverlay) confirmationModalOverlay.style.display = 'none';
}
function boardPlainText(project) {
    if (!project || !project.data) return '';
    if (project.type === 'moodprompt') {
        const prompts = project.data.prompts || [];
        return prompts.map((p, i) => `${i + 1}. ${p.title || 'Untitled'}\n${resolveVariables(p.text, project)}`).join('\n\n');
    }
    if (project.type === 'moodgantt') {
        return (project.data.groups || []).map(group => {
            const rows = (group.tasks || []).map(task => `- ${task.name || 'Untitled'} (${task.startDate || ''} to ${task.endDate || ''})${task.status ? ' ' + task.status : ''}`).join('\n');
            return `${group.name || 'Group'}${rows ? '\n' + rows : ''}`;
        }).join('\n\n');
    }
    return '';
}

function copyBoardPlainText(project) {
    const text = boardPlainText(project);
    if (!text.trim()) {
        showToast(project && project.type === 'moodprompt' ? 'No prompts to copy.' : 'Board is empty, nothing to copy.', 'error');
        return;
    }
    try {
        const pending = navigator.clipboard && navigator.clipboard.writeText(text);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch (_) {}
    showToast(project && project.type === 'moodprompt' ? 'All prompts copied to clipboard!' : 'Copied to clipboard.');
}

function structuredBoardLines(project) {
    const text = boardPlainText(project);
    if (!text.trim()) return [];
    const lines = [project.name || 'Board', ''];
    text.split('\n').forEach(row => lines.push(row));
    return lines;
}

function downloadStructuredBoardPng(project) {
    const raw = structuredBoardLines(project);
    if (!raw.length) { showToast("Board is empty, nothing to export.", "error"); return; }
    const maxChars = 90;
    const lines = [];
    raw.forEach(line => {
        const text = String(line);
        if (text.length <= maxChars) { lines.push(text); return; }
        for (let i = 0; i < text.length; i += maxChars) lines.push(text.slice(i, i + maxChars));
    });
    const capped = lines.slice(0, 240);
    if (lines.length > capped.length) capped.push('...');
    const width = 1400;
    const lineHeight = 28;
    const pad = 48;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = pad * 2 + capped.length * lineHeight;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#121110';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#F4F1EA';
    ctx.font = "20px 'Plus Jakarta Sans', sans-serif";
    ctx.textBaseline = 'top';
    capped.forEach((line, i) => ctx.fillText(line, pad, pad + i * lineHeight));
    const link = document.createElement('a');
    link.download = `${project.name || 'board'}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    window.MoodMetrics?.track?.('export_png', { boardType: project?.type });
    showToast("Image exported as PNG.");
}

function _computeExportCanvasMetrics(rawW, rawH) {
    const w = Math.max(1, Math.ceil(rawW));
    const h = Math.max(1, Math.ceil(rawH));
    const isCoarsePointer = (typeof window.matchMedia === 'function') && window.matchMedia('(pointer: coarse)').matches;
    const isTouch = isCoarsePointer || ('ontouchstart' in window) || ((navigator.maxTouchPoints || 0) > 0);
    const MAX_AREA = isTouch ? 16_000_000 : 64_000_000;
    const MAX_DIM = 16384;
    const exportScale = Math.min(
        1,
        Math.sqrt(MAX_AREA / Math.max(1, w * h)),
        MAX_DIM / Math.max(1, w, h)
    );
    const width = Math.max(1, Math.floor(w * exportScale));
    const height = Math.max(1, Math.floor(h * exportScale));
    return { width, height, exportScale, rawWidth: w, rawHeight: h };
}

function drawItemToExportCtx(e, exportCtx) {
    if (!e || !exportCtx) return;
    exportCtx.save();
    try {
        exportCtx.globalAlpha = e.opacity ?? 1;
        if (showDropShadow) {
            exportCtx.shadowColor = 'rgba(0,0,0,0.4)';
            exportCtx.shadowBlur = 15;
            exportCtx.shadowOffsetX = 4;
            exportCtx.shadowOffsetY = 4;
        }
        if (e.type === 'image') {
            if (e.img && e.img.complete && e.img.naturalWidth) {
                drawImageItem(exportCtx, e);
            }
        } else if (e.type === 'video') { drawVideoItem(exportCtx, e); }
        else if (e.type === 'arrow') { drawArrow(exportCtx, e); }
        else if (e.type === 'text') { drawTextItem(exportCtx, e); }
        else if (e.type === 'box') { drawBoxItem(exportCtx, e); }
        else if (e.type === 'circle') { drawCircleItem(exportCtx, e); }
        else if (e.type === 'measure') { drawMeasureItem(exportCtx, e); }
        else if (e.type === 'stroke') { drawStrokeItem(exportCtx, e); }
        else if (e.type === 'grid') { drawGridItem(exportCtx, e); }
        else if (e.type === 'group') { drawGroupItem(exportCtx, e); }
        else if (e.type === 'comment') { drawCommentItem(exportCtx, e); }
        else if (e.type === 'link') { drawLinkItem(exportCtx, e); }
        else if (e.type === 'textList') { drawTextListItem(exportCtx, e); }
        else if (e.type === 'counter') { drawCounterItem(exportCtx, e); }
        else if (e.type === 'reroute') { drawRerouteItem(exportCtx, e); }
        else if (e.type === 'connector') { drawConnectorItem(e, exportCtx); }
        else if (e.type === 'genNode') {
            if (window.ComfyGenNodeManager) window.ComfyGenNodeManager.drawGenNodeOnCanvas(exportCtx, e);
        } else if (e.type === 'moodtone') {
            if (window.MoodtoneNodeManager) window.MoodtoneNodeManager.drawMoodtoneOnCanvas(exportCtx, e);
        }
    } finally {
        exportCtx.restore();
    }
}

async function copyToClipboard() {
    const activeBoard = projects.find(p => p.id === activeProjectId);
    if (activeBoard && (activeBoard.type === 'moodprompt' || activeBoard.type === 'moodgantt')) {
        copyBoardPlainText(activeBoard);
        return;
    }
    if (items.length === 0) { showToast("Board is empty, nothing to copy.", "error"); return }
    let e = Infinity, t = Infinity, o = -Infinity, a = -Infinity;
    items.forEach(i => {
        const r = getItemBoundingBox(i);
        e = Math.min(e, r.x); t = Math.min(t, r.y); o = Math.max(o, r.x + r.width); a = Math.max(a, r.y + r.height)
    });
    const padding = 50;
    const metrics = _computeExportCanvasMetrics(o - e + padding * 2, a - t + padding * 2);
    const n = document.createElement('canvas');
    n.width = metrics.width; n.height = metrics.height;
    const l = n.getContext('2d');
    if (!l) { showToast('Failed to copy to clipboard.', 'error'); return; }
    l.fillStyle = canvasBackgroundColor;
    l.fillRect(0, 0, n.width, n.height);
    l.scale(metrics.exportScale, metrics.exportScale);
    l.translate(-e + padding, -t + padding);

    // Draw in layers to match screen
    items.forEach(item => { if (item.type !== 'comment' && item.type !== 'link' && item.type !== 'connector') drawItemToExportCtx(item, l); });
    items.forEach(item => { if (item.type === 'connector') drawItemToExportCtx(item, l); });
    items.forEach(item => { if (item.type === 'link') drawItemToExportCtx(item, l); });
    items.forEach(item => { if (item.type === 'comment') drawItemToExportCtx(item, l); });

    try {
        const blob = await new Promise(res => n.toBlob(res, 'image/png'));
        if (!blob) throw new Error('Failed to encode PNG blob');
        const clipItem = new ClipboardItem({ 'image/png': blob });
        await navigator.clipboard.write([clipItem]);
        showToast("Board copied to clipboard.")
    } catch (err) {
        console.error('Failed to copy image to clipboard:', err);
        showToast('Failed to copy to clipboard.', 'error')
    }
}
function saveAsPng() {
    const activeProject = projects.find(p => p.id === activeProjectId);
    if (!activeProject) return;

    if (activeProject.type === 'storyflow') {
        saveStoryflowAsPdf(activeProject);
        return;
    }
    if (activeProject.type === 'moodprompt' || activeProject.type === 'moodgantt') {
        downloadStructuredBoardPng(activeProject);
        return;
    }

    if (items.length === 0) { showToast("Board is empty, nothing to export.", "error"); return }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    items.forEach(i => {
        const r = getItemBoundingBox(i);
        minX = Math.min(minX, r.x); minY = Math.min(minY, r.y); maxX = Math.max(maxX, r.x + r.width); maxY = Math.max(maxY, r.y + r.height);
    });
    const padding = 50;
    const w = maxX - minX + padding * 2;
    const h = maxY - minY + padding * 2;
    const metrics = _computeExportCanvasMetrics(w, h);
    const s = document.createElement('canvas');
    s.width = metrics.width;
    s.height = metrics.height;
    const n = s.getContext('2d');
    if (!n) {
        showToast('Failed to export PNG: canvas context unavailable.', 'error');
        return;
    }
    n.fillStyle = canvasBackgroundColor;
    n.fillRect(0, 0, s.width, s.height);
    n.scale(metrics.exportScale, metrics.exportScale);
    n.translate(-minX + padding, -minY + padding);

    // Draw in layers to match screen
    items.forEach(item => { if (item.type !== 'comment' && item.type !== 'link' && item.type !== 'connector') drawItemToExportCtx(item, n); });
    items.forEach(item => { if (item.type === 'connector') drawItemToExportCtx(item, n); });
    items.forEach(item => { if (item.type === 'link') drawItemToExportCtx(item, n); });
    items.forEach(item => { if (item.type === 'comment') drawItemToExportCtx(item, n); });

    let dataUrl = '';
    try {
        dataUrl = s.toDataURL('image/png');
    } catch (err) {
        console.error('PNG export failed:', err);
        dataUrl = '';
    }
    if (!dataUrl || dataUrl.length <= 22 || !dataUrl.startsWith('data:image/png;base64,')) {
        showToast('Failed to export PNG: board exceeds browser image limits.', 'error');
        return;
    }

    const fileName = activeProject && activeProject.name ? `${activeProject.name}.png` : 'moodboard.png';
    const l = document.createElement('a');
    l.download = fileName;
    l.href = dataUrl;
    l.click();
    window.MoodMetrics?.track?.('export_png', { boardType: activeProject?.type });
    if (metrics.exportScale < 1) {
        const pct = Math.max(1, Math.round(metrics.exportScale * 100));
        showToast(`Image exported as PNG (scaled to ${pct}% to fit browser limits).`, 'info');
    } else {
        showToast("Image exported as PNG.");
    }
}
function exportSelectionAsPng() {
    const activeProject = projects.find(p => p.id === activeProjectId);
    if (!activeProject) return;

    if (selectedItems.length === 0) {
        showToast("No items selected to export.", "error");
        return;
    }

    const bbox = getCollectiveBoundingBox(selectedItems);
    const padding = 50;
    const w = bbox.width + padding * 2;
    const h = bbox.height + padding * 2;
    const metrics = _computeExportCanvasMetrics(w, h);
    const s = document.createElement('canvas');
    s.width = metrics.width;
    s.height = metrics.height;
    const n = s.getContext('2d');
    if (!n) {
        showToast('Failed to export selection PNG: canvas context unavailable.', 'error');
        return;
    }
    n.fillStyle = canvasBackgroundColor;
    n.fillRect(0, 0, s.width, s.height);
    n.scale(metrics.exportScale, metrics.exportScale);
    n.translate(-bbox.x + padding, -bbox.y + padding);

    const selectedSet = new Set(selectedItems);
    const toDraw = items.filter(e => selectedSet.has(e));
    selectedItems.forEach(e => { if (!toDraw.includes(e)) toDraw.push(e); });

    toDraw.forEach(item => { if (item.type !== 'comment' && item.type !== 'link' && item.type !== 'connector') drawItemToExportCtx(item, n); });
    toDraw.forEach(item => { if (item.type === 'connector') drawItemToExportCtx(item, n); });
    toDraw.forEach(item => { if (item.type === 'link') drawItemToExportCtx(item, n); });
    toDraw.forEach(item => { if (item.type === 'comment') drawItemToExportCtx(item, n); });

    let dataUrl = '';
    try {
        dataUrl = s.toDataURL('image/png');
    } catch (err) {
        console.error('Selection PNG export failed:', err);
        dataUrl = '';
    }
    if (!dataUrl || dataUrl.length <= 22 || !dataUrl.startsWith('data:image/png;base64,')) {
        showToast('Failed to export selection PNG: selection exceeds browser image limits.', 'error');
        return;
    }

    const baseName = activeProject && activeProject.name ? activeProject.name : 'moodboard';
    const fileName = `${baseName}_selection.png`;
    const l = document.createElement('a');
    l.download = fileName;
    l.href = dataUrl;
    l.click();
    window.MoodMetrics?.track?.('export_png', { boardType: activeProject?.type });
    if (metrics.exportScale < 1) {
        const pct = Math.max(1, Math.round(metrics.exportScale * 100));
        showToast(`Selection exported as PNG (scaled to ${pct}% to fit browser limits).`, 'info');
    } else {
        showToast("Selection exported as PNG.");
    }
}
function saveProject(options) {
    if (window.isShareReadOnly()) {
        showToast("Descarga de .mood deshabilitada en modo solo lectura.", "info");
        return;
    }
    const shareExport = !!(options && options.genMetaExport === true);
    const includeGenMeta = shareExport ? options.includeGenMeta === true : true;
    const t = projects.find(e => e.id === activeProjectId);
    if (!t) { showToast("No active project to save.", "error"); return; }
    const o = `${t.name}.mood`;

    const zip = new window.JSZip();
    const folderName = t.name.replace(/[^a-z0-9]/gi, '_').toLowerCase() || 'moodboard';
    const rootDir = zip.folder(folderName);
    const imgFolder = rootDir.folder("images");
    let eJSON;

    if (t.type === 'moodinfinite') {
        t.data.items = items;
        t.data.cameraOffset = cameraOffset;
        t.data.cameraZoom = cameraZoom;
        t.data.historyStack = historyStack;
        t.data.historyIndex = historyIndex;

        const serializedItems = includeGenMeta ? serializeItems(items) : stripGenMetaFromItems(serializeItems(items));
        eJSON = {
            items: serializedItems,
            cameraOffset: cameraOffset,
            cameraZoom: cameraZoom,
            canvasBackgroundColor: canvasBackgroundColor,
            accentColor: accentColor,
            gridColor: gridColor,
            showGrid: showGrid,
            snapToGrid: snapToGrid,
            showDropShadow: showDropShadow,
            gridSize: gridSize,
            gridOpacity: gridOpacity
        };

        const localCache = {};
        const localVideoCache = {};
        const usedImageIds = new Set();
        const usedVideoIds = new Set();
        const extractUsedIds = (arr) => {
            if (!Array.isArray(arr)) return;
            arr.forEach(item => {
                if (!item || typeof item !== 'object') return;
                if (item.type === 'image' && item.imageId) usedImageIds.add(item.imageId);
                if (item.type === 'video' && item.videoId) usedVideoIds.add(item.videoId);
                if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                    Object.values(item.cells).forEach(cell => {
                        if (cell && cell.imageId) usedImageIds.add(cell.imageId);
                    });
                }
                if (item.type === 'group' && Array.isArray(item.items)) extractUsedIds(item.items);
            });
        };
        extractUsedIds(items);

        showToast("Generating project export...", "info");

        const promises = Array.from(usedImageIds).map(id => {
            return new Promise((resolve) => {
                const base64Str = globalImageCache[id];
                if (!base64Str || !base64Str.startsWith('data:image')) {
                    // Legacy URL or broken ref
                    localCache[id] = base64Str;
                    return resolve();
                }

                // Check WebP Blob cache first
                if (_webpBlobCache[id]) {
                    imgFolder.file(`${id}.webp`, _webpBlobCache[id]);
                    localCache[id] = `images/${id}.webp`;
                    return resolve();
                }

                const img = new Image();
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    canvas.width = img.width;
                    canvas.height = img.height;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0);
                    canvas.toBlob(blob => {
                        if (blob) {
                            _webpBlobCache[id] = blob; // Cache the compressed blob
                            imgFolder.file(`${id}.webp`, blob);
                            localCache[id] = `images/${id}.webp`;
                        } else {
                            localCache[id] = base64Str; // fallback on fail
                        }
                        resolve();
                    }, 'image/webp', 0.9);
                };
                img.onerror = resolve; // Skip failures quietly
                img.src = base64Str;
            });
        });

        const videoFolder = rootDir.folder("videos");
        const videoPromises = Array.from(usedVideoIds).map(id => {
            return new Promise((resolve) => {
                const videoData = globalVideoCache[id];
                if (!videoData) return resolve();
                if (videoData instanceof Blob) {
                    videoFolder.file(`${id}.bin`, videoData);
                    localVideoCache[id] = `videos/${id}.bin`;
                    resolve();
                } else {
                    localVideoCache[id] = videoData;
                    resolve();
                }
            });
        });

        Promise.all([...promises, ...videoPromises]).then(() => {
            _stripSyncMetadata(eJSON);
            eJSON.globalImageCache = localCache;
            eJSON.globalVideoCache = localVideoCache;
            rootDir.file("data.json", JSON.stringify(eJSON, null, 2));
            zip.generateAsync({ type: "blob" }).then(function (content) {
                const n = document.createElement('a');
                n.href = URL.createObjectURL(content);
                n.download = o;
                document.body.appendChild(n);
                n.click();
                document.body.removeChild(n);
                URL.revokeObjectURL(n.href);
                window.MoodMetrics?.track?.('export_mood', { boardType: t?.type });
                showToast(shareExport ? "Export listo para compartir." : "Project exported successfully.");
            }).catch((err) => {
                console.error('saveProject export failed:', err);
                showToast("Failed to export project.", "error");
            });
        }).catch((err) => {
            console.error('saveProject packaging failed:', err);
            showToast("Failed to export project.", "error");
        });
    } else if (t.type === 'moodprompt' || t.type === 'storyflow' || t.type === 'moodgantt') {
        eJSON = JSON.parse(JSON.stringify(t.data || {}, storageReplacer));
        _stripSyncMetadata(eJSON);
        if (t.type === 'moodgantt' && Array.isArray(eJSON.groups)) {
            const localCache = {};
            let inlineIdx = 0;
            for (const g of eJSON.groups) {
                for (const task of g?.tasks || []) {
                    if (!task || typeof task.attachment !== 'string' || !task.attachment.trim()) continue;
                    const att = task.attachment.trim();
                    let cacheId = null;
                    let dataUrl = null;
                    if (globalImageCache[att] && typeof globalImageCache[att] === 'string') {
                        cacheId = att;
                        dataUrl = globalImageCache[att];
                    } else if (_isSafeInlineImageDataUrl(att)) {
                        const existingKey = Object.keys(globalImageCache).find(k => globalImageCache[k] === att);
                        cacheId = existingKey || `gantt_att_${Date.now()}_${inlineIdx++}`;
                        dataUrl = att;
                        task.attachment = cacheId;
                    }
                    if (cacheId && dataUrl && !localCache[cacheId]) {
                        const parsed = _parseDataImageUri(dataUrl);
                        if (parsed) {
                            const relPath = `images/${cacheId}.${parsed.ext}`;
                            imgFolder.file(`${cacheId}.${parsed.ext}`, parsed.base64, { base64: true });
                            localCache[cacheId] = relPath;
                        }
                    }
                }
            }
            if (Object.keys(localCache).length > 0) {
                eJSON.globalImageCache = localCache;
            }
        }
        rootDir.file("data.json", JSON.stringify(eJSON, null, 2));
        zip.generateAsync({ type: "blob" }).then(function (content) {
            const n = document.createElement('a');
            n.href = URL.createObjectURL(content);
            n.download = o;
            document.body.appendChild(n);
            n.click();
            document.body.removeChild(n);
            URL.revokeObjectURL(n.href);
            window.MoodMetrics?.track?.('export_mood', { boardType: t?.type });
            showToast("Project exported successfully.");
        }).catch((err) => {
            console.error('saveProject export failed:', err);
            showToast("Failed to export project.", "error");
        });
    }
}
function getDeduplicatedTabName(baseName) {
    const existingNames = new Set(projects.map(p => p.name));
    if (!existingNames.has(baseName)) {
        return baseName;
    }
    let count = 2;
    while (existingNames.has(`${baseName} (${count})`)) {
        count++;
    }
    return `${baseName} (${count})`;
}
window.getDeduplicatedTabName = getDeduplicatedTabName;

function _detectImageMimeFromBytes(bytes, fallbackPath = '') {
    if (bytes && bytes.length >= 12) {
        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
            bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) {
            return 'image/png';
        }
        if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
            return 'image/jpeg';
        }
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
            return 'image/gif';
        }
        if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
            bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
            return 'image/webp';
        }
        if (bytes[0] === 0x42 && bytes[1] === 0x4D) {
            return 'image/bmp';
        }
        try {
            const headLen = Math.min(bytes.length, 256);
            let head = '';
            for (let i = 0; i < headLen; i++) head += String.fromCharCode(bytes[i]);
            const trimmed = head.replace(/^\uFEFF/, '').trimStart().toLowerCase();
            if (trimmed.startsWith('<svg') || (trimmed.startsWith('<?xml') && trimmed.includes('<svg'))) {
                return 'image/svg+xml';
            }
        } catch (_) {}
    } else if (bytes && bytes.length >= 4) {
        if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg';
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
        if (bytes[0] === 0x42 && bytes[1] === 0x4D) return 'image/bmp';
    }
    return _detectImageMimeFromPath(fallbackPath);
}

function _bytesToBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

function _allocateUniqueCacheKey(cacheObj, prefix) {
    let key;
    do {
        const rand = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
            ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
            : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        key = `${prefix}_${rand}`;
    } while (Object.prototype.hasOwnProperty.call(cacheObj, key));
    return key;
}

function _rewriteBoardMediaRefs(data, imgRemap, vidRemap) {
    if (!data || typeof data !== 'object') return;
    const hasImgRemap = imgRemap && Object.keys(imgRemap).length > 0;
    const hasVidRemap = vidRemap && Object.keys(vidRemap).length > 0;
    if (!hasImgRemap && !hasVidRemap) return;

    const rewriteItems = (arr) => {
        if (!Array.isArray(arr)) return;
        arr.forEach(item => {
            if (!item || typeof item !== 'object') return;
            if (hasImgRemap && typeof item.imageId === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, item.imageId)) {
                item.imageId = imgRemap[item.imageId];
            }
            if (hasVidRemap && typeof item.videoId === 'string' && Object.prototype.hasOwnProperty.call(vidRemap, item.videoId)) {
                item.videoId = vidRemap[item.videoId];
            }
            if (hasImgRemap && item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                Object.values(item.cells).forEach(cell => {
                    if (cell && typeof cell.imageId === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, cell.imageId)) {
                        cell.imageId = imgRemap[cell.imageId];
                    }
                });
            }
            if (Array.isArray(item.items)) rewriteItems(item.items);
        });
    };

    if (Array.isArray(data.items)) rewriteItems(data.items);
    if (data.data && Array.isArray(data.data.items)) rewriteItems(data.data.items);

    const rewriteFrames = (frames) => {
        if (!hasImgRemap || !Array.isArray(frames)) return;
        frames.forEach(f => {
            if (f && typeof f.image === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, f.image)) {
                f.image = imgRemap[f.image];
            }
        });
    };
    rewriteFrames(data.frames);
    if (data.data) rewriteFrames(data.data.frames);

    const rewritePrompts = (prompts) => {
        if (!hasImgRemap || !Array.isArray(prompts)) return;
        prompts.forEach(p => {
            if (!p || typeof p !== 'object') return;
            if (typeof p.image1 === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, p.image1)) {
                p.image1 = imgRemap[p.image1];
            }
            if (typeof p.image2 === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, p.image2)) {
                p.image2 = imgRemap[p.image2];
            }
        });
    };
    rewritePrompts(data.prompts);
    if (data.data) rewritePrompts(data.data.prompts);

    const rewriteGanttGroups = (groups) => {
        if (!hasImgRemap || !Array.isArray(groups)) return;
        groups.forEach(g => {
            if (!g || !Array.isArray(g.tasks)) return;
            g.tasks.forEach(task => {
                if (task && typeof task.attachment === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, task.attachment)) {
                    task.attachment = imgRemap[task.attachment];
                }
            });
        });
    };
    rewriteGanttGroups(data.groups);
    if (data.data) rewriteGanttGroups(data.data.groups);

    const rewriteCards = (cards) => {
        if (!hasImgRemap || !Array.isArray(cards)) return;
        cards.forEach(card => {
            if (card && typeof card.image === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, card.image)) {
                card.image = imgRemap[card.image];
            }
        });
    };
    rewriteCards(data.cards);
    if (data.data) rewriteCards(data.data.cards);
}

function _mergeInlineCachesWithRemap(data) {
    if (!data || typeof data !== 'object') return;
    const imgRemap = {};
    const vidRemap = {};
    if (data.globalImageCache && typeof data.globalImageCache === 'object') {
        for (const [id, val] of Object.entries(data.globalImageCache)) {
            if (!_isSafeImportedCacheKey(id) || !_isSafeInlineImageDataUrl(val)) continue;
            const cleanVal = val.trim();
            let targetId = id;
            if (Object.prototype.hasOwnProperty.call(globalImageCache, targetId) && globalImageCache[targetId] !== cleanVal) {
                targetId = _allocateUniqueCacheKey(globalImageCache, 'imp_img');
                imgRemap[id] = targetId;
            }
            globalImageCache[targetId] = cleanVal;
            markMediaCacheDirty('image');
        }
    }
    if (data.globalVideoCache && typeof data.globalVideoCache === 'object') {
        for (const [id, val] of Object.entries(data.globalVideoCache)) {
            if (!_isSafeImportedCacheKey(id)) continue;
            let cleanVal = null;
            if (_isSafeInlineVideoDataUrl(val)) cleanVal = val.trim();
            else if (typeof Blob !== 'undefined' && val instanceof Blob) cleanVal = val;
            if (cleanVal == null) continue;
            let targetId = id;
            if (Object.prototype.hasOwnProperty.call(globalVideoCache, targetId) && globalVideoCache[targetId] !== cleanVal) {
                targetId = _allocateUniqueCacheKey(globalVideoCache, 'imp_vid');
                vidRemap[id] = targetId;
            }
            globalVideoCache[targetId] = cleanVal;
            markMediaCacheDirty('video');
        }
    }
    _rewriteBoardMediaRefs(data, imgRemap, vidRemap);
}

async function _extractZipMediaWithRemap(zip, rootDirName, data) {
    const imgRemap = {};
    const vidRemap = {};

    const imgEntries = Object.entries(data.globalImageCache || {});
    await Promise.all(imgEntries.map(async ([id, relativePath]) => {
        if (!_isSafeImportedCacheKey(id)) return;
        let dataUrl = null;
        if (typeof relativePath === 'string' && relativePath.startsWith('images/')) {
            const file = zip.file(rootDirName + relativePath) || zip.file(relativePath);
            if (file) {
                const bytes = await file.async('uint8array');
                const mime = _detectImageMimeFromBytes(bytes, relativePath);
                const b64 = _bytesToBase64(bytes);
                dataUrl = `data:${mime};base64,${b64}`;
            }
        } else if (_isSafeInlineImageDataUrl(relativePath)) {
            dataUrl = relativePath.trim();
        }
        if (!dataUrl || !_isSafeInlineImageDataUrl(dataUrl)) return;
        let targetId = id;
        if (Object.prototype.hasOwnProperty.call(globalImageCache, targetId) && globalImageCache[targetId] !== dataUrl) {
            targetId = _allocateUniqueCacheKey(globalImageCache, 'imp_img');
            imgRemap[id] = targetId;
        }
        globalImageCache[targetId] = dataUrl;
        markMediaCacheDirty('image');
    }));

    const vidEntries = Object.entries(data.globalVideoCache || {});
    await Promise.all(vidEntries.map(async ([id, relativePath]) => {
        if (!_isSafeImportedCacheKey(id)) return;
        let videoVal = null;
        if (typeof relativePath === 'string' && relativePath.startsWith('videos/')) {
            const file = zip.file(rootDirName + relativePath) || zip.file(relativePath);
            if (file) {
                videoVal = await file.async('blob');
            }
        } else if (_isSafeInlineVideoDataUrl(relativePath)) {
            videoVal = relativePath.trim();
        }
        if (videoVal == null) return;
        let targetId = id;
        if (Object.prototype.hasOwnProperty.call(globalVideoCache, targetId) && globalVideoCache[targetId] !== videoVal) {
            targetId = _allocateUniqueCacheKey(globalVideoCache, 'imp_vid');
            vidRemap[id] = targetId;
        }
        globalVideoCache[targetId] = videoVal;
        markMediaCacheDirty('video');
    }));

    _rewriteBoardMediaRefs(data, imgRemap, vidRemap);
    return { imgRemap, vidRemap };
}

function loadFileAsNewTab(fileContent, fileName) {
    try {
        const data = typeof fileContent === 'string' ? JSON.parse(fileContent) : fileContent;
        if (!data || typeof data !== 'object') {
            showToast("Failed to load project. Unknown format.", "error");
            return null;
        }
        _mergeInlineCachesWithRemap(data);
        _stripSyncMetadata(data);
        _sanitizeImportedBoardData(data, globalImageCache, globalVideoCache);
        const rawName = (fileName && fileName.includes('.') ? fileName.split('.').slice(0, -1).join('.') : (fileName || '')) || 'Loaded Project';
        const name = getDeduplicatedTabName(rawName);
        if (data.prompts && Array.isArray(data.prompts)) {
            const newId = nextProjectId();
            const newProject = { id: newId, type: 'moodprompt', name: name, uiState: { filterPlatform: 'all', searchQuery: '' }, data: { ...data, prompts: data.prompts, canvasBackgroundColor: data.canvasBackgroundColor || '#121110' } };
            projects.push(newProject);
            renderTabs();
            switchTab(newId);
            showToast("Prompt file loaded successfully.");
            return newProject;
        }
        if (data.frames && Array.isArray(data.frames)) {
            const newId = nextProjectId();
            const newProject = { id: newId, type: 'storyflow', name: name, data: { ...data, frames: data.frames, canvasBackgroundColor: data.canvasBackgroundColor || '#121110' } };
            projects.push(newProject);
            renderTabs();
            switchTab(newId);
            showToast("StoryFlow file loaded successfully.");
            return newProject;
        }
        if (data.items && Array.isArray(data.items)) {
            const newId = nextProjectId();
            const newProject = { id: newId, type: 'moodinfinite', name: name, data: { items: [], cameraOffset: {}, cameraZoom: 1, historyStack: [], historyIndex: -1 } };
            projects.push(newProject);
            renderTabs();
            switchTab(newId);
            loadProject(data);
            return newProject;
        }
        if (data.cards && Array.isArray(data.cards)) {
            const newId = nextProjectId();
            const newProject = { id: newId, type: 'moodlist', name: name, data: { ...data, cards: data.cards, canvasBackgroundColor: data.canvasBackgroundColor || '#121110' } };
            migrateLegacyProject(newProject);
            projects.push(newProject);
            renderTabs();
            switchTab(newId);
            scheduleAutoSave();
            showToast("Legacy Moodlist imported as Moodboard.");
            return newProject;
        }
        if (data.groups && Array.isArray(data.groups)) {
            const newId = nextProjectId();
            const newProject = { id: newId, type: 'moodgantt', name: name, data: data };
            projects.push(newProject);
            renderTabs();
            switchTab(newId);
            showToast("Moodgantt file loaded successfully.");
            return newProject;
        }
        if (data.baseColor && data.mode && Array.isArray(data.colors)) {
            const newId = nextProjectId();
            const newProject = { id: newId, type: 'colorseeker', name: name, data: data };
            migrateLegacyProject(newProject);
            projects.push(newProject);
            renderTabs();
            switchTab(newId);
            scheduleAutoSave();
            showToast("Legacy Moodtone imported as Moodboard.");
            return newProject;
        }
        showToast("Failed to load project. Unknown format.", "error");
        return null;
    } catch (err) {
        console.error("Failed to load project:", err);
        showToast("Failed to load project. Invalid JSON.", "error");
        return null;
    }
}
function loadProject(e) {
    try {
        const t = typeof e === 'string' ? JSON.parse(e) : e;
        const o = projects.find(e => e.id === activeProjectId);
        if (!o || o.type !== 'moodinfinite' || !t) return;
        _mergeInlineCachesWithRemap(t);
        _sanitizeImportedBoardData(t, globalImageCache, globalVideoCache);
        o.data.cameraOffset = t.cameraOffset || (t.data && t.data.cameraOffset) || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
        o.data.cameraZoom = t.cameraZoom || (t.data && t.data.cameraZoom) || 1;
        canvasBackgroundColor = t.canvasBackgroundColor || (t.data && t.data.canvasBackgroundColor) || '#121110';
        accentColor = t.accentColor || (t.data && t.data.accentColor) || '#D4A359';
        gridColor = t.gridColor || (t.data && t.data.gridColor) || '#F4F1EA';
        o.data.canvasBackgroundColor = canvasBackgroundColor;
        o.data.accentColor = accentColor;
        o.data.gridColor = gridColor;
        showGrid = t.showGrid ?? (t.data && t.data.showGrid) ?? true;
        snapToGrid = t.snapToGrid ?? (t.data && t.data.snapToGrid) ?? true;
        showDropShadow = t.showDropShadow ?? (t.data && t.data.showDropShadow) ?? true;
        gridSize = t.gridSize || (t.data && t.data.gridSize) || 50;
        gridOpacity = t.gridOpacity || (t.data && t.data.gridOpacity) || .05;
        const processedItems = t.items || (t.data && t.data.items) || [];
        restoreImages(processedItems);
        o.data.items = [
            ...processedItems.filter(i => i.type !== 'comment'),
            ...processedItems.filter(i => i.type === 'comment')
        ];
        items = o.data.items;
        o.data.historyStack = []; o.data.historyIndex = -1;
        historyStack = []; historyIndex = -1;
        switchTab(activeProjectId, { force: true }); updateUIColors(); saveStateForUndo(); showToast("Project loaded successfully.");
    } catch (err) { console.error("Failed to load project:", err); showToast("Failed to load project. Invalid file.", "error") }
}

function loadFileFromObject(t) {
    if (t.name.endsWith('.zip') || t.name.endsWith('.mood')) {
        return window.JSZip.loadAsync(t).then(async zip => {
            const rootKey = Object.keys(zip.files).find(k => k.endsWith('data.json'));
            if (!rootKey) { showToast("Invalid project format", "error"); return null; }
            const rootDirName = rootKey.split('data.json')[0];
            const jsonStr = await zip.file(rootKey).async("string");
            const data = JSON.parse(jsonStr);
            await _extractZipMediaWithRemap(zip, rootDirName, data);
            delete data.globalImageCache;
            delete data.globalVideoCache;
            _stripSyncMetadata(data);
            _sanitizeImportedBoardData(data, globalImageCache, globalVideoCache);
            const created = loadFileAsNewTab(data, t.name);
            scheduleAutoSave();
            return created;
        }).catch((err) => {
            console.error('Failed to unpack project:', err);
            showToast("Failed to unpack project", "error");
            return null;
        });
    } else {
        return new Promise((resolve) => {
            const o = new FileReader();
            o.onload = e => {
                const created = loadFileAsNewTab(e.target.result, t.name);
                scheduleAutoSave();
                resolve(created);
            };
            o.onerror = () => {
                showToast("Failed to read project file", "error");
                resolve(null);
            };
            o.readAsText(t);
        });
    }
}

/**
 * Reloads the data for the target (or current active) project from a .mood (zip) blob.
 * Used for background sync.
 */
window.reloadCurrentProjectFromBlob = async function(blob, targetProjectId = null) {
    const expectedId = targetProjectId ?? activeProjectId;
    const targetProject = projects.find(p => p.id === expectedId);
    if (!targetProject) return false;

    try {
        const zip = await window.JSZip.loadAsync(blob);
        const rootKey = Object.keys(zip.files).find(k => k.endsWith('data.json'));
        if (!rootKey) return false;

        const rootDirName = rootKey.split('data.json')[0];
        const jsonStr = await zip.file(rootKey).async("string");
        const data = JSON.parse(jsonStr);

        await _extractZipMediaWithRemap(zip, rootDirName, data);
        delete data.globalImageCache;
        delete data.globalVideoCache;
        _sanitizeImportedBoardData(data, globalImageCache, globalVideoCache);

        // Update project data
        if (targetProject.type === 'moodinfinite') {
            const t = data;
            const bg = t.canvasBackgroundColor || '#121110';
            const acc = t.accentColor || '#D4A359';
            const grd = t.gridColor || '#F4F1EA';
            targetProject.data.canvasBackgroundColor = bg;
            targetProject.data.accentColor = acc;
            targetProject.data.gridColor = grd;
            if (t.cameraOffset) targetProject.data.cameraOffset = t.cameraOffset;
            if (t.cameraZoom) targetProject.data.cameraZoom = t.cameraZoom;
            if (t.showGrid !== undefined) targetProject.data.showGrid = t.showGrid;
            if (t.snapToGrid !== undefined) targetProject.data.snapToGrid = t.snapToGrid;
            if (t.showDropShadow !== undefined) targetProject.data.showDropShadow = t.showDropShadow;
            if (t.gridSize !== undefined) targetProject.data.gridSize = t.gridSize;
            if (t.gridOpacity !== undefined) targetProject.data.gridOpacity = t.gridOpacity;

            const processedItems = t.items || [];
            restoreImages(processedItems);

            pauseAndReleaseVideos(activeProjectId === targetProject.id ? items : targetProject.data.items);
            targetProject.data.items = [
                ...processedItems.filter(i => i.type !== 'comment'),
                ...processedItems.filter(i => i.type === 'comment')
            ];
            targetProject.data.historyStack = [];
            targetProject.data.historyIndex = -1;

            // Sync globals if this project is currently active
            if (activeProjectId === targetProject.id) {
                canvasBackgroundColor = bg;
                accentColor = acc;
                gridColor = grd;
                showGrid = t.showGrid ?? true;
                snapToGrid = t.snapToGrid ?? true;
                showDropShadow = t.showDropShadow ?? true;
                gridSize = t.gridSize || 50;
                gridOpacity = t.gridOpacity || .05;
                if (t.cameraOffset) cameraOffset = t.cameraOffset;
                if (t.cameraZoom) cameraZoom = t.cameraZoom;
                selectedItems = [];
                updateSelectionToolbar();
                items = targetProject.data.items;
                historyStack = [];
                historyIndex = -1;
                updateUIColors();
                saveStateForUndo();
                requestUpdate();
            }
        } else {
            _stripSyncMetadata(data);
            targetProject.data = { ...targetProject.data, ...data };
            if (activeProjectId === targetProject.id) {
                switchTab(activeProjectId, { force: true });
            }
        }
        return true;
    } catch (e) {
        console.error("Failed to reload project from blob:", e);
        return false;
    }
};

function handleImageUpload(e) { if (!e.target.files) return; const t = screenToWorld({ x: canvas.width / 2, y: canvas.height / 2 }); processFiles(e.target.files, t); imageInput.value = '' }
function handleVideoUpload(e) { if (!e.target.files) return; const t = screenToWorld({ x: canvas.width / 2, y: canvas.height / 2 }); processVideoFiles(e.target.files, t); videoInput.value = '' }
function handleProjectUpload(e) { const t = e.target.files[0]; if (!t) return; loadFileFromObject(t); projectInput.value = '' }

function isTextEntryTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return !!el.isContentEditable;
}

function handlePaste(e) {
    if (window.isShareReadOnly()) return;
    const activeProject = projects.find(p => p.id === activeProjectId);
    const focus = document.activeElement;
    if (isTextEntryTarget(focus)) return;

    if (!activeProject) return;

    if (activeProject.type !== 'moodinfinite') return;

    const text = e.clipboardData
        ? (e.clipboardData.getData('text/plain') || e.clipboardData.getData('text') || '')
        : '';
    if (text) {
        let data = null;
        try {
            data = JSON.parse(text);
        } catch (_) {
            data = null;
        }
        if (data && data.type === 'moodinfinite-items' && Array.isArray(data.items)) {
            e.preventDefault();
            const sanitizedClipboard = [];

            const sanitizeClipboardItem = (rawItem) => {
                if (!rawItem || typeof rawItem !== 'object') return null;
                const item = JSON.parse(JSON.stringify(rawItem));
                delete item.img;
                delete item.video;
                delete item._runtime;
                delete item._domElement;
                delete item._cachedBox;
                delete item._offscreenCanvas;
                delete item.iconImage;
                delete item.iconLoading;
                delete item.iconError;
                delete item.route;
                delete item.computedStartX;
                delete item.computedStartY;
                delete item.computedEndX;
                delete item.computedEndY;

                if (item.type === 'image') {
                    const hasValidKey = _isSafeImportedCacheKey(item.imageId);
                    if (!hasValidKey) delete item.imageId;
                    if (item.imgSrc != null) {
                        if (_isSafeInlineImageDataUrl(item.imgSrc)) {
                            const safeSrc = item.imgSrc.trim();
                            let imgKey = hasValidKey ? item.imageId : _allocateUniqueCacheKey(globalImageCache, 'img');
                            if (Object.prototype.hasOwnProperty.call(globalImageCache, imgKey) && globalImageCache[imgKey] !== safeSrc) {
                                imgKey = _allocateUniqueCacheKey(globalImageCache, 'img');
                            }
                            item.imageId = imgKey;
                            item.imgSrc = safeSrc;
                            globalImageCache[imgKey] = safeSrc;
                            markMediaCacheDirty('image');
                        } else {
                            delete item.imgSrc;
                            if (!item.imageId || !Object.prototype.hasOwnProperty.call(globalImageCache, item.imageId) || !_isSafeInlineImageDataUrl(globalImageCache[item.imageId])) {
                                delete item.imageId;
                            }
                        }
                    } else if (item.imageId && (!Object.prototype.hasOwnProperty.call(globalImageCache, item.imageId) || !_isSafeInlineImageDataUrl(globalImageCache[item.imageId]))) {
                        delete item.imageId;
                    }
                } else if (item.type === 'video') {
                    if (!_isSafeImportedCacheKey(item.videoId)) delete item.videoId;
                    if (item.videoSrc != null) {
                        if (_isSafeInlineVideoDataUrl(item.videoSrc)) {
                            const safeVid = item.videoSrc.trim();
                            let vidKey = item.videoId || _allocateUniqueCacheKey(globalVideoCache, 'video');
                            if (Object.prototype.hasOwnProperty.call(globalVideoCache, vidKey) && globalVideoCache[vidKey] !== safeVid) {
                                vidKey = _allocateUniqueCacheKey(globalVideoCache, 'video');
                            }
                            item.videoId = vidKey;
                            globalVideoCache[vidKey] = safeVid;
                            markMediaCacheDirty('video');
                        }
                        delete item.videoSrc;
                    }
                    if (item.videoId && !Object.prototype.hasOwnProperty.call(globalVideoCache, item.videoId)) {
                        delete item.videoId;
                    }
                } else if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                    const cleanCells = {};
                    Object.entries(item.cells).forEach(([key, cell]) => {
                        if (!cell || typeof cell !== 'object') return;
                        const nextCell = { ...cell };
                        delete nextCell.img;
                        const validCellKey = _isSafeImportedCacheKey(nextCell.imageId);
                        if (!validCellKey) delete nextCell.imageId;
                        if (nextCell.imgSrc != null) {
                            if (_isSafeInlineImageDataUrl(nextCell.imgSrc)) {
                                const safeSrc = nextCell.imgSrc.trim();
                                let cellKey = validCellKey ? nextCell.imageId : _allocateUniqueCacheKey(globalImageCache, 'img');
                                if (Object.prototype.hasOwnProperty.call(globalImageCache, cellKey) && globalImageCache[cellKey] !== safeSrc) {
                                    cellKey = _allocateUniqueCacheKey(globalImageCache, 'img');
                                }
                                nextCell.imageId = cellKey;
                                nextCell.imgSrc = safeSrc;
                                globalImageCache[cellKey] = safeSrc;
                                markMediaCacheDirty('image');
                                cleanCells[key] = nextCell;
                            } else {
                                delete nextCell.imgSrc;
                                if (nextCell.imageId && Object.prototype.hasOwnProperty.call(globalImageCache, nextCell.imageId) && _isSafeInlineImageDataUrl(globalImageCache[nextCell.imageId])) {
                                    cleanCells[key] = nextCell;
                                }
                            }
                        } else if (nextCell.imageId && Object.prototype.hasOwnProperty.call(globalImageCache, nextCell.imageId) && _isSafeInlineImageDataUrl(globalImageCache[nextCell.imageId])) {
                            cleanCells[key] = nextCell;
                        }
                    });
                    item.cells = cleanCells;
                } else if (item.type === 'link') {
                    if (typeof item.url === 'string') {
                        const rawUrl = item.url.trim();
                        try {
                            const parsed = new URL(rawUrl);
                            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                                item.url = '';
                            }
                        } catch (_) {
                            item.url = '';
                        }
                    } else {
                        item.url = '';
                    }
                } else if (item.type === 'group' && Array.isArray(item.items)) {
                    item.items = item.items.map(sanitizeClipboardItem).filter(Boolean);
                }
                return item;
            };

            data.items.forEach(raw => {
                const clean = sanitizeClipboardItem(raw);
                if (clean) sanitizedClipboard.push(clean);
            });

            clipboard = sanitizedClipboard;
            internalClipboardTimestamp = Date.now();

            if (clipboard.length > 0) {
                pasteItems();
            }
            return;
        }
    }

    const clipItems = Array.from(e.clipboardData?.items || []);
    const imageFiles = clipItems
        .filter(item => item && typeof item.type === 'string' && item.type.startsWith('image/'))
        .map(item => item.getAsFile())
        .filter(Boolean);
    const videoFiles = clipItems
        .filter(item => item && typeof item.type === 'string' && item.type.startsWith('video/'))
        .map(item => item.getAsFile())
        .filter(Boolean);
    const isInternalClipboardOld = (Date.now() - internalClipboardTimestamp) > 500;
    if ((imageFiles.length > 0 || videoFiles.length > 0) && isInternalClipboardOld) {
        if (imageFiles.length > 0 && hoveredGridCell && items.includes(hoveredGridCell.item)) {
            loadFilesIntoGridCells(hoveredGridCell.item, hoveredGridCell.row, hoveredGridCell.col, imageFiles);
            return;
        }
        const center = screenToWorld({ x: canvas.width / 2, y: canvas.height / 2 });
        if (imageFiles.length > 0) processFiles(imageFiles, center);
        if (videoFiles.length > 0) processVideoFiles(videoFiles, center);
        return;
    }
    if (Array.isArray(clipboard) && clipboard.length > 0) {
        pasteItems();
    }
}

function handleDragOver(e) {
    e.preventDefault();
    if (window.isShareReadOnly()) return;
    canvas.style.outline = `2px dashed ${accentColor}`;
    canvas.style.outlineOffset = '-10px';
    const activeProject = projects.find(p => p.id === activeProjectId);
    let nextDragCell = null;
    if (activeProject && activeProject.type === 'moodinfinite') {
        const worldPos = screenToWorld(getEventLocation(e));
        const target = getItemAtPosition(worldPos);
        if (target && target.type === 'grid') {
            nextDragCell = getGridCellAtPosition(target, worldPos);
        }
    }
    const changed =
        (dragOverGridCell?.item !== nextDragCell?.item) ||
        (dragOverGridCell?.row !== nextDragCell?.row) ||
        (dragOverGridCell?.col !== nextDragCell?.col);
    if (changed) {
        dragOverGridCell = nextDragCell;
        requestUpdate();
    }
}
function handleDragLeave(e) {
    e.preventDefault();
    if (e && e.target === canvas && gridCellOverlay && e.relatedTarget && gridCellOverlay.contains(e.relatedTarget)) {
        return;
    }
    canvas.style.outline = 'none';
    if (dragOverGridCell) {
        dragOverGridCell = null;
        requestUpdate();
    }
}
function handleDrop(e) {
    e.preventDefault();
    if (window.isShareReadOnly()) return;
    const hadDragCell = !!dragOverGridCell;
    dragOverGridCell = null;
    canvas.style.outline = 'none';
    if (hadDragCell) requestUpdate();
    if (!e.dataTransfer.files) return;
    const t = e.dataTransfer.files[0];
    if (t && (t.name.endsWith('.json') || t.name.endsWith('.zip') || t.name.endsWith('.mood'))) {
        loadFileFromObject(t);
    } else {
        const files = Array.from(e.dataTransfer.files);
        const imageFiles = files.filter(f => f.type.startsWith('image/'));
        const videoFiles = files.filter(f => f.type.startsWith('video/'));
        const worldPos = screenToWorld(getEventLocation(e));
        if (imageFiles.length > 0) {
            const dropTarget = getItemAtPosition(worldPos);
            const gridHit = dropTarget && dropTarget.type === 'grid' ? getGridCellAtPosition(dropTarget, worldPos) : null;
            if (gridHit) {
                loadFilesIntoGridCells(dropTarget, gridHit.row, gridHit.col, imageFiles);
            } else {
                processFiles(imageFiles, worldPos);
            }
        }
        if (videoFiles.length > 0) processVideoFiles(videoFiles, worldPos);
    }
}
function handleImageFile(file, callback) {
    if (file && file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = (e) => callback(e.target.result);
        reader.readAsDataURL(file);
    }
}

function processFiles(files, worldPos, explicitGenMeta = null) {
    const filePromises = Array.from(files).map((file, index) => new Promise((resolve) => {
        if (!file || !file.type.startsWith('image/')) return resolve(false);
        const bufferPromise = (file.arrayBuffer ? file.arrayBuffer() : Promise.resolve(null)).catch(() => null);
        const reader = new FileReader();
        reader.onload = (readEvent) => {
            const img = new Image();
            img.onload = () => {
                const finish = (genMeta) => {
                    const aspectRatio = img.width / (img.height || 1);
                    const initialWidth = 250;
                    const initialHeight = initialWidth / aspectRatio;
                    const imageId = Date.now() + '_' + index + '_' + Math.random().toString(36).substr(2, 9);

                    // Store in global cache
                    globalImageCache[imageId] = readEvent.target.result;
                    markMediaCacheDirty('image');

                    const item = {
                        id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5) + index,
                        type: 'image',
                        imageId: imageId, // Reference to cache
                        img: img, // Runtime object (not for JSON)
                        x: worldPos.x - initialWidth / 2 + index * 20,
                        y: worldPos.y - initialHeight / 2 + index * 20,
                        width: initialWidth,
                        height: initialHeight,
                        originalWidth: initialWidth,
                        originalHeight: initialHeight,
                        rotation: 0,
                        isPinned: false,
                        opacity: 1,
                        scaleX: 1,
                        scaleY: 1
                    };
                    const finalMeta = explicitGenMeta || genMeta;
                    if (finalMeta) item.genMeta = finalMeta;
                    addItemToLayeredItems(item);
                    bringSelectedToFront();
                    resolve(true);
                };
                if (explicitGenMeta) {
                    finish(explicitGenMeta);
                    return;
                }
                bufferPromise.then((buf) => {
                    if (!buf || !window.GenMeta || typeof window.GenMeta.readGenMetaFromBuffer !== 'function') {
                        finish(null);
                        return null;
                    }
                    return Promise.resolve(window.GenMeta.readGenMetaFromBuffer(buf)).then((genMeta) => {
                        finish(genMeta || null);
                    }).catch(() => finish(null));
                }).catch(() => finish(null));
            };
            img.onerror = () => resolve(false);
            img.src = readEvent.target.result;
        };
        reader.onerror = () => resolve(false);
        reader.readAsDataURL(file);
    }));
    Promise.all(filePromises).then((results) => {
        if (results.some(Boolean)) saveStateForUndo();
    });
}

function processVideoFiles(files, worldPos) {
    const videoPromises = Array.from(files).map((file, index) => new Promise((resolve) => {
        if (!file || !file.type.startsWith('video/')) return resolve(false);

        const videoId = 'video_' + Date.now() + '_' + index + '_' + Math.random().toString(36).substr(2, 9);

        // Store raw Blob in globalVideoCache
        globalVideoCache[videoId] = file;
        markMediaCacheDirty('video');

        const video = document.createElement('video');
        video.loop = true;
        video.muted = true;
        video.playsInline = true;
        video.addEventListener('play', () => { registerVideoFrameCallback(video); });

        const objectURL = URL.createObjectURL(file);

        video.addEventListener('loadedmetadata', () => {
            const aspectRatio = video.videoWidth / video.videoHeight || 16 / 9;
            const initialWidth = 320;
            const initialHeight = initialWidth / aspectRatio;

            addItemToLayeredItems({
                id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5) + index,
                type: 'video',
                videoId: videoId,
                videoSrc: objectURL, // runtime object URL
                video: video, // runtime HTMLVideoElement
                x: worldPos.x - initialWidth / 2 + index * 20,
                y: worldPos.y - initialHeight / 2 + index * 20,
                width: initialWidth,
                height: initialHeight,
                originalWidth: initialWidth,
                originalHeight: initialHeight,
                rotation: 0,
                isPinned: false,
                opacity: 1,
                scaleX: 1,
                scaleY: 1,
                isPlaying: true,
                isMuted: true
            });

            video.play().catch(e => console.log("Autoplay prevented:", e));
            bringSelectedToFront();
            resolve(true);
        }, { once: true });

        video.addEventListener('error', () => {
            URL.revokeObjectURL(objectURL);
            resolve(false);
        }, { once: true });

        video.src = objectURL;
    }));
    Promise.all(videoPromises).then((results) => {
        if (results.some(Boolean)) saveStateForUndo();
    });
}

function downloadSourceImage() { if (window.isShareReadOnly()) return; if (selectedItems.length !== 1 || selectedItems[0].type !== 'image') return; const e = selectedItems[0]; if (!e.img) return; const t = document.createElement('a'); t.href = e.img.src; try { const e = new URL(t.href), o = e.pathname.split('/'); t.download = o[o.length - 1] || 'source_image' } catch (e) { t.download = 'source_image.png' } document.body.appendChild(t); t.click(); document.body.removeChild(t); showToast("Source image download started.") }

function _generateFreshItemId(itemType) {
    const prefix = itemType === 'genNode' ? 'gen' : 'item';
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `${prefix}_${crypto.randomUUID()}`;
    }
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function copyItems(e = !0) {
    if (selectedItems.length === 0) return;
    clipboard = selectedItems.map(srcItem => {
        const t = JSON.parse(JSON.stringify(srcItem, storageReplacer));

        const attachSrc = (item, source) => {
            delete item._cachedBox;
            delete item._runtime;
            delete item._domElement;
            delete item._offscreenCanvas;
            delete item._frameCount;
            delete item.iconImage;
            delete item.iconLoading;
            delete item.iconError;

            if (item.type === 'image') {
                item.imageId = source.imageId;
                const cached = source.imageId && Object.prototype.hasOwnProperty.call(globalImageCache, source.imageId)
                    ? globalImageCache[source.imageId]
                    : null;
                if (_isSafeInlineImageDataUrl(cached)) item.imgSrc = cached.trim();
                else delete item.imgSrc;
                delete item.img;
            } else if (item.type === 'video') {
                // Keep videoId only; blob: URLs are created exclusively in ensureVideoSrc() to avoid leaking Object URLs
                item.videoId = source.videoId;
                delete item.videoSrc;
                delete item.video;
            } else if (item.type === 'genNode') {
                item.outputs = [];
            } else if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                Object.entries(item.cells).forEach(([key, cell]) => {
                    const srcCell = source.cells && source.cells[key];
                    const imgId = (srcCell && srcCell.imageId) || cell.imageId;
                    if (imgId) {
                        cell.imageId = imgId;
                        const cached = Object.prototype.hasOwnProperty.call(globalImageCache, imgId) ? globalImageCache[imgId] : null;
                        if (_isSafeInlineImageDataUrl(cached)) cell.imgSrc = cached.trim();
                        else delete cell.imgSrc;
                    }
                    delete cell.img;
                });
            } else if (item.type === 'group' && Array.isArray(item.items)) {
                const srcChildren = source && Array.isArray(source.items) ? source.items : [];
                item.items.forEach((child, i) => attachSrc(child, srcChildren[i] || child));
            }
        };
        attachSrc(t, srcItem);

        return t;
    });
    internalClipboardTimestamp = Date.now();

    try {
        const exportData = {
            type: 'moodinfinite-items',
            items: clipboard
        };
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            Promise.resolve(navigator.clipboard.writeText(JSON.stringify(exportData))).catch((err) => {
                console.warn('[Clipboard] Failed to write to system clipboard:', err);
            });
        }
    } catch (err) {
        console.warn('[Clipboard] Failed to write to system clipboard:', err);
    }

    if (e) { showToast(`${selectedItems.length} item${selectedItems.length > 1 ? 's' : ''} copied.`) }
}

function cutItems() {
    if (selectedItems.length === 0) return;
    copyItems(!1);
    const e = clipboard.length;
    deleteSelectedItems();
    showToast(`${e} item${e > 1 ? 's' : ''} cut to clipboard.`)
}

function pasteItems() {
    if (!Array.isArray(clipboard) || clipboard.length === 0) { showToast("Clipboard is empty.", "error"); return }
    const pasted = [];
    const offset = 20 / (cameraZoom || 1);

    // Pre-assign fresh IDs across top-level and nested group items so connectors/genSourceNodeId remap cleanly
    const idMap = new Map();
    const reserveIds = (list) => {
        if (!Array.isArray(list)) return;
        list.forEach(entry => {
            if (!entry || typeof entry !== 'object') return;
            const freshId = _generateFreshItemId(entry.type);
            if (entry.id !== undefined && entry.id !== null) {
                idMap.set(String(entry.id), freshId);
            }
            if (entry.type === 'group' && Array.isArray(entry.items)) {
                reserveIds(entry.items);
            }
        });
    };
    reserveIds(clipboard);

    const remapId = (val) => {
        if (val === undefined || val === null) return val;
        const mapped = idMap.get(String(val));
        return mapped !== undefined ? mapped : val;
    };

    const hydrateClonedItem = (node, isTopLevel) => {
        delete node._cachedBox;
        delete node._runtime;
        delete node._domElement;
        delete node._offscreenCanvas;
        delete node._frameCount;
        delete node.route;
        delete node.computedStartX;
        delete node.computedStartY;
        delete node.computedEndX;
        delete node.computedEndY;
        node._isDirty = true;
        node.id = (node.id !== undefined && node.id !== null && idMap.has(String(node.id)))
            ? idMap.get(String(node.id))
            : _generateFreshItemId(node.type);
        if (isTopLevel) node.isPinned = false;

        if (node.sourceId !== undefined) node.sourceId = remapId(node.sourceId);
        if (node.targetId !== undefined) node.targetId = remapId(node.targetId);
        if (node.genSourceNodeId !== undefined) node.genSourceNodeId = remapId(node.genSourceNodeId);

        if (node.type === 'image') {
            const img = new Image();
            img.onload = () => requestUpdate();
            const safeCached = (_isSafeImportedCacheKey(node.imageId) && Object.prototype.hasOwnProperty.call(globalImageCache, node.imageId))
                ? globalImageCache[node.imageId]
                : null;
            if (_isSafeInlineImageDataUrl(safeCached)) {
                img.src = safeCached.trim();
            } else if (_isSafeInlineImageDataUrl(node.imgSrc)) {
                const safeSrc = node.imgSrc.trim();
                const newKey = _isSafeImportedCacheKey(node.imageId) ? node.imageId : _allocateUniqueCacheKey(globalImageCache, 'img');
                node.imageId = newKey;
                globalImageCache[newKey] = safeSrc;
                markMediaCacheDirty('image');
                img.src = safeSrc;
            }
            delete node.imgSrc;
            node.img = img;
            sanitizeStoredGenMeta(node);
        } else if (node.type === 'video') {
            const video = document.createElement('video');
            video.loop = true;
            const muted = node.isMuted !== false;
            video.muted = muted;
            node.isMuted = muted;
            video.playsInline = true;
            video.addEventListener('play', () => { registerVideoFrameCallback(video); });
            node.isPlaying = node.isPlaying !== false;
            delete node.videoSrc;
            node.video = video;
        } else if (node.type === 'genNode') {
            node.outputs = [];
            _normalizeHydratedNode(node);
        } else if (node.type === 'moodtone') {
            _normalizeHydratedNode(node);
        } else if (node.type === 'link') {
            delete node.iconImage;
            delete node.iconLoading;
            delete node.iconError;
        } else if (node.type === 'grid' && node.cells) {
            restoreGridCells(node);
        } else if (node.type === 'text') {
            const rawFont = (typeof node.fontSize !== 'boolean') ? Number(node.fontSize) : NaN;
            if (!Number.isFinite(rawFont) || rawFont <= 0) node.fontSize = 14;
            if (isTopLevel) normalizeTextNoteDimensions(node, { preserveLargerHeight: true });
        } else if (node.type === 'group' && Array.isArray(node.items)) {
            node.items.forEach(child => {
                if (child && typeof child === 'object') hydrateClonedItem(child, false);
            });
        }

        if (isTopLevel) {
            if (typeof node.x === 'number') node.x += offset;
            if (typeof node.y === 'number') node.y += offset;
            if (node.type === 'arrow' || node.type === 'measure') {
                if (typeof node.startX === 'number') node.startX += offset;
                if (typeof node.startY === 'number') node.startY += offset;
                if (typeof node.endX === 'number') node.endX += offset;
                if (typeof node.endY === 'number') node.endY += offset;
            } else if (node.type === 'stroke' && Array.isArray(node.points)) {
                node.points.forEach(pt => { if (pt && typeof pt === 'object') { pt.x += offset; pt.y += offset; } });
            }
        }
        return node;
    };

    clipboard.forEach(raw => {
        if (!raw || typeof raw !== 'object') return;
        const cloned = JSON.parse(JSON.stringify(raw, storageReplacer));
        if (!cloned || typeof cloned !== 'object') return;
        const item = hydrateClonedItem(cloned, true);
        addItemToLayeredItems(item);
        pasted.push(item);
    });
    if (pasted.length === 0) return;
    selectedItems = pasted;
    updateSelectionToolbar();
    updateLeftBarState();
    saveStateForUndo();
    showToast(`${pasted.length} item${pasted.length > 1 ? 's' : ''} pasted.`);
}

function duplicateItems() {
    if (selectedItems.length === 0) return;
    const e = selectedItems, t = [], o = 20 / (cameraZoom || 1);
    e.forEach(src => {
        const a = JSON.parse(JSON.stringify(src, storageReplacer));
        // Manually handle image reattachment for duplicate
        function reattach(item, clone) {
            if (item.type === 'image') {
                clone.imageId = item.imageId;
                const img = new Image();
                img.onload = () => requestUpdate();
                if (item.imageId && globalImageCache[item.imageId]) {
                    img.src = globalImageCache[item.imageId];
                } else if (item.img && item.img.src && _isSafeInlineImageDataUrl(item.img.src)) {
                    img.src = item.img.src;
                }
                clone.img = img;
            } else if (item.type === 'video') {
                clone.videoId = item.videoId;
                delete clone.videoSrc;
                const video = document.createElement('video');
                video.loop = true;
                const muted = item.isMuted !== false;
                video.muted = muted;
                clone.isMuted = muted;
                video.playsInline = true;
                video.addEventListener('play', () => { registerVideoFrameCallback(video); });
                clone.isPlaying = item.isPlaying !== false;
                clone.video = video;
            } else if (item.type === 'link') {
                delete clone.iconImage;
                delete clone.iconLoading;
                delete clone.iconError;
            } else if (item.type === 'grid' && item.cells && clone.cells) {
                Object.entries(item.cells).forEach(([key, cell]) => {
                    const cloneCell = clone.cells[key];
                    if (!cloneCell) return;
                    const fallback = cell.img && cell.img.src ? cell.img.src : '';
                    cloneCell.img = createGridCellImageElement(cloneCell.imageId, fallback);
                });
            } else if (item.type === 'moodtone') {
                _normalizeHydratedNode(clone);
            } else if (item.type === 'genNode') {
                clone.outputs = [];
                _normalizeHydratedNode(clone);
            } else if (item.type === 'group') {
                if (Array.isArray(item.items) && Array.isArray(clone.items)) {
                    item.items.forEach((subItem, idx) => {
                        if (subItem && clone.items[idx]) reattach(subItem, clone.items[idx]);
                    });
                }
            }
        }
        reattach(src, a);

        delete a._cachedBox; a._isDirty = true; a.id = _generateFreshItemId(a.type);
        if (a.type === 'genNode') {
            a.outputs = [];
            delete a._runtime;
        }
        a.isPinned = false;
        if (typeof a.x === 'number') a.x += o;
        if (typeof a.y === 'number') a.y += o;
        if (a.type === 'arrow' || a.type === 'measure') { a.startX += o; a.startY += o; a.endX += o; a.endY += o }
        else if (a.type === 'stroke' && Array.isArray(a.points)) { a.points.forEach(pt => { if (pt && typeof pt === 'object') { pt.x += o; pt.y += o; } }) }
        addItemToLayeredItems(a);
        t.push(a);
    });
    selectedItems = t;
    updateSelectionToolbar();
    updateLeftBarState();
    saveStateForUndo();
    showToast(`${t.length} item${t.length > 1 ? 's' : ''} duplicated.`)
}

function rejoinConnectorsAround(removedIds) {
    const original = new Set(removedIds);
    const connectors = items.filter(i => i.type === 'connector' && !original.has(i.id));
    connectors.forEach(conn => {
        if (!conn.targetId || !original.has(conn.targetId)) return;
        const targetItem = items.find(i => i.id === conn.targetId);
        if (!targetItem || targetItem.type !== 'reroute') return;
        let guard = 0;
        let hopId = conn.targetId;
        while (hopId && original.has(hopId) && guard < 24) {
            const hop = items.find(i => i.id === hopId);
            if (!hop || hop.type !== 'reroute') break;
            const next = items.find(i => i.type === 'connector' && i.sourceId === hopId && !original.has(i.id));
            if (!next) break;
            removedIds.add(next.id);
            conn.targetId = next.targetId;
            conn.targetPort = next.targetPort;
            if (next.label && !conn.label) conn.label = next.label;
            hopId = next.targetId;
            guard++;
        }
    });
}

function deleteSelectedItems() {
    if (selectedItems.length === 0) return;
    const removedIds = new Set(selectedItems.map(item => item.id));
    if (hoveredGridCell && removedIds.has(hoveredGridCell.item?.id)) {
        clearGridCellHover();
        syncGridCellOverlay();
    }
    if (hoveredFlowNode && removedIds.has(hoveredFlowNode.id)) {
        hoveredFlowNode = null;
        isPointerOnFlowOverlay = false;
        syncFlowNodeOverlay();
    }
    if (hoveredTextList && removedIds.has(hoveredTextList.id)) {
        hoveredTextList = null;
        hoveredListControl = null;
        isPointerOnTextListOverlay = false;
    }
    if (activeQuickAddList && removedIds.has(activeQuickAddList.id)) {
        activeQuickAddList = null;
        activeQuickAddMode = 'item';
        if (textlistQuickAddInput) textlistQuickAddInput.value = '';
        if (textlistTitleInput) textlistTitleInput.value = '';
    }
    if (activeInlineListEdit && activeInlineListEdit.item && removedIds.has(activeInlineListEdit.item.id)) {
        activeInlineListEdit = null;
        if (textlistInlineEditForm) textlistInlineEditForm.hidden = true;
    }
    syncTextListOverlay();
    rejoinConnectorsAround(removedIds);
    items = items.filter(item => !removedIds.has(item.id));
    items = items.filter(item => !(item.type === 'connector' && (removedIds.has(item.sourceId) || removedIds.has(item.targetId))));
    selectedItems = [];
    updateSelectionToolbar();
    updateLeftBarState();
    saveStateForUndo();
}
function addItemToLayeredItems(item) {
    if (item.type === 'comment') {
        items.push(item);
    } else {
        const firstCommentIdx = items.findIndex(i => i.type === 'comment');
        if (firstCommentIdx === -1) {
            items.push(item);
        } else {
            items.splice(firstCommentIdx, 0, item);
        }
    }
}

function reorderSelectedToFront() {
    if (selectedItems.length === 0) return false;
    const ids = new Set(selectedItems.map(e => e.id));
    const selected = items.filter(t => ids.has(t.id));
    const others = items.filter(t => !ids.has(t.id));
    const otherRegular = others.filter(o => o.type !== 'comment');
    const otherComments = others.filter(o => o.type === 'comment');
    const selectedRegular = selected.filter(s => s.type !== 'comment');
    const selectedComments = selected.filter(s => s.type === 'comment');
    items = [...otherRegular, ...selectedRegular, ...otherComments, ...selectedComments];
    return true;
}

function bringSelectedToFront() {
    if (!reorderSelectedToFront()) return;
    saveStateForUndo();
}

function sendSelectedToBack() {
    if (selectedItems.length === 0) return;
    const ids = new Set(selectedItems.map(e => e.id));
    const selected = items.filter(t => ids.has(t.id));
    const others = items.filter(t => !ids.has(t.id));
    const otherRegular = others.filter(o => o.type !== 'comment');
    const otherComments = others.filter(o => o.type === 'comment');
    const selectedRegular = selected.filter(s => s.type !== 'comment');
    const selectedComments = selected.filter(s => s.type === 'comment');
    items = [...selectedRegular, ...otherRegular, ...selectedComments, ...otherComments];
    saveStateForUndo();
}

function moveSelectedUp() {
    if (selectedItems.length !== 1) return;
    const item = selectedItems[0], t = items.findIndex(t => t.id === item.id);
    if (t > -1 && t < items.length - 1) {
        const nextItem = items[t + 1];
        if (item.type !== 'comment' && nextItem.type === 'comment') return;
        [items[t], items[t + 1]] = [items[t + 1], items[t]];
        saveStateForUndo();
    }
}

function moveSelectedDown() {
    if (selectedItems.length !== 1) return;
    const item = selectedItems[0], t = items.findIndex(t => t.id === item.id);
    if (t > 0) {
        const prevItem = items[t - 1];
        if (item.type === 'comment' && prevItem.type !== 'comment') return;
        [items[t], items[t - 1]] = [items[t - 1], items[t]];
        saveStateForUndo();
    }
}


function flipHorizontal() {
    if (selectedItems.length === 0) return;
    selectedItems.forEach(item => {
        if (item.isPinned) return;

        if (item.type === 'group') {
            // For groups, flip the scaleX of the group itself
            item.scaleX = (item.scaleX || 1) * -1;
        } else if (item.type === 'arrow' || item.type === 'stroke' || item.type === 'measure') {
            // Handle line-based items by flipping their points
            const bbox = getItemBoundingBox(item);
            const centerX = bbox.x + bbox.width / 2;
            if (item.type === 'arrow' || item.type === 'measure') {
                item.startX = centerX - (item.startX - centerX);
                item.endX = centerX - (item.endX - centerX);
            } else if (Array.isArray(item.points)) { // stroke
                item.points.forEach(p => { if (p && typeof p === 'object') p.x = centerX - (p.x - centerX); });
            }
        } else {
            // For all other items, flip their individual scaleX
            item.scaleX = (item.scaleX || 1) * -1;
        }
    });
    saveStateForUndo();
}
function flipVertical() {
    if (selectedItems.length === 0) return;
    selectedItems.forEach(item => {
        if (item.isPinned) return;

        if (item.type === 'group') {
            item.scaleY = (item.scaleY || 1) * -1;
        } else if (item.type === 'arrow' || item.type === 'stroke' || item.type === 'measure') {
            const bbox = getItemBoundingBox(item);
            const centerY = bbox.y + bbox.height / 2;
            if (item.type === 'arrow' || item.type === 'measure') {
                item.startY = centerY - (item.startY - centerY);
                item.endY = centerY - (item.endY - centerY);
            } else if (Array.isArray(item.points)) { // stroke
                item.points.forEach(p => { if (p && typeof p === 'object') p.y = centerY - (p.y - centerY); });
            }
        } else {
            item.scaleY = (item.scaleY || 1) * -1;
        }
    });
    saveStateForUndo();
}
function moveItem(item, dx, dy) {
    item.x += dx; item.y += dy;
    if (item.type === 'arrow' || item.type === 'measure') { item.startX += dx; item.startY += dy; item.endX += dx; item.endY += dy; }
    else if (item.type === 'stroke' && Array.isArray(item.points)) { item.points.forEach(p => { if (p && typeof p === 'object') { p.x += dx; p.y += dy; } }); }
}
function autoAlignSelection() {
    if (selectedItems.length < 2) return;
    const movable = selectedItems.filter(i => !i.isPinned);
    if (movable.length === 0) return;
    let totalW = 0, totalH = 0;
    selectedItems.forEach(item => { const bb = getItemBoundingBox(item); totalW += bb.width; totalH += bb.height; });
    const avgW = totalW / selectedItems.length;
    const avgH = totalH / selectedItems.length;
    const cols = Math.ceil(Math.sqrt(selectedItems.length));
    const bounds = getCollectiveBoundingBox(selectedItems);
    selectedItems.forEach((item, idx) => {
        if (item.isPinned) return;
        const row = Math.floor(idx / cols);
        const col = idx % cols;
        const targetX = bounds.x + col * (avgW + 20);
        const targetY = bounds.y + row * (avgH + 20);
        const bb = getItemBoundingBox(item);
        moveItem(item, targetX - bb.x, targetY - bb.y);
    });
    saveStateForUndo(); requestUpdate();
}
function alignHorizontalRow() {
    if (selectedItems.length < 2) return;
    const movable = selectedItems.filter(i => !i.isPinned);
    if (movable.length === 0) return;
    const sorted = [...selectedItems].sort((a, b) => getItemBoundingBox(a).x - getItemBoundingBox(b).x);
    const topY = Math.min(...sorted.map(i => getItemBoundingBox(i).y));
    let cursor = getItemBoundingBox(sorted[0]).x;
    sorted.forEach(item => {
        const bb = getItemBoundingBox(item);
        if (!item.isPinned) {
            moveItem(item, cursor - bb.x, topY - bb.y);
        }
        cursor += bb.width + 20;
    });
    saveStateForUndo(); requestUpdate();
}
function alignVerticalColumn() {
    if (selectedItems.length < 2) return;
    const movable = selectedItems.filter(i => !i.isPinned);
    if (movable.length === 0) return;
    const sorted = [...selectedItems].sort((a, b) => getItemBoundingBox(a).y - getItemBoundingBox(b).y);
    const leftX = Math.min(...sorted.map(i => getItemBoundingBox(i).x));
    let cursor = getItemBoundingBox(sorted[0]).y;
    sorted.forEach(item => {
        const bb = getItemBoundingBox(item);
        if (!item.isPinned) {
            moveItem(item, leftX - bb.x, cursor - bb.y);
        }
        cursor += bb.height + 20;
    });
    saveStateForUndo(); requestUpdate();
}
function alignLeft() {
    if (selectedItems.length < 2) return;
    const movable = selectedItems.filter(i => !i.isPinned);
    if (movable.length === 0) return;
    const minX = Math.min(...selectedItems.map(i => getItemBoundingBox(i).x));
    movable.forEach(item => { const dx = minX - getItemBoundingBox(item).x; moveItem(item, dx, 0); });
    saveStateForUndo(); requestUpdate();
}
function alignCenterH() {
    if (selectedItems.length < 2) return;
    const movable = selectedItems.filter(i => !i.isPinned);
    if (movable.length === 0) return;
    const box = getCollectiveBoundingBox(selectedItems);
    const centerX = box.x + box.width / 2;
    movable.forEach(item => { const bb = getItemBoundingBox(item); const dx = centerX - (bb.x + bb.width / 2); moveItem(item, dx, 0); });
    saveStateForUndo(); requestUpdate();
}
function alignRight() {
    if (selectedItems.length < 2) return;
    const movable = selectedItems.filter(i => !i.isPinned);
    if (movable.length === 0) return;
    const maxX = Math.max(...selectedItems.map(i => { const b = getItemBoundingBox(i); return b.x + b.width; }));
    movable.forEach(item => { const bb = getItemBoundingBox(item); const dx = maxX - (bb.x + bb.width); moveItem(item, dx, 0); });
    saveStateForUndo(); requestUpdate();
}
function alignTop() {
    if (selectedItems.length < 2) return;
    const movable = selectedItems.filter(i => !i.isPinned);
    if (movable.length === 0) return;
    const minY = Math.min(...selectedItems.map(i => getItemBoundingBox(i).y));
    movable.forEach(item => { const dy = minY - getItemBoundingBox(item).y; moveItem(item, 0, dy); });
    saveStateForUndo(); requestUpdate();
}
function alignMiddleV() {
    if (selectedItems.length < 2) return;
    const movable = selectedItems.filter(i => !i.isPinned);
    if (movable.length === 0) return;
    const box = getCollectiveBoundingBox(selectedItems);
    const centerY = box.y + box.height / 2;
    movable.forEach(item => { const bb = getItemBoundingBox(item); const dy = centerY - (bb.y + bb.height / 2); moveItem(item, 0, dy); });
    saveStateForUndo(); requestUpdate();
}
function alignBottom() {
    if (selectedItems.length < 2) return;
    const movable = selectedItems.filter(i => !i.isPinned);
    if (movable.length === 0) return;
    const maxY = Math.max(...selectedItems.map(i => { const b = getItemBoundingBox(i); return b.y + b.height; }));
    movable.forEach(item => { const bb = getItemBoundingBox(item); const dy = maxY - (bb.y + bb.height); moveItem(item, 0, dy); });
    saveStateForUndo(); requestUpdate();
}
function distributeHorizontally() {
    if (selectedItems.length < 3) return;
    const movable = selectedItems.filter(i => !i.isPinned);
    if (movable.length === 0) return;
    const sorted = [...selectedItems].sort((a, b) => getItemBoundingBox(a).x - getItemBoundingBox(b).x);
    const first = getItemBoundingBox(sorted[0]);
    const last = getItemBoundingBox(sorted[sorted.length - 1]);
    const totalWidth = sorted.reduce((s, i) => s + getItemBoundingBox(i).width, 0);
    const gap = (last.x + last.width - first.x - totalWidth) / (sorted.length - 1);
    let cursor = first.x;
    sorted.forEach(item => {
        const bb = getItemBoundingBox(item);
        if (!item.isPinned) {
            moveItem(item, cursor - bb.x, 0);
        }
        cursor += bb.width + gap;
    });
    saveStateForUndo(); requestUpdate();
}
function distributeVertically() {
    if (selectedItems.length < 3) return;
    const movable = selectedItems.filter(i => !i.isPinned);
    if (movable.length === 0) return;
    const sorted = [...selectedItems].sort((a, b) => getItemBoundingBox(a).y - getItemBoundingBox(b).y);
    const first = getItemBoundingBox(sorted[0]);
    const last = getItemBoundingBox(sorted[sorted.length - 1]);
    const totalHeight = sorted.reduce((s, i) => s + getItemBoundingBox(i).height, 0);
    const gap = (last.y + last.height - first.y - totalHeight) / (sorted.length - 1);
    let cursor = first.y;
    sorted.forEach(item => {
        const bb = getItemBoundingBox(item);
        if (!item.isPinned) {
            moveItem(item, 0, cursor - bb.y);
        }
        cursor += bb.height + gap;
    });
    saveStateForUndo(); requestUpdate();
}
function updateLeftBarState() { const needsTwo = selectedItems.length < 2; const needsThree = selectedItems.length < 3; alignBtn.disabled = needsTwo; const ids = ['align-grid-btn','align-row-btn','align-col-btn','align-left-btn','align-center-h-btn','align-right-btn','align-top-btn','align-middle-v-btn','align-bottom-btn']; ids.forEach(id => { const b = document.getElementById(id); if (b) b.disabled = needsTwo; }); ['distribute-h-btn','distribute-v-btn'].forEach(id => { const b = document.getElementById(id); if (b) b.disabled = needsThree; }); }
function getContrastColor(hex) {
    if (typeof hex !== 'string' || !hex) return '#121110';
    let clean = hex.trim();
    if (clean.indexOf('#') === 0) { clean = clean.slice(1); }
    if (clean.length === 3) { clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]; }
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) { return '#121110'; }
    const r = parseInt(clean.slice(0, 2), 16), g = parseInt(clean.slice(2, 4), 16), b = parseInt(clean.slice(4, 6), 16), yiq = ((r * 299) + (g * 587) + (b * 114)) / 1000;
    return (yiq >= 128) ? '#262626' : '#ffffff';
}
function contrastInk(hex) {
    const lum = getLuminance(hex);
    const darkLum = getLuminance('#121110');
    const lightLum = getLuminance('#F4F1EA');
    const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    return ratio(lum, darkLum) >= ratio(lum, lightLum) ? '#121110' : '#F4F1EA';
}
// WCAG relative luminance. getLuminance weights blue at 0.722, so button pairs use this copy.
const READABLE_CONTRAST = 4.6;
function parseHexColor(hex) {
    if (typeof hex !== 'string' || !hex) return null;
    let h = hex.trim().replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function hexFromRgb(rgb) {
    return '#' + rgb.map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
}
function wcagLinear(channel) {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function wcagLuminance(hex) {
    const rgb = parseHexColor(hex);
    if (!rgb) return 0;
    return wcagLinear(rgb[0]) * 0.2126 + wcagLinear(rgb[1]) * 0.7152 + wcagLinear(rgb[2]) * 0.0722;
}
function wcagContrast(a, b) {
    const hi = Math.max(wcagLuminance(a), wcagLuminance(b));
    const lo = Math.min(wcagLuminance(a), wcagLuminance(b));
    return (hi + 0.05) / (lo + 0.05);
}
function mixHex(a, b, t) {
    const A = parseHexColor(a);
    const B = parseHexColor(b);
    if (!A || !B) return a;
    return hexFromRgb(A.map((v, i) => v * (1 - t) + B[i] * t));
}
function readableFillPair(accent) {
    const source = parseHexColor(accent) ? accent : '#D4A359';
    const dark = '#121110';
    const light = '#F4F1EA';
    const darkRatio = wcagContrast(dark, source);
    const lightRatio = wcagContrast(light, source);
    const preferDark = darkRatio >= lightRatio;
    const ink = preferDark ? dark : light;
    if ((preferDark ? darkRatio : lightRatio) >= READABLE_CONTRAST) return { bg: source, fg: ink };
    const toward = preferDark ? '#ffffff' : '#000000';
    let lo = 0;
    let hi = 1;
    let bg = source;
    for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        const next = mixHex(source, toward, mid);
        if (wcagContrast(ink, next) >= READABLE_CONTRAST) {
            bg = next;
            hi = mid;
        } else {
            lo = mid;
        }
    }
    let guard = 0;
    while (wcagContrast(ink, bg) < 4.55 && guard < 8) {
        hi = Math.min(1, hi + 0.02);
        bg = mixHex(source, toward, hi);
        guard += 1;
    }
    return { bg, fg: ink };
}
function readableInkOn(color, background) {
    const source = parseHexColor(color) ? color : '#F4F1EA';
    const surface = parseHexColor(background) ? background : '#24201B';
    if (wcagContrast(source, surface) >= READABLE_CONTRAST) return source;
    const toward = wcagContrast('#F4F1EA', surface) >= wcagContrast('#121110', surface) ? '#F4F1EA' : '#121110';
    let lo = 0;
    let hi = 1;
    let best = toward;
    for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        const next = mixHex(source, toward, mid);
        if (wcagContrast(next, surface) >= READABLE_CONTRAST) {
            best = next;
            hi = mid;
        } else {
            lo = mid;
        }
    }
    let guard = 0;
    while (wcagContrast(best, surface) < 4.55 && guard < 8) {
        hi = Math.min(1, hi + 0.02);
        best = mixHex(source, toward, hi);
        guard += 1;
    }
    return best;
}
function chromeBarColor() {
    return '#24201B';
}
// Same choice as the active tab close (getContrastColor), then nudged if that
// pair is still under 4.5 on the painted surface.
function pageContrastInk(background) {
    const surface = parseHexColor(background) ? background : '#24201B';
    const ink = readableInkOn(getContrastColor(surface), surface);
    if (wcagContrast(ink, surface) >= 4.5) return ink;
    const toward = wcagContrast('#000000', surface) >= wcagContrast('#ffffff', surface) ? '#000000' : '#ffffff';
    return readableInkOn(toward, surface);
}
function ganttChromeSurface() {
    return '#24201B';
}
function ganttTodaySurface(chrome) {
    // .gantt-col-header.is-today paints rgba(37, 137, 189, 0.16) over the header.
    return mixHex(chrome, '#2589BD', 0.16);
}
// Shared export theme. Dark is the default for the sheet; light is used for print and for PDF pages.
// Gold text on light backgrounds uses goldText (#7A5C22); #D4A359 is only a rule or fill there.
// Cobalt is only used for borders and links on the dark background, and its darker variant on light.
// Flat chrome reuses the dark surface, text, and muted colors. The 1px edge is #7A6E60:
// #3A342C against #24201B is 1.32:1, and #7A6E60 is 3.26:1.
const MOODFLOW_EXPORT_THEME = Object.freeze({
    dark: Object.freeze({ bg: '#121110', surface: '#24201B', text: '#F4F1EA', muted: '#B8AFA0', gold: '#D4A359', goldText: '#D4A359', cobalt: '#2589BD', onGold: '#121110' }),
    light: Object.freeze({ bg: '#F8F6F0', surface: '#EFEBE0', text: '#121110', muted: '#5C5548', gold: '#D4A359', goldText: '#7A5C22', cobalt: '#1C6A96', onGold: '#121110' }),
    sketchColor: '#ff4d6a',
    fontsHref: 'https://fonts.googleapis.com/css2?family=Outfit:wght@400;600;700;800;900&family=Plus+Jakarta+Sans:wght@300;400;500;600;700&display=swap',
    headingStack: "'Outfit', 'Segoe UI', Arial, sans-serif",
    bodyStack: "'Plus Jakarta Sans', 'Segoe UI', Arial, sans-serif",
});
const FLAT_UI_CHROME = Object.freeze({ hover: '#3A342C', border: '#7A6E60' });
function syncColorInput(input, value) {
    // Writing .value while the native picker is open closes it in Firefox.
    if (!input || document.activeElement === input) return;
    input.value = value;
}
function updateUIColors() {
    const e = document.documentElement.style, t = getContrastColor(canvasBackgroundColor);
    const theme = MOODFLOW_EXPORT_THEME.dark;
    e.setProperty('--bg-page', canvasBackgroundColor);
    e.setProperty('--text-color-active-tab', t);
    e.setProperty('--contrast-color-light', hexToRgba(t, 0.6));
    e.setProperty('--bg-ui', theme.surface);
    e.setProperty('--bg-ui-hover', FLAT_UI_CHROME.hover);
    e.setProperty('--text-color', theme.text);
    e.setProperty('--text-color-light', theme.muted);
    e.setProperty('--text-color-strong', theme.text);
    e.setProperty('--border-color', FLAT_UI_CHROME.border);
    e.setProperty('--switch-bg-checked', accentColor);
    e.setProperty('--on-accent', contrastInk(accentColor));
    const controlPair = readableFillPair(accentColor);
    e.setProperty('--accent-control-bg', controlPair.bg);
    e.setProperty('--accent-control-ink', controlPair.fg);
    e.setProperty('--accent-on-chrome', readableInkOn(accentColor, chromeBarColor()));
    const lightPage = t === '#262626';
    document.documentElement.dataset.pageTone = lightPage ? 'light' : 'dark';
    const pageBg = parseHexColor(canvasBackgroundColor) ? canvasBackgroundColor : '#121110';
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta && themeMeta.getAttribute('content') !== pageBg) {
        themeMeta.setAttribute('content', pageBg);
    }
    const pageInk = lightPage ? '#121110' : '#F4F1EA';
    const pageMuted = lightPage ? '#5C5548' : '#B8AFA0';
    // #5C5548 on preset 10 (#bfbfbf) is 4.01:1, so muted page ink is measured against the page.
    e.setProperty('--text-on-page', readableInkOn(pageInk, pageBg));
    e.setProperty('--text-on-page-muted', readableInkOn(pageMuted, pageBg));
    const ganttChrome = ganttChromeSurface();
    const ganttToday = ganttTodaySurface(ganttChrome);
    const ganttMuted = '#B8AFA0';
    e.setProperty('--gantt-empty-ink', pageContrastInk(ganttChrome));
    e.setProperty('--gantt-empty-muted', readableInkOn(ganttMuted, ganttChrome));
    e.setProperty('--gantt-header-ink', pageContrastInk(ganttChrome));
    e.setProperty('--gantt-header-muted', readableInkOn(ganttMuted, ganttChrome));
    e.setProperty('--gantt-today-ink', pageContrastInk(ganttToday));
    e.setProperty('--gantt-today-muted', readableInkOn(ganttMuted, ganttToday));
    canvas.style.backgroundColor = canvasBackgroundColor;
    syncColorInput(bgColorPicker, canvasBackgroundColor);
    syncColorInput(accentColorPicker, accentColor);
    syncColorInput(toolbarAccentColorPicker, accentColor);
    syncColorInput(gridColorPicker, gridColor);
    renderTabs();
    requestUpdate();
}
function setCurrentTool(e) {
    console.log('setCurrentTool called with:', e);
    if (currentTool === e && e !== null) {
        syncToolActiveOverlays();
        return;
    }
    currentTool = e;
    syncToolActiveOverlays();
    syncCanvasChrome();
    requestUpdate();
    const buttons = document.querySelectorAll('#left-bar .tool-button');
    console.log('Found', buttons.length, 'tool buttons');
    buttons.forEach(btn => btn.classList.remove('active'));
    
    const activeCanvas = document.getElementById('moodboard-canvas');
    if (activeCanvas) activeCanvas.classList.remove('eyedropper-active');

    if (currentTool === null) {
        const selectBtn = document.getElementById('select-tool-btn');
        if (selectBtn) selectBtn.classList.add('active');
    } else if (currentTool === 'arrow') {
        const arrowBtn = document.getElementById('add-arrow-btn');
        if (arrowBtn) arrowBtn.classList.add('active');
    } else if (currentTool === 'text') {
        const textBtn = document.getElementById('add-text-btn');
        if (textBtn) textBtn.classList.add('active');
    } else if (currentTool === 'comment') {
        const commentBtn = document.getElementById('add-comment-btn');
        if (commentBtn) commentBtn.classList.add('active');
    } else if (currentTool === 'link') {
        const linkBtn = document.getElementById('add-link-btn');
        if (linkBtn) linkBtn.classList.add('active');
    } else if (currentTool === 'box') {
        const boxBtn = document.getElementById('add-box-btn');
        if (boxBtn) boxBtn.classList.add('active');
    } else if (currentTool === 'circle') {
        const circleBtn = document.getElementById('add-circle-btn');
        if (circleBtn) circleBtn.classList.add('active');
    } else if (currentTool === 'measure') {
        const measureBtn = document.getElementById('add-measure-btn');
        if (measureBtn) measureBtn.classList.add('active');
    } else if (currentTool === 'grid') {
        const gridBtn = document.getElementById('add-grid-btn');
        if (gridBtn) gridBtn.classList.add('active');
    } else if (currentTool === 'textList') {
        const addTextListBtn = document.getElementById('add-text-list-btn') || document.getElementById('add-textList-btn');
        if (addTextListBtn) addTextListBtn.classList.add('active');
    } else if (currentTool === 'counter') {
        const counterBtn = document.getElementById('add-counter-btn');
        if (counterBtn) counterBtn.classList.add('active');
    } else if (currentTool === 'draw') {
        const drawBtn = document.getElementById('draw-btn');
        if (drawBtn) drawBtn.classList.add('active');
    } else if (currentTool === 'eyedropper') {
        const eyedropBtn = document.getElementById('eyedropper-btn');
        if (eyedropBtn) {
            eyedropBtn.classList.add('active');
            if (activeCanvas) activeCanvas.classList.add('eyedropper-active');
        }
    }

    // Highlight group parent if a tool inside it is active
    document.querySelectorAll('.tool-group').forEach(group => {
        const flyout = group.querySelector('.tool-group-flyout');
        if (flyout && flyout.querySelector('.tool-button.active')) {
            const groupBtn = group.querySelector('.tool-button:not(.tool-group-flyout .tool-button)');
            if (groupBtn) groupBtn.classList.add('active');
        }
    });

    console.log('Tool updated to:', currentTool);
}
function setActiveGizmo(e) { activeGizmo = activeGizmo === e ? null : e; updateSelectionToolbar() }
function toggleBoxStyle() {
    let changed = false;
    selectedItems.forEach(item => {
        if (item.type === 'box' || item.type === 'circle') {
            item.style = item.style === 'fill' ? 'outline' : 'fill';
            changed = true;
        }
    });
    if (changed) saveStateForUndo();
}
function resetItemTransform() {
    if (selectedItems.length === 0) return;
    selectedItems.forEach(item => {
        if (item.isPinned) return;
        item.rotation = 0;
        item.scaleX = 1;
        item.scaleY = 1;
        if (item.type === 'image') {
            item.width = item.originalWidth || item.width;
            item.height = item.originalHeight || item.height;
        }
        if (item.type === 'text') {
            normalizeTextNoteDimensions(item, { preserveLargerHeight: true });
        }
        if (item.type === 'comment') {
            updateCommentDimensions(item);
        }
        if (item.type === 'textList') {
            updateTextListDimensions(item);
        }
    });
    updateSelectionToolbar();
    saveStateForUndo();
}

function togglePin() { if (selectedItems.length > 0) { const e = !selectedItems[0].isPinned; selectedItems.forEach(t => t.isPinned = e); updateSelectionToolbar(); syncTextListOverlay(); saveStateForUndo() } }
function setTextAlign(e) { if (selectedItems.length === 1 && (selectedItems[0].type === 'text' || selectedItems[0].type === 'comment' || selectedItems[0].type === 'textList')) { selectedItems[0].textAlign = e; updateSelectionToolbar(); saveStateForUndo() } }
function updateGridDimension(e, t) {
    if (selectedItems.length === 1 && selectedItems[0].type === 'grid') {
        const o = selectedItems[0];
        const parsed = parseInt(t, 10);
        if (parsed > 0) {
            const clamped = Math.max(1, Math.min(50, parsed));
            o[e] = clamped;
            if (e === 'rows' && gridRowsInput) gridRowsInput.value = clamped;
            if (e === 'cols' && gridColsInput) gridColsInput.value = clamped;
            saveStateForUndo();
            syncGridCellOverlay();
        }
    }
}
function updateMeasureUnit(e) { if (selectedItems.length === 1 && selectedItems[0].type === 'measure') { selectedItems[0].unit = e.target.value; saveStateForUndo() } }
function setTextFontFamily(e) { if (selectedItems.length === 1 && (selectedItems[0].type === 'text' || selectedItems[0].type === 'comment' || selectedItems[0].type === 'textList')) { selectedItems[0].fontFamily = e.target.value; if (selectedItems[0].type === 'comment') updateCommentDimensions(selectedItems[0]); else if (selectedItems[0].type === 'textList') updateTextListDimensions(selectedItems[0]); else if (selectedItems[0].type === 'text') normalizeTextNoteDimensions(selectedItems[0], { preserveLargerHeight: true }); saveStateForUndo() } }
function toggleTextStyleBold() { if (selectedItems.length === 1 && (selectedItems[0].type === 'text' || selectedItems[0].type === 'comment' || selectedItems[0].type === 'textList')) { const e = selectedItems[0]; e.fontWeight = e.fontWeight === 'bold' ? 'normal' : 'bold'; if (e.type === 'comment') updateCommentDimensions(e); else if (e.type === 'textList') updateTextListDimensions(e); updateSelectionToolbar(); saveStateForUndo() } }
function toggleTextStyleItalic() { if (selectedItems.length === 1 && (selectedItems[0].type === 'text' || selectedItems[0].type === 'comment' || selectedItems[0].type === 'textList')) { const e = selectedItems[0]; e.fontStyle = e.fontStyle === 'italic' ? 'normal' : 'italic'; if (e.type === 'comment') updateCommentDimensions(e); else if (e.type === 'textList') updateTextListDimensions(e); updateSelectionToolbar(); saveStateForUndo() } }
function updateCommentDimensions(e) {
    if (!e || e.type !== 'comment' || !ctx) return;
    const t = (typeof e.fontStyle === 'string' && e.fontStyle) ? e.fontStyle : 'normal';
    const o = (typeof e.fontWeight === 'string' && e.fontWeight) ? e.fontWeight : 'bold';
    const a = (typeof e.fontFamily === 'string' && e.fontFamily) ? e.fontFamily : 'Nunito';
    const rawFs = (typeof e.fontSize !== 'boolean') ? Number(e.fontSize) : NaN;
    const fs = (Number.isFinite(rawFs) && rawFs > 0) ? rawFs : 16;
    ctx.save();
    try {
        ctx.font = `${t} ${o} ${fs}px '${a}', sans-serif`;
        const i = String(e.text ?? '').split('\n');
        let r = 0;
        i.forEach(line => { const m = ctx.measureText(line); if (m.width > r) r = m.width; });
        let extraW = 30;
        if (e.icon && e.icon !== 'none') extraW += fs * 1.2 + 10;
        e.width = r + extraW;
        const numLines = i.length || 1;
        e.height = numLines * (fs * 1.4) + 16;
    } finally {
        ctx.restore();
    }
}
function updateTextListDimensions(e) {
    if (!e || e.type !== 'textList' || !ctx) return;
    const t = (typeof e.fontStyle === 'string' && e.fontStyle) ? e.fontStyle : 'normal';
    const o = (typeof e.fontWeight === 'string' && e.fontWeight) ? e.fontWeight : 'bold';
    const a = (typeof e.fontFamily === 'string' && e.fontFamily) ? e.fontFamily : 'Nunito';
    const L = getTextListLayout(e);
    const listItems = Array.isArray(e.items) ? e.items : [];
    const titleStr = (e.title != null && e.title !== '') ? String(e.title) : '';
    ctx.save();
    try {
        let maxW = 0;
        if (titleStr) {
            ctx.font = `bold ${L.fontSize * 1.2}px '${a}', sans-serif`;
            const titleW = ctx.measureText(titleStr).width;
            let badgeW = 0;
            if (listItems.length > 0) {
                ctx.font = `bold ${Math.max(10, Math.round(L.fontSize * 0.78))}px '${a}', sans-serif`;
                badgeW = ctx.measureText(`${listItems.filter(it => it && typeof it === 'object' && it.completed).length}/${listItems.length}`).width + 12;
            }
            maxW = Math.max(maxW, titleW + badgeW);
        }

        ctx.font = `${t} ${o} ${L.fontSize}px '${a}', sans-serif`;
        const rowLeadW = L.handleSize + L.checkboxGap + L.checkboxSize + L.deleteGap + L.deleteSize + L.textGap;
        listItems.forEach(item => {
            if (!item || typeof item !== 'object') return;
            const m = ctx.measureText(item.text == null ? '' : String(item.text));
            const safeIndent = Number.isFinite(Number(item.indent)) ? Number(item.indent) : 0;
            const indentOffset = safeIndent * L.indentSize;
            const totalW = m.width + indentOffset + rowLeadW;
            if (totalW > maxW) maxW = totalW;
        });

        e.width = Math.max(168, Math.ceil(maxW + L.padding * 2));
        e.height = Math.max(1, listItems.length) * L.rowH + L.padding * 2 + L.titleH;
        delete e._cachedBox;
        e._isDirty = true;
    } finally {
        ctx.restore();
    }
}

function syncTextListProperty(item) {
    if (!item || item.type !== 'textList') return;
    let lines = [];
    if (item.title != null && item.title !== '') {
        lines.push(`# ${String(item.title)}`);
    }
    (Array.isArray(item.items) ? item.items : []).forEach(it => {
        if (!it || typeof it !== 'object') return;
        const safeIndent = Math.max(0, Math.min(20, Math.floor(Number(it.indent) || 0)));
        const indentStr = "-".repeat(safeIndent);
        lines.push(`${indentStr}${it.text == null ? '' : String(it.text)}`);
    });
    item.text = lines.join('\n');
}
function updateSelectionToolbar() {
    const isBoxOrCircle = selectedItems.some(item => item.type === 'box' || item.type === 'circle');
    const isAllBoxes = selectedItems.length > 0 && selectedItems.every(item => item.type === 'box');
    const isConnector = selectedItems.length === 1 && selectedItems[0].type === 'connector';
    const isLink = selectedItems.length === 1 && selectedItems[0].type === 'link';
    const isComment = selectedItems.length === 1 && selectedItems[0].type === 'comment';
    const isTextList = selectedItems.length === 1 && selectedItems[0].type === 'textList';
    const isTextOrComment = selectedItems.length === 1 && (selectedItems[0].type === 'text' || selectedItems[0].type === 'comment');
    const isTextOrCommentOrList = isTextOrComment || isTextList;
    const isGrid = selectedItems.length === 1 && selectedItems[0].type === 'grid';
    const isMeasure = selectedItems.length === 1 && selectedItems[0].type === 'measure';
    const canHaveColor = selectedItems.length === 1 && COLORABLE_ITEM_TYPES.includes(selectedItems[0].type);
    const isMultiple = selectedItems.length > 1;
    const isGroup = selectedItems.length === 1 && selectedItems[0].type === 'group';

    const hasToolbarItems = selectedItems.some(item => item.type !== 'reroute');

    if (selectedItems.length > 0 && hasToolbarItems) {
        selectionToolbar.style.display = (activeQuickAddList || activeInlineListEdit) ? 'none' : 'flex';
        textToolsContainer.style.display = isTextOrCommentOrList ? 'flex' : 'none';
        if (textlistToolsContainer) {
            textlistToolsContainer.style.display = isTextList ? 'flex' : 'none';
            if (isTextList) {
                const listItem = selectedItems[0];
                const listRows = Array.isArray(listItem.items) ? listItem.items : [];
                const doneCount = listRows.filter(r => r && r.completed).length;
                const allDone = listRows.length > 0 && doneCount === listRows.length;
                const setDisabled = (id, flag) => {
                    const el = document.getElementById(id);
                    if (el) el.setAttribute('aria-disabled', flag ? 'true' : 'false');
                };
                setDisabled('list-add-item-btn', !!listItem.isPinned);
                setDisabled('list-edit-bulk-btn', !!listItem.isPinned);
                setDisabled('list-toggle-all-btn', listRows.length === 0);
                setDisabled('list-clear-done-btn', doneCount === 0);
                setDisabled('list-sort-pending-btn', listRows.length < 2);
                const toggleBtn = document.getElementById('list-toggle-all-btn');
                if (toggleBtn) {
                    const nextTip = allDone ? 'Uncheck all' : 'Check all';
                    toggleBtn.title = nextTip;
                    toggleBtn.setAttribute('aria-label', nextTip);
                }
            }
        }
        iconToolsContainer.style.display = isComment ? 'flex' : 'none';
        linkToolsContainer.style.display = isLink ? 'flex' : 'none';
        gridToolsContainer.style.display = isGrid ? 'flex' : 'none';
        if (connectorToolsContainer) {
            connectorToolsContainer.style.display = isConnector ? 'flex' : 'none';
            if (isConnector) {
                const conn = selectedItems[0];
                if (connectorLabelInput && document.activeElement !== connectorLabelInput) {
                    connectorLabelInput.value = conn.label || '';
                }
                if (connectorArrowBtn) {
                    const arrowMode = conn.arrow || 'end';
                    const iconEl = connectorArrowBtn.querySelector('iconify-icon');
                    if (arrowMode === 'both') {
                        if (iconEl) iconEl.setAttribute('icon', 'lucide:move-horizontal');
                        connectorArrowBtn.title = 'Arrow style: Both';
                    } else if (arrowMode === 'none') {
                        if (iconEl) iconEl.setAttribute('icon', 'lucide:minus');
                        connectorArrowBtn.title = 'Arrow style: Line';
                    } else {
                        if (iconEl) iconEl.setAttribute('icon', 'lucide:move-right');
                        connectorArrowBtn.title = 'Arrow style: End';
                    }
                }
            }
        }
        if (boxShapeContainer) {
            boxShapeContainer.style.display = isAllBoxes ? 'flex' : 'none';
            if (isAllBoxes) {
                const activeShape = selectedItems[0].shape || 'rect';
                boxShapeContainer.querySelectorAll('[data-box-shape]').forEach(btn => {
                    btn.classList.toggle('active', btn.dataset.boxShape === activeShape);
                });
            }
        }
        if (isGrid) {
            const g = selectedItems[0];
            if (gridRowsInput && document.activeElement !== gridRowsInput) {
                gridRowsInput.value = g.rows || 1;
            }
            if (gridColsInput && document.activeElement !== gridColsInput) {
                gridColsInput.value = g.cols || 1;
            }
        }
        measureToolsContainer.style.display = isMeasure ? 'flex' : 'none';
        itemColorToolContainer.style.display = canHaveColor ? 'flex' : 'none';
        
        const isVideo = selectedItems.length === 1 && selectedItems[0].type === 'video';
        const isImage = selectedItems.length === 1 && selectedItems[0].type === 'image';
        if (videoToolsContainer) videoToolsContainer.style.display = isVideo ? 'flex' : 'none';
        if (imageCaptionContainer) {
            imageCaptionContainer.style.display = isImage ? 'flex' : 'none';
            if (isImage && imageCaptionInput && document.activeElement !== imageCaptionInput) {
                imageCaptionInput.value = selectedItems[0].caption || '';
            }
        }
        if (isVideo && selectedItems[0].video) {
            const item = selectedItems[0];
            const playPauseIcon = videoPlayPauseBtn.querySelector('iconify-icon');
            const muteIcon = videoMuteBtn.querySelector('iconify-icon');
            if (playPauseIcon) playPauseIcon.setAttribute('icon', item.video.paused ? 'lucide:play' : 'lucide:pause');
            if (muteIcon) muteIcon.setAttribute('icon', item.video.muted ? 'lucide:volume-x' : 'lucide:volume-2');
        }

        if (isTextOrCommentOrList) {
            const e = selectedItems[0];
            fontFamilySelect.value = e.fontFamily || 'Nunito';
            [textAlignLeftBtn, textAlignCenterBtn, textAlignRightBtn].forEach(el => {
                if (!el) return;
                el.classList.remove('active');
                el.style.display = 'flex';
            });
            if (e.textAlign === 'right' && textAlignRightBtn) textAlignRightBtn.classList.add('active');
            else if (e.textAlign === 'center' && textAlignCenterBtn) textAlignCenterBtn.classList.add('active');
            else if (textAlignLeftBtn) textAlignLeftBtn.classList.add('active');
            textStyleBoldBtn.classList.toggle('active', e.fontWeight === 'bold');
            textStyleItalicBtn.classList.toggle('active', e.fontStyle === 'italic');
            textStyleBoldBtn.style.display = (isTextList || selectedItems[0].type === 'text') ? 'none' : 'flex';
            textStyleItalicBtn.style.display = (isTextList || selectedItems[0].type === 'text') ? 'none' : 'flex';
        }
        if (canHaveColor) {
            itemColorPicker.value = selectedItems[0].color || accentColor;
            if (selectedItems[0].type === 'text') {
                if (noteBgColorWrapper) noteBgColorWrapper.style.display = 'flex';
                noteBgColorInput.value = selectedItems[0].bgColor || '#ffffff';
            } else {
                if (noteBgColorWrapper) noteBgColorWrapper.style.display = 'none';
            }
        }

        toggleBoxStyleBtn.style.display = isBoxOrCircle ? 'flex' : 'none';
        scaleBtn.style.display = (selectedItems.length > 0 && !isComment && !isLink && !isTextList) ? 'flex' : 'none';
        rotateBtn.style.display = (selectedItems.length > 0 && !isTextList) ? 'flex' : 'none';
        resetTransformBtn.style.display = (selectedItems.length > 0 && !isTextList) ? 'flex' : 'none';
        flipHorizontalBtn.style.display = (selectedItems.length > 0 && !isComment && !isLink && !isTextList) ? 'flex' : 'none';
        flipVerticalBtn.style.display = (selectedItems.length > 0 && !isComment && !isLink && !isTextList) ? 'flex' : 'none';
        pinBtn.style.display = (selectedItems.length > 0) ? 'flex' : 'none';
        bringFrontBtn.style.display = (selectedItems.length > 0) ? 'flex' : 'none';
        sendBackBtn.style.display = (selectedItems.length > 0) ? 'flex' : 'none';
        groupBtn.style.display = isMultiple ? 'flex' : 'none';
        groupOrderedBtn.style.display = isMultiple ? 'flex' : 'none';
        connectBtn.style.display = (selectedItems.length === 1 && !['connector', 'stroke', 'measure'].includes(selectedItems[0].type)) ? 'flex' : 'none';
        ungroupBtn.style.display = isGroup ? 'flex' : 'none';

        scaleBtn.classList.toggle('active', activeGizmo === 'scale');
        rotateBtn.classList.toggle('active', activeGizmo === 'rotate');
        pinBtn.classList.toggle('pinned', selectedItems.every(e => e.isPinned));

        const countBadge = document.getElementById('selection-count-badge');
        if (countBadge) {
            countBadge.style.display = selectedItems.length > 1 ? 'inline-flex' : 'none';
            countBadge.textContent = String(selectedItems.length);
        }
        if (duplicateSelectionBtn) duplicateSelectionBtn.style.display = selectedItems.length > 0 ? 'flex' : 'none';
        if (exportSelectionPngBtn) exportSelectionPngBtn.style.display = selectedItems.length > 0 ? 'flex' : 'none';

        const selRegenBtn = document.getElementById('sel-ai-regenerate-btn');
        if (selRegenBtn) {
            let canRegen = false;
            if (selectedItems.length === 1 && selectedItems[0].type === 'image') {
                const img = selectedItems[0];
                if (img.genSourceNodeId || (img.genMeta && (img.genMeta.prompt || img.genMeta.tool))) {
                    canRegen = true;
                } else if (Array.isArray(items)) {
                    canRegen = items.some(c =>
                        c && c.type === 'connector' &&
                        (c.targetId === img.id || c.sourceId === img.id) &&
                        items.some(n => n && (n.id === c.sourceId || n.id === c.targetId) && n.type === 'genNode')
                    );
                }
            }
            selRegenBtn.style.display = canRegen ? 'flex' : 'none';
        }

        const isGenNode = selectedItems.length === 1 && selectedItems[0].type === 'genNode';
        const isMoodtone = selectedItems.length === 1 && selectedItems[0].type === 'moodtone';
        if (isGenNode || isMoodtone || isConnector) {
            toggleBoxStyleBtn.style.display = 'none';
            if (boxShapeContainer) boxShapeContainer.style.display = 'none';
            if (textlistToolsContainer) textlistToolsContainer.style.display = 'none';
            scaleBtn.style.display = 'none';
            rotateBtn.style.display = 'none';
            resetTransformBtn.style.display = 'none';
            flipHorizontalBtn.style.display = 'none';
            flipVerticalBtn.style.display = 'none';
            bringFrontBtn.style.display = isMoodtone ? 'flex' : 'none';
            sendBackBtn.style.display = isMoodtone ? 'flex' : 'none';
            connectBtn.style.display = isMoodtone ? 'flex' : 'none';
            groupBtn.style.display = 'none';
            groupOrderedBtn.style.display = 'none';
            ungroupBtn.style.display = 'none';
            if (exportSelectionPngBtn) exportSelectionPngBtn.style.display = isMoodtone ? 'flex' : 'none';
            if (selRegenBtn) selRegenBtn.style.display = 'none';
            pinBtn.style.display = isConnector ? 'none' : 'flex';
            if (duplicateSelectionBtn) duplicateSelectionBtn.style.display = isConnector ? 'none' : 'flex';
            const delBtn = document.getElementById('delete-selection-btn');
            if (delBtn) delBtn.style.display = 'flex';
        }

        // Ensure position is updated when toolbar is shown
        updateToolbarPosition();
    } else {
        selectionToolbar.style.display = 'none';
        const countBadge = document.getElementById('selection-count-badge');
        if (countBadge) countBadge.style.display = 'none';
        if (duplicateSelectionBtn) duplicateSelectionBtn.style.display = 'none';
        if (exportSelectionPngBtn) exportSelectionPngBtn.style.display = 'none';
        itemColorToolContainer.style.display = 'none';
        textToolsContainer.style.display = 'none';
        if (textlistToolsContainer) textlistToolsContainer.style.display = 'none';
        gridToolsContainer.style.display = 'none';
        if (connectorToolsContainer) connectorToolsContainer.style.display = 'none';
        if (boxShapeContainer) boxShapeContainer.style.display = 'none';
        measureToolsContainer.style.display = 'none';
        iconToolsContainer.style.display = 'none';
        if (videoToolsContainer) videoToolsContainer.style.display = 'none';
        linkToolsContainer.style.display = 'none';
        if (imageCaptionContainer) imageCaptionContainer.style.display = 'none';
        activeGizmo = null
    }
}

editLinkBtn.onclick = () => {
    if (selectedItems.length === 1 && selectedItems[0].type === 'link') {
        showLinkInputModal(0, 0, selectedItems[0]);
    }
};

function openSafeUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return;
    try {
        const parsed = new URL(rawUrl.trim(), window.location.href);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            window.open(parsed.href, '_blank', 'noopener,noreferrer');
        } else {
            showToast('Blocked unsafe link protocol.', 'error');
        }
    } catch (_) {
        showToast('Invalid URL.', 'error');
    }
}

openLinkBtn.onclick = () => {
    if (selectedItems.length === 1 && selectedItems[0].type === 'link') {
        openSafeUrl(selectedItems[0].url);
    }
};

function updateToolbarPosition() {
    if (selectedItems.length > 0) {
        const e = getCollectiveBoundingBox(selectedItems),
            // Use the bottom of the bounding box for "under" alignment
            t = worldToScreen({ x: e.x + e.width / 2, y: e.y + e.height });

        const margin = 12;
        const rect = selectionToolbar.getBoundingClientRect();
        const tbWidth = rect.width || selectionToolbar.offsetWidth || 300;
        const tbHeight = rect.height || selectionToolbar.offsetHeight || 44;

        let posX = t.x;
        const halfW = tbWidth / 2;
        if (tbWidth >= window.innerWidth - 2 * margin) {
            posX = window.innerWidth / 2;
        } else if (posX - halfW < margin) {
            posX = margin + halfW;
        } else if (posX + halfW > window.innerWidth - margin) {
            posX = window.innerWidth - margin - halfW;
        }

        let posY = t.y;
        if (selectedItems.length === 1 && selectedItems[0] && selectedItems[0].type === 'textList' && !selectedItems[0].isPinned && !activeQuickAddList) {
            posY += 36;
        }
        if (posY + 10 < margin) {
            posY = margin - 10;
        } else if (posY + 10 + tbHeight > window.innerHeight - margin) {
            posY = window.innerHeight - margin - tbHeight - 10;
        }

        selectionToolbar.style.left = `${posX}px`;
        selectionToolbar.style.top = `${posY}px`;
    }
}
function editText(e) {
    if (!e) return;
    if (activeQuickAddList) closeTextListQuickAdd({ restoreToolbar: false, commitTitle: true });
    if (activeInlineListEdit) finishTextListInlineEdit(false);
    if (e.type === 'text') {
        currentlyEditingText = e;
        e.isHidden = true;
        noteEditorOverlay.style.display = 'flex';
        noteBodyInput.style.height = 'auto';
        setTimeout(() => {
            noteBodyInput.style.height = noteBodyInput.scrollHeight + 'px';
            noteBodyInput.focus();
            noteBodyInput.setSelectionRange(noteBodyInput.value.length, noteBodyInput.value.length);
        }, 10);
        const resolved = (e.ganttLink && typeof e.ganttLink === 'object') ? _resolveGanttLinkDisplay(e) : null;
        const rawTitle = resolved ? resolved.title : e.title;
        noteTitleInput.value = _coerceNoteStr(rawTitle);
        const rawBody = resolved ? resolved.text : e.text;
        const safeBody = _coerceNoteStr(rawBody);
        noteBodyInput.value = safeBody === 'Write your note here...' ? '' : safeBody;
        noteTitleInput.focus();
        return;
    }
    if (e.type === 'box' || e.type === 'circle') {
        currentlyEditingText = e;
        hoveredFlowNode = null;
        isPointerOnFlowOverlay = false;
        syncFlowNodeOverlay();
        const center = worldToScreen({ x: e.x + e.width / 2, y: e.y + e.height / 2 });
        const zoom = cameraZoom || 1;
        const widthFactor = e.shape === 'diamond' ? 0.68 : (e.type === 'circle' ? 0.76 : 0.86);
        const editorW = Math.max(96, Math.abs(e.width * zoom) * widthFactor);
        const isFilled = !e.style || e.style === 'fill';
        const textColor = isFilled
            ? getDarkMineralInk(e.color || accentColor)
            : getDarkMineralInk(canvasBackgroundColor);
        Object.assign(textEditor.style, {
            display: 'block',
            left: `${center.x}px`,
            top: `${center.y}px`,
            width: `${editorW}px`,
            height: 'auto',
            transform: `translate(-50%, -50%) rotate(${e.rotation || 0}rad)`,
            transformOrigin: 'center center',
            color: textColor,
            backgroundColor: 'transparent',
            borderRadius: '0px',
            padding: '4px 6px',
            fontSize: `${(e.fontSize || 15) * zoom}px`,
            fontFamily: e.fontFamily || 'Nunito',
            textAlign: 'center',
            fontWeight: e.fontWeight || 'bold',
            fontStyle: e.fontStyle || 'normal',
            lineHeight: '1.3'
        });
        textEditor.placeholder = 'Label...';
        textEditor.value = e.text == null ? '' : String(e.text);
        textEditor.focus();
        textEditor.select();
        autoResizeTextEditor();
        selectedItems = [];
        updateSelectionToolbar();
        updateLeftBarState();
        requestUpdate();
        return;
    }
    currentlyEditingText = e;
    e.isHidden = !0;
    const safeX = Number.isFinite(Number(e.x)) ? Number(e.x) : 0;
    const safeY = Number.isFinite(Number(e.y)) ? Number(e.y) : 0;
    const safeW = Number.isFinite(Number(e.width)) ? Number(e.width) : 0;
    const safeRot = (typeof e.rotation !== 'boolean' && Number.isFinite(Number(e.rotation))) ? Number(e.rotation) : 0;
    const rawFs = (typeof e.fontSize !== 'boolean') ? Number(e.fontSize) : NaN;
    const safeFs = (Number.isFinite(rawFs) && rawFs > 0) ? rawFs : 16;
    const safeColor = (typeof e.color === 'string' && e.color) ? e.color : accentColor;
    const t = worldToScreen({ x: safeX, y: safeY }), o = Math.max(Math.abs(safeW * cameraZoom), 150);
    let paddingWidthAdjust = e.type === 'comment' ? 30 * cameraZoom : 0;
    if (e.type === 'comment' && e.icon && e.icon !== 'none') {
        paddingWidthAdjust += safeFs * 1.2 * cameraZoom + 10;
    }
    Object.assign(textEditor.style, { display: 'block', left: `${t.x}px`, top: `${t.y}px`, width: `${o}px`, height: 'auto', transform: `rotate(${safeRot}rad)`, transformOrigin: 'top left', color: e.type === 'comment' ? (getLuminance(safeColor) > 0.5 ? '#111' : '#fff') : safeColor, backgroundColor: e.type === 'comment' ? safeColor : hexToRgba(safeColor, .1), borderRadius: '0px', padding: e.type === 'comment' ? '8px 15px' : '0px', paddingLeft: e.type === 'comment' && e.icon && e.icon !== 'none' ? `${safeFs * 1.2 * cameraZoom + 20}px` : (e.type === 'comment' ? '15px' : '0px'), fontSize: `${safeFs * cameraZoom}px`, fontFamily: (typeof e.fontFamily === 'string' && e.fontFamily) ? e.fontFamily : 'Nunito', textAlign: (typeof e.textAlign === 'string' && e.textAlign) ? e.textAlign : 'center', fontWeight: (typeof e.fontWeight === 'string' && e.fontWeight) ? e.fontWeight : 'bold', fontStyle: (typeof e.fontStyle === 'string' && e.fontStyle) ? e.fontStyle : 'normal', lineHeight: e.type === 'comment' ? '1.4' : 'normal' });
    const rawEditVal = e.text == null ? '' : String(e.text);
    textEditor.value = rawEditVal === "Type..." || rawEditVal === "Note..." ? "" : rawEditVal;
    textEditor.focus();
    autoResizeTextEditor();
    selectedItems = [];
    updateSelectionToolbar();
    updateToolbarPosition();
    updateLeftBarState()
}

function cancelNoteEditing() {
    if (currentlyEditingText) {
        currentlyEditingText.isHidden = false;
        if (_coerceNoteStr(currentlyEditingText.text).trim() === '' && _coerceNoteStr(currentlyEditingText.title).trim() === '') {
            // Remove if empty new note
            items = items.filter(i => i.id !== currentlyEditingText.id);
        }
        currentlyEditingText = null;
    }
    noteEditorOverlay.style.display = 'none';
    if (noteTitleInput && document.activeElement === noteTitleInput) noteTitleInput.blur();
    if (noteBodyInput && document.activeElement === noteBodyInput) noteBodyInput.blur();
    requestUpdate();
}

function finishNoteEditing() {
    if (currentlyEditingText) {
        currentlyEditingText.title = noteTitleInput.value.trim();
        currentlyEditingText.text = noteBodyInput.value.trim() || 'No content';
        currentlyEditingText.isHidden = false;

        updateNoteDimensions(currentlyEditingText);

        saveStateForUndo();
        selectedItems = [currentlyEditingText];
        currentlyEditingText = null;
    }
    noteEditorOverlay.style.display = 'none';
    updateSelectionToolbar();
    if (noteTitleInput && document.activeElement === noteTitleInput) noteTitleInput.blur();
    if (noteBodyInput && document.activeElement === noteBodyInput) noteBodyInput.blur();
    requestUpdate();
}

function updateNoteDimensions(item) {
    if (!item || item.type !== 'text') return;
    // Preserve generous vertical safety margin (+50 over necessaryHeight = +100 over content, min 120)
    normalizeTextNoteDimensions(item, { preserveLargerHeight: false, padding: 50 });
}
let finishingTextEdit = false;
function finishEditingText() {
    if (finishingTextEdit) return;
    finishingTextEdit = true;
    try {
        if (currentlyEditingText) {
            if (currentlyEditingText.type === 'text') {
                finishNoteEditing();
                return;
            }
            const e = currentlyEditingText;
            if (e.type === 'box' || e.type === 'circle') {
                e.text = textEditor.value.trim();
            } else {
                e.text = textEditor.value.trim() || (e.type === 'comment' ? "Note..." : "Type...");
            }
            if (e.type === 'comment') {
                updateCommentDimensions(e);
            } else if (e.type === 'textList') {
                const lines = textEditor.value.split('\n');
                let listItems = [];
                let title = "";
                const oldItems = Array.isArray(currentlyEditingText.items) ? currentlyEditingText.items : [];
                lines.forEach((line, idx) => {
                    if (idx === 0 && line.startsWith('# ')) {
                        title = line.substring(2).trim();
                    } else if (line.trim() !== "") {
                        const indentMatch = line.match(/^(-+)/);
                        const indentStr = indentMatch ? indentMatch[0] : "";
                        const indent = indentStr.length;
                        const text = line.substring(indentStr.length).trim();
                        const oldItem = oldItems.find(oi => oi && typeof oi === 'object' && String(oi.text ?? '') === text);
                        listItems.push({ text: text, completed: oldItem ? Boolean(oldItem.completed) : false, indent: indent });
                    }
                });
                if (listItems.length === 0 && !title) listItems.push({ text: "Item 1", completed: false, indent: 0 });
                currentlyEditingText.items = listItems;
                currentlyEditingText.title = title;
                updateTextListDimensions(currentlyEditingText);
            } else if (e.type !== 'box' && e.type !== 'circle') {
                const t = e.fontStyle || 'normal', o = e.fontWeight || 'bold', a = e.fontFamily || 'Nunito';
                ctx.font = `${t} ${o} ${e.fontSize}px '${a}', sans-serif`;
                const i = textEditor.value.split('\n');
                let r = 0;
                i.forEach(line => { const measured = ctx.measureText(line); if (measured.width > r) r = measured.width });
                e.width = r + 20;
                e.height = textEditor.scrollHeight / cameraZoom;
            }
            currentlyEditingText.isHidden = false;
            selectedItems = [currentlyEditingText];
            saveStateForUndo();
            currentlyEditingText = null;
        }
        textEditor.style.display = 'none';
        textEditor.style.padding = '0';
        textEditor.style.lineHeight = 'normal';
        textEditor.style.transform = '';
        textEditor.style.transformOrigin = 'top left';
        textEditor.placeholder = '';
        updateSelectionToolbar();
        if (document.activeElement === textEditor) textEditor.blur();
    } finally {
        if (currentlyEditingText && currentlyEditingText.type !== 'text') {
            currentlyEditingText.isHidden = false;
            currentlyEditingText = null;
            if (textEditor) textEditor.style.display = 'none';
        }
        finishingTextEdit = false;
    }
}
function autoResizeTextEditor() { textEditor.style.height = 'auto'; textEditor.style.height = textEditor.scrollHeight + 'px' }
function syncActiveMoodboard() {
    const currentProject = projects.find(p => p.id === activeProjectId);
    if (!currentProject || currentProject.type !== 'moodinfinite' || !currentProject.data) return;
    currentProject.data.items = items;
    currentProject.data.cameraOffset = cameraOffset;
    currentProject.data.cameraZoom = cameraZoom;
    currentProject.data.historyStack = historyStack;
    currentProject.data.historyIndex = historyIndex;
    currentProject.data.canvasBackgroundColor = canvasBackgroundColor;
    currentProject.data.accentColor = accentColor;
    currentProject.data.gridColor = gridColor;
    currentProject.data.showGrid = showGrid;
    currentProject.data.snapToGrid = snapToGrid;
    currentProject.data.showDropShadow = showDropShadow;
    currentProject.data.gridSize = gridSize;
    currentProject.data.gridOpacity = gridOpacity;
}

function saveStateForUndo() {
    if (!Array.isArray(historyStack)) {
        historyStack = [];
        historyIndex = -1;
    }
    if (typeof historyIndex !== 'number' || !Number.isFinite(historyIndex)) {
        historyIndex = historyStack.length - 1;
    }
    items.forEach(i => { i._isDirty = true; });
    const e = JSON.stringify(items, historyReplacer);
    if (historyIndex < historyStack.length - 1) { historyStack = historyStack.slice(0, historyIndex + 1); }
    if (historyStack.length > 0 && historyStack[historyStack.length - 1] === e) return;
    historyStack.push(e);
    historyIndex++;
    if (historyStack.length > HISTORY_LIMIT) { historyStack.shift(); historyIndex--; }
    syncActiveMoodboard();
    scheduleAutoSave();
    requestUpdate();
    syncGenMetaSearchVisibility();
}
function loadStateFromHistory(e) {
    const t = JSON.parse(e);
    selectedItems = [];
    updateSelectionToolbar();
    updateLeftBarState();
    const o = arr => {
        if (!Array.isArray(arr)) return [];
        return arr.map(e => {
            if (!e || typeof e !== 'object') return e;
            const t = { ...(e.scaleX !== void 0 ? {} : { scaleX: 1, scaleY: 1 }), ...e };
            delete t._cachedBox;
            delete t.isHidden;
            t._isDirty = true;
            if (t.type === 'image') {
                const img = new Image();
                img.onload = () => requestUpdate();
                if (t.imageId && globalImageCache[t.imageId]) {
                    img.src = globalImageCache[t.imageId];
                } else if (t.imgSrc && _isSafeInlineImageDataUrl(t.imgSrc)) {
                    img.src = t.imgSrc;
                }
                t.img = img;
                sanitizeStoredGenMeta(t);
            } else if (t.type === 'video') {
                const video = document.createElement('video');
                video.loop = true;
                const muted = t.isMuted !== false;
                video.muted = muted;
                t.isMuted = muted;
                video.playsInline = true;
                video.addEventListener('play', () => { registerVideoFrameCallback(video); });
                t.isPlaying = t.isPlaying !== false;
                t.video = video;
            } else if (t.type === 'link') {
                delete t.iconImage;
                delete t.iconLoading;
                delete t.iconError;
            } else if (t.type === 'grid' && t.cells) {
                restoreGridCells(t);
            } else if (t.type === 'moodtone' || t.type === 'genNode') {
                _normalizeHydratedNode(t);
            } else if (t.type === 'group') {
                t.items = Array.isArray(t.items) ? o(t.items) : [];
            }
            return t
        })
    };
    items = o(t);
    if (Array.isArray(historyStack) && historyIndex >= 0 && historyIndex < historyStack.length) {
        historyStack[historyIndex] = JSON.stringify(items, historyReplacer);
    }
    syncActiveMoodboard();
    requestUpdate();
    syncGenMetaSearchVisibility();
}

function updateUndoRedoButtonState() {
    const activeProject = projects.find(p => p.id === activeProjectId);
    const readOnly = Boolean(window.isShareReadOnly?.());
    const disabled = Boolean(readOnly || !activeProject || activeProject.type !== 'moodinfinite');
    const undoBtn = document.getElementById('undo-btn');
    const redoBtn = document.getElementById('redo-btn');
    if (undoBtn) {
        undoBtn.disabled = disabled;
        undoBtn.setAttribute('aria-disabled', disabled ? 'true' : 'false');
        undoBtn.hidden = readOnly;
    }
    if (redoBtn) {
        redoBtn.disabled = disabled;
        redoBtn.setAttribute('aria-disabled', disabled ? 'true' : 'false');
        redoBtn.hidden = readOnly;
    }
}
window.updateUndoRedoButtonState = updateUndoRedoButtonState;

function undoLastAction() {
    const activeProject = projects.find(p => p.id === activeProjectId);
    if (window.isShareReadOnly?.() || !activeProject || activeProject.type !== 'moodinfinite') return;
    if (!Array.isArray(historyStack)) return;
    const currentState = JSON.stringify(items, historyReplacer);
    if (historyIndex >= 0 && currentState !== historyStack[historyIndex]) {
        saveStateForUndo();
        if (historyIndex > 0) {
            historyIndex--;
            loadStateFromHistory(historyStack[historyIndex]);
        }
    } else {
        if (historyIndex > 0) {
            historyIndex--;
            loadStateFromHistory(historyStack[historyIndex]);
        }
    }
}
function redoLastAction() {
    const activeProject = projects.find(p => p.id === activeProjectId);
    if (window.isShareReadOnly?.() || !activeProject || activeProject.type !== 'moodinfinite') return;
    if (Array.isArray(historyStack) && historyIndex < historyStack.length - 1) { historyIndex++; const e = historyStack[historyIndex]; loadStateFromHistory(e); }
}
function groupSelectedItems() {
    if (selectedItems.length <= 1) return;

    const UNGROUPABLE_TYPES = new Set(['connector', 'reroute', 'moodtone', 'genNode']);
    const excluded = selectedItems.filter(item => item && UNGROUPABLE_TYPES.has(item.type));
    const groupable = selectedItems.filter(item => item && !UNGROUPABLE_TYPES.has(item.type));

    if (excluded.length > 0) {
        const hasInteractiveNode = excluded.some(item => item.type === 'moodtone' || item.type === 'genNode');
        if (groupable.length <= 1) {
            showToast(
                hasInteractiveNode
                    ? 'Interactive nodes (Moodtone / AI Generator) and connectors cannot be grouped.'
                    : 'Connectors and reroute points cannot be grouped.',
                'error'
            );
            return;
        }
        showToast(
            hasInteractiveNode
                ? 'Excluded interactive nodes and connectors from group.'
                : 'Excluded connectors and reroute points from group.',
            'info'
        );
    }

    // Instead of unpacking nested groups, we just add them as-is.
    const e = [...groupable];
    const t = getCollectiveBoundingBox(e),
    o = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'group', x: t.x, y: t.y, width: t.width, height: t.height, rotation: 0, isPinned: !1, opacity: 1, scaleX: 1, scaleY: 1, items: [] };

    e.forEach(item => {
        const clone = JSON.parse(JSON.stringify(item, storageReplacer));
        reattachImages(item, clone);
        if (typeof clone.x === 'number') clone.x -= o.x;
        if (typeof clone.y === 'number') clone.y -= o.y;
        if (clone.type === 'arrow' || clone.type === 'measure') {
            clone.startX -= o.x;
            clone.startY -= o.y;
            clone.endX -= o.x;
            clone.endY -= o.y;
        } else if (clone.type === 'stroke' && Array.isArray(clone.points)) {
            clone.points.forEach(pt => { if (pt && typeof pt === 'object') { pt.x -= o.x; pt.y -= o.y; } });
        }
        delete clone._cachedBox;
        clone._isDirty = true;
        o.items.push(clone);
    });
    const groupedIds = new Set(groupable.map(item => item.id));
    items = items.filter(item => !groupedIds.has(item.id));
    addItemToLayeredItems(o);
    selectedItems = [o];
    updateSelectionToolbar();
    updateLeftBarState();
    saveStateForUndo();
}


function groupOrderedItems() {
    if (selectedItems.length <= 1) return;
    const images = selectedItems.filter(item => item.type === 'image');
    if (images.length < 2) {
        showToast("Select at least 2 images to group ordered.", "error");
        return;
    }
    const rowThreshold = 50;
    images.sort((a, b) => {
        if (Math.abs(a.y - b.y) < rowThreshold) {
            return a.x - b.x;
        }
        return a.y - b.y;
    });
    images.forEach((item, index) => {
        item.label = (index + 1).toString().padStart(3, '0');
    });
    selectedItems = images;
    groupSelectedItems();
}

function ungroupSelectedItems() {
    const groups = selectedItems.filter(e => e.type === 'group');
    if (groups.length === 0) return;

    const newItems = [];
    const groupIds = new Set();

    groups.forEach(group => {
        groupIds.add(group.id);
        const gw = Number.isFinite(group.width) ? group.width : 0;
        const gh = Number.isFinite(group.height) ? group.height : 0;
        const a = (Number.isFinite(group.x) ? group.x : 0) + gw / 2;
        const i = (Number.isFinite(group.y) ? group.y : 0) + gh / 2;
        const r = Math.cos(group.rotation || 0);
        const s = Math.sin(group.rotation || 0);
        const gScaleX = group.scaleX || 1;
        const gScaleY = group.scaleY || 1;

        const transformPoint = (localX, localY) => {
            const cx = localX - gw / 2;
            const cy = localY - gh / 2;
            const scaledX = cx * gScaleX;
            const scaledY = cy * gScaleY;
            const rotX = scaledX * r - scaledY * s;
            const rotY = scaledX * s + scaledY * r;
            return { x: a + rotX, y: i + rotY };
        };

        (Array.isArray(group.items) ? group.items : []).forEach(child => {
            if (!child || typeof child !== 'object') return;
            const n = JSON.parse(JSON.stringify(child, storageReplacer));
            reattachImages(child, n);

            n.scaleX = (child.scaleX || 1) * gScaleX;
            n.scaleY = (child.scaleY || 1) * gScaleY;

            if (n.type === 'arrow' || n.type === 'measure') {
                const globalStart = transformPoint(child.startX || 0, child.startY || 0);
                const globalEnd = transformPoint(child.endX || 0, child.endY || 0);
                n.startX = globalStart.x;
                n.startY = globalStart.y;
                n.endX = globalEnd.x;
                n.endY = globalEnd.y;
            } else if (n.type === 'stroke' && Array.isArray(child.points)) {
                n.points = child.points.map(pt => (pt && typeof pt === 'object' ? transformPoint(pt.x || 0, pt.y || 0) : transformPoint(0, 0)));
            }

            const cw = Number.isFinite(child.width) ? child.width : 0;
            const ch = Number.isFinite(child.height) ? child.height : 0;
            const childX = Number.isFinite(child.x) ? child.x : 0;
            const childY = Number.isFinite(child.y) ? child.y : 0;
            const childLocalCenter = {
                x: childX + cw / 2,
                y: childY + ch / 2
            };
            const globalCenter = transformPoint(childLocalCenter.x, childLocalCenter.y);

            n.x = globalCenter.x - cw / 2;
            n.y = globalCenter.y - ch / 2;
            n.rotation = (child.rotation || 0) + (group.rotation || 0);
            delete n._cachedBox;
            n._isDirty = true;

            newItems.push(n);
        });
    });

    items = items.filter(e => !groupIds.has(e.id));
    newItems.forEach(n => addItemToLayeredItems(n));
    selectedItems = newItems;
    updateSelectionToolbar();
    updateLeftBarState();
    saveStateForUndo();
}
function paletteSupportsPreview(project) {
    return !!(project && (project.type === 'moodinfinite' || project.type === 'moodprompt' || project.type === 'storyflow' || project.type === 'moodgantt'));
}
function buildPaletteMenu() {
    palettePanel.innerHTML = '';

    colorPalettes.forEach((palette, index) => {
        const option = document.createElement('div');
        option.className = 'palette-option';
        option.setAttribute('role', 'button');
        option.tabIndex = 0;
        option.setAttribute('aria-label', `Palette ${index + 1}: background ${palette.bg}, accent ${palette.accent}, grid ${palette.grid}`);
        option.innerHTML = `<div class="palette-color" style="background-color: ${palette.bg}"></div><div class="palette-color" style="background-color: ${palette.accent}"></div><div class="palette-color" style="background-color: ${palette.grid}"></div>`;
        option.addEventListener('mouseenter', () => {
            const activeProject = projects.find(p => p.id === activeProjectId);
            if (paletteSupportsPreview(activeProject)) {
                canvasBackgroundColor = palette.bg;
                accentColor = palette.accent;
                gridColor = palette.grid;
                updateUIColors();
            }
        });

        option.addEventListener('mouseleave', () => {
            const activeProject = projects.find(p => p.id === activeProjectId);
            if (paletteSupportsPreview(activeProject)) {
                canvasBackgroundColor = activeProject.data.canvasBackgroundColor || '#121110';
                accentColor = activeProject.data.accentColor || '#D4A359';
                gridColor = activeProject.data.gridColor || '#F4F1EA';
                updateUIColors();
            }
        });

        option.addEventListener('click', () => {
            const activeProject = projects.find(p => p.id === activeProjectId);
            if (paletteSupportsPreview(activeProject)) {
                activeProject.data.canvasBackgroundColor = palette.bg;
                activeProject.data.accentColor = palette.accent;
                activeProject.data.gridColor = palette.grid;
                canvasBackgroundColor = palette.bg;
                accentColor = palette.accent;
                gridColor = palette.grid;
                scheduleAutoSave();
                updateUIColors();
            }
            closePalettePopup(true);
        });
        option.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            e.stopPropagation();
            option.click();
        });
        palettePanel.appendChild(option);
    });

    const separator = document.createElement('div');
    separator.style.borderTop = '1px solid var(--border-color)';
    separator.style.margin = '4px 0';
    palettePanel.appendChild(separator);

    const setDefaultBtn = document.createElement('button');
    setDefaultBtn.className = 'set-default-btn';
    setDefaultBtn.innerHTML = `<iconify-icon icon="lucide:save" width="14" height="14"></iconify-icon> Set current as default`;
    setDefaultBtn.onclick = (e) => {
        e.stopPropagation();
        saveDefaultTheme();
        closePalettePopup(true);
    };
    palettePanel.appendChild(setDefaultBtn);
}
function buildNewBoardMenu() {
    if (!newBoardPanel) return;
    newBoardPanel.innerHTML = '';

    const emptyBtn = document.createElement('button');
    emptyBtn.type = 'button';
    emptyBtn.className = 'new-board-empty-btn';
    emptyBtn.setAttribute('role', 'menuitem');
    emptyBtn.dataset.boardTemplate = '';
    emptyBtn.innerHTML = `<iconify-icon icon="lucide:file-plus-2" width="14" height="14" aria-hidden="true"></iconify-icon><span>Empty Board</span>`;
    emptyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeNewBoardPanel(false);
        createNewMoodinfiniteBoard('');
    });
    newBoardPanel.appendChild(emptyBtn);

    const separator = document.createElement('hr');
    separator.className = 'new-board-separator';
    newBoardPanel.appendChild(separator);

    CANVAS_TEMPLATES.forEach((tpl) => {
        const option = document.createElement('button');
        option.type = 'button';
        option.className = 'new-board-option';
        option.setAttribute('role', 'menuitem');
        option.dataset.boardTemplate = tpl.id;
        option.innerHTML = `<span class="new-board-option-swatch" aria-hidden="true"><iconify-icon icon="${tpl.icon}" width="14" height="14"></iconify-icon></span><span>${tpl.label}</span>`;
        option.addEventListener('click', (e) => {
            e.stopPropagation();
            closeNewBoardPanel(false);
            createNewMoodinfiniteBoard(tpl.id);
        });
        newBoardPanel.appendChild(option);
    });

    if (!newBoardPanel._keyboardBound) {
        newBoardPanel._keyboardBound = true;
        newBoardPanel.addEventListener('keydown', (e) => {
            const menuItems = Array.from(newBoardPanel.querySelectorAll('[role="menuitem"]')).filter(el => !el.disabled);
            if (!menuItems.length) return;
            if (e.key === 'Tab') {
                closeNewBoardPanel(false);
                return;
            }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            const currentIdx = menuItems.indexOf(document.activeElement);
            let nextIdx = 0;
            if (e.key === 'Home') {
                nextIdx = 0;
            } else if (e.key === 'End') {
                nextIdx = menuItems.length - 1;
            } else if (e.key === 'ArrowDown') {
                nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % menuItems.length;
            } else if (e.key === 'ArrowUp') {
                nextIdx = currentIdx <= 0 ? menuItems.length - 1 : currentIdx - 1;
            }
            menuItems[nextIdx].focus();
        });
    }
}
function showToast(e, t = 'success') {
    if (!showNotifications) return;
    const o = document.getElementById('toast-container');
    if (!o) return;
    const a = document.createElement('div');
    a.className = `toast-notification ${t}`;
    if (t === 'success') {
        a.innerHTML = `<iconify-icon icon="lucide:check-circle" width="20" height="20" class="icon"></iconify-icon>`;
    } else if (t === 'error') {
        a.innerHTML = `<iconify-icon icon="lucide:alert-circle" width="20" height="20" class="icon"></iconify-icon>`;
    }
    const span = document.createElement('span');
    span.textContent = String(e ?? '');
    a.appendChild(span);
    o.appendChild(a);
    setTimeout(() => { a.remove(); }, 3000);
}

let lastTap = 0, lastTapPos = null, longPressTimer = null, isPinching = false, initialPinchDistance = null, lastPinchCenter = null, initialCameraZoomOnPinch = 1;
function onTouchStart(e) {
    e.preventDefault(); clearTimeout(longPressTimer);
    if (window.isShareReadOnly()) {
        if (e.touches.length === 1 && !isPinching) {
            const ne = normalizeTouchEvent(e);
            window.__shareTouchStart = { x: ne.clientX, y: ne.clientY, moved: false };
            beginCanvasPan(ne);
            return;
        }
        if (e.touches.length === 2) {
            window.__shareTouchStart = null;
            endCanvasPan();
            isPinching = true;
            initialPinchDistance = getPinchDistance(e);
            lastPinchCenter = getPinchCenter(e);
            initialCameraZoomOnPinch = cameraZoom;
        }
        return;
    }
    if (e.touches.length === 1 && !isPinching) {
        const ne = normalizeTouchEvent(e);
        const currentTime = new Date().getTime(); const tapLength = currentTime - lastTap;
        const nearLastTap = !!(lastTapPos && Math.hypot(ne.clientX - lastTapPos.x, ne.clientY - lastTapPos.y) <= 36);
        if (tapLength < 300 && tapLength > 0 && nearLastTap) {
            touchGridTapCandidate = null;
            touchMoveStartScreen = null;
            onDoubleClick(ne);
            lastTap = 0;
            lastTapPos = null;
            return;
        }
        lastTap = currentTime;
        lastTapPos = { x: ne.clientX, y: ne.clientY };
        touchMoveStartScreen = { x: ne.clientX, y: ne.clientY, moved: false };
        longPressTimer = setTimeout(() => { lastTap = 0; lastTapPos = null; const contextEvent = { preventDefault: () => { }, ...normalizeTouchEvent(e) }; onContextMenu(contextEvent); if (navigator.vibrate) { navigator.vibrate(50); } }, 750);
        onMouseMove(ne);
        if (!currentTool && !activeGizmo && !isConnectionMode && !currentlyEditingText && !hoveredPort) {
            const worldPos = screenToWorld(getEventLocation(ne));
            const hitItem = getItemAtPosition(worldPos);
            if (hitItem && hitItem.type === 'grid') {
                const hitCell = getGridCellAtPosition(hitItem, worldPos);
                touchGridTapCandidate = hitCell ? { ...hitCell, startX: ne.clientX, startY: ne.clientY, moved: false } : null;
            } else {
                touchGridTapCandidate = null;
            }
        } else {
            touchGridTapCandidate = null;
        }
        onMouseDown(ne);
    } else if (e.touches.length === 2) {
        lastTap = 0;
        lastTapPos = null;
        touchGridTapCandidate = null;
        touchMoveStartScreen = null;
        clearGridCellHover();
        syncGridCellOverlay();
        isDrawing = false; isMovingItems = false; isTransforming = false; isTransformingArrow = false; isSelectingBox = false; isPinching = true;
        initialPinchDistance = getPinchDistance(e); lastPinchCenter = getPinchCenter(e); initialCameraZoomOnPinch = cameraZoom;
    }
}
function onTouchMove(e) {
    e.preventDefault(); clearTimeout(longPressTimer);
    if (window.isShareReadOnly()) {
        if (e.touches.length === 1 && !isPinching) {
            const ne = normalizeTouchEvent(e);
            if (window.__shareTouchStart && Math.hypot(ne.clientX - window.__shareTouchStart.x, ne.clientY - window.__shareTouchStart.y) >= 6) {
                window.__shareTouchStart.moved = true;
            }
            applyCanvasPan(ne);
            return;
        }
        if (e.touches.length === 2 && isPinching) {
            const center = getPinchCenter(e);
            const deltaX = center.x - lastPinchCenter.x; const deltaY = center.y - lastPinchCenter.y;
            cameraOffset.x += deltaX / cameraZoom; cameraOffset.y += deltaY / cameraZoom;
            const dist = getPinchDistance(e); const zoomFactor = dist / initialPinchDistance; const newZoom = initialCameraZoomOnPinch * zoomFactor;
            const worldPosBeforeZoom = screenToWorld(center); cameraZoom = clampCameraZoom(newZoom); const worldPosAfterZoom = screenToWorld(center);
            cameraOffset.x += worldPosAfterZoom.x - worldPosBeforeZoom.x; cameraOffset.y += worldPosAfterZoom.y - worldPosBeforeZoom.y;
            lastPinchCenter = center;
            requestUpdate();
        }
        return;
    }
    if (e.touches.length === 1 && !isPinching) {
        const ne = normalizeTouchEvent(e);
        if (touchMoveStartScreen && Math.hypot(ne.clientX - touchMoveStartScreen.x, ne.clientY - touchMoveStartScreen.y) > 8) {
            touchMoveStartScreen.moved = true;
            lastTap = 0;
            lastTapPos = null;
            if (touchGridTapCandidate) touchGridTapCandidate.moved = true;
        }
        if (isMovingItems && touchMoveStartScreen && !touchMoveStartScreen.moved) {
            return;
        }
        onMouseMove(ne);
    } else if (e.touches.length === 2 && isPinching) {
        const center = getPinchCenter(e);
        const deltaX = center.x - lastPinchCenter.x; const deltaY = center.y - lastPinchCenter.y;
        cameraOffset.x += deltaX / cameraZoom; cameraOffset.y += deltaY / cameraZoom;
        const dist = getPinchDistance(e); const zoomFactor = dist / initialPinchDistance; const newZoom = initialCameraZoomOnPinch * zoomFactor;
        const worldPosBeforeZoom = screenToWorld(center); cameraZoom = clampCameraZoom(newZoom); const worldPosAfterZoom = screenToWorld(center);
        cameraOffset.x += worldPosAfterZoom.x - worldPosBeforeZoom.x; cameraOffset.y += worldPosAfterZoom.y - worldPosBeforeZoom.y;
        lastPinchCenter = center;
        requestUpdate();
    }
}
function onTouchEnd(e) {
    e.preventDefault(); clearTimeout(longPressTimer);
    if (window.isShareReadOnly()) {
        if (e.touches.length < 2) { isPinching = false; initialPinchDistance = null; lastPinchCenter = null; }
        if (e.touches.length === 0) {
            const startInfo = window.__shareTouchStart;
            window.__shareTouchStart = null;
            endCanvasPan();
            if (startInfo && !startInfo.moved) {
                const ne = normalizeTouchEvent(e);
                const worldPos = screenToWorld(getEventLocation(ne));
                const hit = getItemAtPosition(worldPos);
                if (hit && hit.type === 'link' && hit.url) {
                    openSafeUrl(hit.url);
                } else if (hit && hit.type === 'video' && hit.video) {
                    if (hit.video.paused) {
                        ensureVideoSrc(hit);
                        hit.video.play().catch(() => {});
                        hit.isPlaying = true;
                    } else {
                        hit.video.pause();
                        hit.isPlaying = false;
                    }
                    requestUpdate();
                }
            }
        }
        return;
    }
    if (e.touches.length < 2) { isPinching = false; initialPinchDistance = null; lastPinchCenter = null; }
    if (e.touches.length === 0) {
        const ne = normalizeTouchEvent(e);
        const tapCandidate = touchGridTapCandidate;
        touchGridTapCandidate = null;
        touchMoveStartScreen = null;
        onMouseUp(ne);
        if (tapCandidate && !tapCandidate.moved && !activeGizmo && !currentTool &&
            !isConnectionMode && !currentlyEditingText &&
            (!contextMenu || contextMenu.style.display !== 'block') &&
            items.includes(tapCandidate.item)) {
            const freshHit = getGridCellAtPosition(tapCandidate.item, screenToWorld(getEventLocation(ne))) || tapCandidate;
            hoveredGridCell = freshHit;
            isTouchGridCellActive = true;
            syncGridCellOverlay();
            requestUpdate();
        }
    }
}



function getPinchDistance(e) { const t = e.touches[0], o = e.touches[1]; return Math.hypot(t.clientX - o.clientX, t.clientY - o.clientY) }
function getPinchCenter(e) { const t = e.touches[0], o = e.touches[1]; return { x: (t.clientX + o.clientX) / 2, y: (t.clientY + o.clientY) / 2 } }
function normalizeTouchEvent(e) {
    let t;
    if (e.touches && e.touches.length > 0) { t = e.touches[0] }
    else if (e.changedTouches && e.changedTouches.length > 0) { t = e.changedTouches[0] }
    else { return { clientX: 0, clientY: 0, button: 0, target: e.target, isTouch: true } }
    return { clientX: t.clientX, clientY: t.clientY, button: 0, target: e.target, isTouch: true }
}
function screenToWorld(e) { if (!e) return { x: 0, y: 0 }; return { x: (e.x - canvas.width / 2) / cameraZoom - cameraOffset.x + canvas.width / 2, y: (e.y - canvas.height / 2) / cameraZoom - cameraOffset.y + canvas.height / 2 } }
function worldToScreen(e) { if (!e) return { x: 0, y: 0 }; return { x: (e.x + cameraOffset.x - canvas.width / 2) * cameraZoom + canvas.width / 2, y: (e.y + cameraOffset.y - canvas.height / 2) * cameraZoom + canvas.height / 2 } }
function reattachImages(e, t) {
    if (!e || !t) return;
    if (e.type === 'image' && e.img instanceof HTMLImageElement) {
        t.img = e.img;
    } else if (e.type === 'link') {
        delete t.iconImage;
        delete t.iconLoading;
    } else if (e.type === 'video' && e.video instanceof HTMLVideoElement) {
        t.video = e.video;
        t.isPlaying = e.isPlaying;
    } else if (e.type === 'grid' && e.cells && t.cells) {
        Object.entries(e.cells).forEach(([k, cell]) => {
            if (t.cells[k] && cell && cell.img instanceof HTMLImageElement) {
                t.cells[k].img = cell.img;
            }
        });
    } else if (e.type === 'group') {
        if (Array.isArray(e.items) && Array.isArray(t.items)) {
            e.items.forEach((child, o) => { reattachImages(child, t.items[o]); });
        }
    }
}
function getHoveredPort(mousePos) {
    const hitRadius = 15 / cameraZoom;
    if (hoveredItem || selectedItems.length > 0) {
        const itemToCheck = hoveredItem || selectedItems[0];
        const ports = getItemPorts(itemToCheck);
        for (const p of ports) {
            if (Math.hypot(p.x - mousePos.x, p.y - mousePos.y) <= hitRadius) {
                return p;
            }
        }
    }
    for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        const ports = getItemPorts(item);
        for (const p of ports) {
            if (Math.hypot(p.x - mousePos.x, p.y - mousePos.y) <= hitRadius) {
                return p;
            }
        }
    }
    return null;
}

function getHoveredConnector(mousePos) {
    if (!mousePos || !Number.isFinite(mousePos.x) || !Number.isFinite(mousePos.y)) return null;
    const hitRadius = 10 / (cameraZoom || 1);
    for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (item && item.type === 'connector' && Array.isArray(item.route)) {
            for (let j = 0; j < item.route.length - 1; j++) {
                const p1 = item.route[j];
                const p2 = item.route[j + 1];
                if (!p1 || !p2 || typeof p1 !== 'object' || typeof p2 !== 'object') continue;
                if (!Number.isFinite(p1.x) || !Number.isFinite(p1.y) || !Number.isFinite(p2.x) || !Number.isFinite(p2.y)) continue;

                const l2 = (p1.x - p2.x) ** 2 + (p1.y - p2.y) ** 2;
                if (l2 === 0) continue;
                let t = ((mousePos.x - p1.x) * (p2.x - p1.x) + (mousePos.y - p1.y) * (p2.y - p1.y)) / l2;
                t = Math.max(0, Math.min(1, t));
                const projX = p1.x + t * (p2.x - p1.x);
                const projY = p1.y + t * (p2.y - p1.y);

                if (Math.hypot(mousePos.x - projX, mousePos.y - projY) <= hitRadius) {
                    return item;
                }
            }
        }
    }
    return null;
}

function getItemAtPosition(pos) {
    if (!pos) return null;
    const checkItem = (item) => {
        const bbox = getItemBoundingBox(item);
        if (pos.x >= bbox.x && pos.x <= bbox.x + bbox.width && pos.y >= bbox.y && pos.y <= bbox.y + bbox.height) {
            if (item.type === 'group') {
                const gw = item.width || 0, gh = item.height || 0;
                const centerX = item.x + gw / 2, centerY = item.y + gh / 2;
                const dx = pos.x - centerX, dy = pos.y - centerY;
                const rot = -(item.rotation || 0), cos = Math.cos(rot), sin = Math.sin(rot);
                const rx = (dx * cos - dy * sin) / (item.scaleX || 1);
                const ry = (dx * sin + dy * cos) / (item.scaleY || 1);
                const localX = rx + gw / 2, localY = ry + gh / 2;
                if (Array.isArray(item.items)) {
                    for (let i = item.items.length - 1; i >= 0; i--) {
                        const subItem = item.items[i];
                        if (!subItem || typeof subItem !== 'object') continue;
                        const subBox = getItemBoundingBox(subItem);
                        if (localX >= subBox.x && localX <= subBox.x + subBox.width && localY >= subBox.y && localY <= subBox.y + subBox.height) return item;
                    }
                }
            }
            if (item.type === 'stroke' || item.type === 'arrow' || item.type === 'measure') {
                const bboxExt = getItemBoundingBox(item);
                if (pos.x >= bboxExt.x - 10 / cameraZoom && pos.x <= bboxExt.x + bboxExt.width + 10 / cameraZoom && pos.y >= bboxExt.y - 10 / cameraZoom && pos.y <= bboxExt.y + bboxExt.height + 10 / cameraZoom) {
                    if (item.type === 'stroke') {
                        if (Array.isArray(item.points)) {
                            for (let i = 0; i < item.points.length - 1; i++) {
                                const p1 = item.points[i], p2 = item.points[i + 1];
                                if (!p1 || !p2 || typeof p1 !== 'object' || typeof p2 !== 'object') continue;
                                if (Math.sqrt(distToSegmentSquared(pos, p1, p2)) < 10 / cameraZoom) return item;
                            }
                        }
                    } else if (item.type === 'arrow' || item.type === 'measure') {
                        if (Math.sqrt(distToSegmentSquared(pos, { x: item.startX, y: item.startY }, { x: item.endX, y: item.endY })) < 10 / cameraZoom) return item
                    }
                }
            } else if (item.type === 'reroute') {
                if (Math.hypot(pos.x - item.x, pos.y - item.y) <= 12 / cameraZoom) return item
            } else if (item.type === 'text') {
                const { modelW, modelH, renderW, renderH } = _getTextNoteRenderDims(item);
                const centerX = (Number.isFinite(Number(item.x)) ? Number(item.x) : 0) + modelW / 2;
                const centerY = (Number.isFinite(Number(item.y)) ? Number(item.y) : 0) + modelH / 2;
                const dx = pos.x - centerX, dy = pos.y - centerY;
                const negRot = -(Number.isFinite(Number(item.rotation)) ? Number(item.rotation) : 0);
                const cos = Math.cos(negRot), sin = Math.sin(negRot);
                const rx = dx * cos - dy * sin;
                const ry = dx * sin + dy * cos;
                const sx = (typeof item.scaleX !== 'boolean' && Number.isFinite(Number(item.scaleX)) && Number(item.scaleX) !== 0) ? Number(item.scaleX) : 1;
                const sy = (typeof item.scaleY !== 'boolean' && Number.isFinite(Number(item.scaleY)) && Number(item.scaleY) !== 0) ? Number(item.scaleY) : 1;
                const ux = rx / sx, uy = ry / sy;
                if (ux >= -modelW / 2 && ux <= -modelW / 2 + renderW && uy >= -modelH / 2 && uy <= -modelH / 2 + renderH) return item;
            } else {
                let w = item.width || 0, h = item.height || 0;
                if (item.type === 'moodtone') {
                    const mtDisp = (window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager._resolveDisplayData === 'function')
                        ? window.MoodtoneNodeManager._resolveDisplayData(item)
                        : null;
                    w = mtDisp ? mtDisp.width : ((Number.isFinite(item.width) && item.width >= 560) ? item.width : 660);
                    h = mtDisp ? mtDisp.height : ((Number.isFinite(item.height) && item.height >= 300) ? item.height : 360);
                } else if (item.type === 'genNode') {
                    w = (Number.isFinite(item.width) && item.width > 0) ? item.width : 340;
                    h = (Number.isFinite(item.height) && item.height > 0) ? item.height : 420;
                }
                const itemX = Number.isFinite(Number(item.x)) ? Number(item.x) : 0;
                const itemY = Number.isFinite(Number(item.y)) ? Number(item.y) : 0;
                const centerX = itemX + w / 2, centerY = itemY + h / 2, dx = pos.x - centerX, dy = pos.y - centerY, sin = -(item.rotation || 0), rx = dx * Math.cos(sin) - dy * Math.sin(sin), ry = dx * Math.sin(sin) + dy * Math.cos(sin);
                if (rx > -w / 2 && rx < w / 2 && ry > -h / 2 && ry < h / 2) return item
            }
        }
        return null;
    };
    // Check comments first (on top)
    for (let t = items.length - 1; t >= 0; t--) { if (items[t].type === 'comment') { const res = checkItem(items[t]); if (res) return res; } }
    // Then check all others
    for (let t = items.length - 1; t >= 0; t--) { if (items[t].type !== 'comment') { const res = checkItem(items[t]); if (res) return res; } }
    return null;
}
function getGizmoAtPosition(e) {
    if (!e || selectedItems.length !== 1 || !activeGizmo) return null;
    const t = selectedItems[0];
    if (!t || t.isPinned || t.type === 'arrow' || t.type === 'stroke' || t.type === 'measure') return null;
    const o = 14 / cameraZoom;
    const frame = _getItemSelectionFrame(t);
    const cos = Math.cos(frame.rot), sin = Math.sin(frame.rot);
    if (activeGizmo === 'rotate') {
        const r = frame.right, s = frame.top - 20 / cameraZoom;
        const n = r * cos - s * sin, l = r * sin + s * cos;
        if (Math.hypot(e.x - (frame.cx + n), e.y - (frame.cy + l)) < o) return 'rotate';
    } else if (activeGizmo === 'scale') {
        const r = frame.right, s = frame.bottom;
        const n = r * cos - s * sin, l = r * sin + s * cos;
        if (Math.hypot(e.x - (frame.cx + n), e.y - (frame.cy + l)) < o) return 'scale';
    }
    return null;
}
function getArrowHandleAtPosition(e) { if (!e || selectedItems.length !== 1) return null; const t = selectedItems[0]; if (t.isPinned || (t.type !== 'arrow' && t.type !== 'measure')) return null; const o = 12 / cameraZoom; if (Math.hypot(e.x - t.startX, e.y - t.startY) < o) return 'start'; if (Math.hypot(e.x - t.endX, e.y - t.endY) < o) return 'end'; return null }
function getCollectiveBoundingBox(e) { if (e.length === 0) return { x: 0, y: 0, width: 0, height: 0 }; let t = Infinity, o = Infinity, a = -Infinity, i = -Infinity; e.forEach(e => { const r = getItemBoundingBox(e); t = Math.min(t, r.x); o = Math.min(o, r.y); a = Math.max(a, r.x + r.width); i = Math.max(i, r.y + r.height) }); return { x: t, y: o, width: a - t, height: i - o } }
function getItemBoundingBox(item) {
    if (!item) return { x: 0, y: 0, width: 0, height: 0 };
    if (item.type === 'connector') {
        if (Array.isArray(item.route) && item.route.length >= 2) {
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            let hasValidPt = false;
            item.route.forEach(p => {
                if (!p || typeof p !== 'object') return;
                const px = (typeof p.x !== 'boolean') ? Number(p.x) : NaN;
                const py = (typeof p.y !== 'boolean') ? Number(p.y) : NaN;
                if (!Number.isFinite(px) || !Number.isFinite(py)) return;
                hasValidPt = true;
                minX = Math.min(minX, px);
                minY = Math.min(minY, py);
                maxX = Math.max(maxX, px);
                maxY = Math.max(maxY, py);
            });
            if (hasValidPt) {
                return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
            }
        }
        const rawSX = (typeof item.computedStartX !== 'boolean' && item.computedStartX != null) ? Number(item.computedStartX) : NaN;
        const rawSY = (typeof item.computedStartY !== 'boolean' && item.computedStartY != null) ? Number(item.computedStartY) : NaN;
        const rawEX = (typeof item.computedEndX !== 'boolean' && item.computedEndX != null) ? Number(item.computedEndX) : NaN;
        const rawEY = (typeof item.computedEndY !== 'boolean' && item.computedEndY != null) ? Number(item.computedEndY) : NaN;
        const sX = Number.isFinite(rawSX) ? rawSX : 0;
        const sY = Number.isFinite(rawSY) ? rawSY : 0;
        const eX = Number.isFinite(rawEX) ? rawEX : 0;
        const eY = Number.isFinite(rawEY) ? rawEY : 0;
        return { x: Math.min(sX, eX), y: Math.min(sY, eY), width: Math.max(1, Math.abs(sX - eX)), height: Math.max(1, Math.abs(sY - eY)) };
    }

    const isLiveGantt = _hasLiveGanttLink(item);
    if (!isLiveGantt && item.type !== 'reroute' && item._cachedBox && !item._isDirty) {
        const textValid = item.type !== 'text' || _isTextBoxCacheValid(item, item._cachedBox);
        const groupValid = item.type !== 'group' || !_groupHasTextDescendant(item);
        if (textValid && groupValid) return item._cachedBox;
    }

    let box;
    const itemRot = (typeof item.rotation !== 'boolean' && Number.isFinite(Number(item.rotation))) ? Number(item.rotation) : 0;
    let itemW = (typeof item.width !== 'boolean' && Number.isFinite(Number(item.width))) ? Number(item.width) : 0;
    let itemH = (typeof item.height !== 'boolean' && Number.isFinite(Number(item.height))) ? Number(item.height) : 0;
    if (item.type === 'moodtone') {
        const mtDisp = (window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager._resolveDisplayData === 'function')
            ? window.MoodtoneNodeManager._resolveDisplayData(item)
            : null;
        itemW = mtDisp ? mtDisp.width : ((Number.isFinite(item.width) && item.width >= 560) ? item.width : 660);
        itemH = mtDisp ? mtDisp.height : ((Number.isFinite(item.height) && item.height >= 300) ? item.height : 360);
    } else if (item.type === 'genNode') {
        itemW = (Number.isFinite(item.width) && item.width > 0) ? item.width : 340;
        itemH = (Number.isFinite(item.height) && item.height > 0) ? item.height : 420;
    }

    if (item.type === 'reroute') {
        box = { x: item.x - 12 / cameraZoom, y: item.y - 12 / cameraZoom, width: 24 / cameraZoom, height: 24 / cameraZoom };
    } else if (item.type === 'group') {
        // Child boxes are in this group's local space (origin at the group top-left).
        // Nested groups return that same space, so scale and rotation compose down the tree.
        // Draw order is scale, then rotation, around the group center.
        const sx = (typeof item.scaleX !== 'boolean' && Number.isFinite(Number(item.scaleX)) && Number(item.scaleX) !== 0) ? Number(item.scaleX) : 1;
        const sy = (typeof item.scaleY !== 'boolean' && Number.isFinite(Number(item.scaleY)) && Number(item.scaleY) !== 0) ? Number(item.scaleY) : 1;
        const itemX = (typeof item.x !== 'boolean' && Number.isFinite(Number(item.x))) ? Number(item.x) : 0;
        const itemY = (typeof item.y !== 'boolean' && Number.isFinite(Number(item.y))) ? Number(item.y) : 0;
        const cos = Math.cos(itemRot), sin = Math.sin(itemRot);
        const centerX = itemX + itemW / 2, centerY = itemY + itemH / 2;
        const validChildren = Array.isArray(item.items) ? item.items.filter(child => child && typeof child === 'object') : [];
        const locals = validChildren.length === 0
            ? [{ x: 0, y: 0, width: itemW, height: itemH }]
            : validChildren.map(child => getItemBoundingBox(child));
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        locals.forEach(childBox => {
            [{ x: childBox.x, y: childBox.y }, { x: childBox.x + childBox.width, y: childBox.y }, { x: childBox.x + childBox.width, y: childBox.y + childBox.height }, { x: childBox.x, y: childBox.y + childBox.height }].forEach(v => {
                const dx = (v.x - itemW / 2) * sx, dy = (v.y - itemH / 2) * sy;
                const x = centerX + dx * cos - dy * sin, y = centerY + dx * sin + dy * cos;
                minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
            });
        });
        box = { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
    } else if (item.type === 'stroke') {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        if (Array.isArray(item.points) && item.points.length > 0) {
            let hasValidPt = false;
            item.points.forEach(p => {
                if (!p || typeof p !== 'object') return;
                const px = Number(p.x), py = Number(p.y);
                if (!Number.isFinite(px) || !Number.isFinite(py)) return;
                hasValidPt = true;
                minX = Math.min(minX, px); minY = Math.min(minY, py); maxX = Math.max(maxX, px); maxY = Math.max(maxY, py);
            });
            box = hasValidPt
                ? { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) }
                : { x: Number(item.x) || 0, y: Number(item.y) || 0, width: 0, height: 0 };
        } else {
            box = { x: Number(item.x) || 0, y: Number(item.y) || 0, width: 0, height: 0 };
        }
    } else if (item.type === 'arrow' || item.type === 'measure') {
        box = { x: Math.min(item.startX, item.endX), y: Math.min(item.startY, item.endY), width: Math.abs(item.startX - item.endX), height: Math.abs(item.startY - item.endY) };
    } else if (item.type === 'text') {
        const { modelW, modelH, renderW, renderH } = _getTextNoteRenderDims(item);
        const itemX = Number.isFinite(Number(item.x)) ? Number(item.x) : 0;
        const itemY = Number.isFinite(Number(item.y)) ? Number(item.y) : 0;
        const centerX = itemX + modelW / 2, centerY = itemY + modelH / 2;
        const cos = Math.cos(itemRot), sin = Math.sin(itemRot);
        const sx = (typeof item.scaleX !== 'boolean' && Number.isFinite(Number(item.scaleX)) && Number(item.scaleX) !== 0) ? Number(item.scaleX) : 1;
        const sy = (typeof item.scaleY !== 'boolean' && Number.isFinite(Number(item.scaleY)) && Number(item.scaleY) !== 0) ? Number(item.scaleY) : 1;
        const left = -modelW / 2, top = -modelH / 2;
        const right = left + renderW, bottom = top + renderH;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        [
            { x: left, y: top },
            { x: right, y: top },
            { x: right, y: bottom },
            { x: left, y: bottom }
        ].forEach(v => {
            const lx = v.x * sx, ly = v.y * sy;
            const x = lx * cos - ly * sin + centerX;
            const y = lx * sin + ly * cos + centerY;
            minX = Math.min(minX, x); minY = Math.min(minY, y);
            maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
        });
        box = { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
        if (!isLiveGantt) {
            Object.defineProperty(box, '_textMeta', {
                value: _captureTextBoxMeta(item),
                enumerable: false,
                configurable: true,
            });
        }
    } else {
        const itemX = Number.isFinite(Number(item.x)) ? Number(item.x) : 0;
        const itemY = Number.isFinite(Number(item.y)) ? Number(item.y) : 0;
        const centerX = itemX + itemW / 2, centerY = itemY + itemH / 2, cos = Math.cos(itemRot), sin = Math.sin(itemRot);
        const sx = item.scaleX || 1, sy = item.scaleY || 1;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        [{ x: -itemW / 2, y: -itemH / 2 }, { x: itemW / 2, y: -itemH / 2 }, { x: itemW / 2, y: itemH / 2 }, { x: -itemW / 2, y: itemH / 2 }].forEach(v => {
            const lx = v.x * sx, ly = v.y * sy;
            const x = lx * cos - ly * sin + centerX, y = lx * sin + ly * cos + centerY;
            minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y)
        });
        box = { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
    }

    item._cachedBox = box;
    item._isDirty = false;
    return box;
}
function rectsIntersect(e, t) { return !(t.x > e.x + e.width || t.x + t.width < e.x || t.y > e.y + e.height || t.y + t.height < e.y) }
function getNormalizedSelectionBox() { return { x: Math.min(selectionBox.startX, selectionBox.endX), y: Math.min(selectionBox.startY, selectionBox.endY), width: Math.abs(selectionBox.startX - selectionBox.endX), height: Math.abs(selectionBox.startY - selectionBox.endY) } }
function hexToRgba(e, t) {
    if (typeof e !== 'string') return `rgba(0,0,0,${t})`;
    const clean = e.trim();
    let o = 0, a = 0, i = 0;
    if (clean.length == 4) { o = "0x" + clean[1] + clean[1]; a = "0x" + clean[2] + clean[2]; i = "0x" + clean[3] + clean[3]; }
    else if (clean.length == 7) { o = "0x" + clean[1] + clean[2]; a = "0x" + clean[3] + clean[4]; i = "0x" + clean[5] + clean[6]; }
    return `rgba(${+o || 0},${+a || 0},${+i || 0},${t})`;
}
function rgbToHex(e, t, o) { return "#" + ((1 << 24) + (e << 16) + (t << 8) + o).toString(16).slice(1) }
function distSq(e, t) { return Math.pow(e.x - t.x, 2) + Math.pow(e.y - t.y, 2) }
function distToSegmentSquared(e, t, o) { const a = distSq(t, o); if (a === 0) return distSq(e, t); let i = ((e.x - t.x) * (o.x - t.x) + (e.y - t.y) * (o.y - t.y)) / a; i = Math.max(0, Math.min(1, i)); return distSq(e, { x: t.x + i * (o.x - t.x), y: t.y + i * (o.y - t.y) }) }
function invertColor(e) {
    if (typeof e !== 'string' || !e) return '#ffffff';
    let clean = e.trim();
    if (clean.indexOf('#') === 0) clean = clean.slice(1);
    if (clean.length === 3) clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#ffffff';
    const t = (255 - parseInt(clean.slice(0, 2), 16)).toString(16), o = (255 - parseInt(clean.slice(2, 4), 16)).toString(16), a = (255 - parseInt(clean.slice(4, 6), 16)).toString(16);
    return '#' + padZero(t) + padZero(o) + padZero(a);
}
function padZero(e, t) { t = t || 2; const o = (new Array(t + 1)).join('0'); return (o + e).slice(-t) }
function clampCameraZoom(next) {
    // A fit below MIN_ZOOM must not snap back up on the next wheel or pinch tick.
    const floor = Math.min(MIN_ZOOM, cameraZoom || MIN_ZOOM);
    if (!Number.isFinite(next) || next <= 0) return cameraZoom || 1;
    return Math.max(floor, Math.min(MAX_ZOOM, next));
}
function adjustZoom(e, t) { if (isDragging) return; const evLoc = getEventLocation(e); if (!evLoc) return; const o = screenToWorld(evLoc); cameraZoom = clampCameraZoom(cameraZoom * (1 + t)); const a = screenToWorld(getEventLocation(e)); cameraOffset.x += a.x - o.x; cameraOffset.y += a.y - o.y; requestUpdate(); }

function centerView() {
    cameraZoom = 1;
    cameraOffset.x = canvas.width / 2;
    cameraOffset.y = canvas.height / 2;
    showToast('View centered.');
    requestUpdate();
}

function fitChromeRect(el) {
    if (!el || el.hidden) return null;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    return r;
}

function computeFitSafeRect() {
    const canvasRect = canvas.getBoundingClientRect();
    const viewW = canvasRect.width || canvas.clientWidth || canvas.width;
    const viewH = canvasRect.height || canvas.clientHeight || canvas.height;
    const originX = canvasRect.width ? canvasRect.left : 0;
    const originY = canvasRect.height ? canvasRect.top : 0;
    const GAP = 20;
    const MIN = 32;
    // The minimap is hidden until the first paint after items exist. Unhide it
    // so its real box, including the mobile scale, is part of the safe rect.
    const minimap = document.getElementById('canvas-minimap');
    const minimapWasHidden = !!(minimap && minimap.hidden && items.length);
    if (minimapWasHidden) minimap.hidden = false;
    const ids = ['tabs-bar', 'left-bar', 'share-viewer-bar', 'canvas-minimap', 'canvas-fit-view-btn', 'canvas-zoom-readout'];
    const rects = [];
    ids.forEach(id => {
        const r = fitChromeRect(document.getElementById(id));
        if (!r) return;
        rects.push({
            left: r.left - originX,
            top: r.top - originY,
            right: r.right - originX,
            bottom: r.bottom - originY,
            width: r.width,
            height: r.height,
        });
    });
    let padLeft = MIN, padRight = MIN, padTop = MIN, padBottom = MIN;
    const corners = [];
    rects.forEach(r => {
        const cx = (r.left + r.right) / 2;
        const cy = (r.top + r.bottom) / 2;
        const wide = r.width >= r.height * 1.4 && r.width > viewW * 0.35;
        const tall = r.height >= r.width * 1.4 && r.height > viewH * 0.35;
        // A wide bottom toolbar only shortens the bottom edge. It must not
        // also become a left or right inset (that shoved the board sideways).
        if (wide && cy < viewH * 0.45) { padTop = Math.max(padTop, r.bottom + GAP); return; }
        if (wide && cy > viewH * 0.55) { padBottom = Math.max(padBottom, viewH - r.top + GAP); return; }
        if (tall && cx < viewW * 0.45) { padLeft = Math.max(padLeft, r.right + GAP); return; }
        if (tall && cx > viewW * 0.55) { padRight = Math.max(padRight, viewW - r.left + GAP); return; }
        corners.push(r);
    });
    // Largest corner first so the minimap claims its strip before a button
    // that already sits inside that strip can reserve a second edge.
    corners.sort((a, b) => (b.width * b.height) - (a.width * a.height));
    corners.forEach(r => {
        const safeLeft = padLeft, safeTop = padTop;
        const safeRight = viewW - padRight, safeBottom = viewH - padBottom;
        const overlaps = r.right > safeLeft && r.left < safeRight && r.bottom > safeTop && r.top < safeBottom;
        if (!overlaps) return;
        const cx = (r.left + r.right) / 2;
        const cy = (r.top + r.bottom) / 2;
        const freeW = Math.max(0, safeRight - safeLeft);
        const freeH = Math.max(0, safeBottom - safeTop);
        // Bottom-corner chrome (minimap, fit, zoom) reserves one edge only.
        // A full right column and a full bottom band together over-shrink the
        // board and slide it left. Pick whichever single side removes less area.
        // Never the left edge: only the tall desktop toolbar is a left inset.
        if (cy >= viewH * 0.5) {
            const nextRight = Math.max(padRight, viewW - r.left + GAP);
            const nextBottom = Math.max(padBottom, viewH - r.top + GAP);
            const wasteRight = (nextRight - padRight) * freeH;
            const wasteBottom = (nextBottom - padBottom) * freeW;
            if (wasteBottom <= wasteRight) padBottom = nextBottom;
            else padRight = nextRight;
            return;
        }
        const nextTop = Math.max(padTop, r.bottom + GAP);
        const growRight = cx >= viewW / 2;
        const nextSide = growRight
            ? Math.max(padRight, viewW - r.left + GAP)
            : Math.max(padLeft, r.right + GAP);
        const wasteSide = (nextSide - (growRight ? padRight : padLeft)) * freeH;
        const wasteTop = (nextTop - padTop) * freeW;
        if (wasteTop <= wasteSide) padTop = nextTop;
        else if (growRight) padRight = nextSide;
        else padLeft = nextSide;
    });
    const minW = Math.min(64, viewW);
    const minH = Math.min(64, viewH);
    if (padLeft + padRight > viewW - minW) {
        const room = Math.max(0, viewW - minW);
        const sum = padLeft + padRight || 1;
        padLeft = room * (padLeft / sum);
        padRight = room - padLeft;
    }
    if (padTop + padBottom > viewH - minH) {
        const room = Math.max(0, viewH - minH);
        const sum = padTop + padBottom || 1;
        padTop = room * (padTop / sum);
        padBottom = room - padTop;
    }
    // Camera math is in canvas buffer pixels. Chrome boxes are CSS pixels.
    const bufW = canvas.width || viewW;
    const bufH = canvas.height || viewH;
    const toBufX = viewW > 0 ? bufW / viewW : 1;
    const toBufY = viewH > 0 ? bufH / viewH : 1;
    return {
        left: padLeft * toBufX,
        top: padTop * toBufY,
        width: (viewW - padLeft - padRight) * toBufX,
        height: (viewH - padTop - padBottom) * toBufY,
        bufW,
        bufH,
    };
}

function focusOnSelection() {
    const targets = selectedItems.length > 0 ? selectedItems : items;
    if (targets.length === 0) { centerView(); return; }
    const dropBoxCache = (item) => {
        if (!item) return;
        delete item._cachedBox;
        item._isDirty = true;
        if (Array.isArray(item.items)) item.items.forEach(dropBoxCache);
    };
    targets.forEach(dropBoxCache);
    const bbox = getCollectiveBoundingBox(targets);
    if (bbox.width === 0 && bbox.height === 0) return;

    const safe = computeFitSafeRect();
    const scaleX = safe.width / Math.max(1, bbox.width);
    const scaleY = safe.height / Math.max(1, bbox.height);
    let zoom = Math.min(scaleX, scaleY);
    if (!Number.isFinite(zoom) || zoom <= 0) zoom = 1;
    // MIN_ZOOM would leave a wide board hanging outside the viewport. Fit may go lower.
    // Wheel and pinch still refuse to zoom out past MIN_ZOOM via clampCameraZoom.
    cameraZoom = Math.min(MAX_ZOOM, Math.max(1e-4, zoom));

    const centerX = bbox.x + bbox.width / 2;
    const centerY = bbox.y + bbox.height / 2;
    const safeCenterX = safe.left + safe.width / 2;
    const safeCenterY = safe.top + safe.height / 2;
    cameraOffset.x = (safeCenterX - safe.bufW / 2) / cameraZoom + safe.bufW / 2 - centerX;
    cameraOffset.y = (safeCenterY - safe.bufH / 2) / cameraZoom + safe.bufH / 2 - centerY;
    requestUpdate();
}

cancelNoteBtn.onclick = cancelNoteEditing;
confirmNoteBtn.onclick = finishNoteEditing;

function applyNoteFormat(fmt) {
    if (!noteBodyInput) return;
    const start = noteBodyInput.selectionStart;
    const end = noteBodyInput.selectionEnd;
    const text = noteBodyInput.value;
    const selectedText = text.substring(start, end);
    let replacement = "";

    switch (fmt) {
        case 'bold': replacement = `**${selectedText || 'text'}**`; break;
        case 'italic': replacement = `*${selectedText || 'text'}*`; break;
        case 'h1': replacement = `\n# ${selectedText || 'Heading 1'}`; break;
        case 'h2': replacement = `\n## ${selectedText || 'Heading 2'}`; break;
        case 'bullet': replacement = `\n- ${selectedText || 'Item'}`; break;
        case 'code': replacement = `\`${selectedText || 'code'}\``; break;
    }

    noteBodyInput.value = text.substring(0, start) + replacement + text.substring(end);
    noteBodyInput.focus();
    noteBodyInput.setSelectionRange(start + replacement.length, start + replacement.length);
}

noteFmtBtns.forEach(btn => {
    btn.onclick = () => {
        applyNoteFormat(btn.dataset.fmt);
    };
});

if (noteBodyInput) {
    noteBodyInput.addEventListener('input', () => {
        noteBodyInput.style.height = 'auto';
        noteBodyInput.style.height = noteBodyInput.scrollHeight + 'px';
    });
    noteBodyInput.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            e.preventDefault();
            cancelNoteEditing();
            return;
        }
        if (e.ctrlKey || e.metaKey) {
            if (e.key === 'b') { e.preventDefault(); applyNoteFormat('bold'); }
            if (e.key === 'i') { e.preventDefault(); applyNoteFormat('italic'); }
            if (e.key === 'Enter') { e.preventDefault(); finishNoteEditing(); }
        }
    });
}

if (noteTitleInput) {
    noteTitleInput.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            e.preventDefault();
            cancelNoteEditing();
            return;
        }
        if (e.key === 'Tab') {
            e.preventDefault();
            noteBodyInput.focus();
            return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            finishNoteEditing();
        }
    });
}

loadSettings();
setupEventListeners();
setupGanttListeners();
buildPaletteMenu();
buildNewBoardMenu();

let sharedWorkers = [];

const _bootShareUrl = new URL(window.location.href);
const _bootShareId = (_bootShareUrl.searchParams.get('share') || '').trim();

if (_bootShareId) {
    window.__pendingShareId = _bootShareId;
    window.__moodShareViewerMode = true;
    document.documentElement.classList.add('share-viewer-mode');
    document.body.classList.add('share-viewer-mode');
    projects = [];
    items = [];
    globalImageCache = {};
    globalVideoCache = {};
    sharedWorkers = [];
    activeProjectId = null;
    renderTabs();
    updateUndoRedoButtonState();
    resizeCanvas();
    if (!window.__moodGameLoopStarted) {
        window.__moodGameLoopStarted = true;
        gameLoop();
    }
    window.__moodinfiniteBootReady = true;
    window.dispatchEvent(new CustomEvent('moodinfinite:ready'));
    if (window.MoodShare && typeof window.MoodShare.bootViewer === 'function') {
        window.MoodShare.bootViewer(_bootShareId);
    }
} else {
    const safeLocalForage = (window.localforage && typeof window.localforage.getItem === 'function')
        ? window.localforage
        : { getItem: () => Promise.resolve(null), setItem: () => Promise.resolve() };
    Promise.allSettled([
        safeLocalForage.getItem('moodinfinite_video_cache'),
        safeLocalForage.getItem('moodinfinite_cache'),
        safeLocalForage.getItem('moodinfinite_workers'),
        safeLocalForage.getItem('moodinfinite_projects'),
        safeLocalForage.getItem('moodinfinite_active_tab'),
    ]).then(([vidRes, imgRes, workersRes, projRes, tabRes]) => {
        if (vidRes.status === 'fulfilled' && vidRes.value) {
            globalVideoCache = vidRes.value;
            _lastSavedVideoCacheSig = getCacheSignature(globalVideoCache);
        } else if (vidRes.status === 'rejected') {
            console.warn('Failed to load video cache from indexedDB', vidRes.reason);
        }

        if (imgRes.status === 'fulfilled' && imgRes.value) {
            globalImageCache = imgRes.value;
            _lastSavedImageCacheSig = getCacheSignature(globalImageCache);
        } else if (imgRes.status === 'rejected') {
            console.warn('Failed to load image cache from indexedDB', imgRes.reason);
        }

        if (workersRes.status === 'fulfilled' && Array.isArray(workersRes.value)) {
            sharedWorkers = workersRes.value.filter(name => typeof name === 'string' && name.trim());
        }

        const ALLOWED_SHORTCUT_BOARDS = new Set(['moodinfinite', 'storyflow', 'moodprompt', 'moodgantt']);
        const searchUrl = new URL(window.location.href);
        const requestedNewBoard = searchUrl.searchParams.get('new');
        const clearNewShortcutParam = () => {
            if (searchUrl.searchParams.has('new')) {
                searchUrl.searchParams.delete('new');
                window.history.replaceState(null, '', searchUrl.pathname + (searchUrl.search || '') + searchUrl.hash);
            }
        };
        const markBootReady = () => {
            updateUndoRedoButtonState();
            window.__moodinfiniteBootReady = true;
            window.dispatchEvent(new CustomEvent('moodinfinite:ready'));
        };

        if (projRes.status === 'rejected') {
            console.error('Failed to load projects from indexedDB', projRes.reason);
            showToast('Could not read saved projects from browser storage.', 'error');
            // Boot in memory without overwriting existing IndexedDB data
            projects = [{
                id: nextProjectId(),
                type: 'moodinfinite',
                name: 'Moodboard 1',
                pinned: false,
                data: { items: [], cameraOffset: { x: window.innerWidth / 2, y: window.innerHeight / 2 }, cameraZoom: 1, historyStack: [], historyIndex: -1, canvasBackgroundColor: '#121110', accentColor: '#D4A359', gridColor: '#F4F1EA' }
            }];
            renderTabs();
            activeProjectId = projects[0].id;
            items = projects[0].data.items;
            historyStack = projects[0].data.historyStack;
            historyIndex = projects[0].data.historyIndex;
            resizeCanvas();
            if (ALLOWED_SHORTCUT_BOARDS.has(requestedNewBoard)) {
                createNewProject(requestedNewBoard);
            }
            clearNewShortcutParam();
            if (!window.__moodGameLoopStarted) {
                window.__moodGameLoopStarted = true;
                gameLoop();
            }
            markBootReady();
            return;
        }

        let savedProjects = Array.isArray(projRes.value) ? projRes.value : [];
        let savedActiveTabId = tabRes.status === 'fulfilled' ? tabRes.value : null;
        let recoveredFromPendingSnapshot = false;

        let rawPendingSnapshot = null;
        try {
            rawPendingSnapshot = localStorage.getItem(PENDING_AUTOSAVE_KEY);
        } catch {
            rawPendingSnapshot = null;
        }
        if (rawPendingSnapshot) {
            try {
                const snapshot = JSON.parse(rawPendingSnapshot);
                const snapSavedAt = typeof snapshot?.savedAt === 'number' && Number.isFinite(snapshot.savedAt)
                    ? snapshot.savedAt
                    : 0;
                const maxIdbModified = savedProjects.reduce((max, p) => {
                    const ts = Number(p?.data?._localModified) || 0;
                    return ts > max ? ts : max;
                }, 0);
                const snapshotIsFresh = !maxIdbModified || (snapSavedAt > 0 && snapSavedAt >= maxIdbModified);
                if (snapshot && typeof snapshot === 'object' && snapshotIsFresh) {
                    if (snapshot.activeOnly && snapshot.project && typeof snapshot.project === 'object') {
                        const nextList = savedProjects.slice();
                        const existingIdx = nextList.findIndex(p => p && p.id === snapshot.project.id);
                        if (existingIdx >= 0) nextList[existingIdx] = snapshot.project;
                        else nextList.push(snapshot.project);
                        savedProjects = nextList;
                        if (snapshot.activeProjectId != null) savedActiveTabId = snapshot.activeProjectId;
                        else if (snapshot.project.id != null) savedActiveTabId = snapshot.project.id;
                        if (Array.isArray(snapshot.workers)) {
                            sharedWorkers = snapshot.workers.filter(name => typeof name === 'string' && name.trim());
                        }
                        recoveredFromPendingSnapshot = true;
                    } else if (Array.isArray(snapshot.projects) && snapshot.projects.length > 0) {
                        savedProjects = snapshot.projects;
                        if (snapshot.activeProjectId != null) savedActiveTabId = snapshot.activeProjectId;
                        if (Array.isArray(snapshot.workers)) {
                            sharedWorkers = snapshot.workers.filter(name => typeof name === 'string' && name.trim());
                        }
                        recoveredFromPendingSnapshot = true;
                    } else {
                        try { localStorage.removeItem(PENDING_AUTOSAVE_KEY); } catch (_) {}
                    }
                } else {
                    try { localStorage.removeItem(PENDING_AUTOSAVE_KEY); } catch (_) {}
                }
            } catch {
                try { localStorage.removeItem(PENDING_AUTOSAVE_KEY); } catch (_) {}
            }
        }

        if (savedProjects && savedProjects.length > 0) {
            let migratedLegacy = false;
            savedProjects.forEach(p => {
                if (migrateLegacyProject(p)) migratedLegacy = true;
                _restoreProjectItemsAndAlignHistory(p);
            });
            projects = savedProjects;
            sharedWorkers = getSharedWorkers();
            renderTabs();
            if (savedActiveTabId && projects.find(p => p.id === savedActiveTabId)) switchTab(savedActiveTabId);
            else switchTab(projects[0].id);
            if (recoveredFromPendingSnapshot) saveToBrowser();
            else if (migratedLegacy) scheduleAutoSave();
            if (ALLOWED_SHORTCUT_BOARDS.has(requestedNewBoard)) {
                createNewProject(requestedNewBoard);
            }
            clearNewShortcutParam();
            if (!window.__moodGameLoopStarted) {
                window.__moodGameLoopStarted = true;
                gameLoop();
            }
            markBootReady();
        } else {
            const initialType = ALLOWED_SHORTCUT_BOARDS.has(requestedNewBoard) ? requestedNewBoard : 'moodinfinite';
            createNewProject(initialType);
            clearNewShortcutParam();
            if (!window.__moodGameLoopStarted) {
                window.__moodGameLoopStarted = true;
                gameLoop();
            }
            markBootReady();
        }
    });
}

let activeLinkEdit = null;
function _getLinkModalErrorEl() {
    let errEl = document.getElementById('link-url-error');
    if (!errEl && linkUrlInput && linkUrlInput.parentElement) {
        errEl = document.createElement('div');
        errEl.id = 'link-url-error';
        errEl.className = 'input-modal-error';
        errEl.setAttribute('role', 'alert');
        errEl.hidden = true;
        linkUrlInput.parentElement.appendChild(errEl);
    }
    return errEl;
}
function _setLinkModalError(message) {
    const errEl = _getLinkModalErrorEl();
    if (!errEl) return;
    if (message) {
        errEl.textContent = message;
        errEl.hidden = false;
        if (linkUrlInput) {
            linkUrlInput.setAttribute('aria-invalid', 'true');
            linkUrlInput.setAttribute('aria-describedby', 'link-url-error');
        }
    } else {
        errEl.textContent = '';
        errEl.hidden = true;
        if (linkUrlInput) {
            linkUrlInput.removeAttribute('aria-invalid');
            linkUrlInput.removeAttribute('aria-describedby');
        }
    }
}
function validateAndNormalizeLinkUrl(rawInput) {
    const raw = String(rawInput || '').trim();
    if (!raw) return { ok: false, error: 'Please enter a URL.' };
    // Reject non-http(s) schemes (e.g. javascript:, data:, vbscript:, file:) BEFORE prefixing https://
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^https?:/i.test(raw)) {
        return { ok: false, error: 'Only http:// and https:// URLs are allowed.' };
    }
    const candidate = /^https?:\/\//i.test(raw)
        ? raw
        : (/^https?:/i.test(raw) ? raw : 'https://' + raw);
    try {
        const parsed = new URL(candidate);
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
            return { ok: false, error: 'Please enter a valid http:// or https:// URL.' };
        }
        return { ok: true, url: parsed.href };
    } catch (_) {
        return { ok: false, error: 'Please enter a valid http:// or https:// URL.' };
    }
}
function showLinkInputModal(x, y, existingItem = null) {
    activeLinkEdit = existingItem ? { item: existingItem } : { x, y };
    inputModalOverlay.style.display = 'flex';
    inputModalTitle.textContent = existingItem ? 'Edit Link' : 'Add Link';
    linkUrlInput.value = existingItem ? existingItem.url : '';
    linkTitleInput.value = existingItem ? existingItem.title : '';
    _setLinkModalError('');
    linkUrlInput.focus();
}

function hideLinkInputModal() {
    inputModalOverlay.style.display = 'none';
    _setLinkModalError('');
    activeLinkEdit = null;
}

function worldToLocalTextList(item, worldPos) {
    const dx = worldPos.x - (item.x + item.width / 2);
    const dy = worldPos.y - (item.y + item.height / 2);
    const rot = -(item.rotation || 0);
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    return {
        localX: (dx * cos - dy * sin) / (item.scaleX || 1) + item.width / 2,
        localY: (dx * sin + dy * cos) / (item.scaleY || 1) + item.height / 2,
    };
}

function getCheckboxHitIndex(item, worldPos) {
    if (!item || item.type !== 'textList') return -1;
    const listItems = Array.isArray(item.items) ? item.items : [];
    const { localX, localY } = worldToLocalTextList(item, worldPos);
    const L = getTextListLayout(item);
    let currentY = L.itemsStartY;

    for (let i = 0; i < listItems.length; i++) {
        const row = listItems[i];
        if (!row || typeof row !== 'object') { currentY += L.rowH; continue; }
        const indentOffset = (Number(row.indent) || 0) * L.indentSize;
        const cbY = currentY + (L.rowH - L.checkboxSize) / 2;
        const cbX = L.padding + indentOffset + L.handleSize + L.checkboxGap;

        if (localX >= cbX - 4 && localX <= cbX + L.checkboxSize + 3 &&
            localY >= cbY - 5 && localY <= cbY + L.checkboxSize + 5) {
            return i;
        }
        currentY += L.rowH;
    }
    return -1;
}

function getDeleteHitIndex(item, worldPos) {
    if (!item || item.type !== 'textList' || item.isPinned) return -1;
    const listItems = Array.isArray(item.items) ? item.items : [];
    const { localX, localY } = worldToLocalTextList(item, worldPos);
    const L = getTextListLayout(item);
    let currentY = L.itemsStartY;

    for (let i = 0; i < listItems.length; i++) {
        const row = listItems[i];
        if (!row || typeof row !== 'object') { currentY += L.rowH; continue; }
        const indentOffset = (Number(row.indent) || 0) * L.indentSize;
        const cbX = L.padding + indentOffset + L.handleSize + L.checkboxGap;
        const deleteX = cbX + L.checkboxSize + L.deleteGap;
        const delY = currentY + (L.rowH - L.deleteSize) / 2;

        if (localX >= deleteX - 3 && localX <= deleteX + L.deleteSize + 3 &&
            localY >= delY - 4 && localY <= delY + L.deleteSize + 4) {
            return i;
        }
        currentY += L.rowH;
    }
    return -1;
}

function getHandleHitIndex(item, worldPos) {
    if (!item || item.type !== 'textList') return -1;
    const listItems = Array.isArray(item.items) ? item.items : [];
    const { localX, localY } = worldToLocalTextList(item, worldPos);
    const L = getTextListLayout(item);
    let currentY = L.itemsStartY;

    for (let i = 0; i < listItems.length; i++) {
        const row = listItems[i];
        if (!row || typeof row !== 'object') { currentY += L.rowH; continue; }
        const indentOffset = (Number(row.indent) || 0) * L.indentSize;
        const hy = currentY + (L.rowH - L.handleSize) / 2;
        const hx = L.padding + indentOffset;

        if (localX >= hx - 5 && localX <= hx + L.handleSize + 4 &&
            localY >= hy - 5 && localY <= hy + L.handleSize + 5) {
            return i;
        }
        currentY += L.rowH;
    }
    return -1;
}

function getListRowIndexAtY(item, worldPos, { clamp = false } = {}) {
    if (!item || item.type !== 'textList') return -1;
    const listItems = Array.isArray(item.items) ? item.items : [];
    if (!listItems.length) return -1;
    const { localX, localY } = worldToLocalTextList(item, worldPos);
    if (!clamp && (localX < 0 || localX > item.width)) return -1;
    const L = getTextListLayout(item);
    const endY = L.itemsStartY + listItems.length * L.rowH;
    if (!clamp && (localY < L.itemsStartY || localY > endY)) return -1;
    const raw = Math.floor((localY - L.itemsStartY) / L.rowH);
    return Math.min(listItems.length - 1, Math.max(0, raw));
}

function getListTitleHit(item, worldPos) {
    if (!item || item.type !== 'textList' || !item.title) return false;
    const { localX, localY } = worldToLocalTextList(item, worldPos);
    const L = getTextListLayout(item);
    return localX >= 0 && localX <= item.width && localY >= L.padding - 6 && localY <= L.itemsStartY - 2;
}

function getTextListHoverControl(item, worldPos) {
    if (!item || item.type !== 'textList') return null;
    if (!item.isPinned) {
        const hIdx = getHandleHitIndex(item, worldPos);
        if (hIdx !== -1) return { item, rowIndex: hIdx, kind: 'handle' };
    }
    const cIdx = getCheckboxHitIndex(item, worldPos);
    if (cIdx !== -1) return { item, rowIndex: cIdx, kind: 'checkbox' };
    if (!item.isPinned) {
        const dIdx = getDeleteHitIndex(item, worldPos);
        if (dIdx !== -1) return { item, rowIndex: dIdx, kind: 'delete' };
    }
    if (getListTitleHit(item, worldPos)) return { item, rowIndex: -1, kind: 'title' };
    const rIdx = getListRowIndexAtY(item, worldPos);
    if (rIdx !== -1) return { item, rowIndex: rIdx, kind: 'row' };
    return null;
}

function getCounterButtonHit(item, worldPos) {
    if (item.type !== 'counter') return 0;
    const dx = worldPos.x - (item.x + item.width / 2);
    const dy = worldPos.y - (item.y + item.height / 2);
    const cos = Math.cos(-item.rotation);
    const sin = Math.sin(-item.rotation);
    const localX = dx * cos - dy * sin;
    const localY = dx * sin + dy * cos;

    const thirdW = item.width / 3;

    if (localX < -thirdW / 2) return -1;
    if (localX > thirdW / 2) return 1;

    return 0;
}

function submitLinkInputModal() {
    if (!activeLinkEdit) return;
    const validation = validateAndNormalizeLinkUrl(linkUrlInput.value);
    if (!validation.ok) {
        _setLinkModalError(validation.error);
        if (linkUrlInput) linkUrlInput.focus();
        return;
    }
    _setLinkModalError('');
    const url = validation.url;

    let title = linkTitleInput.value.trim();
    if (!title) {
        try {
            title = new URL(url).hostname.replace('www.', '');
        } catch (e) {
            title = 'Link';
        }
    }

    if (activeLinkEdit.item) {
        activeLinkEdit.item.url = url;
        activeLinkEdit.item.title = title;
        activeLinkEdit.item.iconImage = null; // Reset for reload
        delete activeLinkEdit.item.iconError;
        saveStateForUndo();
    } else {
        const newItem = {
            id: _generateFreshItemId('link'),
            type: 'link',
            url: url,
            title: title,
            x: activeLinkEdit.x,
            y: activeLinkEdit.y,
            width: 160,
            height: 48,
            rotation: 0,
            isPinned: false,
            opacity: 1,
            scaleX: 1,
            scaleY: 1,
            color: accentColor
        };
        addItemToLayeredItems(newItem);
        selectedItems = [newItem];
        bringSelectedToFront();
        saveStateForUndo();
    }
    hideLinkInputModal();
    setCurrentTool(null);
}

cancelInputBtn.onclick = hideLinkInputModal;
confirmInputBtn.onclick = submitLinkInputModal;
if (linkUrlInput) {
    linkUrlInput.addEventListener('input', () => _setLinkModalError(''));
    linkUrlInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            if (e.isComposing || e.keyCode === 229) return;
            submitLinkInputModal();
        }
    });
}
if (linkTitleInput) {
    linkTitleInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            if (e.isComposing || e.keyCode === 229) return;
            submitLinkInputModal();
        }
    });
}
if (inputModalOverlay) {
    inputModalOverlay.addEventListener('click', (e) => {
        if (e.target === inputModalOverlay) hideLinkInputModal();
    });
}

const LINK_MONOGRAM_COLORS = [
    '#D4A359', '#2589BD', '#E06C75', '#3FB978',
    '#9B7EDE', '#2EB8AC', '#E67EB3', '#C98A4B',
];

function _getLinkDomainMonogram(url, title) {
    let host = '';
    try {
        host = new URL(url).hostname.replace(/^www\./i, '');
    } catch (_) {
        host = String(title || url || '').replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0];
    }
    const clean = (host || String(title || '') || 'L').trim();
    const initialMatch = /[A-Za-z0-9]/.exec(clean);
    const letter = initialMatch ? initialMatch[0].toUpperCase() : 'L';
    let hash = 0;
    for (let i = 0; i < clean.length; i++) {
        hash = ((hash << 5) - hash + clean.charCodeAt(i)) | 0;
    }
    const bg = LINK_MONOGRAM_COLORS[Math.abs(hash) % LINK_MONOGRAM_COLORS.length];
    return { letter, bg };
}

function drawLinkItem(ctx, item) {
    if (!ctx || !item) return;
    const zoom = getEffectiveZoom(ctx);
    const w = Number(item.width) || 0;
    const h = Number(item.height) || 0;
    const safeColor = (typeof item.color === 'string' && item.color) ? item.color : accentColor;
    ctx.save();
    try {
        const cx = (Number(item.x) || 0) + w / 2;
        const cy = (Number(item.y) || 0) + h / 2;
        ctx.translate(cx, cy);
        ctx.rotate(Number(item.rotation) || 0);
        ctx.scale(item.scaleX || 1, item.scaleY || 1);
        ctx.globalAlpha *= (item.opacity ?? 1);

        const x = -w / 2;
        const y = -h / 2;

        ctx.fillStyle = '#24201B';
        ctx.strokeStyle = safeColor;
        ctx.lineWidth = 2 / zoom;

        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);

        const padding = 12 / zoom;
        const iconSize = 24 / zoom;

        if (item.iconImage instanceof HTMLImageElement && !item.iconError && item.iconImage.complete && item.iconImage.naturalWidth > 0) {
            ctx.drawImage(item.iconImage, x + padding, y + (h - iconSize) / 2, iconSize, iconSize);
        } else {
            // Local deterministic domain monogram badge (zero outbound favicon requests / zero CORS errors)
            const monogram = _getLinkDomainMonogram(item.url, item.title);
            const badgeX = x + padding;
            const badgeY = y + (h - iconSize) / 2;
            ctx.fillStyle = monogram.bg;
            ctx.fillRect(badgeX, badgeY, iconSize, iconSize);
            ctx.fillStyle = contrastInk(monogram.bg);
            ctx.font = `700 ${12 / zoom}px 'Plus Jakarta Sans', sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(monogram.letter, badgeX + iconSize / 2, badgeY + iconSize / 2 + 0.5 / zoom);
        }

        // Text handling
        ctx.fillStyle = '#F4F1EA';
        ctx.font = `500 ${14 / zoom}px 'Plus Jakarta Sans', sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';

        const textX = x + padding + iconSize + 10 / zoom;
        const title = (item.title != null && item.title !== '') ? String(item.title) : 'Link';

        // Quick Go button metrics
        const btnSize = 24 / zoom;
        const btnPadding = 8 / zoom;
        const btnX = w / 2 - btnSize - btnPadding;
        const btnY = -btnSize / 2;

        // Recalculate maxWidth to avoid covering the button
        const maxWidth = w - (textX - x) - btnSize - btnPadding - 10 / zoom;

        let displayTitle = title;
        // Iteratively truncate to fit maxWidth
        if (ctx.measureText(displayTitle).width > maxWidth) {
            while (displayTitle.length > 0 && ctx.measureText(displayTitle + '...').width > maxWidth) {
                displayTitle = displayTitle.substring(0, displayTitle.length - 1);
            }
            displayTitle += '...';
        }

        ctx.fillText(displayTitle, textX, y + h / 2);

        // Quick Go button rendering with hover effect
        ctx.fillStyle = item.isHovered ? '#3A342C' : '#121110';
        ctx.fillRect(btnX, btnY, btnSize, btnSize);

        ctx.strokeStyle = '#7A6E60';
        ctx.lineWidth = 1 / zoom;
        ctx.strokeRect(btnX, btnY, btnSize, btnSize);

        // External link icon arrow
        ctx.beginPath();
        ctx.lineWidth = 2 / zoom;
        ctx.strokeStyle = '#F4F1EA';
        const arrowPadding = 6 / zoom;
        const ax = btnX + arrowPadding;
        const ay = btnY + btnSize - arrowPadding;
        const ax2 = btnX + btnSize - arrowPadding;
        const ay2 = btnY + arrowPadding;

        ctx.moveTo(ax, ay);
        ctx.lineTo(ax2, ay2);
        ctx.moveTo(ax2 - 6 / zoom, ay2);
        ctx.lineTo(ax2, ay2);
        ctx.lineTo(ax2, ay2 + 6 / zoom);
        ctx.stroke();
    } finally {
        ctx.restore();
    }
}

// --- COLOR UTILITIES (shared by Moodtone Canvas Object) ---
function hexToHsl(hex) {
    if (typeof hex !== 'string') return { h: 0, s: 0, l: 0 };
    let result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!result) return { h: 0, s: 0, l: 0 };
    let r = parseInt(result[1], 16) / 255, g = parseInt(result[2], 16) / 255, b = parseInt(result[3], 16) / 255;
    let max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h, s, l = (max + min) / 2;
    if (max === min) { h = s = 0; } else {
        let d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r: h = (g - b) / d + (g < b ? 6 : 0); break;
            case g: h = (b - r) / d + 2; break;
            case b: h = (r - g) / d + 4; break;
        } h /= 6;
    }
    return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
}

function hslToHex(h, s, l) {
    l /= 100; const a = s * Math.min(l, 1 - l) / 100;
    const f = n => { const k = (n + h / 30) % 12; const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1); return Math.round(255 * color).toString(16).padStart(2, '0'); };
    return `#${f(0)}${f(8)}${f(4)}`;
}

function paletteFromImage(img, count) {
    const want = count || 5;
    const size = 24;
    const sample = document.createElement('canvas');
    sample.width = size;
    sample.height = size;
    const g = sample.getContext('2d');
    g.drawImage(img, 0, 0, size, size);
    const data = g.getImageData(0, 0, size, size).data;
    const buckets = new Map();
    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) continue;
        const quant = (v) => Math.min(255, Math.round(v / 16) * 16);
        const r = quant(data[i]);
        const gc = quant(data[i + 1]);
        const b = quant(data[i + 2]);
        const key = (r << 16) | (gc << 8) | b;
        buckets.set(key, (buckets.get(key) || 0) + 1);
    }
    return [...buckets.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, want)
        .map(([key]) => '#' + key.toString(16).padStart(6, '0'));
}

function hexToRgb(hex) {
    if (typeof hex !== 'string') return '';
    let result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result ? `${parseInt(result[1], 16)}, ${parseInt(result[2], 16)}, ${parseInt(result[3], 16)}` : '';
}

function hexToCmyk(hex) {
    if (typeof hex !== 'string') return '';
    let result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!result) return '';
    let r = parseInt(result[1], 16) / 255, g = parseInt(result[2], 16) / 255, b = parseInt(result[3], 16) / 255;
    let k = 1 - Math.max(r, g, b);
    if (k === 1) return '0, 0, 0, 100';
    let c = Math.round(((1 - r - k) / (1 - k)) * 100);
    let m = Math.round(((1 - g - k) / (1 - k)) * 100);
    let y = Math.round(((1 - b - k) / (1 - k)) * 100);
    return `${c}, ${m}, ${y}, ${Math.round(k * 100)}`;
}

function generatePalette(baseHex, mode, lockedColors) {
    if (typeof baseHex !== 'string' || !baseHex.trim()) {
        baseHex = '#D4A359';
    } else {
        let cleanBase = baseHex.trim().replace(/^#/, '');
        if (cleanBase.length === 3) cleanBase = cleanBase[0] + cleanBase[0] + cleanBase[1] + cleanBase[1] + cleanBase[2] + cleanBase[2];
        baseHex = /^[0-9a-fA-F]{6}$/.test(cleanBase) ? ('#' + cleanBase) : '#D4A359';
    }
    const hsl = hexToHsl(baseHex);
    let colors = [];

    if (mode === 'shades') {
        const l = hsl.l;
        if (l === 0) {
            colors = [baseHex, hslToHex(hsl.h, hsl.s, 12), hslToHex(hsl.h, hsl.s, 25), hslToHex(hsl.h, hsl.s, 50), hslToHex(hsl.h, hsl.s, 75)];
        } else if (l === 100) {
            colors = [hslToHex(hsl.h, hsl.s, 25), hslToHex(hsl.h, hsl.s, 50), hslToHex(hsl.h, hsl.s, 75), hslToHex(hsl.h, hsl.s, 88), baseHex];
        } else {
            let l0, l1, l3, l4;
            if (l >= 45) {
                l1 = l - 20;
                l0 = l - 40;
            } else {
                l1 = Math.max(5, Math.round(l * 0.6));
                l0 = Math.max(0, Math.round(l * 0.25));
                if (l1 >= l) l1 = Math.max(3, l - 1);
                if (l0 >= l1) l0 = Math.max(0, l1 - 3);
            }
            if (l <= 55) {
                l3 = l + 20;
                l4 = l + 40;
            } else {
                l3 = Math.min(95, Math.round(l + (100 - l) * 0.4));
                l4 = Math.min(100, Math.round(l + (100 - l) * 0.75));
                if (l3 <= l) l3 = Math.min(97, l + 1);
                if (l4 <= l3) l4 = Math.min(100, l3 + 3);
            }
            colors = [
                hslToHex(hsl.h, hsl.s, l0),
                hslToHex(hsl.h, hsl.s, l1),
                baseHex,
                hslToHex(hsl.h, hsl.s, l3),
                hslToHex(hsl.h, hsl.s, l4)
            ];
        }
    } else if (mode === 'tones') {
        const s = hsl.s;
        if (s === 0) {
            colors = [baseHex, hslToHex(hsl.h, 15, hsl.l), hslToHex(hsl.h, 30, hsl.l), hslToHex(hsl.h, 55, hsl.l), hslToHex(hsl.h, 80, hsl.l)];
        } else if (s === 100) {
            colors = [hslToHex(hsl.h, 25, hsl.l), hslToHex(hsl.h, 50, hsl.l), hslToHex(hsl.h, 75, hsl.l), hslToHex(hsl.h, 88, hsl.l), baseHex];
        } else {
            let s0, s1, s3, s4;
            if (s >= 45) {
                s1 = s - 20;
                s0 = s - 40;
            } else {
                s1 = Math.max(5, Math.round(s * 0.6));
                s0 = Math.max(0, Math.round(s * 0.25));
                if (s1 >= s) s1 = Math.max(3, s - 1);
                if (s0 >= s1) s0 = Math.max(0, s1 - 3);
            }
            if (s <= 55) {
                s3 = s + 20;
                s4 = s + 40;
            } else {
                s3 = Math.min(95, Math.round(s + (100 - s) * 0.4));
                s4 = Math.min(100, Math.round(s + (100 - s) * 0.75));
                if (s3 <= s) s3 = Math.min(97, s + 1);
                if (s4 <= s3) s4 = Math.min(100, s3 + 3);
            }
            colors = [
                hslToHex(hsl.h, s0, hsl.l),
                hslToHex(hsl.h, s1, hsl.l),
                baseHex,
                hslToHex(hsl.h, s3, hsl.l),
                hslToHex(hsl.h, s4, hsl.l)
            ];
        }
    } else if (mode === 'harmonies') {
        // Analogous: ±15°, ±30° around the base
        colors = [
            hslToHex((hsl.h - 30 + 360) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h - 15 + 360) % 360, hsl.s, hsl.l),
            baseHex,
            hslToHex((hsl.h + 15) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h + 30) % 360, hsl.s, hsl.l)
        ];
    } else if (mode === 'complementary') {
        // Base, base-warm split, midpoint, comp-cool split, complement (180°)
        const comp = (hsl.h + 180) % 360;
        colors = [
            baseHex,
            hslToHex((hsl.h + 30) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h + 90) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h + 150) % 360, hsl.s, hsl.l),
            hslToHex(comp, hsl.s, hsl.l)
        ];
    } else if (mode === 'split-complementary') {
        // Base + two colors flanking its complement (150° and 210°)
        const splitA = (hsl.h + 150) % 360;
        const splitB = (hsl.h + 210) % 360;
        colors = [
            hslToHex(splitA, hsl.s, Math.max(5, hsl.l - 15)),
            hslToHex(splitA, hsl.s, hsl.l),
            baseHex,
            hslToHex(splitB, hsl.s, hsl.l),
            hslToHex(splitB, hsl.s, Math.min(95, hsl.l + 15))
        ];
    } else if (mode === 'triadic') {
        // Three hues at 120° intervals, with lighter/darker variants
        const t1 = (hsl.h + 120) % 360;
        const t2 = (hsl.h + 240) % 360;
        colors = [
            hslToHex(t2, hsl.s, hsl.l),
            hslToHex(t2, hsl.s, Math.min(95, hsl.l + 15)),
            baseHex,
            hslToHex(t1, hsl.s, Math.min(95, hsl.l + 15)),
            hslToHex(t1, hsl.s, hsl.l)
        ];
    } else if (mode === 'tetradic') {
        // Four hues at 90° intervals
        colors = [
            baseHex,
            hslToHex((hsl.h + 90) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h + 180) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h + 270) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h + 45) % 360, hsl.s, Math.min(95, hsl.l + 10))
        ];
    }

    // Ensure all adjacent generated swatches have distinct hex values
    for (let i = 0; i < colors.length - 1; i++) {
        if (colors[i].toLowerCase() === colors[i + 1].toLowerCase()) {
            const targetIdx = (colors[i].toLowerCase() === baseHex.toLowerCase()) ? i + 1 : i;
            const parsed = hexToHsl(colors[targetIdx]);
            const nudgedL = parsed.l > 50 ? Math.max(0, parsed.l - 4) : Math.min(100, parsed.l + 4);
            const nudged = hslToHex(parsed.h, parsed.s, nudgedL);
            if (nudged.toLowerCase() !== (targetIdx === i ? colors[i + 1] : colors[i]).toLowerCase()) {
                colors[targetIdx] = nudged;
            } else {
                const val = parseInt(colors[targetIdx].slice(1), 16);
                colors[targetIdx] = '#' + (val > 0 ? (val - 0x010101) : 0x010101).toString(16).padStart(6, '0');
            }
        }
    }

    // Apply locked colors — locked slots keep their existing value
    if (Array.isArray(lockedColors) && lockedColors.length) {
        lockedColors.forEach((lockedHex, i) => {
            if (typeof lockedHex === 'string' && lockedHex && i < colors.length) colors[i] = lockedHex;
        });
    }

    return colors;
}

function getContrastTextColor(hex) {
    if (typeof hex !== 'string' || !hex) return '#000000';
    let clean = hex.replace('#', '').trim();
    if (clean.length === 3) {
        clean = clean.split('').map(c => c + c).join('');
    }
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#000000';
    const r = parseInt(clean.substring(0, 2), 16) / 255;
    const g = parseInt(clean.substring(2, 4), 16) / 255;
    const b = parseInt(clean.substring(4, 6), 16) / 255;

    const toLinear = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    const L = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);

    const contrastWhite = 1.05 / (L + 0.05);
    const contrastBlack = (L + 0.05) / 0.05;

    return contrastBlack >= contrastWhite ? '#000000' : '#ffffff';
}
window.getContrastTextColor = getContrastTextColor;

// --- STORYFLOW ---
// storyflowAnimaticTimer & storyflowFullscreenTimer declared at top of script.js (TDZ-safe)

function setStoryflowIcon(btn, name) {
    if (!btn) return;
    let icon = btn.querySelector('iconify-icon');
    if (!icon) {
        btn.textContent = '';
        icon = document.createElement('iconify-icon');
        icon.setAttribute('width', '16');
        icon.setAttribute('height', '16');
        btn.appendChild(icon);
    }
    icon.setAttribute('icon', 'lucide:' + name);
}

function stopStoryflowAnimatic() {
    if (storyflowAnimaticTimer) {
        clearTimeout(storyflowAnimaticTimer);
        storyflowAnimaticTimer = 0;
    }
    document.querySelectorAll('.story-card.animatic-current').forEach((card) => card.classList.remove('animatic-current'));
    const btn = document.getElementById('storyflow-play-btn');
    if (btn) {
        setStoryflowIcon(btn, 'play');
        btn.classList.remove('is-playing');
    }
}

const STORY_SKETCH_SWATCHES = Object.freeze([
    { color: '#ff4d6a', label: 'Coral Red' },
    { color: '#D4A359', label: 'Gold' },
    { color: '#2589BD', label: 'Cobalt' },
    { color: '#F4F1EA', label: 'Ivory' },
    { color: '#121110', label: 'Ink' }
]);
const STORY_SKETCH_WIDTHS = Object.freeze([2, 4, 8]);

function parseStoryflowDuration(raw, fallback = 3) {
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.max(0.2, Math.round(parsed * 10) / 10);
}

function renderSketchToCanvas(canvasEl, strokes, fallbackW = 320, fallbackH = 180) {
    if (!canvasEl) return;
    const rect = canvasEl.getBoundingClientRect ? canvasEl.getBoundingClientRect() : null;
    const w = Math.max(1, Math.round((rect && rect.width) || canvasEl.clientWidth || fallbackW || 320));
    const h = Math.max(1, Math.round((rect && rect.height) || canvasEl.clientHeight || fallbackH || 180));
    if (canvasEl.width !== w) canvasEl.width = w;
    if (canvasEl.height !== h) canvasEl.height = h;
    const g = canvasEl.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, w, h);
    if (!Array.isArray(strokes) || strokes.length === 0) return;
    const widthScale = Math.max(0.75, Math.min(3, w / 320));
    g.lineCap = 'round';
    g.lineJoin = 'round';
    strokes.forEach(stroke => {
        if (!stroke || !Array.isArray(stroke.points) || stroke.points.length < 2) return;
        const baseWidth = Number.isFinite(Number(stroke.width)) ? Math.max(1, Math.min(24, Number(stroke.width))) : 4;
        g.beginPath();
        g.strokeStyle = (typeof stroke.color === 'string' && stroke.color) ? stroke.color : MOODFLOW_EXPORT_THEME.sketchColor;
        g.lineWidth = Math.max(1, baseWidth * widthScale);
        stroke.points.forEach((p, i) => {
            if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
            const x = p.x * w;
            const y = p.y * h;
            if (i === 0) g.moveTo(x, y);
            else g.lineTo(x, y);
        });
        g.stroke();
    });
}

function syncOverlaySketchCanvas(canvasEl, imgEl, containerEl, strokes) {
    if (!canvasEl) return;
    const validStrokes = Array.isArray(strokes) ? strokes.filter(s => s && Array.isArray(s.points) && s.points.length >= 2) : [];
    if (validStrokes.length === 0) {
        canvasEl.style.left = '';
        canvasEl.style.top = '';
        canvasEl.style.width = '';
        canvasEl.style.height = '';
        const g = canvasEl.getContext('2d');
        if (g) g.clearRect(0, 0, canvasEl.width, canvasEl.height);
        canvasEl.hidden = true;
        return;
    }
    canvasEl.hidden = false;
    const paintAligned = () => {
        if (imgEl && !imgEl.hidden && containerEl) {
            if (imgEl.offsetParent === containerEl && imgEl.offsetWidth > 0 && imgEl.offsetHeight > 0) {
                canvasEl.style.left = `${imgEl.offsetLeft}px`;
                canvasEl.style.top = `${imgEl.offsetTop}px`;
                canvasEl.style.width = `${imgEl.offsetWidth}px`;
                canvasEl.style.height = `${imgEl.offsetHeight}px`;
                renderSketchToCanvas(canvasEl, validStrokes, imgEl.offsetWidth, imgEl.offsetHeight);
                return;
            }
            const imgRect = imgEl.getBoundingClientRect();
            const parentRect = containerEl.getBoundingClientRect();
            if (imgRect.width > 0 && imgRect.height > 0 && parentRect.width > 0) {
                canvasEl.style.left = `${imgRect.left - parentRect.left}px`;
                canvasEl.style.top = `${imgRect.top - parentRect.top}px`;
                canvasEl.style.width = `${imgRect.width}px`;
                canvasEl.style.height = `${imgRect.height}px`;
                renderSketchToCanvas(canvasEl, validStrokes, imgRect.width, imgRect.height);
                return;
            }
        }
        canvasEl.style.left = '0';
        canvasEl.style.top = '0';
        canvasEl.style.width = '100%';
        canvasEl.style.height = '100%';
        const fallbackRect = containerEl ? containerEl.getBoundingClientRect() : null;
        renderSketchToCanvas(canvasEl, validStrokes, fallbackRect?.width || 640, fallbackRect?.height || 360);
    };
    requestAnimationFrame(paintAligned);
    if (imgEl && !imgEl.complete) {
        imgEl.addEventListener('load', () => requestAnimationFrame(paintAligned), { once: true });
    }
}

let _storyflowFullscreenActiveStrokes = null;
function _syncFullscreenSketchOnResize() {
    const root = document.getElementById('storyflow-fullscreen');
    if (!root || root.hidden) return;
    const img = document.getElementById('storyflow-fullscreen-image');
    const sketchCanvas = document.getElementById('storyflow-fullscreen-sketch');
    const still = root.querySelector('.storyflow-fullscreen-still');
    syncOverlaySketchCanvas(sketchCanvas, img, still, _storyflowFullscreenActiveStrokes);
}
window.addEventListener('resize', _syncFullscreenSketchOnResize);

function playStoryflowAnimatic(project) {
    const btn = document.getElementById('storyflow-play-btn');
    if (btn && btn.classList.contains('is-playing')) {
        stopStoryflowAnimatic();
        return;
    }
    if (!project || project.type !== 'storyflow' || !project.data || !project.data.frames || !project.data.frames.length) {
        showToast('Add a frame before playing.', 'error');
        return;
    }
    stopStoryflowAnimatic();
    stopStoryflowFullscreen();
    if (btn) {
        setStoryflowIcon(btn, 'square');
        btn.classList.add('is-playing');
    }
    const showFrame = (index) => {
        const playing = document.getElementById('storyflow-play-btn');
        if (!playing || !playing.classList.contains('is-playing')) return;
        const cards = document.querySelectorAll('#storyflow-scroll-area .story-card');
        cards.forEach((card, i) => card.classList.toggle('animatic-current', i === index));
        if (cards[index] && cards[index].scrollIntoView) cards[index].scrollIntoView({ inline: 'center', block: 'nearest' });
        const frame = project.data.frames[index];
        const seconds = parseStoryflowDuration(frame && frame.meta && frame.meta.duration, 3);
        if (index + 1 < project.data.frames.length) {
            storyflowAnimaticTimer = setTimeout(() => showFrame(index + 1), seconds * 1000);
        } else {
            storyflowAnimaticTimer = setTimeout(() => stopStoryflowAnimatic(), seconds * 1000);
        }
    };
    showFrame(0);
}

const storyflowPlayBtn = document.getElementById('storyflow-play-btn');
if (storyflowPlayBtn) {
    storyflowPlayBtn.addEventListener('click', () => {
        const project = projects.find((p) => p.id === activeProjectId);
        playStoryflowAnimatic(project);
    });
}

function stopStoryflowFullscreen() {
    if (storyflowFullscreenTimer) {
        clearTimeout(storyflowFullscreenTimer);
        storyflowFullscreenTimer = 0;
    }
    _storyflowFullscreenActiveStrokes = null;
    const sketchCanvas = document.getElementById('storyflow-fullscreen-sketch');
    if (sketchCanvas) {
        const g = sketchCanvas.getContext('2d');
        if (g) g.clearRect(0, 0, sketchCanvas.width, sketchCanvas.height);
        sketchCanvas.hidden = true;
    }
    const root = document.getElementById('storyflow-fullscreen');
    if (root) root.hidden = true;
    const btn = document.getElementById('storyflow-fullscreen-btn');
    if (btn) btn.classList.remove('is-playing');
    if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
    }
}

function showStoryflowFullscreenFrame(project, index) {
    const root = document.getElementById('storyflow-fullscreen');
    const frame = project && project.data && project.data.frames ? project.data.frames[index] : null;
    if (!root || !frame) return;
    root.hidden = false;
    root.dataset.frameIndex = String(index);
    const img = document.getElementById('storyflow-fullscreen-image');
    const empty = document.getElementById('storyflow-fullscreen-empty');
    const title = document.getElementById('storyflow-fullscreen-title');
    const text = document.getElementById('storyflow-fullscreen-text');
    const sketchCanvas = document.getElementById('storyflow-fullscreen-sketch');
    const still = root.querySelector('.storyflow-fullscreen-still');
    if (img) {
        const safeImg = (typeof frame.image === 'string' && globalImageCache[frame.image])
            ? globalImageCache[frame.image]
            : frame.image;
        if (_isSafeInlineImageDataUrl(safeImg)) {
            img.src = safeImg.trim();
            img.hidden = false;
            if (empty) empty.hidden = true;
        } else {
            img.removeAttribute('src');
            img.hidden = true;
            if (empty) empty.hidden = false;
        }
    }
    _storyflowFullscreenActiveStrokes = frame.sketch || [];
    syncOverlaySketchCanvas(sketchCanvas, img, still, _storyflowFullscreenActiveStrokes);
    if (title) title.textContent = frame.title || '';
    if (text) text.textContent = frame.description || '';
}

function playStoryflowFullscreen(project) {
    const btn = document.getElementById('storyflow-fullscreen-btn');
    if (btn && btn.classList.contains('is-playing')) {
        stopStoryflowFullscreen();
        return;
    }
    if (!project || project.type !== 'storyflow' || !project.data || !project.data.frames || !project.data.frames.length) {
        showToast('Add a frame before playing.', 'error');
        return;
    }
    stopStoryflowAnimatic();
    stopStoryflowFullscreen();
    if (btn) btn.classList.add('is-playing');
    const root = document.getElementById('storyflow-fullscreen');
    if (root && root.requestFullscreen) {
        try {
            const pending = root.requestFullscreen();
            if (pending && typeof pending.catch === 'function') {
                pending.catch(() => { root.dataset.fullscreenRefused = '1'; });
            }
        } catch (err) {
            root.dataset.fullscreenRefused = '1';
        }
    }
    const show = (index) => {
        const playing = document.getElementById('storyflow-fullscreen-btn');
        if (!playing || !playing.classList.contains('is-playing')) return;
        showStoryflowFullscreenFrame(project, index);
        const frame = project.data.frames[index];
        const seconds = parseStoryflowDuration(frame && frame.meta && frame.meta.duration, 3);
        if (index + 1 < project.data.frames.length) {
            storyflowFullscreenTimer = setTimeout(() => show(index + 1), seconds * 1000);
        } else {
            storyflowFullscreenTimer = setTimeout(() => stopStoryflowFullscreen(), seconds * 1000);
        }
    };
    show(0);
}

const storyflowFullscreenBtn = document.getElementById('storyflow-fullscreen-btn');
if (storyflowFullscreenBtn) {
    storyflowFullscreenBtn.addEventListener('click', () => {
        const project = projects.find((p) => p.id === activeProjectId);
        playStoryflowFullscreen(project);
    });
}
const storyflowFullscreenClose = document.getElementById('storyflow-fullscreen-close');
if (storyflowFullscreenClose) {
    storyflowFullscreenClose.addEventListener('click', () => stopStoryflowFullscreen());
}
document.addEventListener('fullscreenchange', () => {
    const root = document.getElementById('storyflow-fullscreen');
    if (!root || root.hidden || document.fullscreenElement) return;
    stopStoryflowFullscreen();
});
document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' && e.key !== 'Esc') return;
    const root = document.getElementById('storyflow-fullscreen');
    if (!root || root.hidden) return;
    stopStoryflowFullscreen();
}, true);

function addStoryflowFrames(project, count) {
    if (window.isShareReadOnly()) return 0;
    if (!project || !project.data) return 0;
    if (!project.data.frames) project.data.frames = [];
    let n = Math.floor(Number(count));
    if (!Number.isFinite(n) || n < 1) {
        showToast('Enter how many frames to add.', 'error');
        return 0;
    }
    if (n > 200) {
        n = 200;
        showToast('Added 200 frames. That is the most at once.');
    }
    const stamp = Date.now();
    const start = project.data.frames.length;
    for (let i = 0; i < n; i++) {
        project.data.frames.push({
            id: stamp + '-' + (start + i),
            title: '',
            image: null,
            description: '',
            meta: { duration: '3s', camera: '', audio: '', artist: '' }
        });
    }
    renderStoryflowView(project);
    saveToBrowser();
    const scrollAreaNow = document.getElementById('storyflow-scroll-area') || storyflowContainer;
    if (scrollAreaNow) {
        scrollAreaNow.scrollLeft = scrollAreaNow.scrollWidth;
        if (typeof updateStoryflowMinimapViewport === 'function') updateStoryflowMinimapViewport();
    }
    setTimeout(() => {
        const scrollArea = document.getElementById('storyflow-scroll-area') || storyflowContainer;
        if (scrollArea) {
            scrollArea.scrollTo({ left: scrollArea.scrollWidth, behavior: 'smooth' });
            if (typeof updateStoryflowMinimapViewport === 'function') updateStoryflowMinimapViewport();
        }
    }, 50);
    return n;
}

function renderStoryflowView(project) {
    if (!storyflowContainer) return;
    const ro = window.isShareReadOnly();
    const scrollArea = document.getElementById('storyflow-scroll-area');
    if (!scrollArea) return;
    const scriptView = document.getElementById('storyflow-script-view');
    const scriptBtn = document.getElementById('storyflow-script-btn');
    const keepScript = !!(scriptView && !scriptView.hidden);
    scrollArea.hidden = false;
    if (!keepScript) {
        if (scriptView) scriptView.hidden = true;
        if (scriptBtn) scriptBtn.classList.remove('is-open');
    }
    
    scrollArea.innerHTML = '';
    const storyList = document.createElement('div');
    storyList.className = 'storyflow-list';

    updateStoryflowStats(project);

    project.data.frames.forEach((frame, index) => {
        storyList.appendChild(createStoryCard(project, frame, index));
    });

    storyList.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (window.isShareReadOnly()) return;
        document.querySelectorAll('.story-card.drag-target').forEach(c => c.classList.remove('drag-target'));
        const dropTargetCard = e.target.closest('.story-card');
        if (dropTargetCard && !dropTargetCard.classList.contains('dragging')) {
            dropTargetCard.classList.add('drag-target');
        }
    });

    storyList.addEventListener('dragleave', (e) => {
        if (!e.relatedTarget || !storyList.contains(e.relatedTarget)) {
            document.querySelectorAll('.story-card.drag-target').forEach(c => c.classList.remove('drag-target'));
        }
    });

    storyList.addEventListener('drop', (e) => {
        e.preventDefault();
        if (window.isShareReadOnly()) return;
        const oldIndexStr = e.dataTransfer.getData('text/story-frame-index');
        if (!oldIndexStr) return;
        const oldIndex = Number.parseInt(oldIndexStr, 10);
        const frames = project.data.frames;
        if (!Array.isArray(frames) || !Number.isInteger(oldIndex) || oldIndex < 0 || oldIndex >= frames.length) return;
        const dropTargetCard = e.target.closest('.story-card');
        if (!dropTargetCard) return;

        const allCards = Array.from(storyList.querySelectorAll('.story-card'));
        const newIndex = allCards.indexOf(dropTargetCard);

        document.querySelectorAll('.story-card.drag-target').forEach(c => c.classList.remove('drag-target'));

        if (Number.isInteger(newIndex) && newIndex >= 0 && newIndex < frames.length && oldIndex !== newIndex) {
            const [movedFrame] = frames.splice(oldIndex, 1);
            frames.splice(newIndex, 0, movedFrame);
            renderStoryflowView(project);
            saveToBrowser();
        }
    });

    scrollArea.appendChild(storyList);

    if (!project.data.frames.length) {
        const empty = document.createElement('div');
        empty.id = 'storyflow-empty-guide';
        empty.className = 'board-empty-guide';
        const title = document.createElement('p');
        title.className = 'board-empty-title';
        title.textContent = 'No frames yet';
        const detail = document.createElement('p');
        detail.textContent = ro ? 'No storyboard frames yet.' : 'Add a frame to start the story, then drop or paste a picture into it.';
        empty.append(title, detail);
        if (!ro) {
            const addBtn = document.createElement('button');
            addBtn.id = 'storyflow-empty-add';
            addBtn.type = 'button';
            addBtn.textContent = 'Add a frame';
            addBtn.onclick = () => {
                project.data.frames.push({
                    id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
                    title: '',
                    image: null,
                    description: '',
                    meta: { duration: '3s', camera: '', audio: '' }
                });
                renderStoryflowView(project);
                saveToBrowser();
            };
            empty.append(addBtn);
        }
        scrollArea.appendChild(empty);
    }

    const storyflowAddFrameBtn = document.getElementById('storyflow-add-frame-btn');
    if (storyflowAddFrameBtn) {
        storyflowAddFrameBtn.hidden = ro;
        storyflowAddFrameBtn.onclick = () => { if (!ro) addStoryflowFrames(project, 1); };
    }
    document.querySelectorAll('.storyflow-add-many-preset').forEach((btn) => {
        btn.hidden = ro;
        btn.onclick = () => { if (!ro) addStoryflowFrames(project, btn.dataset.count); };
    });
    const storyflowAddCountBtn = document.getElementById('storyflow-add-count-btn');
    const storyflowAddCount = document.getElementById('storyflow-add-count');
    if (storyflowAddCountBtn && storyflowAddCount) {
        storyflowAddCountBtn.hidden = ro;
        storyflowAddCount.hidden = ro;
        storyflowAddCountBtn.onclick = () => { if (!ro) addStoryflowFrames(project, storyflowAddCount.value); };
    }
    document.querySelectorAll('.storyflow-add-multi, .storyflow-add-many, .storyflow-add-many-group').forEach((grp) => {
        grp.hidden = ro;
    });

    const storyflowScrollStartBtn = document.getElementById('storyflow-scroll-start-btn');
    if (storyflowScrollStartBtn) {
        storyflowScrollStartBtn.onclick = () => {
            const scrollArea = document.getElementById('storyflow-scroll-area') || storyflowContainer;
            if (scrollArea) {
                scrollArea.scrollTo({ left: 0, behavior: 'auto' });
                scrollArea.scrollLeft = 0;
            }
            if (typeof updateStoryflowMinimapViewport === 'function') updateStoryflowMinimapViewport();
        };
    }

    const minimapTrack = document.getElementById('storyflow-minimap-track');
    const minimapViewport = document.getElementById('storyflow-minimap-viewport');
    const toggleTintBtn = document.getElementById('storyflow-toggle-tint-btn');
    
    if (toggleTintBtn && minimapTrack) {
        toggleTintBtn.onclick = () => {
            toggleTintBtn.classList.toggle('active');
            minimapTrack.classList.toggle('hide-tint');
        };
    }
    
    if (minimapTrack && minimapViewport) {
        minimapTrack.innerHTML = '';
        project.data.frames.forEach((frame, index) => {
            const miniframe = document.createElement('div');
            miniframe.className = 'minimap-frame';
            const status = frame && frame.meta ? frame.meta.status : null;
            const isApproved = status === 'approved';
            const isWip = status === 'wip';
            if (isApproved) {
                miniframe.classList.add('status-approved');
            } else if (isWip) {
                miniframe.classList.add('status-wip');
            } else {
                miniframe.classList.add('status-not-started');
            }

            const thumb = document.createElement('div');
            thumb.className = 'minimap-frame-thumb';
            const resolvedMinimapSrc = (typeof frame.image === 'string' && globalImageCache[frame.image])
                ? globalImageCache[frame.image]
                : frame.image;
            if (_isSafeInlineImageDataUrl(resolvedMinimapSrc)) {
                const thumbImg = document.createElement('img');
                thumbImg.src = resolvedMinimapSrc.trim();
                thumbImg.alt = '';
                thumbImg.decoding = 'async';
                thumbImg.loading = 'lazy';
                thumbImg.draggable = false;
                thumbImg.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;pointer-events:none;';
                thumb.appendChild(thumbImg);
            }

            const lightsGroup = document.createElement('div');
            lightsGroup.className = 'minimap-status-lights';
            lightsGroup.setAttribute('role', 'group');
            lightsGroup.setAttribute('aria-label', 'Status');

            const approvedLight = document.createElement('span');
            approvedLight.className = `minimap-status-light light-approved status-approved-light ${isApproved ? 'on is-on' : 'off is-off'}`;
            approvedLight.dataset.status = 'approved';
            const approvedLabel = `Approved: ${isApproved ? 'on' : 'off'}`;
            approvedLight.setAttribute('aria-label', approvedLabel);
            approvedLight.title = approvedLabel;

            const wipLight = document.createElement('span');
            wipLight.className = `minimap-status-light light-wip status-wip-light ${isWip ? 'on is-on' : 'off is-off'}`;
            wipLight.dataset.status = 'wip';
            const wipLabel = `WIP: ${isWip ? 'on' : 'off'}`;
            wipLight.setAttribute('aria-label', wipLabel);
            wipLight.title = wipLabel;

            lightsGroup.append(approvedLight, wipLight);
            miniframe.append(thumb, lightsGroup);
            minimapTrack.appendChild(miniframe);
        });
        if (typeof updateStoryflowMinimapViewport === 'function') {
            updateStoryflowMinimapViewport();
        }
        setTimeout(() => {
            if (typeof updateStoryflowMinimapViewport === 'function') {
                updateStoryflowMinimapViewport();
            }
        }, 50);
    }
    if (keepScript) renderStoryflowScript(project);
}

function renderStoryflowScript(project) {
    const view = document.getElementById('storyflow-script-view');
    if (!view || !project || !project.data) return;
    const ro = window.isShareReadOnly();
    view.innerHTML = '';
    const frames = project.data.frames || [];
    if (!frames.length) {
        const empty = document.createElement('p');
        empty.className = 'story-script-empty';
        empty.textContent = 'No frames to script yet.';
        view.appendChild(empty);
        return;
    }
    const list = document.createElement('div');
    list.className = 'story-script-list';
    frames.forEach((frame, index) => {
        const row = document.createElement('div');
        row.className = 'story-script-row';
        const num = document.createElement('span');
        num.className = 'story-script-index';
        num.textContent = String(index + 1);
        const title = document.createElement('input');
        title.className = 'story-script-title';
        title.type = 'text';
        title.placeholder = ro ? '' : 'Frame title';
        title.value = frame.title || '';
        title.readOnly = ro;
        if (!ro) {
            title.addEventListener('input', () => {
                frame.title = title.value;
                const cardTitle = document.querySelectorAll('#storyflow-scroll-area .story-title-input')[index];
                if (cardTitle && document.activeElement !== cardTitle) cardTitle.value = title.value;
                scheduleAutoSave();
            });
        }
        const action = document.createElement('textarea');
        action.className = 'story-script-action';
        action.placeholder = ro ? '' : 'Action / dialogue';
        action.value = frame.description || '';
        action.readOnly = ro;
        if (!ro) {
            action.addEventListener('input', () => {
                frame.description = action.value;
                const cardAction = document.querySelectorAll('#storyflow-scroll-area .story-desc-area')[index];
                if (cardAction && document.activeElement !== cardAction) cardAction.value = action.value;
                scheduleAutoSave();
            });
        }
        row.append(num, title, action);
        list.appendChild(row);
    });
    view.appendChild(list);
}

function toggleStoryflowScript(project) {
    const view = document.getElementById('storyflow-script-view');
    const scroll = document.getElementById('storyflow-scroll-area');
    const btn = document.getElementById('storyflow-script-btn');
    if (!view || !scroll || !project) return;
    const opening = view.hidden;
    if (opening) {
        renderStoryflowScript(project);
        view.hidden = false;
        scroll.hidden = false;
        if (btn) btn.classList.add('is-open');
        return;
    }
    view.hidden = true;
    scroll.hidden = false;
    if (btn) btn.classList.remove('is-open');
    renderStoryflowView(project);
}

const storyflowScriptBtn = document.getElementById('storyflow-script-btn');
if (storyflowScriptBtn) {
    storyflowScriptBtn.addEventListener('click', () => {
        const project = projects.find((p) => p.id === activeProjectId);
        if (!project || project.type !== 'storyflow') return;
        toggleStoryflowScript(project);
    });
}

function createStoryCard(project, frame, index) {
    const ro = window.isShareReadOnly();
    const card = document.createElement('div');
    card.className = 'story-card';
    card.draggable = false;

    if (!ro) {
        card.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData('text/story-frame-index', index);
            setTimeout(() => card.classList.add('dragging'), 0);
        });
        card.addEventListener('dragend', () => {
            card.classList.remove('dragging');
            card.draggable = false;
            document.querySelectorAll('.story-card.drag-target').forEach(c => c.classList.remove('drag-target'));
        });
    }

    card.addEventListener('contextmenu', e => {
        if (ro) {
            e.preventDefault();
            return;
        }
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
            return;
        }
        e.preventDefault();
        document.querySelectorAll('.context-menu').forEach(m => m.style.display = 'none');
        sfContextMenu.dataset.frameIndex = index;
        showAndPositionMenu(sfContextMenu, e);
    });

    const header = document.createElement('div');
    header.className = 'story-card-header';
    const indexSpan = document.createElement('span');
    indexSpan.className = 'story-card-index';
    indexSpan.textContent = index + 1;
    
    const dragHandle = document.createElement('div');
    dragHandle.className = 'story-drag-handle';
    dragHandle.hidden = ro;
    
    const dragIcon = document.createElement('iconify-icon');
    dragIcon.setAttribute('icon', 'lucide:grip-vertical');
    dragIcon.setAttribute('width', '16');
    dragIcon.setAttribute('height', '16');
    dragIcon.style.color = 'var(--text-color-light)';
    
    dragHandle.appendChild(dragIcon);
    
    if (!ro) {
        dragHandle.addEventListener('mouseenter', () => card.draggable = true);
        dragHandle.addEventListener('mouseleave', () => card.draggable = false);
    }
    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.className = 'story-card-duplicate-btn';
    dupBtn.title = 'Duplicate Frame';
    dupBtn.hidden = ro;
    dupBtn.innerHTML = '<iconify-icon icon="lucide:copy-plus" width="14" height="14"></iconify-icon>';
    dupBtn.onclick = (e) => {
        e.stopPropagation();
        if (ro) return;
        const cloned = JSON.parse(JSON.stringify(frame));
        cloned.id = Date.now();
        project.data.frames.splice(index + 1, 0, cloned);
        renderStoryflowView(project);
        saveToBrowser();
        showToast('Frame duplicated.');
    };

    const moveLeftBtn = document.createElement('button');
    moveLeftBtn.type = 'button';
    moveLeftBtn.className = 'story-card-move-left-btn';
    moveLeftBtn.title = 'Move frame left';
    moveLeftBtn.hidden = ro;
    moveLeftBtn.innerHTML = '<iconify-icon icon="lucide:chevron-left" width="14" height="14"></iconify-icon>';
    if (index === 0 || ro) {
        moveLeftBtn.disabled = true;
        moveLeftBtn.classList.add('disabled');
    } else {
        moveLeftBtn.onclick = (e) => {
            e.stopPropagation();
            const [moved] = project.data.frames.splice(index, 1);
            project.data.frames.splice(index - 1, 0, moved);
            renderStoryflowView(project);
            scheduleAutoSave();
        };
    }

    const moveRightBtn = document.createElement('button');
    moveRightBtn.type = 'button';
    moveRightBtn.className = 'story-card-move-right-btn';
    moveRightBtn.title = 'Move frame right';
    moveRightBtn.hidden = ro;
    moveRightBtn.innerHTML = '<iconify-icon icon="lucide:chevron-right" width="14" height="14"></iconify-icon>';
    if (index === project.data.frames.length - 1 || ro) {
        moveRightBtn.disabled = true;
        moveRightBtn.classList.add('disabled');
    } else {
        moveRightBtn.onclick = (e) => {
            e.stopPropagation();
            const [moved] = project.data.frames.splice(index, 1);
            project.data.frames.splice(index + 1, 0, moved);
            renderStoryflowView(project);
            scheduleAutoSave();
        };
    }

    header.append(indexSpan, moveLeftBtn, moveRightBtn, dupBtn, dragHandle);

    const imageSlot = createStoryImageSlot(project, frame);

    const titleInput = document.createElement('input');
    titleInput.className = 'story-title-input';
    titleInput.placeholder = ro ? '' : 'Frame Title...';
    titleInput.value = frame.title || '';
    titleInput.readOnly = ro;
    titleInput.oninput = (e) => { if (ro) return; frame.title = e.target.value; scheduleAutoSave(); updateStoryflowStats(project); };

    const descArea = document.createElement('textarea');
    descArea.className = 'story-desc-area';
    descArea.placeholder = ro ? '' : 'Action / Dialogue / Notes...';
    descArea.value = frame.description || '';
    descArea.readOnly = ro;
    descArea.oninput = (e) => { if (ro) return; frame.description = e.target.value; scheduleAutoSave(); updateStoryflowStats(project); };

    if (!frame.meta) frame.meta = {};
    const metaGrid = document.createElement('div');
    metaGrid.className = 'story-meta-grid';

    const createMetaItem = (label, key) => {
        const item = document.createElement('div');
        item.className = 'story-meta-item';
        const lbl = document.createElement('label');
        lbl.className = 'story-meta-label';
        lbl.textContent = label;
        const input = document.createElement('input');
        input.className = 'story-meta-input';
        input.value = frame.meta[key] || '';
        input.readOnly = ro;
        input.oninput = (e) => { if (ro) return; frame.meta[key] = e.target.value; scheduleAutoSave(); };
        item.append(lbl, input);
        return item;
    };

    // Duration Control
    const durationItem = document.createElement('div');
    durationItem.className = 'story-meta-item';
    const durationLbl = document.createElement('div');
    durationLbl.className = 'story-meta-label';
    durationLbl.textContent = 'Duration';
    
    const durationContainer = document.createElement('div');
    durationContainer.className = 'story-duration-container';
    
    const durationSlider = document.createElement('input');
    durationSlider.type = 'range';
    durationSlider.min = '0.2';
    durationSlider.step = '0.1';
    durationSlider.className = 'story-duration-slider';
    durationSlider.disabled = ro;
    
    // Prevent the parent card from catching pointer events and starting a drag
    durationSlider.addEventListener('pointerdown', (e) => e.stopPropagation());
    durationSlider.addEventListener('mousedown', (e) => e.stopPropagation());
    
    let currentDuration = parseStoryflowDuration(frame.meta.duration, 3);
    durationSlider.max = String(Math.max(60, Math.ceil(currentDuration)));
    durationSlider.value = String(currentDuration);
    
    const durationValueDisplay = document.createElement('div');
    durationValueDisplay.className = 'story-duration-value';
    durationValueDisplay.textContent = currentDuration + 's';
    if (!ro) durationValueDisplay.title = "Double-click to type exact number";
    
    durationSlider.oninput = (e) => {
        if (ro) return;
        const val = parseStoryflowDuration(e.target.value, 0.2);
        durationValueDisplay.textContent = val + 's';
        frame.meta.duration = val + 's';
        scheduleAutoSave();
        updateStoryflowStats(project);
    };
    
    durationValueDisplay.ondblclick = () => {
        if (ro) return;
        const input = document.createElement('input');
        input.type = 'number';
        input.min = '0.2';
        input.step = '0.1';
        input.value = String(parseStoryflowDuration(frame.meta.duration, 3));
        input.className = 'story-meta-input';
        input.style.width = '48px';
        input.style.padding = '0';
        input.style.textAlign = 'center';
        
        let finished = false;
        const finishEdit = () => {
            if (finished) return;
            finished = true;
            const val = parseStoryflowDuration(input.value, 0.2);
            frame.meta.duration = val + 's';
            durationSlider.max = String(Math.max(60, Math.ceil(val)));
            durationSlider.value = String(val);
            durationValueDisplay.textContent = val + 's';
            if (input.parentNode === durationContainer) {
                durationContainer.replaceChild(durationValueDisplay, input);
            }
            scheduleAutoSave();
            updateStoryflowStats(project);
        };
        
        input.onblur = finishEdit;
        input.onkeydown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (e.isComposing || e.keyCode === 229) return;
                input.blur();
            }
        };
        
        durationContainer.replaceChild(input, durationValueDisplay);
        input.focus();
        input.select();
    };
    
    durationContainer.append(durationSlider, durationValueDisplay);
    durationItem.append(durationLbl, durationContainer);
    
    // Camera Control
    const cameraItem = document.createElement('div');
    cameraItem.className = 'story-meta-item';
    const cameraLbl = document.createElement('div');
    cameraLbl.className = 'story-meta-label';
    cameraLbl.textContent = 'Camera';
    
    const cameraSelect = document.createElement('select');
    cameraSelect.className = 'story-meta-input';
    cameraSelect.disabled = ro;
    
    const cameraOptions = [
        "Static", "Pan Left", "Pan Right", "Tilt Up", "Tilt Down", 
        "Zoom In", "Zoom Out", "Wide Shot", "Medium Shot", "Close Up", 
        "Extreme Close Up", "POV", "Tracking", "Crane/Boom"
    ];
    
    const emptyOpt = document.createElement('option');
    emptyOpt.value = "";
    emptyOpt.textContent = "None";
    cameraSelect.appendChild(emptyOpt);
    
    let foundMatch = false;
    cameraOptions.forEach(opt => {
        const option = document.createElement('option');
        option.value = opt;
        option.textContent = opt;
        if (frame.meta.camera === opt) {
            option.selected = true;
            foundMatch = true;
        }
        cameraSelect.appendChild(option);
    });
    
    if (frame.meta.camera && !foundMatch) {
        const customOption = document.createElement('option');
        customOption.value = frame.meta.camera;
        customOption.textContent = frame.meta.camera + ' (Custom)';
        customOption.selected = true;
        cameraSelect.appendChild(customOption);
    }
    
    cameraSelect.onchange = (e) => {
        if (ro) return;
        frame.meta.camera = e.target.value;
        scheduleAutoSave();
    };
    
    cameraItem.append(cameraLbl, cameraSelect);

    const artistItem = document.createElement('div');
    artistItem.className = 'story-meta-item';
    const artistLbl = document.createElement('div');
    artistLbl.className = 'story-meta-label';
    artistLbl.textContent = 'Artist';
    const artistRow = document.createElement('div');
    artistRow.className = 'story-artist-row';
    const artistSelect = document.createElement('select');
    artistSelect.className = 'story-meta-input story-artist';
    fillWorkerSelect(artistSelect, frame.meta.artist || '');
    artistSelect.disabled = ro;
    artistSelect.addEventListener('pointerdown', (e) => e.stopPropagation());
    artistSelect.addEventListener('mousedown', (e) => e.stopPropagation());
    artistSelect.addEventListener('change', () => {
        if (ro) return;
        frame.meta.artist = artistSelect.value;
        scheduleAutoSave();
    });
    const artistApplyAll = document.createElement('button');
    artistApplyAll.type = 'button';
    artistApplyAll.className = 'story-apply-artist-all';
    artistApplyAll.title = 'Assign this worker to all cards';
    artistApplyAll.setAttribute('aria-label', 'Assign this worker to all cards');
    artistApplyAll.hidden = ro;
    artistApplyAll.innerHTML = '<iconify-icon icon="lucide:check-check" width="14" height="14"></iconify-icon>';
    artistApplyAll.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ro) return;
        const activeProject = projects.find(p => p.id === activeProjectId);
        if (!activeProject || !activeProject.data || !Array.isArray(activeProject.data.frames)) return;
        const targetWorker = artistSelect.value || '';
        activeProject.data.frames.forEach(f => {
            if (!f.meta) f.meta = {};
            f.meta.artist = targetWorker;
        });
        document.querySelectorAll('#storyflow-scroll-area select.story-artist').forEach(sel => {
            sel.value = targetWorker;
        });
        scheduleAutoSave();
        const count = activeProject.data.frames.length;
        showToast(targetWorker 
            ? `Assigned "${targetWorker}" to all ${count} cards.` 
            : `Cleared assigned worker on all ${count} cards.`);
    });
    const artistManage = document.createElement('button');
    artistManage.type = 'button';
    artistManage.className = 'story-manage-artists';
    artistManage.title = 'Manage workers';
    artistManage.hidden = ro;
    artistManage.innerHTML = '<iconify-icon icon="lucide:users" width="14" height="14"></iconify-icon>';
    artistManage.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ro) return;
        const overlay = document.getElementById('gantt-workers-modal-overlay');
        if (overlay) overlay.style.display = 'flex';
        if (typeof renderSharedWorkersList === 'function') renderSharedWorkersList();
    });
    artistRow.append(artistSelect, artistApplyAll, artistManage);
    artistItem.append(artistLbl, artistRow);

    metaGrid.append(durationItem, cameraItem, artistItem, createMetaItem('Audio', 'audio'));

    const printStatus = document.createElement('p');
    printStatus.className = 'story-print-status';
    printStatus.dataset.status = getMoodflowStatusKey(frame);
    printStatus.textContent = getMoodflowStatusLabel(frame);

    const actions = document.createElement('div');
    actions.className = 'story-card-actions';

    const togglesContainer = document.createElement('div');
    togglesContainer.style.display = 'flex';
    togglesContainer.style.gap = '0.5rem';
    togglesContainer.style.marginRight = 'auto';

    const btnApproved = document.createElement('button');
    btnApproved.textContent = 'Approved';
    btnApproved.className = 'story-toggle-btn ' + (frame.meta.status === 'approved' ? 'approved-active' : '');
    btnApproved.disabled = ro;
    btnApproved.onclick = () => {
        if (ro) return;
        frame.meta.status = frame.meta.status === 'approved' ? null : 'approved';
        scheduleAutoSave();
        renderStoryflowView(project);
    };

    const btnWip = document.createElement('button');
    btnWip.textContent = 'Wip';
    btnWip.className = 'story-toggle-btn ' + (frame.meta.status === 'wip' ? 'wip-active' : '');
    btnWip.disabled = ro;
    btnWip.onclick = () => {
        if (ro) return;
        frame.meta.status = frame.meta.status === 'wip' ? null : 'wip';
        scheduleAutoSave();
        renderStoryflowView(project);
    };

    togglesContainer.append(btnApproved, btnWip);

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'selection-tool-btn';
    deleteBtn.hidden = ro;
    deleteBtn.innerHTML = `<iconify-icon icon="lucide:trash-2" width="16" height="16" style="color:#ef4444"></iconify-icon>`;
    deleteBtn.onclick = () => {
        if (ro) return;
        project.data.frames.splice(index, 1);
        renderStoryflowView(project);
        saveToBrowser();
    };
    
    actions.append(togglesContainer, deleteBtn);

    card.append(header, imageSlot, titleInput, descArea, metaGrid, printStatus, actions);
    return card;
}

// --- STORYFLOW LIGHTBOX ---
(function () {
    const lightbox = document.getElementById('storyflow-lightbox');
    const lightboxImg = document.getElementById('storyflow-lightbox-img');
    const lightboxSketch = document.getElementById('storyflow-lightbox-sketch');
    const lightboxMedia = lightbox ? lightbox.querySelector('.storyflow-lightbox-media') : null;
    const lightboxClose = document.getElementById('storyflow-lightbox-close');
    let activeLightboxStrokes = [];

    function syncLightboxSketch() {
        if (!lightbox || !lightbox.classList.contains('open')) return;
        syncOverlaySketchCanvas(lightboxSketch, lightboxImg, lightboxMedia || lightbox, activeLightboxStrokes);
    }

    function closeLightbox() {
        if (!lightbox) return;
        lightbox.classList.remove('open');
        activeLightboxStrokes = [];
        if (lightboxSketch) {
            const g = lightboxSketch.getContext('2d');
            if (g) g.clearRect(0, 0, lightboxSketch.width, lightboxSketch.height);
            lightboxSketch.hidden = true;
        }
        // Clear src after fade out to free memory
        setTimeout(() => { if (!lightbox.classList.contains('open')) lightboxImg.src = ''; }, 250);
    }

    window.openStoryLightbox = function (src, sketchStrokes = []) {
        if (!lightbox || !lightboxImg) return;
        if (!_isSafeInlineImageDataUrl(src)) return;
        activeLightboxStrokes = Array.isArray(sketchStrokes) ? sketchStrokes : [];
        lightboxImg.src = src.trim();
        lightbox.classList.add('open');
        syncLightboxSketch();
    };
    window.closeStoryLightbox = closeLightbox;
    window.closeLightbox = closeLightbox;

    if (lightboxImg) {
        lightboxImg.addEventListener('load', syncLightboxSketch);
    }
    if (lightboxMedia) {
        lightboxMedia.addEventListener('transitionend', (e) => {
            if (e.target === lightboxMedia && e.propertyName === 'transform') {
                syncLightboxSketch();
            }
        });
    }
    window.addEventListener('resize', syncLightboxSketch);

    if (lightboxClose) lightboxClose.addEventListener('click', (e) => { e.stopPropagation(); closeLightbox(); });

    // Click on backdrop (not on the image) closes
    if (lightbox) lightbox.addEventListener('click', (e) => {
        if (e.target === lightbox || e.target === lightboxImg || e.target === lightboxMedia) closeLightbox();
    });

    // Escape key handled centrally in main document.addEventListener('keydown')
})();

function createStoryImageSlot(project, frame) {
    const ro = window.isShareReadOnly();
    const slot = document.createElement('div');
    slot.className = 'story-image-slot';

    const resolvedSlotImage = (typeof frame.image === 'string' && globalImageCache[frame.image])
        ? globalImageCache[frame.image]
        : frame.image;
    const hasValidSlotImage = _isSafeInlineImageDataUrl(resolvedSlotImage);
    if (hasValidSlotImage) {
        const safeSlotSrc = resolvedSlotImage.trim();
        const img = document.createElement('img');
        img.alt = frame.description || (frame.title ? `Frame: ${frame.title}` : 'Story frame image');
        img.dataset.src = safeSlotSrc;
        img.className = 'lazy-load';
        imageLazyObserver.observe(img);
        slot.appendChild(img);
        slot.classList.add('has-image');

        // Click on the image itself opens the lightbox
        img.addEventListener('click', (e) => {
            e.stopPropagation();
            window.openStoryLightbox(safeSlotSrc, frame.sketch || []);
        });
    } else {
        slot.innerHTML = `<iconify-icon icon="${ro ? 'lucide:image' : 'lucide:plus'}" width="24" height="24" style="color:var(--text-color-light)"></iconify-icon>`;
    }

    const overlay = document.createElement('div');
    overlay.className = 'story-image-overlay';
    if (ro && !hasValidSlotImage) overlay.hidden = true;

    const uploadBtn = document.createElement('button');
    uploadBtn.className = 'story-image-overlay-btn';
    uploadBtn.title = 'Upload from Computer';
    uploadBtn.hidden = ro;
    uploadBtn.innerHTML = `<iconify-icon icon="lucide:upload" width="20" height="20"></iconify-icon>`;
    uploadBtn.onclick = (e) => {
        e.stopPropagation();
        if (ro) return;
        promptImageInput.onchange = (ev) => {
            const file = ev.target.files[0];
            ev.target.value = '';
            handleImageFile(file, (dataUrl) => {
                frame.image = dataUrl;
                renderStoryflowView(project);
                saveToBrowser();
            });
        };
        promptImageInput.click();
    };

    // Zoom / preview button (only shown when an image is loaded)
    const zoomBtn = document.createElement('button');
    zoomBtn.className = 'story-image-overlay-btn';
    zoomBtn.title = 'Preview full size';
    zoomBtn.style.display = hasValidSlotImage ? '' : 'none';
    zoomBtn.innerHTML = `<iconify-icon icon="lucide:zoom-in" width="20" height="20"></iconify-icon>`;
    zoomBtn.onclick = (e) => {
        e.stopPropagation();
        if (hasValidSlotImage) window.openStoryLightbox(resolvedSlotImage.trim(), frame.sketch || []);
    };

    // Drag & Drop
    slot.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (ro) return;
        slot.classList.add('drag-over');
    });

    slot.addEventListener('dragleave', (e) => {
        e.preventDefault();
        e.stopPropagation();
        slot.classList.remove('drag-over');
    });

    slot.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        slot.classList.remove('drag-over');
        if (ro) return;
        const file = e.dataTransfer.files[0];
        handleImageFile(file, (dataUrl) => {
            frame.image = dataUrl;
            renderStoryflowView(project);
            saveToBrowser();
        });
    });

    const libraryBtn = document.createElement('button');
    libraryBtn.className = 'story-image-overlay-btn';
    libraryBtn.title = 'Select from Asset Library';
    libraryBtn.hidden = ro;
    libraryBtn.innerHTML = `<iconify-icon icon="lucide:library" width="20" height="20"></iconify-icon>`;
    libraryBtn.onclick = (e) => {
        e.stopPropagation();
        if (ro) return;
        openAssetLibrary((selectedImage) => {
            frame.image = selectedImage;
            renderStoryflowView(project);
            saveToBrowser();
        });
    };

    const removeBtn = document.createElement('button');
    removeBtn.className = 'story-image-overlay-btn';
    removeBtn.title = 'Remove Image';
    removeBtn.hidden = ro;
    removeBtn.style.display = (!ro && frame.image) ? '' : 'none';
    removeBtn.innerHTML = `<iconify-icon icon="lucide:trash-2" width="20" height="20"></iconify-icon>`;
    removeBtn.onclick = (e) => {
        e.stopPropagation();
        if (ro) return;
        frame.image = null;
        frame.sketch = [];
        renderStoryflowView(project);
        saveToBrowser();
    };

    const sketch = document.createElement('canvas');
    sketch.className = 'story-sketch';

    let currentSketchColor = STORY_SKETCH_SWATCHES[0].color;
    let currentSketchWidth = 4;

    const sketchToolbar = document.createElement('div');
    sketchToolbar.className = 'story-sketch-toolbar';
    sketchToolbar.setAttribute('role', 'toolbar');
    sketchToolbar.setAttribute('aria-label', 'Sketch tools');
    sketchToolbar.hidden = ro;
    sketchToolbar.addEventListener('pointerdown', (e) => e.stopPropagation());
    sketchToolbar.addEventListener('click', (e) => e.stopPropagation());

    const swatchGroup = document.createElement('div');
    swatchGroup.className = 'story-sketch-group';
    swatchGroup.setAttribute('role', 'group');
    swatchGroup.setAttribute('aria-label', 'Sketch color');
    const swatchBtns = [];
    STORY_SKETCH_SWATCHES.forEach((sw, idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'story-sketch-swatch' + (idx === 0 ? ' is-active' : '');
        b.dataset.color = sw.color;
        b.setAttribute('aria-label', `Sketch color: ${sw.label}`);
        b.setAttribute('aria-pressed', idx === 0 ? 'true' : 'false');
        b.title = sw.label;
        b.style.background = sw.color;
        b.addEventListener('click', (e) => {
            e.stopPropagation();
            currentSketchColor = sw.color;
            swatchBtns.forEach(btn => {
                const active = btn === b;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
        });
        swatchBtns.push(b);
        swatchGroup.appendChild(b);
    });

    const widthGroup = document.createElement('div');
    widthGroup.className = 'story-sketch-group';
    widthGroup.setAttribute('role', 'group');
    widthGroup.setAttribute('aria-label', 'Stroke width');
    const widthBtns = [];
    STORY_SKETCH_WIDTHS.forEach((w) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'story-sketch-width' + (w === currentSketchWidth ? ' is-active' : '');
        b.dataset.width = String(w);
        b.setAttribute('aria-label', `Stroke width ${w}px`);
        b.setAttribute('aria-pressed', w === currentSketchWidth ? 'true' : 'false');
        b.title = `${w}px`;
        b.textContent = `${w}`;
        b.addEventListener('click', (e) => {
            e.stopPropagation();
            currentSketchWidth = w;
            widthBtns.forEach(btn => {
                const active = btn === b;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
        });
        widthBtns.push(b);
        widthGroup.appendChild(b);
    });

    const undoSketchBtn = document.createElement('button');
    undoSketchBtn.type = 'button';
    undoSketchBtn.className = 'story-sketch-action story-sketch-undo';
    undoSketchBtn.setAttribute('aria-label', 'Undo last stroke');
    undoSketchBtn.title = 'Undo stroke';
    undoSketchBtn.innerHTML = '<iconify-icon icon="lucide:undo-2" width="14" height="14" aria-hidden="true"></iconify-icon>';

    const clearSketchBtn = document.createElement('button');
    clearSketchBtn.type = 'button';
    clearSketchBtn.className = 'story-sketch-action story-sketch-clear';
    clearSketchBtn.setAttribute('aria-label', 'Clear sketch');
    clearSketchBtn.title = 'Clear sketch';
    clearSketchBtn.innerHTML = '<iconify-icon icon="lucide:eraser" width="14" height="14" aria-hidden="true"></iconify-icon>';

    const sketchDone = document.createElement('button');
    sketchDone.type = 'button';
    sketchDone.className = 'story-sketch-done';
    sketchDone.textContent = 'Done';
    sketchDone.hidden = ro;

    sketchToolbar.append(swatchGroup, widthGroup, undoSketchBtn, clearSketchBtn, sketchDone);

    const paintFrameSketch = () => {
        renderSketchToCanvas(sketch, frame.sketch || [], slot.clientWidth || 320, slot.clientHeight || 180);
    };

    undoSketchBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ro || !Array.isArray(frame.sketch) || frame.sketch.length === 0) return;
        frame.sketch.pop();
        paintFrameSketch();
        saveToBrowser();
    });

    clearSketchBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ro) return;
        frame.sketch = [];
        paintFrameSketch();
        saveToBrowser();
    });

    let activeStroke = null;
    const sketchPoint = (e) => {
        const rect = sketch.getBoundingClientRect();
        return {
            x: Math.min(1, Math.max(0, (e.clientX - rect.left) / (rect.width || 1))),
            y: Math.min(1, Math.max(0, (e.clientY - rect.top) / (rect.height || 1))),
        };
    };
    const finishSketchStroke = (e) => {
        if (!activeStroke || ro) return;
        if (e && e.pointerId !== undefined) {
            try { sketch.releasePointerCapture(e.pointerId); } catch (_) {}
        }
        if (activeStroke.points.length >= 2) {
            if (!frame.sketch) frame.sketch = [];
            if (!frame.sketch.includes(activeStroke)) frame.sketch.push(activeStroke);
            saveToBrowser();
        }
        activeStroke = null;
        paintFrameSketch();
    };
    sketch.addEventListener('pointerdown', (e) => {
        if (ro || !slot.classList.contains('is-sketching')) return;
        e.preventDefault();
        e.stopPropagation();
        try { sketch.setPointerCapture(e.pointerId); } catch (_) {}
        activeStroke = { color: currentSketchColor, width: currentSketchWidth, points: [sketchPoint(e)] };
    });
    sketch.addEventListener('pointermove', (e) => {
        if (!activeStroke || ro) return;
        activeStroke.points.push(sketchPoint(e));
        frame.sketch = [...(frame.sketch || []).filter(stroke => stroke !== activeStroke), activeStroke];
        paintFrameSketch();
    });
    sketch.addEventListener('pointerup', finishSketchStroke);
    sketch.addEventListener('pointercancel', finishSketchStroke);
    sketchDone.addEventListener('click', (e) => {
        e.stopPropagation();
        slot.classList.remove('is-sketching');
    });
    slot.append(sketch, sketchToolbar);
    requestAnimationFrame(paintFrameSketch);

    const drawOnFrameBtn = document.createElement('button');
    drawOnFrameBtn.type = 'button';
    drawOnFrameBtn.className = 'story-image-overlay-btn story-sketch-toggle';
    drawOnFrameBtn.title = 'Draw on frame';
    drawOnFrameBtn.hidden = ro;
    drawOnFrameBtn.innerHTML = `<iconify-icon icon="lucide:pencil" width="20" height="20"></iconify-icon>`;
    drawOnFrameBtn.onclick = (e) => {
        e.stopPropagation();
        if (ro) return;
        slot.classList.add('is-sketching');
        paintFrameSketch();
    };

    overlay.append(uploadBtn, zoomBtn, libraryBtn, drawOnFrameBtn, removeBtn);
    slot.appendChild(overlay);

    // Support paste on slot via a single module-level target to prevent leaked listeners
    slot.addEventListener('mouseenter', () => {
        window._hoveredStorySlot = { project, frame };
    });
    slot.addEventListener('mouseleave', () => {
        if (window._hoveredStorySlot && window._hoveredStorySlot.frame === frame) {
            window._hoveredStorySlot = null;
        }
    });

    return slot;
}

if (!window._storySlotPasteListenerAttached) {
    window._storySlotPasteListenerAttached = true;
    window.addEventListener('paste', (e) => {
        if (window.isShareReadOnly()) return;
        const target = window._hoveredStorySlot;
        if (!target) return;
        const activeProj = projects.find(p => p.id === activeProjectId);
        if (!activeProj || activeProj.type !== 'storyflow' || activeProj.id !== target.project.id) {
            window._hoveredStorySlot = null;
            return;
        }
        const items = e.clipboardData?.items || [];
        for (const item of items) {
            if (item.type && item.type.indexOf("image") !== -1) {
                const blob = item.getAsFile();
                if (!blob) continue;
                e.preventDefault();
                const reader = new FileReader();
                reader.onload = (readEvent) => {
                    target.frame.image = readEvent.target.result;
                    window._hoveredStorySlot = null;
                    renderStoryflowView(target.project);
                    saveToBrowser();
                };
                reader.readAsDataURL(blob);
                break;
            }
        }
    });
}

function openAssetLibrary(callback) {
    if (!assetLibraryOverlay || !assetLibraryGrid) return;
    
    const addSafeAssetRef = (ref, outSet) => {
        if (typeof ref !== 'string') return;
        const resolved = Object.prototype.hasOwnProperty.call(globalImageCache, ref)
            ? globalImageCache[ref]
            : ref;
        if (_isSafeInlineImageDataUrl(resolved)) {
            outSet.add(resolved.trim());
        }
    };

    // Gather all safe images from global cache as base
    let allImages = new Set();
    Object.values(globalImageCache).forEach(val => {
        if (_isSafeInlineImageDataUrl(val)) allImages.add(val.trim());
    });
    const imagesByProject = {
        'all': new Set()
    };
    
    // Extract images embedded in projects
    const collectCanvasImages = (arr, outSet) => {
        if (!Array.isArray(arr)) return;
        arr.forEach(item => {
            if (!item) return;
            if (item.type === 'image' && item.imageId) {
                addSafeAssetRef(item.imageId, outSet);
            } else if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                Object.values(item.cells).forEach(cell => {
                    if (cell && cell.imageId) {
                        addSafeAssetRef(cell.imageId, outSet);
                    }
                });
            } else if (item.type === 'group' && Array.isArray(item.items)) {
                collectCanvasImages(item.items, outSet);
            }
        });
    };

    projects.forEach(p => {
        const projectImages = new Set();
        if (p.type === 'moodinfinite') {
            const sourceItems = p.id === activeProjectId ? items : (p.data && p.data.items);
            collectCanvasImages(sourceItems, projectImages);
        } else if (p.type === 'storyflow' && p.data && p.data.frames) {
            p.data.frames.forEach(frame => {
                if (frame && frame.image) addSafeAssetRef(frame.image, projectImages);
            });
        } else if (p.type === 'moodprompt' && p.data && p.data.prompts) {
            p.data.prompts.forEach(prompt => {
                if (!prompt) return;
                if (prompt.image1) addSafeAssetRef(prompt.image1, projectImages);
                if (prompt.image2) addSafeAssetRef(prompt.image2, projectImages);
            });
        } else if (p.type === 'moodgantt' && p.data && Array.isArray(p.data.groups)) {
            p.data.groups.forEach(group => {
                if (!group || !Array.isArray(group.tasks)) return;
                group.tasks.forEach(task => {
                    if (task && task.attachment) addSafeAssetRef(task.attachment, projectImages);
                });
            });
        }
        
        if (projectImages.size > 0) {
            imagesByProject[p.id] = projectImages;
            projectImages.forEach(img => allImages.add(img));
        }
    });
    
    imagesByProject['all'] = allImages;
    
    if (assetLibraryFilter) {
        assetLibraryFilter.innerHTML = '<option value="all">All Assets</option>';
        projects.forEach(p => {
            if (imagesByProject[p.id] && imagesByProject[p.id].size > 0) {
                const opt = document.createElement('option');
                opt.value = p.id;
                opt.textContent = p.name;
                assetLibraryFilter.appendChild(opt);
            }
        });
        
        assetLibraryFilter.onchange = (e) => {
            renderAssetGrid(imagesByProject[e.target.value], callback);
        };
    }

    renderAssetGrid(allImages, callback);
    assetLibraryOverlay.style.display = 'flex';
}

function renderAssetGrid(imagesSet, callback) {
    if (!assetLibraryGrid) return;
    if (assetLibraryGrid._renderRaf) {
        cancelAnimationFrame(assetLibraryGrid._renderRaf);
        assetLibraryGrid._renderRaf = 0;
    }
    
    assetLibraryGrid.innerHTML = '';
    const images = Array.from(imagesSet || [])
        .filter(_isSafeInlineImageDataUrl)
        .map(src => src.trim());

    if (images.length === 0) {
        assetLibraryEmpty.style.display = 'flex';
        assetLibraryGrid.style.display = 'none';
    } else {
        assetLibraryEmpty.style.display = 'none';
        assetLibraryGrid.style.display = 'grid';
        
        const fragment = document.createDocumentFragment();
        images.forEach(imgData => {
            const item = document.createElement('div');
            item.className = 'asset-library-item';
            item.tabIndex = 0;
            item.setAttribute('role', 'button');
            item.setAttribute('aria-label', 'Select asset image');
            
            const img = document.createElement('img');
            img.src = imgData;
            img.alt = 'Asset library thumbnail';
            img.loading = 'lazy';
            
            item.appendChild(img);
            const pickAsset = () => {
                callback(imgData);
                assetLibraryOverlay.style.display = 'none';
            };
            item.onclick = pickAsset;
            item.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    pickAsset();
                }
            });
            fragment.appendChild(item);
        });
        
        assetLibraryGrid._renderRaf = requestAnimationFrame(() => {
            assetLibraryGrid._renderRaf = 0;
            assetLibraryGrid.appendChild(fragment);
        });
    }
}
// --- MOODFLOW EXPORTS (sheet HTML, PDF, print) ---
const MOODFLOW_STATUS_LABELS = Object.freeze({ approved: 'Approved', wip: 'WIP', none: 'Not started' });
const MOODFLOW_EMPTY_VALUE = 'Not set';

function escapeExportHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getMoodflowStatusKey(frame) {
    const status = frame && frame.meta && frame.meta.status;
    return status === 'approved' || status === 'wip' ? status : 'none';
}

function getMoodflowStatusLabel(frame) {
    return MOODFLOW_STATUS_LABELS[getMoodflowStatusKey(frame)];
}

// Durations are stored as "5s" by the UI and as "5" by older frames; show both as "5s".
function formatMoodflowDuration(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (!text) return '';
    return /^\d+(\.\d+)?$/.test(text) ? text + 's' : text;
}

function getMoodflowTotalSeconds(frames) {
    const sum = frames.reduce((acc, frame) => {
        const val = parseFloat(frame && frame.meta && frame.meta.duration);
        return acc + (Number.isFinite(val) && val > 0 ? val : 0);
    }, 0);
    return Math.round(sum * 10) / 10;
}

function formatMoodflowTotalDuration(totalSeconds) {
    const clean = Math.round((Number(totalSeconds) || 0) * 10) / 10;
    if (clean < 60) return clean + 's';
    const mins = Math.floor(clean / 60);
    const rem = Math.round((clean - mins * 60) * 10) / 10;
    return `${clean}s (${mins}m ${rem}s)`;
}

function formatMoodflowExportDate(date) {
    return (date || new Date()).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

// Sketch strokes are stored per frame as [{ color, width, points: [{ x, y }] }] with x and y in 0..1 of the image slot.
function getMoodflowSketchStrokes(frame) {
    const strokes = frame && Array.isArray(frame.sketch) ? frame.sketch : [];
    const clamp = (n) => Math.min(1, Math.max(0, n));
    return strokes.map((stroke) => {
        const points = (stroke && Array.isArray(stroke.points) ? stroke.points : [])
            .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
            .map((p) => ({ x: clamp(p.x), y: clamp(p.y) }));
        const color = stroke && typeof stroke.color === 'string' && /^#[0-9a-f]{6}$/i.test(stroke.color) ? stroke.color : MOODFLOW_EXPORT_THEME.sketchColor;
        const width = stroke && Number.isFinite(Number(stroke.width)) ? Math.max(1, Math.min(16, Number(stroke.width))) : 4;
        return { color, width, points };
    }).filter((stroke) => stroke.points.length >= 2);
}

function buildMoodflowSheetCss() {
    const d = MOODFLOW_EXPORT_THEME.dark;
    const l = MOODFLOW_EXPORT_THEME.light;
    const heading = MOODFLOW_EXPORT_THEME.headingStack;
    return `
:root { --bg:${d.bg}; --surface:${d.surface}; --text:${d.text}; --muted:${d.muted}; --gold:${d.gold}; --gold-text:${d.goldText}; --cobalt:${d.cobalt}; --on-gold:${d.onGold}; }
*, *::before, *::after { box-sizing:border-box; border-radius:0; }
html { -webkit-text-size-adjust:100%; background:var(--bg); }
body { margin:0; padding:32px 24px; background:var(--bg); color:var(--text); font-family:${MOODFLOW_EXPORT_THEME.bodyStack}; font-size:14px; line-height:1.5; }
.sheet-header { padding-bottom:16px; margin-bottom:24px; border-bottom:4px solid var(--gold); }
.sheet-kicker { margin:0 0 8px; font:700 12px/16px ${heading}; letter-spacing:0.12em; text-transform:uppercase; color:var(--muted); }
.sheet-header h1 { margin:0 0 16px; font:900 32px/1.1 ${heading}; overflow-wrap:anywhere; }
.sheet-meta { display:flex; flex-wrap:wrap; gap:8px 32px; margin:0; }
.sheet-meta dt { font:700 12px/16px ${heading}; letter-spacing:0.08em; text-transform:uppercase; color:var(--muted); }
.sheet-meta dd { margin:0; font:700 16px/24px ${heading}; }
.sheet-meta dd.key { color:var(--gold-text); }
.table-wrap { overflow-x:auto; border:1px solid var(--surface); }
.table-wrap:focus-visible { outline:2px solid var(--cobalt); outline-offset:2px; }
table { border-collapse:collapse; width:100%; min-width:960px; }
caption { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
thead th { padding:12px 16px; background:var(--surface); color:var(--text); font:700 12px/16px ${heading}; letter-spacing:0.08em; text-transform:uppercase; text-align:left; white-space:nowrap; }
tbody th, tbody td { padding:16px; vertical-align:top; text-align:left; border-bottom:1px solid var(--surface); }
tbody tr:last-child th, tbody tr:last-child td { border-bottom:0; }
tbody th.col-index { width:56px; font:900 24px/1 ${heading}; color:var(--gold-text); }
.frame-title { font:700 16px/24px ${heading}; min-width:128px; max-width:200px; overflow-wrap:anywhere; }
.notes { min-width:240px; max-width:360px; line-height:1.6; overflow-wrap:anywhere; }
.nowrap { white-space:nowrap; }
.col-text { min-width:104px; overflow-wrap:anywhere; }
.muted { color:var(--muted); }
.visual { position:relative; width:192px; aspect-ratio:16 / 9; background:var(--surface); overflow:hidden; border-radius:0; }
.visual img { display:block; width:100%; height:100%; object-fit:cover; border-radius:0; }
.visual .sketch { position:absolute; left:0; top:0; width:100%; height:100%; }
.visual .placeholder { display:flex; align-items:center; justify-content:center; width:100%; height:100%; color:var(--muted); font-size:12px; border-radius:0; }
.status { display:inline-block; padding:4px 8px; border:2px solid var(--muted); font:700 12px/16px ${heading}; letter-spacing:0.06em; text-transform:uppercase; white-space:nowrap; border-radius:0; }
.status-approved { background:var(--gold); border-color:var(--gold); color:var(--on-gold); }
.status-wip { border-color:var(--cobalt); color:var(--text); }
.status-none { border-color:var(--muted); color:var(--muted); }
.sheet-footer { margin-top:32px; padding-top:16px; border-top:1px solid var(--surface); color:var(--muted); font-size:12px; }
@media (max-width:700px) {
  body { padding:16px; }
  .sheet-header h1 { font-size:24px; }
  table { min-width:0; }
  thead { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); }
  table, tbody, tr, th, td { display:block; }
  .col-text { min-width:0; }
  tbody tr { display:grid; gap:12px; padding:16px; border-bottom:1px solid var(--surface); }
  tbody th, tbody td { padding:0; border:0; }
  tbody th.col-index { width:auto; }
  td[data-label]::before { content:attr(data-label); display:block; margin-bottom:4px; font:700 12px/16px ${heading}; letter-spacing:0.08em; text-transform:uppercase; color:var(--muted); }
  .frame-title, .notes { min-width:0; max-width:none; }
  .visual { width:100%; max-width:320px; }
}
@media print {
  :root { --bg:${l.bg}; --surface:${l.surface}; --text:${l.text}; --muted:${l.muted}; --gold-text:${l.goldText}; --cobalt:${l.cobalt}; --on-gold:${l.onGold}; }
  * { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  body { padding:0; }
  .table-wrap { overflow:visible; border:0; }
  table { min-width:0; }
  thead { display:table-header-group; }
  tr { break-inside:avoid; page-break-inside:avoid; }
  @page { size:A4 landscape; margin:12mm; }
}
`;
}

function buildMoodflowSheetRow(frame, index) {
    const n = index + 1;
    const meta = (frame && frame.meta) || {};
    const title = String((frame && frame.title) || '');
    const description = String((frame && frame.description) || '');
    const value = (text, className) => {
        const clean = String(text == null ? '' : text).trim();
        return clean ? escapeExportHtml(clean) : `<span class="muted${className ? ' ' + className : ''}">${MOODFLOW_EMPTY_VALUE}</span>`;
    };

    const strokes = getMoodflowSketchStrokes(frame);
    const sketchSvg = strokes.length
        ? `<svg class="sketch" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">${strokes.map((stroke) => `<polyline points="${stroke.points.map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`).join(' ')}" fill="none" stroke="${stroke.color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" /> `).join('')}</svg>`
        : '';
    const visualBase = frame && frame.image
        ? `<img src="${escapeExportHtml(frame.image)}" alt="${escapeExportHtml(title || 'Frame ' + n)}" width="192" height="108">`
        : '<div class="placeholder">No image</div>';

    const titleCell = title.trim() ? escapeExportHtml(title) : '<span class="muted">Untitled</span>';
    const notesCell = description.trim() ? escapeExportHtml(description).replace(/\r\n|\r|\n/g, '<br>') : '<span class="muted">No notes</span>';
    const statusKey = getMoodflowStatusKey(frame);

    return `
      <tr>
        <th scope="row" class="col-index" data-label="#">${n}</th>
        <td class="frame-title" data-label="Frame title">${titleCell}</td>
        <td data-label="Visual"><div class="visual">${visualBase}${sketchSvg}</div></td>
        <td class="notes" data-label="Action / Notes">${notesCell}</td>
        <td class="nowrap" data-label="Duration">${value(formatMoodflowDuration(meta.duration))}</td>
        <td class="col-text" data-label="Camera">${value(meta.camera)}</td>
        <td class="col-text" data-label="Artist">${value(meta.artist)}</td>
        <td class="col-text" data-label="Audio">${value(meta.audio)}</td>
        <td data-label="Status"><span class="status status-${statusKey}">${MOODFLOW_STATUS_LABELS[statusKey]}</span></td>
      </tr>`;
}

// Pure: returns the full HTML document for the Moodflow sheet.
function buildMoodflowSheetHtml(project, exportDate) {
    const frames = project && project.data && Array.isArray(project.data.frames) ? project.data.frames : [];
    const projectName = (project && project.name) || 'Moodflow Export';
    const dateText = exportDate || formatMoodflowExportDate();
    const totalText = formatMoodflowTotalDuration(getMoodflowTotalSeconds(frames));
    const frameCountText = `${frames.length} frame${frames.length === 1 ? '' : 's'}`;
    const safeName = escapeExportHtml(projectName);

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${safeName} (Moodflow sheet)</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${MOODFLOW_EXPORT_THEME.fontsHref}">
<style>${buildMoodflowSheetCss()}</style>
</head>
<body>
  <header class="sheet-header">
    <p class="sheet-kicker">Moodflow</p>
    <h1>${safeName}</h1>
    <dl class="sheet-meta">
      <div><dt>Date</dt><dd>${escapeExportHtml(dateText)}</dd></div>
      <div><dt>Frames</dt><dd class="key">${escapeExportHtml(frameCountText)}</dd></div>
      <div><dt>Total duration</dt><dd class="key">${escapeExportHtml(totalText)}</dd></div>
    </dl>
  </header>
  <main>
    <div class="table-wrap" tabindex="0" role="region" aria-label="Moodflow frames table, scrollable">
      <table>
        <caption>Frames of ${safeName}</caption>
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Frame title</th>
            <th scope="col">Visual</th>
            <th scope="col">Action / Notes</th>
            <th scope="col">Duration</th>
            <th scope="col">Camera</th>
            <th scope="col">Artist</th>
            <th scope="col">Audio</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>${frames.map(buildMoodflowSheetRow).join('')}
        </tbody>
      </table>
    </div>
  </main>
  <footer class="sheet-footer">Exported from Moodinfinite</footer>
</body>
</html>`;
}

function moodflowHexToRgb(hex) {
    if (typeof hex !== 'string' || !hex) return [0, 0, 0];
    const clean = hex.trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [0, 0, 0];
    const n = parseInt(clean, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Builds the Moodflow PDF (one frame per page, continued pages for long notes) and returns the jsPDF doc.
function buildStoryflowPdf(project, exportDate) {
    const frames = project && project.data && Array.isArray(project.data.frames) ? project.data.frames : [];
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4', compress: true });
    const T = MOODFLOW_EXPORT_THEME;
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 16;
    const contentWidth = pageWidth - margin * 2;
    const headerHeight = 40;
    const footerY = pageHeight - 8;
    const projectName = (project && project.name) || 'Moodflow Export';
    const dateText = exportDate || formatMoodflowExportDate();
    const totalText = formatMoodflowTotalDuration(getMoodflowTotalSeconds(frames));
    const frameCountText = `${frames.length} frame${frames.length === 1 ? '' : 's'}`;

    const fill = (hex) => doc.setFillColor(...moodflowHexToRgb(hex));
    const ink = (hex) => doc.setTextColor(...moodflowHexToRgb(hex));
    const stroke = (hex) => doc.setDrawColor(...moodflowHexToRgb(hex));

    // Draws a row of differently coloured text segments on one baseline.
    const textRun = (segments, x, y) => {
        let cursor = x;
        segments.forEach(([text, color]) => {
            ink(color);
            doc.text(text, cursor, y);
            cursor += doc.getTextWidth(text);
        });
    };

    const drawPageChrome = (index, continued) => {
        fill(T.light.bg);
        doc.rect(0, 0, pageWidth, pageHeight, 'F');
        fill(T.dark.bg);
        doc.rect(0, 0, pageWidth, headerHeight, 'F');
        fill(T.dark.gold);
        doc.rect(0, headerHeight, pageWidth, 1.5, 'F');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(18);
        const nameLines = doc.splitTextToSize(projectName, contentWidth - 48).slice(0, 2);
        ink(T.dark.text);
        doc.text(nameLines, margin, 16, { lineHeightFactor: 1.2 });

        doc.setFontSize(14);
        ink(T.dark.gold);
        doc.text(`${String(index + 1).padStart(2, '0')} / ${String(frames.length).padStart(2, '0')}`, pageWidth - margin, 16, { align: 'right' });
        if (continued) {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8);
            ink(T.dark.muted);
            doc.text('Continued', pageWidth - margin, 22, { align: 'right' });
        }

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        const sep = ['    |    ', T.dark.muted];
        textRun([
            ['MOODFLOW', T.dark.muted], sep,
            [dateText, T.dark.text], sep,
            [frameCountText, T.dark.gold], sep,
            ['Total ' + totalText, T.dark.gold],
        ], margin, headerHeight - 8);
    };

    const drawVisual = (frame, x, y, w, h) => {
        fill(T.light.surface);
        doc.rect(x, y, w, h, 'F');
        let placed = false;
        if (frame.image) {
            try {
                const props = doc.getImageProperties(frame.image);
                const scale = Math.max(w / props.width, h / props.height);
                const iw = props.width * scale;
                const ih = props.height * scale;
                doc.saveGraphicsState();
                doc.rect(x, y, w, h, null);
                doc.clip();
                doc.discardPath();
                doc.addImage(frame.image, props.fileType, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih, undefined, 'FAST');
                doc.restoreGraphicsState();
                placed = true;
            } catch (e) {
                console.error('Could not add image to PDF', e);
                try { doc.restoreGraphicsState(); } catch (restoreError) { /* no saved state */ }
            }
        }
        if (!placed) {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(9);
            ink(T.light.muted);
            doc.text(frame.image ? 'Image could not be exported' : 'No image', x + w / 2, y + h / 2, { align: 'center' });
        }
        const strokes = getMoodflowSketchStrokes(frame);
        if (strokes.length) {
            doc.setLineCap('round');
            doc.setLineJoin('round');
            doc.setLineWidth(w * 0.012);
            strokes.forEach((s) => {
                stroke(s.color);
                const first = s.points[0];
                const rel = s.points.slice(1).map((p, i) => [(p.x - s.points[i].x) * w, (p.y - s.points[i].y) * h]);
                doc.lines(rel, x + first.x * w, y + first.y * h, [1, 1], 'S', false);
            });
        }
        stroke(T.light.text);
        doc.setLineWidth(0.3);
        doc.rect(x, y, w, h, 'S');
    };

    // Label above a value; returns the height used.
    const drawField = (label, text, x, y, width) => {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        ink(T.light.muted);
        doc.text(label.toUpperCase(), x, y);
        const clean = String(text == null ? '' : text).trim();
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(11);
        ink(clean ? T.light.text : T.light.muted);
        const lines = doc.splitTextToSize(clean || MOODFLOW_EMPTY_VALUE, width);
        doc.text(lines, x, y + 5);
        return 5 + lines.length * 5;
    };

    const drawStatusChip = (frame, x, y) => {
        const key = getMoodflowStatusKey(frame);
        const label = MOODFLOW_STATUS_LABELS[key];
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9);
        const w = doc.getTextWidth(label) + 8;
        if (key === 'approved') {
            fill(T.light.gold);
            doc.rect(x, y, w, 7, 'F');
            ink(T.light.onGold);
        } else {
            stroke(key === 'wip' ? T.light.cobalt : T.light.muted);
            doc.setLineWidth(0.6);
            doc.rect(x, y, w, 7, 'S');
            ink(key === 'wip' ? T.light.text : T.light.muted);
        }
        doc.text(label, x + 4, y + 4.9);
    };

    frames.forEach((frame, index) => {
        if (index > 0) doc.addPage();
        const meta = frame.meta || {};
        drawPageChrome(index, false);

        let y = headerHeight + 16;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(20);
        ink(T.light.text);
        const titleLines = doc.splitTextToSize(frame.title || `Frame ${index + 1}`, contentWidth).slice(0, 3);
        doc.text(titleLines, margin, y, { lineHeightFactor: 1.2 });
        y += titleLines.length * 8 + 4;

        const visualHeight = contentWidth * 9 / 16;
        drawVisual(frame, margin, y, contentWidth, visualHeight);
        y += visualHeight + 10;

        const colWidth = (contentWidth - 16) / 3;
        const rowOne = Math.max(
            drawField('Duration', formatMoodflowDuration(meta.duration), margin, y, colWidth),
            drawField('Camera', meta.camera, margin + colWidth + 8, y, colWidth),
            drawField('Artist', meta.artist, margin + (colWidth + 8) * 2, y, colWidth)
        );
        y += rowOne + 4;
        const audioHeight = drawField('Audio', meta.audio, margin, y, colWidth * 2 + 8);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        ink(T.light.muted);
        doc.text('STATUS', margin + (colWidth + 8) * 2, y);
        drawStatusChip(frame, margin + (colWidth + 8) * 2, y + 2);
        y += Math.max(audioHeight, 11) + 6;

        stroke(T.light.text);
        doc.setLineWidth(0.3);
        doc.line(margin, y, pageWidth - margin, y);
        y += 8;

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        ink(T.light.muted);
        doc.text('ACTION / NOTES', margin, y);
        y += 6;

        const description = String(frame.description || '').trim();
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(11);
        ink(description ? T.light.text : T.light.muted);
        const lines = doc.splitTextToSize(description || 'No notes', contentWidth);
        lines.forEach((line) => {
            if (y > pageHeight - 20) {
                doc.addPage();
                drawPageChrome(index, true);
                y = headerHeight + 16;
                doc.setFont('helvetica', 'normal');
                doc.setFontSize(11);
                ink(description ? T.light.text : T.light.muted);
            }
            doc.text(line, margin, y);
            y += 5.4;
        });
    });

    const pageCount = doc.getNumberOfPages();
    for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        ink(T.light.muted);
        doc.text('Exported from Moodinfinite', margin, footerY);
        doc.text(`Page ${i} of ${pageCount}`, pageWidth - margin, footerY, { align: 'right' });
    }
    return doc;
}

function saveStoryflowAsPdf(project) {
    if (!project || !project.data || !project.data.frames || project.data.frames.length === 0) {
        showToast("StoryFlow is empty, nothing to export.", "error");
        return;
    }

    showToast("Generating PDF...");
    const doc = buildStoryflowPdf(project);
    const fileName = `${project.name || 'storyflow'}.pdf`;
    doc.save(fileName);
    window.MoodMetrics?.track?.('export_pdf', { boardType: project?.type });
    showToast("StoryFlow exported as PDF.");
}

function exportMoodflowAsSheet(project) {
    if (!project || !project.data || !project.data.frames || project.data.frames.length === 0) {
        showToast('Moodflow is empty, nothing to export.', 'error');
        return;
    }

    showToast('Generating sheet export...');

    const projectName = project.name || 'Moodflow Export';
    const html = buildMoodflowSheetHtml(project, formatMoodflowExportDate());

    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${projectName.replace(/[^a-z0-9\-_. ]/gi, '_')}_sheet.html`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Sheet exported as "${a.download}".`);
}

// --- STORYFLOW MINIMAP LOGIC ---

function updateStoryflowMinimapViewport() {
    const storyflowContainer = document.getElementById('storyflow-scroll-area');
    const minimapTrack = document.getElementById('storyflow-minimap-track');
    const minimapViewport = document.getElementById('storyflow-minimap-viewport');
    
    if (!storyflowContainer || !minimapTrack || !minimapViewport || document.getElementById('storyflow-container').style.display === 'none') return;

    const scrollRatio = storyflowContainer.scrollLeft / (storyflowContainer.scrollWidth - storyflowContainer.clientWidth);
    const minimapWidth = minimapTrack.clientWidth;
    
    const viewportWidthRatio = storyflowContainer.clientWidth / storyflowContainer.scrollWidth;
    let viewportWidth = minimapWidth * viewportWidthRatio;
    
    viewportWidth = Math.max(20, Math.min(viewportWidth, minimapWidth));
    minimapViewport.style.width = `${viewportWidth}px`;

    let maxLeft = minimapWidth - viewportWidth;
    if (maxLeft < 0) maxLeft = 0;
    
    let viewportLeft = (isNaN(scrollRatio) || !isFinite(scrollRatio)) ? 0 : scrollRatio * maxLeft;
    minimapViewport.style.left = `${viewportLeft}px`;
}

function updateStoryflowStats(project) {
    const framesCountEl = document.getElementById('stats-frames-count');
    const totalDurEl = document.getElementById('stats-total-duration');
    const avgDurEl = document.getElementById('stats-avg-duration');
    const completionEl = document.getElementById('stats-completion');
    const approvedEl = document.getElementById('stats-approved');
    const wipEl = document.getElementById('stats-wip');
    const notStartedEl = document.getElementById('stats-not-started');
    
    if (!framesCountEl || !totalDurEl || !avgDurEl || !completionEl) return;

    let totalDuration = 0;
    let completedFrames = 0;
    let approvedFrames = 0;
    let wipFrames = 0;
    let notStartedFrames = 0;

    project.data.frames.forEach(frame => {
        const d = parseFloat(frame.meta?.duration);
        totalDuration += (Number.isFinite(d) && d > 0) ? d : 0;
        if (frame.image || (frame.title && frame.description)) completedFrames++;
        
        if (frame.meta?.status === 'approved') {
            approvedFrames++;
        } else if (frame.meta?.status === 'wip') {
            wipFrames++;
        } else {
            notStartedFrames++;
        }
    });
    
    totalDuration = Math.round(totalDuration * 10) / 10;
    const total = project.data.frames.length;
    framesCountEl.textContent = `${total} Frames`;
    totalDurEl.textContent = `${totalDuration}s Total`;
    avgDurEl.textContent = `${total > 0 ? (totalDuration / total).toFixed(1) : 0}s Avg`;
    completionEl.textContent = `${total > 0 ? Math.round((completedFrames / total) * 100) : 0}% Ready`;
    
    if (approvedEl && wipEl && notStartedEl) {
        approvedEl.textContent = `${total > 0 ? Math.round((approvedFrames / total) * 100) : 0}% Approved`;
        wipEl.textContent = `${total > 0 ? Math.round((wipFrames / total) * 100) : 0}% WIP`;
        notStartedEl.textContent = `${total > 0 ? Math.round((notStartedFrames / total) * 100) : 0}% Not Started`;
    }
}

let minimapFrameId = null;
function throttledUpdateStoryflowMinimap() {
    if (minimapFrameId) return;
    minimapFrameId = requestAnimationFrame(() => {
        updateStoryflowMinimapViewport();
        minimapFrameId = null;
    });
}

document.getElementById('storyflow-scroll-area').addEventListener('scroll', throttledUpdateStoryflowMinimap);
window.addEventListener('resize', throttledUpdateStoryflowMinimap);

document.getElementById('storyflow-scroll-area').addEventListener('wheel', (e) => {
    if (e.deltaY !== 0 && !e.shiftKey) {
        e.preventDefault();
        document.getElementById('storyflow-scroll-area').scrollLeft += e.deltaY;
    }
}, { passive: false });

let isDraggingStoryflowMinimap = false;
let minimapStartX = 0;
let minimapStartScrollLeft = 0;

const storyflowMinimapViewportEl = document.getElementById('storyflow-minimap-viewport');
const storyflowContainerEl = document.getElementById('storyflow-scroll-area');
const storyflowMinimapTrackEl = document.getElementById('storyflow-minimap-track');
const storyflowMinimapTrackContainerEl = document.getElementById('storyflow-minimap-track-container');

if (storyflowMinimapViewportEl) {
    storyflowMinimapViewportEl.onmousedown = (e) => {
        isDraggingStoryflowMinimap = true;
        minimapStartX = e.clientX;
        minimapStartScrollLeft = storyflowContainerEl.scrollLeft;
        document.body.style.cursor = 'grabbing';
        e.preventDefault();
        e.stopPropagation();
    };
}

if (storyflowMinimapTrackContainerEl) {
    storyflowMinimapTrackContainerEl.addEventListener('mousedown', (e) => {
        if (e.target === storyflowMinimapViewportEl) return;
        
        const rect = storyflowMinimapTrackEl.getBoundingClientRect();
        const clickX = e.clientX - rect.left;
        
        const minimapWidth = storyflowMinimapTrackEl.clientWidth;
        const viewportWidth = parseFloat(storyflowMinimapViewportEl.style.width) || 20;
        
        let newViewportLeft = clickX - (viewportWidth / 2);
        
        const maxLeft = minimapWidth - viewportWidth;
        if (newViewportLeft < 0) newViewportLeft = 0;
        if (newViewportLeft > maxLeft) newViewportLeft = maxLeft;
        
        const scrollRatio = maxLeft > 0 ? newViewportLeft / maxLeft : 0;
        
        const maxScrollLeft = storyflowContainerEl.scrollWidth - storyflowContainerEl.clientWidth;
        storyflowContainerEl.scrollLeft = scrollRatio * maxScrollLeft;
        
        isDraggingStoryflowMinimap = true;
        minimapStartX = e.clientX;
        minimapStartScrollLeft = storyflowContainerEl.scrollLeft;
        document.body.style.cursor = 'grabbing';
        
        e.preventDefault();
    });
}

window.addEventListener('mousemove', (e) => {
    if (!isDraggingStoryflowMinimap) return;
    const deltaX = e.clientX - minimapStartX;
    const minimapWidth = storyflowMinimapTrackEl.clientWidth;
    const viewportWidth = parseFloat(storyflowMinimapViewportEl.style.width);
    const maxLeft = minimapWidth - viewportWidth;
    
    if (maxLeft > 0) {
        const scrollRatioDelta = deltaX / maxLeft;
        const maxScrollLeft = storyflowContainerEl.scrollWidth - storyflowContainerEl.clientWidth;
        storyflowContainerEl.scrollLeft = minimapStartScrollLeft + (scrollRatioDelta * maxScrollLeft);
    }
});

window.addEventListener('mouseup', () => {
    if (isDraggingStoryflowMinimap) {
        isDraggingStoryflowMinimap = false;
        document.body.style.cursor = '';
    }
});

async function prepareAndPrint() {
    const activeProject = projects.find(p => p.id === activeProjectId);
    let activeRoot = document.getElementById('content-area') || document.body;
    if (activeProject) {
        const nameEl = document.getElementById('print-project-name');
        const typeEl = document.getElementById('print-board-type');
        const dateEl = document.getElementById('print-date');
        
        if (nameEl) nameEl.textContent = activeProject.name || 'Untitled Board';
        if (typeEl) {
            typeEl.textContent = 
                activeProject.type === 'moodinfinite' ? 'Moodinfinite' : 
                activeProject.type === 'moodprompt' ? 'Moodprompt' : 
                activeProject.type === 'storyflow' ? 'Moodflow' : 
                activeProject.type === 'moodgantt' ? 'Moodgantt' : 'Board';
        }
        if (dateEl) dateEl.textContent = new Date().toLocaleDateString();

        // Stamp the active tab type so CSS print rules only show the correct container
        document.body.dataset.printTab = activeProject.type;
        window.MoodMetrics?.track?.('export_pdf', { boardType: activeProject?.type });

        if (activeProject.type === 'storyflow') {
            activeRoot = document.getElementById('storyflow-container') || activeRoot;
        } else if (activeProject.type === 'moodprompt') {
            activeRoot = document.getElementById('moodprompt-container') || activeRoot;
        } else if (activeProject.type === 'moodgantt') {
            activeRoot = document.getElementById('gantt-container') || activeRoot;
        } else if (activeProject.type === 'moodinfinite') {
            activeRoot = document.getElementById('moodinfinite-container') || activeRoot;
        }

        // Hydrate all lazy images in the active board before printing
        const lazyImgs = Array.from(activeRoot.querySelectorAll('img.lazy-load[data-src], img[data-src]'));
        lazyImgs.forEach((img) => {
            const rawSrc = img.dataset.src;
            if (rawSrc && (_isSafeInlineImageDataUrl(rawSrc) || !/^[a-z][a-z0-9+.-]*:/i.test(rawSrc.trim()))) {
                img.src = rawSrc;
            }
            img.removeAttribute('data-src');
            img.classList.remove('lazy-load');
        });

        const imgsToDecode = Array.from(activeRoot.querySelectorAll('img')).filter(img => img.getAttribute('src'));
        if (imgsToDecode.length > 0) {
            const decodePromises = imgsToDecode.map((img) => {
                if (typeof img.decode === 'function') {
                    return img.decode().catch(() => {});
                }
                if (img.complete) return Promise.resolve();
                return new Promise((res) => {
                    img.addEventListener('load', res, { once: true });
                    img.addEventListener('error', res, { once: true });
                });
            });
            await Promise.race([
                Promise.allSettled(decodePromises),
                new Promise((res) => setTimeout(res, 1500))
            ]);
        }
    }

    // Clean up the attribute after the print dialog closes
    const cleanup = () => {
        delete document.body.dataset.printTab;
        window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);

    window.print();
}

// ─── Cloud Sync API Exports ──────────────────────────────────────────────────
// These expose internal app state/functions so cloud.js can access them cleanly.
window.__moodinfinite = {
    get projects()         { return projects; },
    get activeProjectId()  { return activeProjectId; },
    get globalImageCache() { return globalImageCache; },
    serializeItems,
    loadFileFromObject,
    showToast,
};
// Convenience aliases (cloud.js uses window.projects etc.)
Object.defineProperty(window, 'projects',         { get: () => projects,         configurable: true });
Object.defineProperty(window, 'activeProjectId',  { get: () => activeProjectId,  configurable: true });
Object.defineProperty(window, 'globalImageCache', { get: () => globalImageCache, configurable: true });
Object.defineProperty(window, 'globalVideoCache', { get: () => globalVideoCache, configurable: true });
Object.defineProperty(window, 'items',            { get: () => items, set: (v) => { items = v; }, configurable: true });
Object.defineProperty(window, 'selectedItems',    { get: () => selectedItems, set: (v) => { selectedItems = v; updateSelectionToolbar(); }, configurable: true });
Object.defineProperty(window, 'cameraZoom',       { get: () => cameraZoom, configurable: true });
Object.defineProperty(window, 'accentColor',      { get: () => accentColor, configurable: true });
window.updateToolbarPosition = updateToolbarPosition;
window.syncActiveMoodboard   = syncActiveMoodboard;
window.getCanvasSettings     = () => ({ showGrid, snapToGrid, showDropShadow, gridSize, gridOpacity });
window.syncCanvasChrome      = syncCanvasChrome;
window.serializeItems     = serializeItems;
window.loadFileFromObject = loadFileFromObject;
window.showToast          = showToast;
window.requestUpdate      = requestUpdate;
window.updateSelectionToolbar = updateSelectionToolbar;
window.saveStateForUndo   = saveStateForUndo;
window.scheduleAutoSave   = scheduleAutoSave;
window.saveToBrowser      = saveToBrowser;
window.saveAsPng          = saveAsPng;
window.prepareAndPrint    = prepareAndPrint;
window.focusOnSelection   = focusOnSelection;
window.centerView         = centerView;
window.rejoinConnectorsAround = rejoinConnectorsAround;
window.createSimpleConnector  = createSimpleConnector;

function _detectImageMimeFromPath(path) {
    const lower = String(path || '').toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.avif')) return 'image/avif';
    if (lower.endsWith('.bmp')) return 'image/bmp';
    if (lower.endsWith('.svg')) return 'image/svg+xml';
    return 'image/webp';
}

function _stripSyncMetadata(dataObj) {
    if (!dataObj || typeof dataObj !== 'object') return;
    delete dataObj.globalImageCache;
    delete dataObj.globalVideoCache;
    delete dataObj._cloudFileId;
    delete dataObj._cloudFileName;
    delete dataObj._cloudModifiedTime;
    delete dataObj._cloudVersion;
    delete dataObj._cloudSaved;
    delete dataObj._cloudSynced;
    delete dataObj._localModified;
    delete dataObj._isDirty;
    delete dataObj._needsMergeOrReload;
    delete dataObj._shareId;
}
window._stripSyncMetadata = _stripSyncMetadata;

window.loadSharedProjectFromBlob = async function(blob, meta = {}) {
    if (!blob) throw new Error('Shared project payload is empty');

    let data = null;
    const extractedImages = {};
    const extractedVideos = {};

    let loadedAsZip = false;
    if (window.JSZip && typeof blob.arrayBuffer === 'function') {
        try {
            const zip = await window.JSZip.loadAsync(blob);
            const rootKey = Object.keys(zip.files).find(k => !zip.files[k].dir && (k === 'data.json' || k.endsWith('/data.json')));
            if (!rootKey) throw new Error('Shared archive missing data.json');
            loadedAsZip = true;
            const rootDirName = rootKey.slice(0, rootKey.length - 'data.json'.length);
            const jsonStr = await zip.file(rootKey).async('string');
            data = JSON.parse(jsonStr);

            const imgEntries = Object.entries(data.globalImageCache || {});
            await Promise.all(imgEntries.map(async ([id, rel]) => {
                if (!_isSafeImportedCacheKey(id)) return;
                if (typeof rel === 'string' && rel.startsWith('images/')) {
                    const entry = zip.file(rootDirName + rel) || zip.file(rel);
                    if (entry) {
                        const b64 = await entry.async('base64');
                        extractedImages[id] = `data:${_detectImageMimeFromPath(rel)};base64,${b64}`;
                    }
                } else if (_isSafeInlineImageDataUrl(rel)) {
                    extractedImages[id] = rel.trim();
                }
            }));

            const vidEntries = Object.entries(data.globalVideoCache || {});
            await Promise.all(vidEntries.map(async ([id, rel]) => {
                if (!_isSafeImportedCacheKey(id)) return;
                if (typeof rel === 'string' && rel.startsWith('videos/')) {
                    const entry = zip.file(rootDirName + rel) || zip.file(rel);
                    if (entry) {
                        extractedVideos[id] = await entry.async('blob');
                    }
                } else if (_isSafeInlineVideoDataUrl(rel)) {
                    extractedVideos[id] = rel.trim();
                }
            }));
        } catch (zipErr) {
            if (loadedAsZip) throw zipErr;
        }
    }

    if (!loadedAsZip) {
        const text = typeof blob.text === 'function' ? await blob.text() : String(blob);
        data = JSON.parse(text);
        if (data && data.globalImageCache && typeof data.globalImageCache === 'object') {
            for (const [id, val] of Object.entries(data.globalImageCache)) {
                if (_isSafeImportedCacheKey(id) && _isSafeInlineImageDataUrl(val)) {
                    extractedImages[id] = val.trim();
                }
            }
        }
        if (data && data.globalVideoCache && typeof data.globalVideoCache === 'object') {
            for (const [id, val] of Object.entries(data.globalVideoCache)) {
                if (_isSafeImportedCacheKey(id) && _isSafeInlineVideoDataUrl(val)) {
                    extractedVideos[id] = val.trim();
                }
            }
        }
    }

    if (data && typeof data === 'object' && data.project && data.data) {
        data = { ...data.data, _envelopeType: data.project.type, _envelopeName: data.project.name };
    }
    if (!data || typeof data !== 'object') {
        throw new Error('Invalid shared board data');
    }

    const envelopeType = data._envelopeType;
    const envelopeName = data._envelopeName;
    delete data._envelopeType;
    delete data._envelopeName;

    _stripSyncMetadata(data);
    _sanitizeImportedBoardData(data, extractedImages, extractedVideos);

    let boardType = envelopeType || '';
    if (Array.isArray(data.prompts)) boardType = 'moodprompt';
    else if (Array.isArray(data.frames)) boardType = 'storyflow';
    else if (Array.isArray(data.items)) boardType = 'moodinfinite';
    else if (Array.isArray(data.groups)) boardType = 'moodgantt';
    else if (Array.isArray(data.cards)) boardType = 'moodlist';
    else if (data.baseColor && data.mode && Array.isArray(data.colors)) boardType = 'colorseeker';
    else if (!boardType) boardType = meta.boardType || 'moodinfinite';

    pauseAndReleaseVideos(items);
    projects.forEach(p => pauseAndReleaseVideos(p?.data?.items));

    globalImageCache = extractedImages;
    globalVideoCache = extractedVideos;
    projects = [];
    selectedItems = [];
    activeProjectId = null;

    const proj = {
        id: nextProjectId(),
        type: boardType,
        name: (meta && meta.boardTitle) || envelopeName || 'Tablero compartido',
        pinned: false,
        data
    };

    migrateLegacyProject(proj);

    if (proj.type === 'moodinfinite') {
        const rawItems = Array.isArray(proj.data.items) ? proj.data.items : [];
        const cleanItems = stripGenMetaFromItems(rawItems);
        restoreImages(cleanItems);
        proj.data.items = [
            ...cleanItems.filter(i => i.type !== 'comment'),
            ...cleanItems.filter(i => i.type === 'comment')
        ];
        proj.data.canvasBackgroundColor = proj.data.canvasBackgroundColor || '#121110';
        proj.data.accentColor = proj.data.accentColor || '#D4A359';
        proj.data.gridColor = proj.data.gridColor || '#F4F1EA';
        proj.data.cameraOffset = proj.data.cameraOffset || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
        proj.data.cameraZoom = proj.data.cameraZoom || 1;
        proj.data.historyStack = [];
        proj.data.historyIndex = -1;
    } else if (proj.type === 'moodprompt') {
        proj.data.prompts = Array.isArray(proj.data.prompts) ? proj.data.prompts : [];
        proj.data.canvasBackgroundColor = proj.data.canvasBackgroundColor || '#121110';
    } else if (proj.type === 'storyflow') {
        proj.data.frames = Array.isArray(proj.data.frames) ? proj.data.frames : [];
        proj.data.canvasBackgroundColor = proj.data.canvasBackgroundColor || '#121110';
    } else if (proj.type === 'moodgantt') {
        proj.data.groups = Array.isArray(proj.data.groups) ? proj.data.groups : [];
    }

    projects.push(proj);
    renderTabs();
    switchTab(proj.id, { force: true });
    updateUndoRedoButtonState();
    resizeCanvas();
    updateUIColors();

    requestAnimationFrame(() => {
        if (proj.type === 'moodinfinite') {
            if (items.length > 0) focusOnSelection();
            else centerView();
        }
        syncGenMetaSearchVisibility();
        updateUndoRedoButtonState();
        requestUpdate();
    });

    return proj;
};

window.cloneSharedBoardToLocalWorkspace = async function() {
    const activeProj = projects.find(p => p.id === activeProjectId);
    if (!activeProj) {
        throw new Error('No active shared board to copy');
    }

    const sharedImages = { ...globalImageCache };
    const sharedVideos = { ...globalVideoCache };

    let clonedData;
    if (activeProj.type === 'moodinfinite') {
        clonedData = JSON.parse(JSON.stringify({ ...activeProj.data, items: [] }));
        clonedData.items = stripGenMetaFromItems(serializeItems(items));
        clonedData.historyStack = [];
        clonedData.historyIndex = -1;
    } else {
        clonedData = JSON.parse(JSON.stringify(activeProj.data || {}));
    }
    _stripSyncMetadata(clonedData);

    const usedImgIds = new Set();
    const usedVidIds = new Set();
    const collectItemMediaIds = (arr) => {
        if (!Array.isArray(arr)) return;
        arr.forEach(item => {
            if (!item || typeof item !== 'object') return;
            if (item.imageId) usedImgIds.add(item.imageId);
            if (item.videoId) usedVidIds.add(item.videoId);
            if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                Object.values(item.cells).forEach(cell => {
                    if (cell && cell.imageId) usedImgIds.add(cell.imageId);
                });
            }
            if (Array.isArray(item.items)) collectItemMediaIds(item.items);
        });
    };

    if (activeProj.type === 'moodinfinite') {
        collectItemMediaIds(clonedData.items);
    } else if (activeProj.type === 'storyflow') {
        (clonedData.frames || []).forEach(f => {
            if (f && typeof f.image === 'string' && Object.prototype.hasOwnProperty.call(sharedImages, f.image)) {
                usedImgIds.add(f.image);
            }
        });
    } else if (activeProj.type === 'moodgantt') {
        (clonedData.groups || []).forEach(g => {
            (g.tasks || []).forEach(t => {
                if (t && t.attachment && sharedImages[t.attachment]) usedImgIds.add(t.attachment);
            });
        });
    } else if (activeProj.type === 'moodprompt') {
        (clonedData.prompts || []).forEach(p => {
            if (p?.image1 && sharedImages[p.image1]) usedImgIds.add(p.image1);
            if (p?.image2 && sharedImages[p.image2]) usedImgIds.add(p.image2);
        });
    }

    pauseAndReleaseVideos(items);

    const safeLocalForage = (window.localforage && typeof window.localforage.getItem === 'function')
        ? window.localforage
        : { getItem: () => Promise.resolve(null), setItem: () => Promise.resolve() };
    const [vidRes, imgRes, workersRes, projRes] = await Promise.allSettled([
        safeLocalForage.getItem('moodinfinite_video_cache'),
        safeLocalForage.getItem('moodinfinite_cache'),
        safeLocalForage.getItem('moodinfinite_workers'),
        safeLocalForage.getItem('moodinfinite_projects'),
    ]);

    window.__moodShareViewerMode = false;
    window.__pendingShareId = null;
    document.documentElement.classList.remove('share-viewer-mode');
    document.body.classList.remove('share-viewer-mode');
    const bar = document.getElementById('share-viewer-bar');
    if (bar) bar.hidden = true;
    const gate = document.getElementById('share-viewer-gate');
    if (gate) gate.hidden = true;

    try {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('share');
        window.history.replaceState(null, '', cleanUrl.pathname + (cleanUrl.search || '') + cleanUrl.hash);
    } catch (_) {}

    globalVideoCache = (vidRes.status === 'fulfilled' && vidRes.value && typeof vidRes.value === 'object') ? vidRes.value : {};
    globalImageCache = (imgRes.status === 'fulfilled' && imgRes.value && typeof imgRes.value === 'object') ? imgRes.value : {};
    _lastSavedImageCacheSig = '';
    _lastSavedVideoCacheSig = '';
    sharedWorkers = (workersRes.status === 'fulfilled' && Array.isArray(workersRes.value))
        ? workersRes.value.filter(name => typeof name === 'string' && name.trim())
        : [];
    const visitorProjects = (projRes.status === 'fulfilled' && Array.isArray(projRes.value)) ? projRes.value : [];
    visitorProjects.forEach(p => {
        migrateLegacyProject(p);
        _restoreProjectItemsAndAlignHistory(p);
    });

    const imgRemap = {};
    usedImgIds.forEach(oldId => {
        if (sharedImages[oldId] == null) return;
        let targetId = oldId;
        if (Object.prototype.hasOwnProperty.call(globalImageCache, targetId)) {
            targetId = `copy_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            imgRemap[oldId] = targetId;
        }
        globalImageCache[targetId] = sharedImages[oldId];
        markMediaCacheDirty('image');
    });

    const vidRemap = {};
    usedVidIds.forEach(oldId => {
        if (sharedVideos[oldId] == null) return;
        let targetId = oldId;
        if (Object.prototype.hasOwnProperty.call(globalVideoCache, targetId)) {
            targetId = `copy_vid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            vidRemap[oldId] = targetId;
        }
        globalVideoCache[targetId] = sharedVideos[oldId];
        markMediaCacheDirty('video');
    });

    const rewriteMediaIds = (arr) => {
        if (!Array.isArray(arr)) return;
        arr.forEach(item => {
            if (!item || typeof item !== 'object') return;
            if (item.imageId && imgRemap[item.imageId]) item.imageId = imgRemap[item.imageId];
            if (item.videoId && vidRemap[item.videoId]) item.videoId = vidRemap[item.videoId];
            if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                Object.values(item.cells).forEach(cell => {
                    if (cell && cell.imageId && imgRemap[cell.imageId]) cell.imageId = imgRemap[cell.imageId];
                });
            }
            if (Array.isArray(item.items)) rewriteMediaIds(item.items);
        });
    };

    if (activeProj.type === 'moodinfinite') {
        rewriteMediaIds(clonedData.items);
    } else if (activeProj.type === 'storyflow') {
        (clonedData.frames || []).forEach(f => {
            if (f && typeof f.image === 'string' && imgRemap[f.image]) {
                f.image = imgRemap[f.image];
            }
        });
    } else if (activeProj.type === 'moodgantt') {
        (clonedData.groups || []).forEach(g => {
            (g.tasks || []).forEach(t => {
                if (t && t.attachment && imgRemap[t.attachment]) t.attachment = imgRemap[t.attachment];
            });
        });
    } else if (activeProj.type === 'moodprompt') {
        (clonedData.prompts || []).forEach(p => {
            if (p?.image1 && imgRemap[p.image1]) p.image1 = imgRemap[p.image1];
            if (p?.image2 && imgRemap[p.image2]) p.image2 = imgRemap[p.image2];
        });
    }

    projects = visitorProjects;
    sharedWorkers = getSharedWorkers();

    const baseCopyName = `${activeProj.name || 'Tablero compartido'} (Copia)`;
    const clonedProj = {
        id: nextProjectId(),
        type: activeProj.type,
        name: getDeduplicatedTabName(baseCopyName),
        pinned: false,
        data: clonedData
    };
    if (clonedProj.type === 'moodinfinite') {
        restoreImages(clonedProj.data.items);
    }
    projects.push(clonedProj);
    activeProjectId = null;

    renderTabs();
    switchTab(clonedProj.id, { force: true });
    resizeCanvas();
    updateUIColors();
    saveToBrowser();

    if (window.CloudSync && typeof window.CloudSync.init === 'function') {
        window.CloudSync.init();
    }
    return clonedProj;
};
window.deleteItem         = (itemOrId) => {
    const id = typeof itemOrId === 'string' ? itemOrId : itemOrId?.id;
    if (!id) return;
    if (hoveredGridCell && hoveredGridCell.item?.id === id) {
        clearGridCellHover();
        syncGridCellOverlay();
    }
    if (hoveredFlowNode && hoveredFlowNode.id === id) {
        hoveredFlowNode = null;
        isPointerOnFlowOverlay = false;
        syncFlowNodeOverlay();
    }
    const removedIds = new Set([id]);
    rejoinConnectorsAround(removedIds);
    items = items.filter(item => item.id !== id);
    items = items.filter(item => !(item.type === 'connector' && (removedIds.has(item.sourceId) || removedIds.has(item.targetId))));
    selectedItems = selectedItems.filter(item => item.id !== id);
    updateSelectionToolbar();
    updateLeftBarState();
    saveStateForUndo();
    requestUpdate();
};

window.startMovingGenNode = (node, e) => {
    if (!node) return;
    if (!selectedItems.includes(node)) {
        if (e && e.shiftKey) {
            selectedItems.push(node);
        } else {
            selectedItems = [node];
        }
    }
    if (node.isPinned) {
        updateSelectionToolbar();
        updateLeftBarState();
        requestUpdate();
        return;
    }
    const loc = getEventLocation(e);
    const worldPos = screenToWorld(loc);
    isMovingItems = true;
    moveStart.x = worldPos.x;
    moveStart.y = worldPos.y;
    selectedItems.forEach(si => {
        si.originalX = si.x;
        si.originalY = si.y;
        if (si.type === 'arrow' || si.type === 'measure') {
            si.originalStartX = si.startX;
            si.originalStartY = si.startY;
            si.originalEndX = si.endX;
            si.originalEndY = si.endY;
        } else if (si.type === 'stroke') {
            si.originalPoints = Array.isArray(si.points) ? JSON.parse(JSON.stringify(si.points)) : [];
        } else if (si.type === 'group') {
            si.originalItems = Array.isArray(si.items) ? JSON.parse(JSON.stringify(si.items)) : [];
            reattachImages(si, { items: si.originalItems });
        }
    });
    updateSelectionToolbar();
    updateLeftBarState();
    requestUpdate();

    if (_activeGenNodeDragCleanup) _activeGenNodeDragCleanup();
    const onGenPointerMove = (ev) => {
        if (isMovingItems) onMouseMove(ev);
    };
    const cleanupGenListeners = () => {
        window.removeEventListener('pointermove', onGenPointerMove);
        window.removeEventListener('pointerup', onGenPointerUp);
        window.removeEventListener('pointercancel', onGenPointerUp);
        if (_activeGenNodeDragCleanup === cleanupGenListeners) _activeGenNodeDragCleanup = null;
    };
    const onGenPointerUp = (ev) => {
        cleanupGenListeners();
        if (isMovingItems) onMouseUp(ev || { button: 0, type: 'pointercancel', buttons: 0 });
    };
    _activeGenNodeDragCleanup = cleanupGenListeners;
    window.addEventListener('pointermove', onGenPointerMove);
    window.addEventListener('pointerup', onGenPointerUp);
    window.addEventListener('pointercancel', onGenPointerUp);
};

window.openComfySettings = () => {
    if (window.MoodComfy && typeof window.MoodComfy.openSettingsDialog === 'function') {
        window.MoodComfy.openSettingsDialog();
    } else {
        const dialog = document.getElementById('comfy-settings-dialog');
        if (dialog && typeof dialog.showModal === 'function') dialog.showModal();
    }
};


// ══════════════════════════════════════════════════════════════════════════
// MOODGANTT — Date utilities & constants
// ══════════════════════════════════════════════════════════════════════════
const GANTT_MS_DAY = 86400000;
const GANTT_STATUS_COLORS = { done: '#22c55e', review: '#f59e0b', blocked: '#ef4444' };
const GANTT_ZOOM = {
    day:     { colWidth: 60, label: (d) => ({ top: d.toLocaleString('en',{month:'short'}), bottom: d.getDate() }) },
    week:    { colWidth: 100, label: (d) => ({ top: d.toLocaleString('en',{month:'short'}), bottom: 'W'+ganttWeekNum(d) }) },
    month:   { colWidth: 120, label: (d) => ({ top: String(d.getFullYear()), bottom: d.toLocaleString('en',{month:'short'}) }) },
    quarter: { colWidth: 200, label: (d) => ({ top: String(d.getFullYear()), bottom: 'Q'+(Math.floor(d.getMonth()/3)+1) }) }
};

function ganttParseDate(str) {
    if (!str) return ganttToday();
    const [y,m,d] = str.split('-').map(Number);
    return new Date(y, m-1, d);
}
function ganttFormatDate(date) {
    return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
function ganttToday() { const t=new Date(); return new Date(t.getFullYear(),t.getMonth(),t.getDate()); }
function ganttAddDays(date, n) { const d=new Date(date); d.setDate(d.getDate()+n); return d; }
function ganttAddMonths(date, n) {
    const months = Math.trunc(Number(n) || 0);
    const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
    const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(date.getDate(), last));
    return target;
}
function ganttColumnEnd(col, next, zoom) {
    if (next) return next;
    if (zoom === 'day') return ganttAddDays(col, 1);
    if (zoom === 'week') return ganttAddDays(col, 7);
    if (zoom === 'month') return new Date(col.getFullYear(), col.getMonth() + 1, 1);
    return new Date(col.getFullYear(), col.getMonth() + 3, 1);
}
function ganttRoundToDay(date) {
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const next = ganttAddDays(day, 1);
    const half = (next.getTime() - day.getTime()) / 2;
    return date.getTime() - day.getTime() >= half ? next : day;
}
function ganttWeekNum(date) {
    const d=new Date(Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()));
    d.setUTCDate(d.getUTCDate()+4-(d.getUTCDay()||7));
    const y=new Date(Date.UTC(d.getUTCFullYear(),0,1));
    return Math.ceil((((d-y)/GANTT_MS_DAY)+1)/7);
}
function ganttFloorWeek(date) {
    const d=new Date(date);
    const dow=d.getDay()||7;
    d.setDate(d.getDate()-(dow-1));
    return new Date(d.getFullYear(),d.getMonth(),d.getDate());
}
function ganttFloorMonth(date) { return new Date(date.getFullYear(),date.getMonth(),1); }
function ganttFloorQuarter(date) { return new Date(date.getFullYear(),Math.floor(date.getMonth()/3)*3,1); }

function ganttGetColumns(viewStartStr, viewEndStr, zoom) {
    const end = ganttParseDate(viewEndStr);
    const cols = [];
    let cur;
    if (zoom === 'day') {
        cur = ganttParseDate(viewStartStr);
        while (cur <= end) { cols.push(new Date(cur)); cur = ganttAddDays(cur, 1); }
    } else if (zoom === 'week') {
        cur = ganttFloorWeek(ganttParseDate(viewStartStr));
        while (cur <= end) { cols.push(new Date(cur)); cur = ganttAddDays(cur, 7); }
    } else if (zoom === 'month') {
        cur = ganttFloorMonth(ganttParseDate(viewStartStr));
        while (cur <= end) { cols.push(new Date(cur)); ganttAddMonths(cur, 1); cur = new Date(cur.getFullYear(), cur.getMonth()+1, 1); }
    } else { // quarter
        cur = ganttFloorQuarter(ganttParseDate(viewStartStr));
        while (cur <= end) { cols.push(new Date(cur)); cur = new Date(cur.getFullYear(), cur.getMonth()+3, 1); }
    }
    return cols;
}

function ganttColOffset(date, cols, colWidth, zoom) {
    if (!cols.length || !(colWidth > 0)) return 0;
    const ts = date.getTime();
    const firstEnd = ganttColumnEnd(cols[0], cols[1] || null, zoom);
    const firstSpan = firstEnd.getTime() - cols[0].getTime();
    if (ts < cols[0].getTime()) {
        if (firstSpan <= 0) return 0;
        return ((ts - cols[0].getTime()) / firstSpan) * colWidth;
    }
    for (let i = 0; i < cols.length; i++) {
        const colEnd = ganttColumnEnd(cols[i], cols[i + 1] || null, zoom);
        if (ts < colEnd.getTime()) {
            const span = colEnd.getTime() - cols[i].getTime();
            const fraction = span > 0 ? (ts - cols[i].getTime()) / span : 0;
            return (i + fraction) * colWidth;
        }
    }
    const last = cols.length - 1;
    const lastEnd = ganttColumnEnd(cols[last], null, zoom);
    const lastSpan = Math.max(1, lastEnd.getTime() - cols[last].getTime());
    return (last + (ts - cols[last].getTime()) / lastSpan) * colWidth;
}

function ganttPixelToDate(pixelLeft, cols, colWidth, zoom) {
    if (!cols.length || !(colWidth > 0)) return ganttToday();
    if (pixelLeft < 0) {
        const span = ganttColumnEnd(cols[0], cols[1] || null, zoom).getTime() - cols[0].getTime();
        return new Date(cols[0].getTime() + (pixelLeft / colWidth) * span);
    }
    const index = Math.min(cols.length - 1, Math.floor(pixelLeft / colWidth));
    const colEnd = ganttColumnEnd(cols[index], index < cols.length - 1 ? cols[index + 1] : null, zoom);
    const span = colEnd.getTime() - cols[index].getTime();
    const into = pixelLeft - index * colWidth;
    return new Date(cols[index].getTime() + (into / colWidth) * span);
}

function ganttBarPixels(task, cols, colWidth, zoom) {
    if (!cols.length) return null;
    const start = ganttParseDate(task.startDate);
    const end   = ganttAddDays(ganttParseDate(task.endDate), 1);
    const rawLeft = ganttColOffset(start, cols, colWidth, zoom);
    const rawRight = ganttColOffset(end, cols, colWidth, zoom);
    const total = cols.length * colWidth;
    if (rawRight <= 0 || rawLeft >= total) return null;
    const left = Math.max(0, rawLeft);
    const right = Math.min(total, rawRight);
    return { left, width: Math.max(colWidth * 0.4, right - left - 2) };
}

function ganttStatusColor(task, groupColor) {
    return GANTT_STATUS_COLORS[task.status] || groupColor || 'var(--switch-bg-checked)';
}

// ══════════════════════════════════════════════════════════════════════════
// MOODGANTT — Render
// ══════════════════════════════════════════════════════════════════════════
let ganttDetailTarget = null; // { project, groupId, taskId }
let draggingGanttTaskInfo = null; // { group, task }
let draggingGanttGroupInfo = null; // { group }
let ganttContextTarget = null; // { projectId, groupId, taskId }

function renderGanttView(project) {
    if (!project || project.type !== 'moodgantt') return;
    const ro = window.isShareReadOnly();

    const addGroupToolbarBtn = document.getElementById('gantt-add-group-btn');
    if (addGroupToolbarBtn) addGroupToolbarBtn.hidden = ro;
    const manageWorkersToolbarBtn = document.getElementById('gantt-manage-workers-btn');
    if (manageWorkersToolbarBtn) manageWorkersToolbarBtn.hidden = ro;

    const zoom     = project.data.zoomLevel || 'week';
    const zoomScale = project.data.zoomScale || 1;
    const colWidth = GANTT_ZOOM[zoom].colWidth * zoomScale;
    const cols     = ganttGetColumns(project.data.viewStartDate, project.data.viewEndDate, zoom);
    const totalW   = cols.length * colWidth;
    const today    = ganttToday();

    // Update zoom button and slider states
    document.querySelectorAll('.gantt-zoom-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.zoom === zoom);
    });
    const zoomSliderEl = document.getElementById('gantt-zoom-slider');
    if (zoomSliderEl) zoomSliderEl.value = Math.round(zoomScale * 100);

    // ── Build date header ──
    const header = document.getElementById('gantt-date-header');
    if (!header) return;
    header.innerHTML = '';
    header.style.width = totalW + 'px';
    const labelCfg = GANTT_ZOOM[zoom].label;
    cols.forEach(colDate => {
        const isToday = (zoom === 'day' && colDate.getTime() === today.getTime()) || 
                        (zoom === 'week' && Math.abs(colDate.getTime() - ganttFloorWeek(today).getTime()) < GANTT_MS_DAY);
        const col = document.createElement('div');
        col.className = 'gantt-col-header' + (isToday ? ' is-today' : '');
        col.style.width = colWidth + 'px';
        const lbl = labelCfg(colDate);
        col.innerHTML = `<span class="gcol-top">${lbl.top}</span><span class="gcol-bottom">${lbl.bottom}</span>`;
        header.appendChild(col);
    });

    // ── Build sidebar + rows ──
    const sidebarBody = document.getElementById('gantt-sidebar-body');
    const rowsArea    = document.getElementById('gantt-rows-area');
    if (!sidebarBody || !rowsArea) return;
    sidebarBody.innerHTML = '';
    rowsArea.innerHTML = '';
    rowsArea.style.width = totalW + 'px';

    // Today line
    const todayOffset = ganttColOffset(today, cols, colWidth, zoom);
    if (todayOffset >= 0 && todayOffset < totalW) {
        const todayLine = document.createElement('div');
        todayLine.className = 'gantt-today-line';
        todayLine.style.left = todayOffset + 'px';
        rowsArea.appendChild(todayLine);
    }

    const groups = project.data.groups || [];
    let totalTasks = 0, doneTasks = 0, blockedTasks = 0;
    let nextDeadline = null;

    groups.forEach(group => {
        (group.tasks || []).forEach(task => {
            totalTasks++;
            if (task.status === 'done') doneTasks++;
            if (task.status === 'blocked') blockedTasks++;
            const taskEnd = ganttParseDate(task.endDate);
            if (taskEnd >= today && (!nextDeadline || taskEnd < nextDeadline)) nextDeadline = taskEnd;
        });
    });

    groups.forEach(group => {
        let groupColor = group.color;
        if (!groupColor || groupColor.startsWith('var(')) {
            groupColor = accentColor || '#D4A359';
        }

        // ── Sidebar group row ──
        const sRow = document.createElement('div');
        sRow.className = 'gantt-group-sidebar-row';
        sRow.dataset.groupId = group.id;
        const collapseBtn = document.createElement('button');
        collapseBtn.className = 'gantt-group-collapse-btn' + (group.collapsed ? ' collapsed' : '');
        collapseBtn.innerHTML = '<iconify-icon icon="lucide:chevron-down" width="14" height="14"></iconify-icon>';
        collapseBtn.title = group.collapsed ? 'Expand' : 'Collapse';
        collapseBtn.onclick = (e) => { e.stopPropagation(); group.collapsed = !group.collapsed; renderGanttView(project); scheduleAutoSave(); };
        
        const dot = document.createElement('input');
        dot.type = 'color';
        dot.className = 'gantt-group-color-dot';
        dot.value = groupColor;
        dot.title = ro ? 'Group color' : 'Choose group color';
        dot.disabled = ro;
        dot.onclick = (e) => e.stopPropagation();
        dot.oninput = (e) => {
            if (ro) return;
            const newColor = e.target.value;
            group.color = newColor;
            
            // Update summary bars in real-time
            const sumBars = rowsArea.querySelectorAll(`.gantt-group-summary-bar[data-group-id="${group.id}"]`);
            sumBars.forEach(bar => {
                bar.style.background = newColor;
            });
            
            // Update task status dots and task timeline bars in real-time
            (group.tasks || []).forEach(task => {
                if (!GANTT_STATUS_COLORS[task.status]) {
                    const sDot = sidebarBody.querySelector(`.gantt-task-status-dot[data-task-id="${task.id}"]`);
                    if (sDot) sDot.style.background = newColor;
                    
                    const tBar = rowsArea.querySelector(`.gantt-bar[data-task-id="${task.id}"]`);
                    if (tBar) {
                        tBar.style.background = newColor;
                        tBar.style.color = getContrastColor(newColor);
                    }
                }
            });
        };
        dot.onchange = (e) => {
            if (ro) return;
            group.color = e.target.value;
            scheduleAutoSave();
            renderGanttView(project);
        };
        const lbl = document.createElement('span');
        lbl.className = 'gantt-group-label';
        lbl.textContent = group.name || 'Unnamed Group';
        if (!ro) {
            lbl.title = 'Double-click to rename';
            lbl.ondblclick = (e) => { e.stopPropagation(); ganttStartGroupRename(lbl, group, project); };
        }
        const delGroupBtn = document.createElement('button');
        delGroupBtn.className = 'gantt-group-del-btn';
        delGroupBtn.title = 'Delete Group';
        delGroupBtn.hidden = ro;
        delGroupBtn.innerHTML = '<iconify-icon icon="lucide:trash-2" width="13" height="13"></iconify-icon>';
        delGroupBtn.onclick = (e) => {
            e.stopPropagation();
            if (ro) return;
            
            const doDelete = () => {
                const deletedTaskIds = (group.tasks || []).map(t => t.id);
                project.data.groups = project.data.groups.filter(g => g.id !== group.id);
                ganttCleanOrphanDependencies(project, deletedTaskIds);
                if (ganttDetailTarget && ganttDetailTarget.groupId === group.id) {
                    ganttCloseDetail();
                }
                renderGanttView(project);
                scheduleAutoSave();
            };

            if (e.shiftKey) {
                doDelete();
                return;
            }

            const overlay = document.getElementById('delete-group-modal-overlay');
            const title = document.getElementById('delete-modal-title');
            const desc = document.getElementById('delete-modal-desc');
            const confirmBtn = document.getElementById('confirm-delete-group-btn');
            const cancelBtn = document.getElementById('cancel-delete-group-btn');
            
            if (title) title.textContent = 'Delete Group?';
            if (desc) desc.textContent = 'Are you sure you want to delete this group and all its tasks?';
            
            overlay.style.display = 'flex';
            
            confirmBtn.onclick = () => {
                doDelete();
                overlay.style.display = 'none';
            };
            
            cancelBtn.onclick = () => {
                overlay.style.display = 'none';
            };
        };
        const addTaskBtn = document.createElement('button');
        addTaskBtn.className = 'gantt-group-add-task-btn';
        addTaskBtn.title = 'Add Task';
        addTaskBtn.hidden = ro;
        addTaskBtn.innerHTML = '<iconify-icon icon="lucide:plus" width="13" height="13"></iconify-icon>';
        addTaskBtn.onclick = (e) => { e.stopPropagation(); if (!ro) ganttAddTask(project, group.id); };
        const taskCount = (group.tasks || []).length;
        const countBadge = document.createElement('span');
        countBadge.className = 'gantt-group-count-badge';
        countBadge.textContent = `${taskCount} task${taskCount === 1 ? '' : 's'}`;
        sRow.append(collapseBtn, dot, lbl, countBadge, delGroupBtn, addTaskBtn);
        
        sRow.draggable = !ro;
        if (!ro) {
            sRow.ondragstart = (e) => {
                if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
                draggingGanttGroupInfo = { group };
                e.dataTransfer.effectAllowed = 'move';
                setTimeout(() => sRow.style.opacity = '0.5', 0);
            };
            sRow.ondragend = (e) => {
                sRow.style.opacity = '1';
                draggingGanttGroupInfo = null;
                document.querySelectorAll('.gantt-group-sidebar-row.drag-over').forEach(el => el.classList.remove('drag-over'));
            };
            
            sRow.ondragover = (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                sRow.classList.add('drag-over');
            };
            sRow.ondragleave = () => {
                sRow.classList.remove('drag-over');
            };
            sRow.ondrop = (e) => {
                e.preventDefault();
                sRow.classList.remove('drag-over');
                
                if (draggingGanttTaskInfo) {
                    const srcGroup = draggingGanttTaskInfo.group;
                    const srcTask = draggingGanttTaskInfo.task;
                    
                    srcGroup.tasks = srcGroup.tasks.filter(t => t.id !== srcTask.id);
                    if (!group.tasks) group.tasks = [];
                    group.tasks.push(srcTask);
                    
                    renderGanttView(project);
                    scheduleAutoSave();
                } else if (draggingGanttGroupInfo) {
                    const srcGroup = draggingGanttGroupInfo.group;
                    if (srcGroup.id === group.id) return;
                    
                    const srcIdx = project.data.groups.findIndex(g => g.id === srcGroup.id);
                    const targetIdx = project.data.groups.findIndex(g => g.id === group.id);
                    
                    if (srcIdx !== -1 && targetIdx !== -1) {
                        project.data.groups.splice(srcIdx, 1);
                        project.data.groups.splice(targetIdx, 0, srcGroup);
                        
                        renderGanttView(project);
                        scheduleAutoSave();
                    }
                }
            };
        }
        
        sidebarBody.appendChild(sRow);

        // ── Timeline group track ──
        const gTrack = document.createElement('div');
        gTrack.className = 'gantt-group-track';
        // Group summary bar (min/max of task dates)
        if (group.tasks && group.tasks.length > 0) {
            const starts = group.tasks.map(t => ganttParseDate(t.startDate).getTime());
            const ends   = group.tasks.map(t => ganttParseDate(t.endDate).getTime());
            const gStart = new Date(Math.min(...starts));
            const gEnd   = ganttAddDays(new Date(Math.max(...ends)), 1);
            const gl = ganttColOffset(gStart, cols, colWidth, zoom);
            const gr = ganttColOffset(gEnd, cols, colWidth, zoom);
            const visibleLeft = Math.max(0, gl);
            const visibleRight = Math.min(totalW, gr);
            if (visibleRight > visibleLeft) {
                const sumBar = document.createElement('div');
                sumBar.className = 'gantt-group-summary-bar';
                sumBar.dataset.groupId = group.id;
                sumBar.style.left  = visibleLeft + 'px';
                sumBar.style.width = (visibleRight - visibleLeft - 2) + 'px';
                sumBar.style.background = groupColor;
                gTrack.appendChild(sumBar);
            }
        }
        rowsArea.appendChild(gTrack);

        // ── Tasks ──
        if (!group.collapsed) {
            (group.tasks || []).forEach(task => {
                // Sidebar task row
                const tSide = document.createElement('div');
                tSide.className = 'gantt-task-sidebar-row';
                const statusDot = document.createElement('div');
                statusDot.className = 'gantt-task-status-dot';
                statusDot.style.background = ganttStatusColor(task, groupColor);
                statusDot.dataset.groupId = group.id;
                statusDot.dataset.taskId = task.id;
                const tLbl = document.createElement('span');
                tLbl.className = 'gantt-task-label';
                tLbl.textContent = task.name || 'Untitled';
                
                const delBtn = document.createElement('button');
                delBtn.className = 'gantt-task-del-btn';
                delBtn.hidden = ro;
                delBtn.innerHTML = '<iconify-icon icon="lucide:trash-2" width="14" height="14"></iconify-icon>';
                delBtn.onclick = (e) => {
                    e.stopPropagation();
                    if (ro) return;
                    
                    const doDelete = () => {
                        group.tasks = group.tasks.filter(t => t.id !== task.id);
                        ganttCleanOrphanDependencies(project, [task.id]);
                        if (ganttDetailTarget && ganttDetailTarget.taskId === task.id) {
                            ganttCloseDetail();
                        }
                        renderGanttView(project);
                        scheduleAutoSave();
                    };

                    if (e.shiftKey) {
                        doDelete();
                        return;
                    }

                    const overlay = document.getElementById('delete-group-modal-overlay');
                    const title = document.getElementById('delete-modal-title');
                    const desc = document.getElementById('delete-modal-desc');
                    const confirmBtn = document.getElementById('confirm-delete-group-btn');
                    const cancelBtn = document.getElementById('cancel-delete-group-btn');
                    
                    if (title) title.textContent = 'Delete Task?';
                    if (desc) desc.textContent = 'Are you sure you want to delete this task?';
                    
                    overlay.style.display = 'flex';
                    
                    confirmBtn.onclick = () => {
                        doDelete();
                        overlay.style.display = 'none';
                    };
                    
                    cancelBtn.onclick = () => {
                        overlay.style.display = 'none';
                    };
                };
                
                tSide.draggable = !ro;
                tSide.oncontextmenu = (e) => {
                    e.preventDefault();
                    if (ro) return;
                    ganttContextTarget = { projectId: project.id, groupId: group.id, taskId: task.id };
                    if (ganttContextMenu) {
                        document.querySelectorAll('.context-menu').forEach(m => m.style.display = 'none');
                        showAndPositionMenu(ganttContextMenu, e);
                    }
                };
                if (!ro) {
                    tSide.ondragstart = (e) => {
                        draggingGanttTaskInfo = { group, task };
                        e.dataTransfer.effectAllowed = 'move';
                        setTimeout(() => tSide.style.opacity = '0.5', 0);
                    };
                    
                    tSide.ondragend = (e) => {
                        tSide.style.opacity = '1';
                        draggingGanttTaskInfo = null;
                        document.querySelectorAll('.gantt-task-sidebar-row.drag-over, .gantt-group-sidebar-row.drag-over').forEach(el => el.classList.remove('drag-over'));
                    };
                    
                    tSide.ondragover = (e) => {
                        e.preventDefault();
                        e.stopPropagation(); // prevent group ondragover
                        e.dataTransfer.dropEffect = 'move';
                        tSide.classList.add('drag-over');
                    };
                    
                    tSide.ondragleave = () => {
                        tSide.classList.remove('drag-over');
                    };
                    
                    tSide.ondrop = (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        tSide.classList.remove('drag-over');
                        if (!draggingGanttTaskInfo) return;
                        
                        const srcGroup = draggingGanttTaskInfo.group;
                        const srcTask = draggingGanttTaskInfo.task;
                        
                        if (srcTask.id === task.id) return;
                        
                        srcGroup.tasks = srcGroup.tasks.filter(t => t.id !== srcTask.id);
                        if (!group.tasks) group.tasks = [];
                        const targetIdx = group.tasks.findIndex(t => t.id === task.id);
                        
                        if (targetIdx !== -1) {
                            group.tasks.splice(targetIdx, 0, srcTask);
                        } else {
                            group.tasks.push(srcTask);
                        }
                        
                        renderGanttView(project);
                        scheduleAutoSave();
                    };
                }
                
                tSide.append(statusDot, tLbl, delBtn);
                tSide.tabIndex = 0;
                tSide.onclick = () => ganttOpenDetail(project, group.id, task.id);
                tSide.addEventListener('keydown', (e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    ganttOpenDetail(project, group.id, task.id);
                });
                sidebarBody.appendChild(tSide);

                // Timeline task track + bar
                const tTrack = document.createElement('div');
                tTrack.className = 'gantt-task-track';
                const geom = ganttBarPixels(task, cols, colWidth, zoom);
                if (!geom) {
                    rowsArea.appendChild(tTrack);
                    return;
                }
                const { left, width } = geom;
                const barColor = ganttStatusColor(task, groupColor);
                const textColor = getContrastColor(barColor.startsWith('#') ? barColor : '#D4A359');
                const bar = document.createElement('div');
                bar.className = 'gantt-bar';
                bar.style.left   = left + 'px';
                bar.style.width  = width + 'px';
                bar.style.background = barColor;
                bar.style.color  = textColor;
                bar.dataset.groupId = group.id;
                bar.dataset.taskId = task.id;
                if (task.progress > 0) {
                    const prog = document.createElement('div');
                    prog.className = 'gantt-bar-progress';
                    prog.style.width = task.progress + '%';
                    bar.appendChild(prog);
                }
                const barLbl = document.createElement('span');
                barLbl.className = 'gantt-bar-label';
                barLbl.textContent = task.name || 'Untitled';
                bar.appendChild(barLbl);
                
                if (task.assignee) {
                    const assigneeSpan = document.createElement('span');
                    assigneeSpan.className = 'gantt-bar-assignee';
                    assigneeSpan.textContent = task.assignee;
                    assigneeSpan.style.color = textColor;
                    bar.appendChild(assigneeSpan);
                }

                bar.oncontextmenu = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (ro) return;
                    ganttContextTarget = { projectId: project.id, groupId: group.id, taskId: task.id };
                    if (ganttContextMenu) {
                        document.querySelectorAll('.context-menu').forEach(m => m.style.display = 'none');
                        showAndPositionMenu(ganttContextMenu, e);
                    }
                };

                // Handles for resizing
                const leftHandle = document.createElement('div');
                leftHandle.className = 'gantt-bar-handle-left';
                const rightHandle = document.createElement('div');
                rightHandle.className = 'gantt-bar-handle-right';
                leftHandle.hidden = ro;
                rightHandle.hidden = ro;
                bar.append(leftHandle, rightHandle);

                if (ro) {
                    bar.onpointerdown = (e) => {
                        if (e.button && e.button !== 0) return;
                        e.stopPropagation();
                        ganttOpenDetail(project, group.id, task.id);
                    };
                } else {
                    const startAnchor = ganttColOffset(ganttParseDate(task.startDate), cols, colWidth, zoom);
                    const endAnchor = ganttColOffset(ganttAddDays(ganttParseDate(task.endDate), 1), cols, colWidth, zoom);
                    const trackPointer = (startEvent, onMove, onUp) => {
                        if (startEvent.pointerType === 'mouse' && startEvent.button !== 0) return;
                        startEvent.stopPropagation();
                        startEvent.preventDefault();
                        const originX = startEvent.clientX;
                        let lastDelta = 0;
                        const move = (ev) => {
                            lastDelta = ev.clientX - originX;
                            onMove(lastDelta);
                        };
                        const up = (ev) => {
                            document.removeEventListener('pointermove', move);
                            document.removeEventListener('pointerup', up);
                            document.removeEventListener('pointercancel', up);
                            const delta = ev.type === 'pointercancel' ? lastDelta : ev.clientX - originX;
                            onUp(delta);
                        };
                        document.addEventListener('pointermove', move);
                        document.addEventListener('pointerup', up);
                        document.addEventListener('pointercancel', up);
                    };

                    const setupHandleDrag = (handle, isLeft) => {
                        handle.onpointerdown = (e) => {
                            const initialLeft = left;
                            const initialWidth = width;
                            trackPointer(e, (delta) => {
                                if (isLeft) {
                                    const newWidth = Math.max(10, initialWidth - delta);
                                    const newLeft = initialLeft + (initialWidth - newWidth);
                                    bar.style.left = newLeft + 'px';
                                    bar.style.width = newWidth + 'px';
                                } else {
                                    bar.style.width = Math.max(10, initialWidth + delta) + 'px';
                                }
                            }, (deltaX) => {
                                if (isLeft) {
                                    const previousStart = task.startDate;
                                    const foundDate = ganttRoundToDay(ganttPixelToDate(startAnchor + deltaX, cols, colWidth, zoom));
                                    task.startDate = ganttFormatDate(foundDate);
                                    if (ganttParseDate(task.startDate) > ganttParseDate(task.endDate)) task.startDate = task.endDate;
                                    const daysShift = Math.round((ganttParseDate(task.startDate).getTime() - ganttParseDate(previousStart).getTime()) / GANTT_MS_DAY);
                                    if (daysShift) ganttPushDependents(project, task.id, daysShift);
                                } else {
                                    const prevEnd = ganttParseDate(task.endDate);
                                    const foundDate = ganttRoundToDay(ganttPixelToDate(endAnchor + deltaX, cols, colWidth, zoom));
                                    task.endDate = ganttFormatDate(ganttAddDays(foundDate, -1));
                                    if (ganttParseDate(task.endDate) < ganttParseDate(task.startDate)) task.endDate = task.startDate;
                                    const newEnd = ganttParseDate(task.endDate);
                                    const endDelta = Math.round((newEnd.getTime() - prevEnd.getTime()) / GANTT_MS_DAY);
                                    ganttCascadeDependentsFromEnd(project, task.id, newEnd, endDelta);
                                }
                                renderGanttView(project);
                                scheduleAutoSave();
                            });
                        };
                    };

                    setupHandleDrag(leftHandle, true);
                    setupHandleDrag(rightHandle, false);

                    bar.onpointerdown = (e) => {
                        if (e.target.closest('.gantt-bar-handle-left, .gantt-bar-handle-right')) return;
                        trackPointer(e, (delta) => {
                            bar.style.left = Math.max(0, left + delta) + 'px';
                        }, (deltaLeft) => {
                            if (Math.abs(deltaLeft) < 5) {
                                ganttOpenDetail(project, group.id, task.id);
                                bar.style.left = left + 'px';
                                return;
                            }
                            const foundDate = ganttRoundToDay(ganttPixelToDate(startAnchor + deltaLeft, cols, colWidth, zoom));
                            const daysShift = Math.round((foundDate.getTime() - ganttParseDate(task.startDate).getTime()) / GANTT_MS_DAY);
                            task.startDate = ganttFormatDate(ganttAddDays(ganttParseDate(task.startDate), daysShift));
                            task.endDate = ganttFormatDate(ganttAddDays(ganttParseDate(task.endDate), daysShift));
                            if (daysShift) ganttPushDependents(project, task.id, daysShift);
                            renderGanttView(project);
                            scheduleAutoSave();
                        });
                    };
                }
                
                tTrack.appendChild(bar);
                rowsArea.appendChild(tTrack);
            });
        }
    });

    if (!groups.length && sidebarBody) {
        const empty = document.createElement('div');
        empty.id = 'gantt-empty-guide';
        empty.className = 'board-empty-guide';
        const title = document.createElement('p');
        title.className = 'board-empty-title';
        title.textContent = 'No groups yet';
        const detail = document.createElement('p');
        detail.textContent = window.isShareReadOnly() ? 'No timeline items yet.' : 'Add a group to start a plan.';
        empty.append(title, detail);
        if (!window.isShareReadOnly()) {
            const addBtn = document.createElement('button');
            addBtn.id = 'gantt-empty-add';
            addBtn.type = 'button';
            addBtn.textContent = 'Add a group';
            addBtn.onclick = () => ganttAddGroup(project);
            empty.append(addBtn);
        }
        sidebarBody.appendChild(empty);
    }

    // Update stats bar
    const statGroups = document.getElementById('gantt-stat-groups');
    const statTasks  = document.getElementById('gantt-stat-tasks');
    const donePct    = document.getElementById('gantt-done-pct');
    const blockedPct = document.getElementById('gantt-blocked-pct');
    const nextDl     = document.getElementById('gantt-next-deadline');
    if (statGroups) statGroups.querySelector('span').textContent = groups.length + ' Group' + (groups.length !== 1 ? 's' : '');
    if (statTasks)  statTasks.querySelector('span').textContent  = totalTasks + ' Task' + (totalTasks !== 1 ? 's' : '');
    if (donePct)    donePct.textContent   = totalTasks ? Math.round(doneTasks/totalTasks*100)+'% Done' : '0% Done';
    if (blockedPct) blockedPct.textContent = totalTasks ? Math.round(blockedTasks/totalTasks*100)+'% Blocked' : '0% Blocked';
    if (nextDl)     nextDl.textContent    = nextDeadline ? 'Next: '+nextDeadline.toLocaleDateString('en',{month:'short',day:'numeric'}) : 'No upcoming deadlines';

    ganttDrawDependencies(project, rowsArea);

    // Scroll sync: sidebar mirrors timeline vertical scroll
    const timeline = document.getElementById('gantt-timeline');
    if (timeline && !timeline._scrollListenerAttached) {
        timeline._scrollListenerAttached = true;
        timeline.addEventListener('scroll', () => {
            if (sidebarBody) sidebarBody.scrollTop = timeline.scrollTop;
        });
    }
}

// ══════════════════════════════════════════════════════════════════════════
// MOODGANTT — Interactions
// ══════════════════════════════════════════════════════════════════════════
function getGanttDescendants(project, rootTaskId) {
    const descendants = new Set();
    const rootKey = String(rootTaskId);
    descendants.add(rootKey);
    const childrenByParent = new Map();
    (project?.data?.groups || []).forEach(group => {
        (group.tasks || []).forEach(t => {
            if (!t || !t.dependsOn) return;
            const parentKey = String(t.dependsOn);
            if (!childrenByParent.has(parentKey)) childrenByParent.set(parentKey, []);
            childrenByParent.get(parentKey).push(String(t.id));
        });
    });
    const queue = [rootKey];
    while (queue.length > 0) {
        const curr = queue.shift();
        const kids = childrenByParent.get(curr) || [];
        for (const kid of kids) {
            if (!descendants.has(kid)) {
                descendants.add(kid);
                queue.push(kid);
            }
        }
    }
    return descendants;
}

function ganttCleanOrphanDependencies(project, deletedTaskIds) {
    const removed = new Set((deletedTaskIds || []).map(id => String(id)));
    if (removed.size === 0) return;
    (project?.data?.groups || []).forEach(group => {
        (group.tasks || []).forEach(t => {
            if (t && t.dependsOn && removed.has(String(t.dependsOn))) {
                t.dependsOn = '';
            }
        });
    });
}

function ganttPushDependents(project, predecessorId, days, seen) {
    if (!days) return;
    const guard = seen || new Set();
    const key = String(predecessorId);
    if (guard.has(key)) return;
    guard.add(key);
    (project.data.groups || []).forEach(group => {
        (group.tasks || []).forEach(task => {
            if (String(task.dependsOn) !== key) return;
            task.startDate = ganttFormatDate(ganttAddDays(ganttParseDate(task.startDate), days));
            task.endDate = ganttFormatDate(ganttAddDays(ganttParseDate(task.endDate), days));
            ganttPushDependents(project, task.id, days, guard);
        });
    });
}

function ganttCascadeDependentsFromEnd(project, predecessorId, newEndDate, endDelta, seen) {
    const guard = seen || new Set();
    const key = String(predecessorId);
    if (guard.has(key)) return;
    guard.add(key);
    const newEnd = newEndDate instanceof Date ? newEndDate : ganttParseDate(newEndDate);
    (project.data.groups || []).forEach(group => {
        (group.tasks || []).forEach(dep => {
            if (String(dep.dependsOn) !== key) return;
            const depStart = ganttParseDate(dep.startDate);
            const overlapShift = newEnd >= depStart
                ? Math.round((ganttAddDays(newEnd, 1).getTime() - depStart.getTime()) / GANTT_MS_DAY)
                : 0;
            const shift = Math.max(endDelta > 0 ? endDelta : 0, overlapShift);
            if (shift > 0) {
                dep.startDate = ganttFormatDate(ganttAddDays(depStart, shift));
                dep.endDate = ganttFormatDate(ganttAddDays(ganttParseDate(dep.endDate), shift));
                ganttPushDependents(project, dep.id, shift, guard);
            }
        });
    });
}

function ganttFillDepends(project, task) {
    const sel = document.getElementById('gantt-detail-depends');
    if (!sel) return;
    const current = task.dependsOn ? String(task.dependsOn) : '';
    const forbidden = getGanttDescendants(project, task.id);
    sel.innerHTML = '<option value="">None</option>';
    (project.data.groups || []).forEach(group => {
        (group.tasks || []).forEach(other => {
            if (forbidden.has(String(other.id))) return;
            const opt = document.createElement('option');
            opt.value = String(other.id);
            opt.textContent = other.name || 'Untitled';
            sel.appendChild(opt);
        });
    });
    sel.value = [...sel.options].some(opt => opt.value === current) ? current : '';
}

function ganttDrawDependencies(project, rowsArea) {
    const previous = rowsArea.querySelector('.gantt-dep-layer');
    if (previous) previous.remove();
    const linked = [];
    (project.data.groups || []).forEach(group => {
        (group.tasks || []).forEach(task => { if (task.dependsOn) linked.push(task); });
    });
    if (!linked.length) return;
    const area = rowsArea.getBoundingClientRect();
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'gantt-dep-layer');
    svg.style.width = rowsArea.scrollWidth + 'px';
    svg.style.height = Math.max(rowsArea.scrollHeight, 1) + 'px';
    linked.forEach(task => {
        const from = rowsArea.querySelector(`.gantt-bar[data-task-id="${task.dependsOn}"]`);
        const to = rowsArea.querySelector(`.gantt-bar[data-task-id="${task.id}"]`);
        if (!from || !to) return;
        const start = from.getBoundingClientRect();
        const end = to.getBoundingClientRect();
        const x1 = start.right - area.left + rowsArea.scrollLeft;
        const y1 = start.top + start.height / 2 - area.top + rowsArea.scrollTop;
        const x2 = end.left - area.left + rowsArea.scrollLeft;
        const y2 = end.top + end.height / 2 - area.top + rowsArea.scrollTop;
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('class', 'gantt-dep-line');
        path.setAttribute('data-from', String(task.dependsOn));
        path.setAttribute('data-to', String(task.id));
        const mid = (x1 + x2) / 2;
        path.setAttribute('d', `M ${x1} ${y1} L ${mid} ${y1} L ${mid} ${y2} L ${x2} ${y2}`);
        svg.appendChild(path);
    });
    if (svg.childNodes.length) rowsArea.appendChild(svg);
}

function ganttAddGroup(project) {
    if (window.isShareReadOnly()) return;
    const id = Date.now();
    const colors = ['#D4A359','#2589BD','#7A6E60','#E8A0A0','#58C2F5','#B8AFA0','#C48B3B'];
    const color  = colors[(project.data.groups.length) % colors.length];
    project.data.groups.push({ id, name: 'New Group', color, collapsed: false, tasks: [] });
    renderGanttView(project);
    scheduleAutoSave();
    showToast('Group added.');
}

function ganttAddTask(project, groupId) {
    if (window.isShareReadOnly()) return;
    const group = project.data.groups.find(g => g.id === groupId);
    if (!group) return;
    const today    = ganttFormatDate(ganttToday());
    const nextWeek = ganttFormatDate(ganttAddDays(ganttToday(), 7));
    let id = Date.now();
    while (group.tasks.some(t => t.id === id)) id += 1;
    group.tasks.push({ id, name: 'New Task', startDate: today, endDate: nextWeek, progress: 0, status: '', assignee: '', notes: '', dependsOn: '' });
    renderGanttView(project);
    scheduleAutoSave();
    showToast('Task added.');
}

function ganttStartGroupRename(labelEl, group, project) {
    if (window.isShareReadOnly()) return;
    const input = document.createElement('input');
    input.className = 'gantt-group-rename-input';
    input.value = group.name;
    labelEl.replaceWith(input);
    input.focus(); input.select();
    const finish = () => {
        const newName = input.value.trim() || group.name;
        group.name = newName;
        input.replaceWith(labelEl);
        labelEl.textContent = newName;
        scheduleAutoSave();
    };
    input.addEventListener('blur', finish);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); if (e.key === 'Escape') { input.value = group.name; input.blur(); } });
}

function getSharedWorkers() {
    const seen = new Set();
    const list = [];
    const add = (raw) => {
        const name = String(raw || '').trim();
        const key = name.toLowerCase();
        if (!name || seen.has(key)) return;
        seen.add(key);
        list.push(name);
    };
    sharedWorkers.forEach(add);
    (projects || []).forEach(project => {
        ((project.data && project.data.workers) || []).forEach(add);
    });
    return list;
}

function rememberSharedWorker(name) {
    if (window.isShareReadOnly()) return false;
    const clean = String(name || '').trim();
    if (!clean) return false;
    if (getSharedWorkers().some(worker => worker.toLowerCase() === clean.toLowerCase())) return false;
    sharedWorkers.push(clean);
    (projects || []).forEach(project => {
        if (!project.data || project.type !== 'moodgantt') return;
        project.data.workers = project.data.workers || [];
        if (!project.data.workers.some(worker => worker.toLowerCase() === clean.toLowerCase())) {
            project.data.workers.push(clean);
        }
    });
    scheduleAutoSave();
    return true;
}

function forgetSharedWorker(name) {
    if (window.isShareReadOnly()) return;
    const key = String(name || '').trim().toLowerCase();
    if (!key) return;
    sharedWorkers = sharedWorkers.filter(worker => worker.toLowerCase() !== key);
    (projects || []).forEach(project => {
        if (!project.data || !project.data.workers) return;
        project.data.workers = project.data.workers.filter(worker => worker.toLowerCase() !== key);
    });
    scheduleAutoSave();
}

function fillWorkerSelect(select, current) {
    if (!select) return;
    const value = current || '';
    select.innerHTML = '';
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = 'Unassigned';
    select.appendChild(empty);
    let found = !value;
    getSharedWorkers().forEach(name => {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        if (name === value) found = true;
        select.appendChild(opt);
    });
    if (value && !found) {
        const custom = document.createElement('option');
        custom.value = value;
        custom.textContent = value;
        select.appendChild(custom);
    }
    select.value = value;
}

function refreshWorkerSelects() {
    document.querySelectorAll('select.story-artist').forEach(select => fillWorkerSelect(select, select.value));
    const assignee = document.getElementById('gantt-detail-assignee');
    const panel = document.getElementById('gantt-detail-panel');
    if (assignee && panel && panel.classList.contains('open')) fillWorkerSelect(assignee, assignee.value);
}

function ganttOpenDetail(project, groupId, taskId) {
    const group = project.data.groups.find(g => g.id === groupId);
    const task  = group && group.tasks.find(t => t.id === taskId);
    if (!task) return;

    ganttDetailTarget = { project, groupId, taskId };
    const ro = window.isShareReadOnly();

    const panel = document.getElementById('gantt-detail-panel');
    const nameEl = document.getElementById('gantt-detail-name');
    const startEl = document.getElementById('gantt-detail-start');
    const endEl = document.getElementById('gantt-detail-end');
    const progEl = document.getElementById('gantt-detail-progress');
    const statusEl = document.getElementById('gantt-detail-status');
    const assigneeEl = document.getElementById('gantt-detail-assignee');
    const dependsEl = document.getElementById('gantt-detail-depends');
    const notesEl = document.getElementById('gantt-detail-notes');

    if (nameEl) { nameEl.value = task.name || ''; nameEl.readOnly = ro; }
    if (startEl) { startEl.value = task.startDate || ''; startEl.readOnly = ro; }
    if (endEl) { endEl.value = task.endDate || ''; endEl.readOnly = ro; }
    if (progEl) { progEl.value = task.progress || 0; progEl.disabled = ro; }
    document.getElementById('gantt-detail-progress-val').textContent = (task.progress || 0) + '%';
    if (statusEl) { statusEl.value = task.status || ''; statusEl.disabled = ro; }

    fillWorkerSelect(assigneeEl, task.assignee || '');
    if (assigneeEl) assigneeEl.disabled = ro;

    if (notesEl) { notesEl.value = task.notes || ''; notesEl.readOnly = ro; }
    ganttFillDepends(project, task);
    if (dependsEl) dependsEl.disabled = ro;

    // Attachment preview
    const preview = document.getElementById('gantt-detail-attachment-preview');
    const attachBtn = document.getElementById('gantt-attach-img-btn');
    const clearBtn = document.getElementById('gantt-clear-img-btn');
    const dupDetailBtn = document.getElementById('gantt-detail-duplicate');
    const delDetailBtn = document.getElementById('gantt-detail-delete');
    let imgSrc = task.attachment;
    if (task.attachment && globalImageCache[task.attachment]) {
        imgSrc = globalImageCache[task.attachment];
    }

    const isSafePreviewSrc = _isSafeInlineImageDataUrl(imgSrc);
    if (isSafePreviewSrc) {
        preview.innerHTML = '';
        const img = document.createElement('img');
        img.src = imgSrc.trim();
        img.alt = 'Task attachment preview';
        img.style.cssText = 'width: 100%; height: 100%; object-fit: cover;';
        preview.appendChild(img);
        if (clearBtn) clearBtn.style.display = ro ? 'none' : 'block';
    } else {
        preview.innerHTML = '<iconify-icon icon="lucide:image" width="16" height="16" style="color: var(--text-color-light);"></iconify-icon>';
        if (clearBtn) clearBtn.style.display = 'none';
    }

    if (attachBtn) { attachBtn.hidden = ro; attachBtn.style.display = ro ? 'none' : ''; }
    if (clearBtn && ro) { clearBtn.hidden = true; }
    else if (clearBtn) { clearBtn.hidden = false; }
    if (dupDetailBtn) { dupDetailBtn.hidden = ro; dupDetailBtn.style.display = ro ? 'none' : ''; }
    if (delDetailBtn) { delDetailBtn.hidden = ro; delDetailBtn.style.display = ro ? 'none' : ''; }

    panel.classList.add('open');
}

function ganttCloseDetail() {
    const panel = document.getElementById('gantt-detail-panel');
    if (panel) panel.classList.remove('open');
    ganttDetailTarget = null;
}

function ganttSyncDetailToTask(ev) {
    if (window.isShareReadOnly()) return;
    if (!ganttDetailTarget) return;
    const { project, groupId, taskId } = ganttDetailTarget;
    const group = project.data.groups.find(g => g.id === groupId);
    const task  = group && group.tasks.find(t => t.id === taskId);
    if (!task) return;
    const previousStart = ganttParseDate(task.startDate);
    const prevEnd = ganttParseDate(task.endDate);
    task.name      = document.getElementById('gantt-detail-name').value;
    const startInput = document.getElementById('gantt-detail-start');
    const endInput = document.getElementById('gantt-detail-end');
    task.startDate = (startInput && startInput.value) || task.startDate;
    task.endDate   = (endInput && endInput.value) || task.endDate;
    if (ganttParseDate(task.endDate) < ganttParseDate(task.startDate)) {
        task.endDate = task.startDate;
        if (endInput) endInput.value = task.endDate;
    }
    const dependsEl = document.getElementById('gantt-detail-depends');
    const candidateDep = dependsEl ? String(dependsEl.value || '') : '';
    if (candidateDep) {
        const forbidden = getGanttDescendants(project, task.id);
        if (forbidden.has(candidateDep)) {
            showToast('Circular dependency is not allowed.', 'error');
            if (dependsEl) dependsEl.value = task.dependsOn ? String(task.dependsOn) : '';
        } else {
            task.dependsOn = candidateDep;
        }
    } else {
        task.dependsOn = '';
    }
    const newStart = ganttParseDate(task.startDate);
    const newEnd = ganttParseDate(task.endDate);
    const daysShift = Math.round((newStart.getTime() - previousStart.getTime()) / GANTT_MS_DAY);
    const endDelta = Math.round((newEnd.getTime() - prevEnd.getTime()) / GANTT_MS_DAY);
    if (daysShift) ganttPushDependents(project, task.id, daysShift);
    const endFieldEdited = !!(ev && ev.target === endInput);
    if (endDelta > 0 || endFieldEdited) {
        const extraEndDelta = daysShift > 0 ? Math.max(0, endDelta - daysShift) : endDelta;
        ganttCascadeDependentsFromEnd(project, task.id, newEnd, extraEndDelta);
    }
    task.progress  = parseInt(document.getElementById('gantt-detail-progress').value) || 0;
    task.status    = document.getElementById('gantt-detail-status').value;
    task.assignee  = document.getElementById('gantt-detail-assignee').value;
    task.notes     = document.getElementById('gantt-detail-notes').value;
    renderGanttView(project);
    scheduleAutoSave();
}

function ganttDeleteTask(e) {
    if (window.isShareReadOnly()) return;
    if (!ganttDetailTarget) return;
    const { project, groupId, taskId } = ganttDetailTarget;
    const group = project.data.groups.find(g => g.id === groupId);
    if (!group) return;

    const doDelete = () => {
        group.tasks = group.tasks.filter(t => t.id !== taskId);
        ganttCleanOrphanDependencies(project, [taskId]);
        ganttCloseDetail();
        renderGanttView(project);
        scheduleAutoSave();
        showToast('Task deleted.');
    };

    if (e && e.shiftKey) {
        doDelete();
        return;
    }

    const overlay = document.getElementById('delete-group-modal-overlay');
    const title = document.getElementById('delete-modal-title');
    const desc = document.getElementById('delete-modal-desc');
    const confirmBtn = document.getElementById('confirm-delete-group-btn');
    const cancelBtn = document.getElementById('cancel-delete-group-btn');
    
    if (title) title.textContent = 'Delete Task?';
    if (desc) desc.textContent = 'Are you sure you want to delete this task?';
    
    overlay.style.display = 'flex';
    
    confirmBtn.onclick = () => {
        doDelete();
        overlay.style.display = 'none';
    };
    
    cancelBtn.onclick = () => {
        overlay.style.display = 'none';
    };
}

function ganttDuplicateTask() {
    if (window.isShareReadOnly()) return;
    if (!ganttDetailTarget) return;
    const { project, groupId, taskId } = ganttDetailTarget;
    const group = project.data.groups.find(g => g.id === groupId);
    if (!group || !group.tasks) return;
    const taskIdx = group.tasks.findIndex(t => t.id === taskId);
    if (taskIdx === -1) return;
    const original = group.tasks[taskIdx];
    const clone = JSON.parse(JSON.stringify(original));
    clone.id = 'task_' + Date.now();
    clone.name = original.name ? `${original.name} (Copy)` : 'New Task (Copy)';
    delete clone.dependsOn;
    group.tasks.splice(taskIdx + 1, 0, clone);
    renderGanttView(project);
    scheduleAutoSave();
    ganttOpenDetail(project, groupId, clone.id);
    showToast('Task duplicated.');
}

function ganttShiftView(project, direction) {
    const zoom = project.data.zoomLevel || 'week';
    const steps = { day: 7, week: 4, month: 3, quarter: 2 };
    const n = (steps[zoom] || 1) * direction;
    let start = ganttParseDate(project.data.viewStartDate);
    let end = ganttParseDate(project.data.viewEndDate);
    if (zoom === 'day') {
        start = ganttAddDays(start, n);
        end = ganttAddDays(end, n);
    } else if (zoom === 'week') {
        start = ganttAddDays(start, n * 7);
        end = ganttAddDays(end, n * 7);
    } else if (zoom === 'quarter') {
        start = ganttAddMonths(start, n * 3);
        end = ganttAddMonths(end, n * 3);
    } else {
        start = ganttAddMonths(start, n);
        end = ganttAddMonths(end, n);
    }
    project.data.viewStartDate = ganttFormatDate(start);
    project.data.viewEndDate = ganttFormatDate(end);
    renderGanttView(project);
    scheduleAutoSave();
}

function ganttJumpToToday(project) {
    const today  = ganttToday();
    const zoom   = project.data.zoomLevel || 'week';
    const months = { week: 3, month: 6, quarter: 12 };
    if (zoom === 'day') {
        project.data.viewStartDate = ganttFormatDate(ganttAddDays(today, -7));
        project.data.viewEndDate   = ganttFormatDate(ganttAddDays(today,  14));
    } else {
        const half   = months[zoom];
        project.data.viewStartDate = ganttFormatDate(ganttAddMonths(today, -Math.floor(half / 2)));
        project.data.viewEndDate   = ganttFormatDate(ganttAddMonths(today,  half));
    }
    renderGanttView(project);
    scheduleAutoSave();
    // Scroll to today
    setTimeout(() => {
        const cols     = ganttGetColumns(project.data.viewStartDate, project.data.viewEndDate, zoom);
        const colWidth = GANTT_ZOOM[zoom].colWidth * (project.data.zoomScale || 1);
        const offset   = ganttColOffset(today, cols, colWidth, zoom);
        const timeline = document.getElementById('gantt-timeline');
        if (timeline) timeline.scrollLeft = Math.max(0, offset - timeline.clientWidth / 2);
    }, 50);
}

// ══════════════════════════════════════════════════════════════════════════
// MOODGANTT — Wire up event listeners (called once on init)
// ══════════════════════════════════════════════════════════════════════════
function setupGanttListeners() {
    const addMoodganttBtn = document.getElementById('add-moodgantt-tab-btn');
    if (addMoodganttBtn) addMoodganttBtn.addEventListener('click', () => createNewProject('moodgantt'));

    document.getElementById('gantt-toggle-collapse-btn')?.addEventListener('click', () => {
        const proj = projects.find(p => p.id === activeProjectId);
        if (!proj || proj.type !== 'moodgantt') return;
        const groups = proj.data.groups || [];
        const anyExpanded = groups.some(g => !g.collapsed);
        groups.forEach(g => { g.collapsed = anyExpanded; });
        renderGanttView(proj);
        scheduleAutoSave();
    });

    document.getElementById('gantt-add-group-btn')?.addEventListener('click', () => {
        if (window.isShareReadOnly()) return;
        const proj = projects.find(p => p.id === activeProjectId);
        if (proj && proj.type === 'moodgantt') ganttAddGroup(proj);
    });

    document.getElementById('gantt-today-btn')?.addEventListener('click', () => {
        const proj = projects.find(p => p.id === activeProjectId);
        if (proj && proj.type === 'moodgantt') ganttJumpToToday(proj);
    });

    document.getElementById('gantt-prev-btn')?.addEventListener('click', () => {
        const proj = projects.find(p => p.id === activeProjectId);
        if (proj && proj.type === 'moodgantt') ganttShiftView(proj, -1);
    });

    document.getElementById('gantt-next-btn')?.addEventListener('click', () => {
        const proj = projects.find(p => p.id === activeProjectId);
        if (proj && proj.type === 'moodgantt') ganttShiftView(proj, 1);
    });

    document.querySelectorAll('.gantt-zoom-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const proj = projects.find(p => p.id === activeProjectId);
            if (!proj || proj.type !== 'moodgantt') return;
            proj.data.zoomLevel = btn.dataset.zoom;
            renderGanttView(proj);
            scheduleAutoSave();
        });
    });

    document.getElementById('gantt-detail-close')?.addEventListener('click', ganttCloseDetail);

    // Sync detail fields live
    document.getElementById('gantt-detail-name')?.addEventListener('input', ganttSyncDetailToTask);
    document.getElementById('gantt-detail-name')?.addEventListener('change', ganttSyncDetailToTask);
    ['gantt-detail-start','gantt-detail-end','gantt-detail-depends','gantt-detail-status','gantt-detail-assignee'].forEach(id => {
        document.getElementById(id)?.addEventListener('change', ganttSyncDetailToTask);
    });
    document.getElementById('gantt-detail-notes')?.addEventListener('input', (e) => {
        if (window.isShareReadOnly()) return;
        if (!ganttDetailTarget) return;
        const { project, groupId, taskId } = ganttDetailTarget;
        const group = project.data.groups.find(g => g.id === groupId);
        const task = group && group.tasks.find(t => t.id === taskId);
        if (!task) return;
        task.notes = e.target.value;
        scheduleAutoSave();
    });

    document.getElementById('gantt-detail-progress')?.addEventListener('input', (e) => {
        if (window.isShareReadOnly()) return;
        const val = document.getElementById('gantt-detail-progress-val');
        if (val) val.textContent = e.target.value + '%';
        ganttSyncDetailToTask();
    });

    document.getElementById('gantt-detail-duplicate')?.addEventListener('click', ganttDuplicateTask);
    document.getElementById('gantt-detail-delete')?.addEventListener('click', ganttDeleteTask);

    document.getElementById('gantt-attach-img-btn')?.addEventListener('click', () => {
        if (window.isShareReadOnly()) return;
        openAssetLibrary((imgData) => {
            if (!ganttDetailTarget) return;
            const { project, groupId, taskId } = ganttDetailTarget;
            const group = project.data.groups.find(g => g.id === groupId);
            const task  = group && group.tasks.find(t => t.id === taskId);
            if (!task) return;
            
            const imageId = Object.keys(globalImageCache).find(k => globalImageCache[k] === imgData);
            task.attachment = imageId || imgData;
            
            ganttOpenDetail(project, groupId, taskId);
            scheduleAutoSave();
        });
    });

    document.getElementById('gantt-clear-img-btn')?.addEventListener('click', () => {
        if (window.isShareReadOnly()) return;
        if (!ganttDetailTarget) return;
        const { project, groupId, taskId } = ganttDetailTarget;
        const group = project.data.groups.find(g => g.id === groupId);
        const task  = group && group.tasks.find(t => t.id === taskId);
        if (!task) return;
        
        delete task.attachment;
        ganttOpenDetail(project, groupId, taskId);
        scheduleAutoSave();
    });

    document.getElementById('gantt-copy-link-btn')?.addEventListener('click', () => {
        if (window.isShareReadOnly()) return;
        if (!ganttContextTarget) return;
        const center = screenToWorld({ x: canvas.width / 2, y: canvas.height / 2 });
        const srcProj = projects.find(p => String(p.id) === String(ganttContextTarget.projectId) && p.type === 'moodgantt');
        let srcTask = null;
        if (srcProj && srcProj.data && Array.isArray(srcProj.data.groups)) {
            for (const grp of srcProj.data.groups) {
                srcTask = (grp.tasks || []).find(t => String(t.id) === String(ganttContextTarget.taskId));
                if (srcTask) break;
            }
        }
        const cachedTitle = srcTask ? (srcTask.name || 'Untitled Task') : '';
        const cachedText = srcTask
            ? `**Status:** ${srcTask.status || 'None'}\n**Progress:** ${srcTask.progress || 0}%\n**Assignee:** ${srcTask.assignee || 'Unassigned'}\n**Dates:** ${srcTask.startDate || 'TBD'} to ${srcTask.endDate || 'TBD'}`
            : '';
        let cachedColor = accentColor || '#D4A359';
        if (srcTask?.status === 'done') cachedColor = '#D4A359';
        else if (srcTask?.status === 'blocked') cachedColor = '#E8A0A0';
        else if (srcTask?.status === 'review') cachedColor = '#2589BD';
        const cachedStatus = srcTask?.status || '';

        const ganttNote = {
            type: 'text',
            x: center.x,
            y: center.y,
            width: 250,
            height: 150,
            fontSize: 14,
            fontFamily: 'Nunito',
            title: cachedTitle,
            text: cachedText,
            color: cachedColor,
            ganttLink: {
                ...ganttContextTarget,
                cachedTitle,
                cachedText,
                cachedColor,
                cachedStatus
            },
            bgColor: '#ffffff',
            opacity: 1,
            rotation: 0,
            scaleX: 1,
            scaleY: 1
        };
        normalizeTextNoteDimensions(ganttNote, { preserveLargerHeight: true });
        clipboard = [ganttNote];
        internalClipboardTimestamp = Date.now();
        navigator.clipboard?.writeText(JSON.stringify({ type: 'moodinfinite-items', items: clipboard })).catch(() => {});
        showToast("Task link copied! Paste in any canvas board.");
        if (ganttContextMenu) ganttContextMenu.style.display = 'none';
    });

    // Zoom slider and buttons logic
    const zoomSlider = document.getElementById('gantt-zoom-slider');
    const zoomInBtn = document.getElementById('gantt-zoom-in-btn');
    const zoomOutBtn = document.getElementById('gantt-zoom-out-btn');
    
    if (zoomSlider) {
        zoomSlider.addEventListener('input', (e) => {
            const proj = projects.find(p => p.id === activeProjectId);
            if (!proj || proj.type !== 'moodgantt') return;
            proj.data.zoomScale = parseInt(e.target.value) / 100;
            renderGanttView(proj);
        });
        zoomSlider.addEventListener('change', scheduleAutoSave);
    }
    
    const updateZoomFromWheelOrBtn = (delta) => {
        const proj = projects.find(p => p.id === activeProjectId);
        if (!proj || proj.type !== 'moodgantt') return;
        let scale = proj.data.zoomScale || 1;
        scale += delta;
        scale = Math.max(0.5, Math.min(2.0, scale)); // Clamp to 50% - 200%
        proj.data.zoomScale = scale;
        if (zoomSlider) zoomSlider.value = Math.round(scale * 100);
        renderGanttView(proj);
        scheduleAutoSave();
    };

    if (zoomInBtn) zoomInBtn.addEventListener('click', () => updateZoomFromWheelOrBtn(0.1));
    if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => updateZoomFromWheelOrBtn(-0.1));

    // Mouse wheel zooms ONLY with modifier key (Ctrl/Meta/Alt); plain vertical wheel scrolls natively
    const timeline = document.getElementById('gantt-timeline');
    const sidebarBody = document.getElementById('gantt-sidebar-body');
    if (timeline) {
        timeline.addEventListener('wheel', (e) => {
            if (e.deltaY !== 0 && (e.ctrlKey || e.metaKey || e.altKey)) {
                e.preventDefault();
                updateZoomFromWheelOrBtn(e.deltaY > 0 ? -0.1 : 0.1);
            }
        }, { passive: false });

        if (sidebarBody) {
            sidebarBody.addEventListener('wheel', (e) => {
                if (e.deltaY !== 0) {
                    e.preventDefault();
                    timeline.scrollTop += e.deltaY;
                }
            }, { passive: false });
        }
        
        let isPanning = false;
        let panStartX = 0;
        let panStartY = 0;
        let panScrollLeft = 0;
        let panScrollTop = 0;
        let panTarget = null;
        
        const startPanning = (e, target) => {
            if (e.button === 1 || (e.button === 0 && e.shiftKey)) { // Middle click or shift+left click
                e.preventDefault();
                isPanning = true;
                panTarget = target;
                panStartX = e.clientX;
                panStartY = e.clientY;
                panScrollLeft = timeline.scrollLeft;
                panScrollTop = timeline.scrollTop;
                if (target === 'timeline') timeline.style.cursor = 'grabbing';
                else if (sidebarBody) sidebarBody.style.cursor = 'grabbing';
            }
        };

        timeline.addEventListener('mousedown', (e) => startPanning(e, 'timeline'));
        if (sidebarBody) {
            sidebarBody.addEventListener('mousedown', (e) => startPanning(e, 'sidebar'));
        }
        
        window.addEventListener('mousemove', (e) => {
            if (isPanning) {
                const deltaX = e.clientX - panStartX;
                const deltaY = e.clientY - panStartY;
                if (panTarget === 'timeline') {
                    timeline.scrollLeft = panScrollLeft - deltaX;
                }
                timeline.scrollTop = panScrollTop - deltaY;
            }
        });
        
        window.addEventListener('mouseup', (e) => {
            if (isPanning) {
                isPanning = false;
                timeline.style.cursor = '';
                if (sidebarBody) sidebarBody.style.cursor = '';
            }
        });
    }
    
    // Worker Management Modal
    const manageWorkersBtn = document.getElementById('gantt-manage-workers-btn');
    const workersModal = document.getElementById('gantt-workers-modal-overlay');
    const closeWorkersBtn = document.getElementById('close-gantt-workers-btn');
    const addWorkerBtn = document.getElementById('add-worker-btn');
    const newWorkerInput = document.getElementById('new-worker-input');
    const workersList = document.getElementById('gantt-workers-list');

    const renderWorkersList = () => {
        if (!workersList) return;
        workersList.innerHTML = '';
        getSharedWorkers().forEach((worker) => {
            const div = document.createElement('div');
            div.style.display = 'flex';
            div.style.justifyContent = 'space-between';
            div.style.alignItems = 'center';
            div.style.padding = '0.5rem';
            div.style.background = 'rgba(0,0,0,0.1)';
            div.style.borderRadius = '0.5rem';

            const span = document.createElement('span');
            span.textContent = worker;
            span.style.color = 'var(--text-color)';

            const delBtn = document.createElement('button');
            delBtn.innerHTML = '<iconify-icon icon="lucide:trash-2" width="14" height="14"></iconify-icon>';
            delBtn.style.background = 'none';
            delBtn.style.border = 'none';
            delBtn.style.color = 'var(--text-red-500, #ef4444)';
            delBtn.style.cursor = 'pointer';
            delBtn.onclick = () => {
                forgetSharedWorker(worker);
                renderWorkersList();
                refreshWorkerSelects();
            };

            div.append(span, delBtn);
            workersList.appendChild(div);
        });
    };
    window.renderSharedWorkersList = renderWorkersList;

    if (manageWorkersBtn) {
        manageWorkersBtn.addEventListener('click', () => {
            if (window.isShareReadOnly()) return;
            workersModal.style.display = 'flex';
            renderWorkersList();
            setTimeout(() => newWorkerInput.focus(), 50);
        });
    }

    if (closeWorkersBtn) {
        closeWorkersBtn.addEventListener('click', () => {
            workersModal.style.display = 'none';
        });
    }

    if (addWorkerBtn) {
        addWorkerBtn.addEventListener('click', () => {
            if (window.isShareReadOnly()) return;
            const name = newWorkerInput.value.trim();
            if (!name) return;
            if (rememberSharedWorker(name)) {
                newWorkerInput.value = '';
                renderWorkersList();
                refreshWorkerSelects();
            } else {
                showToast('Worker already exists');
            }
        });
    }
    
    if (newWorkerInput) {
        newWorkerInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') addWorkerBtn.click();
        });
    }
}

window.__getHoveredItem = () => hoveredItem;

const GEN_META_TOOLS = ['Flow', 'Kling', 'Seedance', 'ComfyUI', 'A1111', 'Otro'];

function genMetaQueryActive() {
    return String(genMetaQuery || '').trim().length > 0;
}

function genMetaDimFactor(item) {
    if (!genMetaQueryActive() || !item || item.type !== 'image') return 1;
    if (!window.GenMeta || typeof window.GenMeta.itemMatchesGenQuery !== 'function') return 1;
    return window.GenMeta.itemMatchesGenQuery(item, genMetaQuery, genMetaField) ? 1 : 0.22;
}

function genMetaFilterState(item) {
    if (!genMetaQueryActive()) return 'idle';
    if (!item || item.type !== 'image') return 'skip';
    return genMetaDimFactor(item) < 1 ? 'dim' : 'match';
}

function stripGenMetaFromItems(list) {
    if (window.GenMeta && typeof window.GenMeta.stripGenMeta === 'function') return window.GenMeta.stripGenMeta(list);
    if (!Array.isArray(list)) return [];
    return list.map((item) => {
        if (!item || typeof item !== 'object') return item;
        const copy = { ...item };
        delete copy.genMeta;
        if (copy.type === 'group' && Array.isArray(copy.items)) copy.items = stripGenMetaFromItems(copy.items);
        return copy;
    });
}

function clearGenMetaSearch() {
    genMetaQuery = '';
    const input = document.getElementById('gen-meta-search-input');
    if (input && input.value) input.value = '';
    requestUpdate();
}

function focusIfVisible(el) {
    if (!el || typeof el.focus !== 'function') return false;
    if (!el.getClientRects || !el.getClientRects().length) return false;
    el.focus();
    return document.activeElement === el;
}

function currentGenMetaItem() {
    if (genMetaPanelItemId == null) return null;
    return items.find((item) => item && item.id === genMetaPanelItemId) || null;
}

function genMetaFieldValue(meta, key) {
    if (!meta) return '';
    if (key === 'loras') return Array.isArray(meta.loras) ? meta.loras.join('\n') : '';
    return meta[key] || '';
}

function formatGenMetaText(meta) {
    if (!meta) return '';
    const lines = [];
    const add = (label, value) => {
        const text = Array.isArray(value) ? value.filter(Boolean).join(', ') : String(value || '').trim();
        if (text) lines.push(label + ': ' + text);
    };
    add('Prompt', meta.prompt);
    add('Negativo', meta.negativePrompt);
    add('Modelo', meta.model);
    add('Seed', meta.seed);
    add('LoRAs', meta.loras);
    add('Herramienta', meta.tool);
    add('Fecha', meta.date);
    add('Notas', meta.notes);
    return lines.join('\n');
}

function syncGenMetaEmptyState() {
    const empty = document.getElementById('gen-meta-empty');
    if (!empty) return;
    const item = currentGenMetaItem();
    const clean = item && item.genMeta && window.GenMeta ? window.GenMeta.sanitizeGenMeta(item.genMeta) : item && item.genMeta;
    const has = !!clean;
    empty.hidden = has;
}

function fillGenMetaPanel(item) {
    const meta = (item && item.genMeta) || {};
    const prompt = document.getElementById('gen-meta-prompt');
    const negative = document.getElementById('gen-meta-negative');
    const model = document.getElementById('gen-meta-model');
    const seed = document.getElementById('gen-meta-seed');
    const loras = document.getElementById('gen-meta-loras');
    const date = document.getElementById('gen-meta-date');
    const notes = document.getElementById('gen-meta-notes');
    const tool = document.getElementById('gen-meta-tool');
    if (prompt) prompt.value = genMetaFieldValue(meta, 'prompt');
    if (negative) negative.value = genMetaFieldValue(meta, 'negativePrompt');
    if (model) model.value = genMetaFieldValue(meta, 'model');
    if (seed) seed.value = genMetaFieldValue(meta, 'seed');
    if (loras) loras.value = genMetaFieldValue(meta, 'loras');
    if (date) date.value = genMetaFieldValue(meta, 'date');
    if (notes) notes.value = genMetaFieldValue(meta, 'notes');
    if (tool) {
        const value = genMetaFieldValue(meta, 'tool');
        const known = GEN_META_TOOLS.indexOf(value) !== -1 || value === '';
        Array.from(tool.options).forEach((option) => {
            if (option.dataset && option.dataset.extra === '1') option.remove();
        });
        if (!known && value) {
            const extra = document.createElement('option');
            extra.value = value;
            extra.textContent = value;
            extra.dataset.extra = '1';
            tool.appendChild(extra);
        }
        tool.value = value;
    }
    syncGenMetaEmptyState();
}

function readGenMetaDraft() {
    const lorasEl = document.getElementById('gen-meta-loras');
    const loras = lorasEl
        ? lorasEl.value.split(/\n+/).map((line) => line.trim()).filter(Boolean)
        : [];
    return {
        prompt: document.getElementById('gen-meta-prompt') ? document.getElementById('gen-meta-prompt').value : '',
        negativePrompt: document.getElementById('gen-meta-negative') ? document.getElementById('gen-meta-negative').value : '',
        model: document.getElementById('gen-meta-model') ? document.getElementById('gen-meta-model').value : '',
        seed: document.getElementById('gen-meta-seed') ? document.getElementById('gen-meta-seed').value : '',
        loras: loras,
        tool: document.getElementById('gen-meta-tool') ? document.getElementById('gen-meta-tool').value : '',
        date: document.getElementById('gen-meta-date') ? document.getElementById('gen-meta-date').value : '',
        notes: document.getElementById('gen-meta-notes') ? document.getElementById('gen-meta-notes').value : '',
    };
}

function capGenMetaField(el, max) {
    if (!el || el.value.length <= max) return;
    const pos = el.selectionStart;
    el.value = el.value.slice(0, max);
    if (typeof pos === 'number' && el.setSelectionRange) el.setSelectionRange(Math.min(pos, max), Math.min(pos, max));
}

function commitGenMetaFromPanel(recordUndo = true) {
    const item = currentGenMetaItem();
    if (!item || !window.GenMeta) return;
    capGenMetaField(document.getElementById('gen-meta-prompt'), 4000);
    capGenMetaField(document.getElementById('gen-meta-negative'), 4000);
    capGenMetaField(document.getElementById('gen-meta-notes'), 2000);
    capGenMetaField(document.getElementById('gen-meta-model'), 200);
    capGenMetaField(document.getElementById('gen-meta-tool'), 200);
    capGenMetaField(document.getElementById('gen-meta-seed'), 40);
    capGenMetaField(document.getElementById('gen-meta-date'), 40);
    const clean = window.GenMeta.sanitizeGenMeta(readGenMetaDraft());
    if (clean) item.genMeta = clean;
    else delete item.genMeta;
    syncGenMetaEmptyState();
    if (recordUndo) {
        saveStateForUndo();
    } else {
        syncActiveMoodboard();
        scheduleAutoSave();
    }
}

function openGenMetaPanel(item, opener) {
    if (window.isShareReadOnly()) return;
    if (!item || item.type !== 'image') return;
    const panel = document.getElementById('gen-meta-panel');
    if (!panel) return;
    genMetaPanelItemId = item.id;
    genMetaReturnFocus = opener || document.activeElement;
    sanitizeStoredGenMeta(item);
    fillGenMetaPanel(item);
    panel.hidden = false;
    const prompt = document.getElementById('gen-meta-prompt');
    if (prompt) prompt.focus();
}

function closeGenMetaPanel() {
    const panel = document.getElementById('gen-meta-panel');
    if (panel && !panel.hidden) commitGenMetaFromPanel();
    genMetaPanelItemId = null;
    if (panel) panel.hidden = true;
    const opener = genMetaReturnFocus;
    genMetaReturnFocus = null;
    if (!focusIfVisible(opener)) {
        const search = document.getElementById('gen-meta-search-input');
        if (search) search.focus();
    }
}

function copyGenMetaText(text) {
    if (!text) {
        showToast('No hay nada para copiar.', 'error');
        return;
    }
    const done = () => showToast('Copiado.');
    const fallback = () => {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        document.body.appendChild(area);
        area.select();
        try {
            document.execCommand('copy');
            done();
        } catch (err) {
            showToast('No se pudo copiar.', 'error');
        }
        area.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else {
        fallback();
    }
}

function copyGenMetaField(key) {
    const item = currentGenMetaItem();
    const meta = (item && item.genMeta) || {};
    if (key === 'all') {
        copyGenMetaText(formatGenMetaText(meta));
        return;
    }
    copyGenMetaText(genMetaFieldValue(meta, key));
}

function openGenShareDialog(opener) {
    const overlay = document.getElementById('gen-share-overlay');
    if (!overlay) return;
    genShareReturnFocus = opener || document.activeElement;
    const box = document.getElementById('gen-share-include');
    if (box) box.checked = false;
    if (contextMenu) contextMenu.style.display = 'none';
    overlay.style.display = 'flex';
    const cancel = document.getElementById('gen-share-cancel');
    if (cancel) cancel.focus();
}

function closeGenShareDialog() {
    const overlay = document.getElementById('gen-share-overlay');
    if (overlay) overlay.style.display = 'none';
    const opener = genShareReturnFocus;
    genShareReturnFocus = null;
    if (!focusIfVisible(opener)) {
        const saveBtn = document.getElementById('save-project-btn');
        if (saveBtn) saveBtn.focus();
    }
}

function exportProjectForShare(includeGenMeta) {
    saveProject({ genMetaExport: true, includeGenMeta: includeGenMeta === true });
}

function setupGenMetaUi() {
    const openBtn = document.getElementById('gen-meta-open-btn');
    if (openBtn) {
        openBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const item = selectedItems.length === 1 ? selectedItems[0] : null;
            if (contextMenu) contextMenu.style.display = 'none';
            openGenMetaPanel(item, ev.currentTarget);
        });
    }
    const closeBtn = document.getElementById('gen-meta-close');
    if (closeBtn) closeBtn.addEventListener('click', () => closeGenMetaPanel());
    const copyAll = document.getElementById('gen-meta-copy-all');
    if (copyAll) copyAll.addEventListener('click', () => copyGenMetaField('all'));
    document.querySelectorAll('.gen-meta-copy').forEach((button) => {
        button.addEventListener('click', () => copyGenMetaField(button.getAttribute('data-copy')));
    });
    const panel = document.getElementById('gen-meta-panel');
    if (panel) {
        panel.addEventListener('input', (ev) => {
            const target = ev.target;
            if (!target || !panel.contains(target)) return;
            if (target.id === 'gen-meta-prompt' || target.id === 'gen-meta-negative') capGenMetaField(target, 4000);
            else if (target.id === 'gen-meta-notes') capGenMetaField(target, 2000);
            else if (target.id === 'gen-meta-model') capGenMetaField(target, 200);
            else if (target.id === 'gen-meta-seed' || target.id === 'gen-meta-date') capGenMetaField(target, 40);
            else if (target.id === 'gen-meta-loras') {
                const lines = target.value.split('\n');
                const capped = lines.slice(0, 20).map((line) => line.slice(0, 200));
                const next = capped.join('\n');
                if (next !== target.value) target.value = next;
            }
            commitGenMetaFromPanel(false);
        });
        panel.addEventListener('change', (ev) => {
            if (ev.target && panel.contains(ev.target)) commitGenMetaFromPanel(true);
        });
    }

    const searchInput = document.getElementById('gen-meta-search-input');
    const searchField = document.getElementById('gen-meta-search-field');
    const searchClear = document.getElementById('gen-meta-search-clear');
    if (searchInput) {
        searchInput.addEventListener('input', () => {
            genMetaQuery = searchInput.value;
            requestUpdate();
        });
        searchInput.addEventListener('keydown', (ev) => {
            if (ev.key !== 'Escape' && ev.key !== 'Esc') return;
            if (!searchInput.value && !genMetaQuery) return;
            ev.preventDefault();
            ev.stopPropagation();
            clearGenMetaSearch();
        });
    }
    if (searchField) {
        searchField.addEventListener('change', () => {
            genMetaField = searchField.value || 'all';
            requestUpdate();
        });
    }
    if (searchClear) searchClear.addEventListener('click', () => {
        clearGenMetaSearch();
        if (searchInput) searchInput.focus();
    });

    const shareBtn = document.getElementById('export-share-mood-btn');
    if (shareBtn) {
        shareBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            openGenShareDialog(ev.currentTarget);
        });
    }
    const shareCancel = document.getElementById('gen-share-cancel');
    const shareConfirm = document.getElementById('gen-share-confirm');
    const shareOverlay = document.getElementById('gen-share-overlay');
    if (shareCancel) shareCancel.addEventListener('click', () => closeGenShareDialog());
    if (shareConfirm) shareConfirm.addEventListener('click', () => {
        const box = document.getElementById('gen-share-include');
        const include = !!(box && box.checked);
        closeGenShareDialog();
        exportProjectForShare(include);
    });
    if (shareOverlay) {
        shareOverlay.addEventListener('click', (ev) => {
            if (ev.target === shareOverlay) closeGenShareDialog();
        });
    }
    syncGenMetaSearchVisibility();

    // ComfyUI integration wires: Canvas Gen Node
    const aiGenBtn = document.getElementById('ai-generate-btn');
    if (aiGenBtn) {
        aiGenBtn.addEventListener('click', () => {
            if (window.ComfyGenNodeManager) {
                window.ComfyGenNodeManager.createGenNodeAtCenter();
            }
        });
    }

    const aiEditBtn = document.getElementById('context-ai-edit-btn');
    if (aiEditBtn) {
        aiEditBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (contextMenu) contextMenu.style.display = 'none';
            const item = selectedItems.length === 1 && selectedItems[0].type === 'image' ? selectedItems[0] : null;
            if (item && window.ComfyGenNodeManager) {
                window.ComfyGenNodeManager.createNodeFromImage(item, 'edit');
            }
        });
    }

    const aiRemoveBgBtn = document.getElementById('context-ai-remove-bg-btn');
    if (aiRemoveBgBtn) {
        aiRemoveBgBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (contextMenu) contextMenu.style.display = 'none';
            const item = selectedItems.length === 1 && selectedItems[0].type === 'image' ? selectedItems[0] : null;
            if (item && window.ComfyGenNodeManager) {
                window.ComfyGenNodeManager.createNodeFromImage(item, 'removeBg');
            }
        });
    }

    const aiRegenerateBtn = document.getElementById('context-ai-regenerate-btn');
    if (aiRegenerateBtn) {
        aiRegenerateBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (contextMenu) contextMenu.style.display = 'none';
            const item = selectedItems.length === 1 && selectedItems[0].type === 'image' ? selectedItems[0] : null;
            if (item && window.ComfyGenNodeManager) {
                window.ComfyGenNodeManager.regenerateImage(item);
            }
        });
    }

    // Selection toolbar regenerate button
    const selRegenBtn = document.getElementById('sel-ai-regenerate-btn');
    if (selRegenBtn) {
        selRegenBtn.addEventListener('click', () => {
            const item = selectedItems.length === 1 && selectedItems[0].type === 'image' ? selectedItems[0] : null;
            if (item && window.ComfyGenNodeManager) {
                window.ComfyGenNodeManager.regenerateImage(item);
            }
        });
    }
}
