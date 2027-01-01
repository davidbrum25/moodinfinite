// Layer 1 (Rank R12): Granular IndexedDB (moodinfinite_v2), Zero-Loss v1 Migration, Serialization & Media Cache
// Imports only ./state.js (R10) and ./ui-modals.js (R11). NEVER imports history.js or upward modules.

import {
    state,
    dom,
    callHook,
    hasHook,
    isShareReadOnly,
    _isSafeImportedImageRef,
    _isSafeInlineImageDataUrl,
    _isSafeImageRenderSrc,
    _isSafeInlineVideoDataUrl,
    _resolveGanttLinkDisplay,
    getSharedWorkers,
    createDefaultMoodpromptsStore,
    normalizeMoodpromptsStore,
    normalizeProjectGroup,
} from './state.js';
import { showToast } from './ui-modals.js';
import { setMediaBlobResolver, evictImageLods, clearAllLods } from './media-lod.js';

export const DB_NAME = 'moodinfinite_v2';
export const DB_VERSION = 1;
export const STORE_META = 'meta';
export const STORE_PROJECTS = 'projects';
export const STORE_MEDIA = 'media';
export const PENDING_AUTOSAVE_KEY = 'moodinfinite_pending_autosave_v1';

export const imageLazyObserver = (typeof IntersectionObserver !== 'undefined')
    ? new IntersectionObserver((entries, observer) => {
        entries.forEach((entry) => {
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
    }, { rootMargin: '200px' })
    : { observe() {}, unobserve() {}, disconnect() {} };

let autoSaveTimeout = null;
let _hasPendingAutoSave = false;
let _pendingBoardChanges = false;
let _pendingAutosaveSeq = 0;
let _lastFlushedAutosaveSeq = 0;
let _lastSavedImageCacheSig = '';
let _lastSavedVideoCacheSig = '';
const _mediaCacheDirty = { image: false, video: false, file: false };

let _dbPromise = null;
let _useMemoryFallback = false;
const _memoryStores = {
    [STORE_META]: new Map(),
    [STORE_PROJECTS]: new Map(),
    [STORE_MEDIA]: new Map(),
};

const _boardDirtySeq = new Map();
const _writtenBoardSeq = new Map();
const _dirtyMetaKeys = new Set();
const _persistedBoardIds = new Set();
const _persistedMediaIds = new Set();
const _persistedImageMap = new Map();
const _persistedVideoMap = new Map();
const _persistedFileMap = new Map();
const _mediaBlobCache = new Map();
const _mediaObjectUrlCache = new Map();
const _fileObjectUrlCache = new Map();

let _persistedMoodpromptsOnce = false;
let _workspaceMetaCache = null;
let _completedSaveCount = 0;
let _lastWriteBoardIds = [];
let _pruneHandle = null;
let _pruneIsIdleCallback = false;
let _storageListenersBound = false;
let _historySnapshotCollector = null;

function _revokeMediaObjectUrl(imageId) {
    if (imageId == null) return;
    const key = String(imageId);
    const url = _mediaObjectUrlCache.get(key);
    if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try { URL.revokeObjectURL(url); } catch (_) {}
    }
    _mediaObjectUrlCache.delete(key);
}

function _revokeFileObjectUrl(fileId) {
    if (fileId == null) return;
    const key = String(fileId);
    const url = _fileObjectUrlCache.get(key);
    if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try { URL.revokeObjectURL(url); } catch (_) {}
    }
    _fileObjectUrlCache.delete(key);
}

export function getMediaBlob(imageId) {
    if (imageId == null) return null;
    return _mediaBlobCache.get(String(imageId)) || null;
}

export function registerFileBlob(blobOrId, metaOrBlob = {}, extraMeta = {}) {
    let id = '';
    let blob = null;
    let meta = {};
    if (typeof blobOrId === 'string' && typeof Blob !== 'undefined' && metaOrBlob instanceof Blob) {
        id = blobOrId.trim();
        blob = metaOrBlob;
        meta = (extraMeta && typeof extraMeta === 'object') ? extraMeta : {};
    } else {
        blob = blobOrId;
        meta = (metaOrBlob && typeof metaOrBlob === 'object') ? metaOrBlob : {};
        id = (typeof meta.id === 'string' && meta.id.trim())
            ? meta.id.trim()
            : ('file_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8));
    }
    if (!blob || !(typeof Blob !== 'undefined' && blob instanceof Blob)) return '';
    if (!state.globalFileCache || typeof state.globalFileCache !== 'object') {
        state.globalFileCache = {};
    }
    state.globalFileCache[id] = {
        blob,
        name: String(meta.name || blob.name || 'attachment').slice(0, 160),
        mime: String(meta.mime || blob.type || 'application/octet-stream').slice(0, 120),
        size: Number(meta.size) || blob.size || 0,
    };
    _mediaBlobCache.set(id, blob);
    _revokeFileObjectUrl(id);
    markMediaCacheDirty('file');
    return id;
}

export function getFileMeta(fileId) {
    if (fileId == null) return null;
    const entry = state.globalFileCache?.[String(fileId)];
    if (!entry) return null;
    if (typeof Blob !== 'undefined' && entry instanceof Blob) {
        return { blob: entry, name: entry.name || 'attachment', mime: entry.type || 'application/octet-stream', size: entry.size || 0 };
    }
    return entry;
}

export function getFileBlob(fileId) {
    if (fileId == null) return null;
    const key = String(fileId);
    const meta = getFileMeta(key);
    return meta?.blob || _mediaBlobCache.get(key) || null;
}

export function getFileObjectUrl(fileId) {
    if (fileId == null || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '';
    const key = String(fileId);
    const existing = _fileObjectUrlCache.get(key);
    if (existing) return existing;
    const blob = getFileBlob(key);
    if (!blob) return '';
    const url = URL.createObjectURL(blob);
    _fileObjectUrlCache.set(key, url);
    return url;
}

export function registerImageBlob(imageId, blob) {
    if (!imageId || !(typeof Blob !== 'undefined' && blob instanceof Blob)) return '';
    const key = String(imageId);
    _mediaBlobCache.set(key, blob);
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        _revokeMediaObjectUrl(key);
        const objUrl = URL.createObjectURL(blob);
        _mediaObjectUrlCache.set(key, objUrl);
        state.globalImageCache[key] = objUrl;
        markMediaCacheDirty('image');
        return objUrl;
    }
    return '';
}

export async function resolveImageDataUrl(imageId) {
    if (imageId == null) return '';
    const key = String(imageId);
    const cached = state.globalImageCache?.[key];
    if (typeof cached === 'string' && _isSafeInlineImageDataUrl(cached)) {
        return cached.trim();
    }
    const blob = _mediaBlobCache.get(key);
    if (blob) {
        try {
            const url = await blobToDataUrl(blob, blob.type);
            if (url) return url;
        } catch (_) {}
    }
    if (typeof cached === 'string' && cached.trim().toLowerCase().startsWith('blob:') && typeof fetch === 'function') {
        try {
            const fetchedBlob = await fetch(cached.trim()).then((r) => r.blob());
            _mediaBlobCache.set(key, fetchedBlob);
            const url = await blobToDataUrl(fetchedBlob, fetchedBlob.type);
            if (url) return url;
        } catch (_) {}
    }
    return '';
}

setMediaBlobResolver(getMediaBlob);

export function __getAutoSaveTimeout() {
    return autoSaveTimeout;
}

export function __setAutoSaveTimeout(val) {
    autoSaveTimeout = val;
}

export function setSavedCacheSignatures(imgSig, vidSig) {
    if (imgSig !== undefined) _lastSavedImageCacheSig = String(imgSig);
    if (vidSig !== undefined) _lastSavedVideoCacheSig = String(vidSig);
}

export function setHistorySnapshotCollector(fn) {
    _historySnapshotCollector = typeof fn === 'function' ? fn : null;
}

export function markMediaCacheDirty(kind = 'both') {
    if (kind === 'image' || kind === 'both' || kind === 'all') _mediaCacheDirty.image = true;
    if (kind === 'video' || kind === 'both' || kind === 'all') _mediaCacheDirty.video = true;
    if (kind === 'file' || kind === 'all') _mediaCacheDirty.file = true;
}

export function markBoardDirty(boardId) {
    if (boardId == null) return;
    const key = String(boardId);
    _boardDirtySeq.set(key, (_boardDirtySeq.get(key) || 0) + 1);
}

export function markMetaDirty(metaKey) {
    if (metaKey) _dirtyMetaKeys.add(String(metaKey));
}

export function getCacheSignature(obj) {
    if (!obj || typeof obj !== 'object') return '0:';
    const keys = Object.keys(obj);
    return `${keys.length}:${keys.join(',')}`;
}

function _realScheduleAutoSave(opts = {}) {
    if (isShareReadOnly()) return;
    const metaOnly = Boolean(opts && opts.metaOnly);
    clearTimeout(autoSaveTimeout);
    _hasPendingAutoSave = true;
    _pendingAutosaveSeq++;
    if (metaOnly) {
        markMetaDirty('moodprompts');
    } else {
        _pendingBoardChanges = true;
        const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
        if (activeProject && activeProject.data) {
            activeProject.data._isDirty = true;
        }
        if (state.activeProjectId != null) {
            markBoardDirty(state.activeProjectId);
        }
    }
    const runMetaOnly = metaOnly && !_pendingBoardChanges;
    autoSaveTimeout = setTimeout(() => { saveToBrowser({ metaOnly: runMetaOnly }); }, 1500);
}

let _scheduleAutoSaveImpl = _realScheduleAutoSave;

export function scheduleAutoSave(...args) {
    return _scheduleAutoSaveImpl.apply(this, args);
}

export function __getScheduleAutoSave() {
    return _scheduleAutoSaveImpl;
}

export function __setScheduleAutoSave(next) {
    _scheduleAutoSaveImpl = typeof next === 'function' ? next : _realScheduleAutoSave;
}

function _cloneProjectForPendingSnapshot(proj) {
    const clone = JSON.parse(JSON.stringify(proj, storageReplacer));
    if (clone && clone.data && typeof clone.data === 'object') {
        delete clone.data.historyStack;
        delete clone.data.historyIndex;
    }
    return clone;
}

function _cloneMoodpromptsForStorage(rawStore) {
    const normalized = normalizeMoodpromptsStore(rawStore);
    return JSON.parse(JSON.stringify(normalized, storageReplacer));
}

function _writePendingAutosaveSnapshot(seq, workersList, savedAt, opts = {}) {
    const metaOnly = Boolean(opts && opts.metaOnly);
    try {
        if (typeof localStorage === 'undefined') return;
        const moodpromptsToSave = _cloneMoodpromptsForStorage(state.moodpromptsStore);
        if (metaOnly) {
            let existingSnap = null;
            try {
                const prevRaw = localStorage.getItem(PENDING_AUTOSAVE_KEY);
                if (prevRaw) existingSnap = JSON.parse(prevRaw);
            } catch (_) {
                existingSnap = null;
            }
            const payload = (existingSnap && typeof existingSnap === 'object' && !Array.isArray(existingSnap))
                ? {
                    ...existingSnap,
                    savedAt,
                    seq,
                    moodprompts: moodpromptsToSave,
                }
                : {
                    savedAt,
                    seq,
                    metaOnly: true,
                    activeProjectId: state.activeProjectId,
                    moodprompts: moodpromptsToSave,
                };
            try {
                localStorage.setItem(PENDING_AUTOSAVE_KEY, JSON.stringify(payload));
                return;
            } catch {
                localStorage.setItem(PENDING_AUTOSAVE_KEY, JSON.stringify({
                    savedAt,
                    seq,
                    metaOnly: true,
                    activeProjectId: state.activeProjectId,
                    moodprompts: moodpromptsToSave,
                }));
                return;
            }
        }
        const projectsToSave = state.projects.map(_cloneProjectForPendingSnapshot);
        const groupsToSave = Array.isArray(state.projectGroups)
            ? state.projectGroups.map((g) => normalizeProjectGroup(g))
            : [];
        const serialized = JSON.stringify({
            savedAt,
            seq,
            activeProjectId: state.activeProjectId,
            projects: projectsToSave,
            projectGroups: groupsToSave,
            workers: workersList,
            moodprompts: moodpromptsToSave,
        });
        localStorage.setItem(PENDING_AUTOSAVE_KEY, serialized);
        return;
    } catch {
        // QuotaExceededError or storage limit; fall back to persisting active project + moodprompts only
    }
    try {
        if (typeof localStorage === 'undefined') return;
        const moodpromptsToSave = _cloneMoodpromptsForStorage(state.moodpromptsStore);
        const groupsToSave = Array.isArray(state.projectGroups)
            ? state.projectGroups.map((g) => normalizeProjectGroup(g))
            : [];
        const activeProj = state.projects.find((p) => p.id === state.activeProjectId) || state.projects[0] || null;
        if (!activeProj) {
            localStorage.setItem(PENDING_AUTOSAVE_KEY, JSON.stringify({
                savedAt,
                seq,
                metaOnly: true,
                projectGroups: groupsToSave,
                moodprompts: moodpromptsToSave,
            }));
            return;
        }
        const activeProjectToSave = _cloneProjectForPendingSnapshot(activeProj);
        const fallbackSerialized = JSON.stringify({
            savedAt,
            seq,
            activeProjectId: activeProj.id,
            activeOnly: true,
            project: activeProjectToSave,
            projectGroups: groupsToSave,
            workers: workersList,
            moodprompts: moodpromptsToSave,
        });
        localStorage.setItem(PENDING_AUTOSAVE_KEY, fallbackSerialized);
    } catch {
        // localStorage unavailable or still over quota
    }
}

export function flushPendingAutoSave() {
    if (isShareReadOnly()) return;
    if (autoSaveTimeout === null && !_hasPendingAutoSave) return;
    if (autoSaveTimeout === null && _lastFlushedAutosaveSeq === _pendingAutosaveSeq) return;
    if (autoSaveTimeout !== null) {
        clearTimeout(autoSaveTimeout);
        autoSaveTimeout = null;
    }
    const savedAt = Date.now();
    const flushMetaOnly = !_pendingBoardChanges;
    if (!flushMetaOnly) {
        const currentProject = state.projects.find((p) => p.id === state.activeProjectId);
        if (currentProject) {
            if (!currentProject.data) currentProject.data = {};
            currentProject.data._localModified = savedAt;
            if (currentProject.type === 'moodinfinite') {
                callHook('syncActiveMoodboard');
                currentProject.data.cameraOffset = state.cameraOffset;
                currentProject.data.cameraZoom = state.cameraZoom;
            }
            markBoardDirty(currentProject.id);
        }
    }
    const flushSeq = ++_pendingAutosaveSeq;
    const workersList = getSharedWorkers();
    _writePendingAutosaveSnapshot(flushSeq, workersList, savedAt, { metaOnly: flushMetaOnly });
    saveToBrowser({ metaOnly: flushMetaOnly });
    _lastFlushedAutosaveSeq = _pendingAutosaveSeq;
}

export function setupStorageListeners() {
    if (_storageListenersBound || typeof window === 'undefined' || typeof document === 'undefined') return;
    _storageListenersBound = true;
    window.addEventListener('pagehide', flushPendingAutoSave);
    window.addEventListener('beforeunload', flushPendingAutoSave);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            flushPendingAutoSave();
        }
    });
}

export function _isSafeImportedCacheKey(val, allowedCache = null) {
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

export function _isUnsafeExternalMediaUrl(val) {
    if (typeof val !== 'string') return true;
    const trimmed = val.trim();
    if (!trimmed) return true;
    return !_isSafeInlineVideoDataUrl(trimmed);
}

export function _sanitizeImportedItems(list, allowedImageCache = null, allowedVideoCache = null) {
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

export function _sanitizeImportedBoardData(data, allowedImageCache = null, allowedVideoCache = null) {
    if (!data || typeof data !== 'object') return;
    if (Array.isArray(data.items)) {
        _sanitizeImportedItems(data.items, allowedImageCache, allowedVideoCache);
    }
    if (data.data && Array.isArray(data.data.items)) {
        _sanitizeImportedItems(data.data.items, allowedImageCache, allowedVideoCache);
    }
    if (Array.isArray(data.frames)) {
        for (const frame of data.frames) {
            if (!frame || typeof frame !== 'object') continue;
            if (frame.image == null && frame.imageId != null && _isSafeImportedImageRef(frame.imageId, allowedImageCache)) {
                frame.image = frame.imageId;
            }
            if (frame.image != null && !_isSafeImportedImageRef(frame.image, allowedImageCache)) {
                frame.image = null;
            }
            if (frame.imageId != null && !_isSafeImportedImageRef(frame.imageId, allowedImageCache)) {
                delete frame.imageId;
            }
        }
    }
    const sanitizePromptList = (prompts) => {
        if (!Array.isArray(prompts)) return;
        for (const prompt of prompts) {
            if (!prompt || typeof prompt !== 'object') continue;
            if (prompt.image1 != null && !_isSafeImportedImageRef(prompt.image1, allowedImageCache)) prompt.image1 = null;
            if (prompt.image2 != null && !_isSafeImportedImageRef(prompt.image2, allowedImageCache)) prompt.image2 = null;
            if (prompt.image1Id != null && !_isSafeImportedImageRef(prompt.image1Id, allowedImageCache)) prompt.image1Id = null;
            if (prompt.image2Id != null && !_isSafeImportedImageRef(prompt.image2Id, allowedImageCache)) prompt.image2Id = null;
        }
    };
    if (Array.isArray(data.prompts)) {
        sanitizePromptList(data.prompts);
    }
    if (data.data && Array.isArray(data.data.prompts)) {
        sanitizePromptList(data.data.prompts);
    }
    if (data.moodprompts && Array.isArray(data.moodprompts.prompts)) {
        sanitizePromptList(data.moodprompts.prompts);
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

export function _parseDataImageUri(dataUrl) {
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

export const DRAG_SCRATCH_KEYS = new Set([
    'originalX',
    'originalY',
    'originalStartX',
    'originalStartY',
    'originalEndX',
    'originalEndY',
    'originalPoints',
    'originalItems',
    '_dragFrameChildren',
]);

export function storageReplacer(key, val) {
    if (key === 'img' || key === 'video' || key === '_cachedBox' || key === 'iconImage' || key === '_offscreenCanvas' || key === '_offscreenCtx' || key === '_hasCachedFrame' || key === '_frameCacheTime' || key === '_cachedFrameSeq' || key === '_offscreenSince' || key === '_savedTime' || key === '_frameCount' || key === '_lastPlayBtnClickAt' || key === 'isHidden' || key === '_runtime' || key === '_domElement' || key === 'route' || key === 'computedStartX' || key === 'computedStartY' || key === 'computedEndX' || key === 'computedEndY' || key === '_textLayoutCache' || key === '_linkTruncCache' || key === '_inGpuVideoLayer' || key === '_cachedPortOffsets' || key === '_mtSigVersion' || key === '_strokeRenderCache' || key === '_strokeMinX' || key === '_strokeMinY' || key === '_strokeMaxX' || key === '_strokeMaxY' || DRAG_SCRATCH_KEYS.has(key)) return undefined;
    if (typeof Element !== 'undefined' && val instanceof Element) return undefined;
    if (typeof OffscreenCanvas !== 'undefined' && val instanceof OffscreenCanvas) return undefined;
    return val;
}

export const HISTORY_TRANSIENT_KEYS = new Set([
    'isHidden',
    '_textLayoutCache',
    '_linkTruncCache',
    '_inGpuVideoLayer',
    '_cachedPortOffsets',
    '_mtSigVersion',
    '_strokeRenderCache',
    '_strokeMinX',
    '_strokeMinY',
    '_strokeMaxX',
    '_strokeMaxY',
    '_isDirty',
    '_frameCount',
    '_hasCachedFrame',
    '_offscreenCtx',
    '_frameCacheTime',
    '_cachedFrameSeq',
    '_offscreenSince',
    '_savedTime',
    '_lastPlayBtnClickAt',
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

export function historyReplacer(key, val) {
    if (HISTORY_TRANSIENT_KEYS.has(key)) return undefined;
    return storageReplacer(key, val);
}

export function serializeItems(itemArray) {
    if (!Array.isArray(itemArray)) return [];
    return itemArray.map((t) => {
        if (!t || typeof t !== 'object') return t;
        const e = { ...t };
        delete e._isDirty;
        delete e._cachedBox;
        delete e._runtime;
        delete e._domElement;
        delete e._offscreenCanvas;
        delete e._offscreenCtx;
        delete e._hasCachedFrame;
        delete e._frameCacheTime;
        delete e._cachedFrameSeq;
        delete e._offscreenSince;
        delete e._savedTime;
        delete e._frameCount;
        delete e._lastPlayBtnClickAt;
        delete e.iconImage;
        delete e.iconLoading;
        delete e.iconError;
        delete e.isHovered;
        delete e.route;
        delete e.computedStartX;
        delete e.computedStartY;
        delete e.computedEndX;
        delete e.computedEndY;
        DRAG_SCRATCH_KEYS.forEach((k) => { delete e[k]; });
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
        } else if (e.type === 'audio' || e.type === 'pdf') {
            delete e._audioEl;
            delete e._audioPlaying;
            delete e._audioProgress;
            delete e._objectUrl;
        } else if (e.type === 'group' && Array.isArray(e.items)) {
            e.items = serializeItems(e.items);
        } else if (e.type === 'grid' && e.cells && typeof e.cells === 'object') {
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

export function sanitizeStoredGenMeta(item) {
    if (!item || typeof item !== 'object' || item.genMeta == null) {
        if (item && item.genMeta === null) delete item.genMeta;
        return;
    }
    if (typeof window === 'undefined' || !window.GenMeta || typeof window.GenMeta.sanitizeGenMeta !== 'function') return;
    const clean = window.GenMeta.sanitizeGenMeta(item.genMeta);
    if (clean) item.genMeta = clean;
    else delete item.genMeta;
}

export function createGridCellImageElement(imageId, fallbackSrc = '') {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => callHook('requestUpdate');
    const src = (imageId && state.globalImageCache[imageId]) || fallbackSrc || '';
    if (_isSafeImageRenderSrc(src)) img.src = src.trim();
    return img;
}

export function restoreGridCells(item) {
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

export function _normalizeHydratedNode(item) {
    if (!item || typeof item !== 'object') return item;
    if (item.type === 'moodtone') {
        if (typeof window !== 'undefined' && window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager.ensureData === 'function') {
            window.MoodtoneNodeManager.ensureData(item);
        }
    } else if (item.type === 'genNode') {
        if (typeof window !== 'undefined' && window.ComfyGenNodeManager && typeof window.ComfyGenNodeManager.ensureData === 'function') {
            window.ComfyGenNodeManager.ensureData(item);
        } else {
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

export const DEFAULT_VIDEO_FRAME_STEP = 1 / 30;

export function captureVideoFrameCache(item, maxDim = 960) {
    if (!item || !item.video || item.video.readyState < 2 || typeof document === 'undefined') return false;
    const natW = item.video.videoWidth || Math.abs(item.width) || 320;
    const natH = item.video.videoHeight || Math.abs(item.height) || 180;
    const maxSide = Math.max(natW, natH, 1);
    const scale = maxSide > maxDim ? (maxDim / maxSide) : 1;
    const targetW = Math.max(1, Math.round(natW * scale));
    const targetH = Math.max(1, Math.round(natH * scale));
    if (!item._offscreenCanvas) {
        item._offscreenCanvas = document.createElement('canvas');
    }
    if (item._offscreenCanvas.width !== targetW || item._offscreenCanvas.height !== targetH) {
        item._offscreenCanvas.width = targetW;
        item._offscreenCanvas.height = targetH;
        item._offscreenCtx = null;
    }
    if (!item._offscreenCtx) {
        item._offscreenCtx = item._offscreenCanvas.getContext('2d');
    }
    if (!item._offscreenCtx) return false;
    try {
        item._offscreenCtx.drawImage(item.video, 0, 0, targetW, targetH);
        item._hasCachedFrame = true;
        item._frameCacheTime = item.video.currentTime || 0;
        item._cachedFrameSeq = item.video._frameSeq || 0;
        return true;
    } catch (_) {
        return false;
    }
}

export function configureVideoElement(video, item) {
    if (!video) return;
    video.loop = true;
    video.muted = item ? (item.isMuted !== false) : true;
    video.playsInline = true;
    video.preload = 'metadata';
    if (video._moodConfigured) return;
    video._moodConfigured = true;
    const resolveSelected = () => (hasHook('getSelectedVideoItem') ? callHook('getSelectedVideoItem') : null);
    const resolveOwner = () => {
        const sel = resolveSelected();
        return (sel && sel.video === video) ? sel : item;
    };
    const syncIfSelected = (owner, opts) => {
        const sel = resolveSelected();
        if (sel && sel.video === video && hasHook('syncVideoToolbarPlayback')) {
            callHook('syncVideoToolbarPlayback', owner, opts);
        }
    };
    video.addEventListener('play', () => {
        video._playPending = false;
        callHook('registerVideoFrameCallback', video);
        syncIfSelected(resolveOwner(), { force: true });
    });
    video.addEventListener('pause', () => {
        video._playPending = false;
        const owner = resolveOwner();
        if (owner && video.readyState >= 2) captureVideoFrameCache(owner);
        syncIfSelected(owner, { force: true });
        callHook('requestUpdate');
    });
    video.addEventListener('loadedmetadata', () => {
        const owner = resolveOwner();
        if (owner && owner._savedTime > 0 && Number.isFinite(video.duration) && video.duration > 0) {
            video.currentTime = Math.min(owner._savedTime, Math.max(0, video.duration - 0.05));
            owner._savedTime = 0;
        }
        syncIfSelected(owner, { force: true });
    });
    video.addEventListener('loadeddata', () => {
        const owner = resolveOwner();
        if (owner && video.paused && video.readyState >= 2) captureVideoFrameCache(owner);
        syncIfSelected(owner, { force: true });
        callHook('requestUpdate');
    });
    video.addEventListener('seeked', () => {
        const owner = resolveOwner();
        if (owner && video.readyState >= 2) captureVideoFrameCache(owner);
        syncIfSelected(owner, { force: true });
        callHook('requestUpdate');
    });
    video.addEventListener('timeupdate', () => {
        if (state.isScrubbingVideoSlider) return;
        syncIfSelected(resolveOwner());
    });
}

export function restoreImages(itemArray) {
    if (!Array.isArray(itemArray)) return;
    itemArray.forEach((t) => {
        if (!t || typeof t !== 'object') return;
        if (t.type === 'image') {
            const img = new Image();
            img.decoding = 'async';
            img.onload = () => callHook('requestUpdate');
            const candidateSrc = (t.imageId && state.globalImageCache[t.imageId])
                ? state.globalImageCache[t.imageId]
                : (t.imgSrc || (typeof t.img === 'string' && t.img) || '');
            if (_isSafeImageRenderSrc(candidateSrc)) {
                img.src = candidateSrc.trim();
            }
            t.img = img;
            sanitizeStoredGenMeta(t);
        } else if (t.type === 'video') {
            const video = document.createElement('video');
            const muted = t.isMuted !== false;
            t.isMuted = muted;
            t.isPlaying = t.isPlaying !== false;
            t.video = video;
            configureVideoElement(video, t);
        } else if (t.type === 'grid' && t.cells) {
            restoreGridCells(t);
        } else if (t.type === 'moodtone' || t.type === 'genNode') {
            _normalizeHydratedNode(t);
        } else if (t.type === 'group' && Array.isArray(t.items)) {
            restoreImages(t.items);
        }
    });
}

export function _restoreProjectItemsAndAlignHistory(proj) {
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

export function releaseVideoSrc(video, item) {
    if (!video) return;
    if (item && video.readyState >= 2) {
        captureVideoFrameCache(item);
        if (Number.isFinite(video.currentTime) && video.currentTime > 0) {
            item._savedTime = video.currentTime;
        }
    }
    video._playPending = false;
    if (video.src) {
        if (video.src.startsWith('blob:')) {
            try { URL.revokeObjectURL(video.src); } catch (_) {}
            if (item && item.videoSrc === video.src && item.videoId && state.globalVideoCache[item.videoId]) {
                item.videoSrc = '';
            }
        }
        video.removeAttribute('src');
        video.load();
    }
    video._hasFrameCallback = false;
}

export function ensureVideoSrc(item) {
    if (!item || !item.video) return;
    const desiredMuted = item.isMuted !== false;
    if (item.video.muted !== desiredMuted) {
        item.video.muted = desiredMuted;
    }
    if (item.video.src || item.video.srcObject) return;
    if (item.videoId && typeof item.videoId === 'string' && Object.prototype.hasOwnProperty.call(state.globalVideoCache, item.videoId)) {
        const videoData = state.globalVideoCache[item.videoId];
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

export function pauseVideosInList(itemList) {
    if (!Array.isArray(itemList)) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    itemList.forEach((item) => {
        if (!item) return;
        if (item.type === 'video' && item.video) {
            if (!item.video.paused) {
                captureVideoFrameCache(item);
                item.video.pause();
            }
            item.video._playPending = false;
            if (!item._offscreenSince) item._offscreenSince = now;
        } else if (item.type === 'group' && Array.isArray(item.items)) {
            pauseVideosInList(item.items);
        }
    });
}

export function pauseAndReleaseVideos(itemList) {
    if (!Array.isArray(itemList)) return;
    itemList.forEach((item) => {
        if (!item) return;
        if (item.type === 'video' && item.video) {
            if (!item.video.paused) item.video.pause();
            releaseVideoSrc(item.video, item);
        } else if (item.type === 'group' && Array.isArray(item.items)) {
            pauseAndReleaseVideos(item.items);
        }
    });
}

// ═══════════════════════════════════════════════════════════════════════════════════════════
// Granular IndexedDB (moodinfinite_v2) + Zero-Loss v1 Migration + Idle Orphan Pruning
// ═══════════════════════════════════════════════════════════════════════════════════════════

function getIndexedDbApi() {
    try {
        const idb = typeof indexedDB !== 'undefined' ? indexedDB : null;
        return (idb && typeof idb.open === 'function') ? idb : null;
    } catch (_) {
        return null;
    }
}

export function openDb() {
    const idb = getIndexedDbApi();
    if (_useMemoryFallback || !idb) {
        _useMemoryFallback = true;
        return Promise.resolve(null);
    }
    if (_dbPromise) return _dbPromise;

    _dbPromise = new Promise((resolve) => {
        let settled = false;
        const finish = (db) => {
            if (settled) return;
            settled = true;
            resolve(db);
        };

        let req;
        try {
            req = idb.open(DB_NAME, DB_VERSION);
        } catch (_) {
            _useMemoryFallback = true;
            _dbPromise = null;
            finish(null);
            return;
        }

        req.onupgradeneeded = (ev) => {
            const db = ev.target.result;
            if (!db.objectStoreNames.contains(STORE_META)) {
                db.createObjectStore(STORE_META);
            }
            if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
                db.createObjectStore(STORE_PROJECTS);
            }
            if (!db.objectStoreNames.contains(STORE_MEDIA)) {
                db.createObjectStore(STORE_MEDIA);
            }
        };

        req.onsuccess = (ev) => {
            const db = ev.target.result;
            db.onversionchange = () => {
                try { db.close(); } catch (_) {}
                _dbPromise = null;
            };
            db.onclose = () => {
                _dbPromise = null;
            };
            finish(db);
        };

        req.onerror = () => {
            _useMemoryFallback = true;
            _dbPromise = null;
            finish(null);
        };

        req.onblocked = () => {
            _dbPromise = null;
            finish(null);
        };
    });

    return _dbPromise;
}

function _reqToPromise(req) {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
    });
}

function _txComplete(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
        tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction error'));
    });
}

async function _readStoreEntries(storeName) {
    const db = await openDb();
    if (!db) {
        return Array.from(_memoryStores[storeName].entries());
    }
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const [keys, values] = await Promise.all([
        _reqToPromise(store.getAllKeys()),
        _reqToPromise(store.getAll()),
    ]);
    await _txComplete(tx);
    const out = [];
    for (let i = 0; i < keys.length; i++) {
        out.push([keys[i], values[i]]);
    }
    return out;
}

function fileEntryToMediaRecord(id, entry, updatedAt = Date.now()) {
    const blob = entry?.blob || (typeof Blob !== 'undefined' && entry instanceof Blob ? entry : null);
    return {
        id: String(id),
        kind: 'file',
        name: String(entry?.name || blob?.name || 'attachment').slice(0, 160),
        mime: String(entry?.mime || blob?.type || 'application/octet-stream').slice(0, 120),
        blob,
        bytes: Number(entry?.size) || blob?.size || 0,
        updatedAt,
    };
}

function dataUrlToMediaRecord(id, value, kindHint = null, updatedAt = Date.now()) {
    if (typeof Blob !== 'undefined' && value instanceof Blob) {
        return {
            id: String(id),
            kind: kindHint || (value.type && value.type.startsWith('video/') ? 'video' : 'image'),
            mime: value.type || (kindHint === 'image' ? 'image/png' : 'video/mp4'),
            blob: value,
            bytes: value.size,
            updatedAt,
        };
    }
    const str = String(value || '').trim();
    const match = /^data:([^;]+);base64,([\s\S]+)$/i.exec(str);
    const mime = match ? match[1].toLowerCase() : (kindHint === 'video' ? 'video/mp4' : 'image/png');
    const kind = kindHint || (mime.startsWith('video/') ? 'video' : 'image');

    if (match && typeof atob === 'function' && typeof Blob !== 'undefined') {
        try {
            const cleanB64 = match[2].replace(/\s+/g, '');
            const bin = atob(cleanB64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) {
                bytes[i] = bin.charCodeAt(i);
            }
            const blob = new Blob([bytes], { type: mime });
            return {
                id: String(id),
                kind,
                mime,
                blob,
                bytes: blob.size,
                updatedAt,
            };
        } catch (_) {
            // Synthetic non-base64 test fixture (e.g., VISITOR_KEEP_ME): fall back safely to rawDataUrl
        }
    }

    return {
        id: String(id),
        kind,
        mime,
        blob: null,
        rawDataUrl: str,
        bytes: str.length,
        updatedAt,
    };
}

async function blobToDataUrl(blob, mimeOverride = '') {
    if (!blob) return '';
    const mime = mimeOverride || blob.type || 'image/png';
    if (typeof blob.arrayBuffer === 'function' && typeof btoa === 'function') {
        const buf = await blob.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = '';
        const chunkSize = 0x8000;
        for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
        }
        return `data:${mime};base64,${btoa(binary)}`;
    }
    if (typeof FileReader !== 'undefined') {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
            reader.readAsDataURL(blob);
        });
    }
    return '';
}

function serializeBoardForStorage(board) {
    const clean = JSON.parse(JSON.stringify(board, storageReplacer));
    if (clean && clean.data && typeof clean.data === 'object') {
        delete clean.data.historyStack;
        delete clean.data.historyIndex;
        delete clean.data._isDirty;
    }
    if (clean && typeof clean === 'object') {
        delete clean.historyStack;
        delete clean.historyIndex;
    }
    return clean;
}

async function legacyLocalforageExists() {
    const idb = getIndexedDbApi();
    if (!idb) return false;
    try {
        if (typeof idb.databases === 'function') {
            const dbs = await idb.databases();
            return Array.isArray(dbs) && dbs.some((d) => d && d.name === 'localforage');
        }
    } catch (_) {
        // fall through to safe abort probe
    }
    return new Promise((resolve) => {
        let abortedNew = false;
        let settled = false;
        const done = (val) => {
            if (settled) return;
            settled = true;
            resolve(Boolean(val));
        };
        let req;
        try {
            req = idb.open('localforage');
        } catch (_) {
            done(false);
            return;
        }
        req.onupgradeneeded = (ev) => {
            if (ev.oldVersion === 0) {
                abortedNew = true;
                try { req.transaction.abort(); } catch (_) {}
            }
        };
        req.onsuccess = () => {
            const db = req.result;
            const exists = !abortedNew && db.objectStoreNames.contains('keyvaluepairs');
            try { db.close(); } catch (_) {}
            done(exists);
        };
        req.onerror = () => done(false);
        req.onblocked = () => done(false);
    });
}

async function readLegacyV1Bundle() {
    const idb = getIndexedDbApi();
    if (!idb) return null;
    return new Promise((resolve) => {
        let abortedNew = false;
        let settled = false;
        const done = (val) => {
            if (settled) return;
            settled = true;
            resolve(val);
        };
        let req;
        try {
            req = idb.open('localforage');
        } catch (_) {
            done(null);
            return;
        }
        req.onupgradeneeded = (ev) => {
            if (ev.oldVersion === 0) {
                abortedNew = true;
                try { req.transaction.abort(); } catch (_) {}
            }
        };
        req.onsuccess = async () => {
            const db = req.result;
            if (abortedNew || !db.objectStoreNames.contains('keyvaluepairs')) {
                try { db.close(); } catch (_) {}
                done(null);
                return;
            }
            try {
                const tx = db.transaction('keyvaluepairs', 'readonly');
                const store = tx.objectStore('keyvaluepairs');
                const [projects, imageCache, videoCache, workers, activeTab] = await Promise.all([
                    _reqToPromise(store.get('moodinfinite_projects')),
                    _reqToPromise(store.get('moodinfinite_cache')),
                    _reqToPromise(store.get('moodinfinite_video_cache')),
                    _reqToPromise(store.get('moodinfinite_workers')),
                    _reqToPromise(store.get('moodinfinite_active_tab')),
                ]);
                await _txComplete(tx);
                try { db.close(); } catch (_) {}
                const hasAny = (Array.isArray(projects) && projects.length > 0)
                    || (imageCache && Object.keys(imageCache).length > 0)
                    || (videoCache && Object.keys(videoCache).length > 0)
                    || (Array.isArray(workers) && workers.length > 0)
                    || activeTab != null;
                done(hasAny ? { projects, imageCache, videoCache, workers, activeTab } : null);
            } catch (_) {
                try { db.close(); } catch (_) {}
                done(null);
            }
        };
        req.onerror = () => done(null);
        req.onblocked = () => done(null);
    });
}

async function migrateV1ToV2(legacy) {
    const now = Date.now();
    const rawProjects = Array.isArray(legacy.projects) ? legacy.projects : [];
    const cleanProjects = rawProjects
        .filter((p) => p && typeof p === 'object' && p.id != null)
        .map((p) => serializeBoardForStorage(p));

    const mediaRecords = [];
    const imgCache = (legacy.imageCache && typeof legacy.imageCache === 'object') ? legacy.imageCache : {};
    for (const [id, dataUrl] of Object.entries(imgCache)) {
        if (typeof dataUrl !== 'string' || !dataUrl) continue;
        mediaRecords.push(dataUrlToMediaRecord(id, dataUrl, 'image', now));
    }
    const vidCache = (legacy.videoCache && typeof legacy.videoCache === 'object') ? legacy.videoCache : {};
    for (const [id, val] of Object.entries(vidCache)) {
        if (val == null) continue;
        mediaRecords.push(dataUrlToMediaRecord(id, val, 'video', now));
    }

    const workers = Array.isArray(legacy.workers)
        ? legacy.workers.filter((s) => typeof s === 'string' && s.trim())
        : [];

    const workspaceMeta = {
        schemaVersion: 2,
        activeProjectId: legacy.activeTab ?? (cleanProjects[0]?.id ?? null),
        boardOrder: cleanProjects.map((p) => p.id),
        migratedFromV1: true,
        migratedAt: now,
        updatedAt: now,
    };

    const db = await openDb();
    if (!db) {
        _memoryStores[STORE_PROJECTS].clear();
        _memoryStores[STORE_MEDIA].clear();
        cleanProjects.forEach((b) => _memoryStores[STORE_PROJECTS].set('project:' + String(b.id), b));
        mediaRecords.forEach((m) => _memoryStores[STORE_MEDIA].set('media:' + String(m.id), m));
        _memoryStores[STORE_META].set('shared_workers', workers);
        _memoryStores[STORE_META].set('workspace', workspaceMeta);
    } else {
        const tx = db.transaction([STORE_META, STORE_PROJECTS, STORE_MEDIA], 'readwrite');
        const metaStore = tx.objectStore(STORE_META);
        const projectsStore = tx.objectStore(STORE_PROJECTS);
        const mediaStore = tx.objectStore(STORE_MEDIA);
        cleanProjects.forEach((b) => projectsStore.put(b, 'project:' + String(b.id)));
        mediaRecords.forEach((m) => mediaStore.put(m, 'media:' + String(m.id)));
        metaStore.put(workers, 'shared_workers');
        metaStore.put(workspaceMeta, 'workspace');
        await _txComplete(tx);
    }

    _workspaceMetaCache = workspaceMeta;
    _persistedBoardIds.clear();
    _writtenBoardSeq.clear();
    cleanProjects.forEach((b) => {
        const key = String(b.id);
        _persistedBoardIds.add(key);
        _writtenBoardSeq.set(key, _boardDirtySeq.get(key) || 0);
    });
    _persistedMediaIds.clear();
    mediaRecords.forEach((m) => _persistedMediaIds.add(String(m.id)));
    return { workspaceMeta, migrated: true };
}

export async function getMeta(key) {
    const k = String(key);
    const db = await openDb();
    if (!db) return _memoryStores[STORE_META].get(k);
    const tx = db.transaction(STORE_META, 'readonly');
    const val = await _reqToPromise(tx.objectStore(STORE_META).get(k));
    await _txComplete(tx);
    return val;
}

export async function setMeta(key, value) {
    const k = String(key);
    const db = await openDb();
    if (!db) {
        _memoryStores[STORE_META].set(k, value);
        return;
    }
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put(value, k);
    await _txComplete(tx);
}

export async function getProject(boardId) {
    const key = 'project:' + String(boardId);
    const db = await openDb();
    if (!db) return _memoryStores[STORE_PROJECTS].get(key) || null;
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const val = await _reqToPromise(tx.objectStore(STORE_PROJECTS).get(key));
    await _txComplete(tx);
    return val || null;
}

export async function getAllProjects() {
    const [workspaceMeta, entries] = await Promise.all([
        getMeta('workspace').catch(() => _workspaceMetaCache),
        _readStoreEntries(STORE_PROJECTS),
    ]);
    const boards = entries
        .filter(([k, v]) => String(k).startsWith('project:') && v && typeof v === 'object')
        .map(([, v]) => v);
    const order = Array.isArray(workspaceMeta?.boardOrder) ? workspaceMeta.boardOrder.map(String) : [];
    if (order.length === 0) return boards;
    const rank = new Map();
    order.forEach((id, idx) => rank.set(id, idx));
    return boards.slice().sort((a, b) => {
        const ra = rank.has(String(a.id)) ? rank.get(String(a.id)) : Number.MAX_SAFE_INTEGER;
        const rb = rank.has(String(b.id)) ? rank.get(String(b.id)) : Number.MAX_SAFE_INTEGER;
        return ra - rb;
    });
}

export async function putProjectRecord(board) {
    if (!board || board.id == null) return;
    const clean = serializeBoardForStorage(board);
    const idStr = String(clean.id);
    const key = 'project:' + idStr;
    const db = await openDb();
    if (!db) {
        _memoryStores[STORE_PROJECTS].set(key, clean);
    } else {
        const tx = db.transaction(STORE_PROJECTS, 'readwrite');
        tx.objectStore(STORE_PROJECTS).put(clean, key);
        await _txComplete(tx);
    }
    _persistedBoardIds.add(idStr);
    _writtenBoardSeq.set(idStr, _boardDirtySeq.get(idStr) || 0);
}

export async function deleteProjectRecord(boardId) {
    const idStr = String(boardId);
    const key = 'project:' + idStr;
    const db = await openDb();
    if (!db) {
        _memoryStores[STORE_PROJECTS].delete(key);
    } else {
        const tx = db.transaction(STORE_PROJECTS, 'readwrite');
        tx.objectStore(STORE_PROJECTS).delete(key);
        await _txComplete(tx);
    }
    _persistedBoardIds.delete(idStr);
    _boardDirtySeq.delete(idStr);
    _writtenBoardSeq.delete(idStr);
}

export async function getMedia(mediaId) {
    const key = 'media:' + String(mediaId);
    const db = await openDb();
    if (!db) return _memoryStores[STORE_MEDIA].get(key) || null;
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    const val = await _reqToPromise(tx.objectStore(STORE_MEDIA).get(key));
    await _txComplete(tx);
    return val || null;
}

export async function putMedia(mediaId, value, kind = null) {
    const idStr = String(mediaId);
    const rec = dataUrlToMediaRecord(idStr, value, kind, Date.now());
    const db = await openDb();
    if (!db) {
        _memoryStores[STORE_MEDIA].set('media:' + idStr, rec);
    } else {
        const tx = db.transaction(STORE_MEDIA, 'readwrite');
        tx.objectStore(STORE_MEDIA).put(rec, 'media:' + idStr);
        await _txComplete(tx);
    }
    _persistedMediaIds.add(idStr);
    if (rec.kind === 'video') {
        _persistedVideoMap.set(idStr, value);
    } else if (typeof value === 'string') {
        _persistedImageMap.set(idStr, value);
    }
    if (rec.blob) _mediaBlobCache.set(idStr, rec.blob);
    return rec;
}

export async function deleteMedia(mediaId) {
    const idStr = String(mediaId);
    const key = 'media:' + idStr;
    const db = await openDb();
    if (!db) {
        _memoryStores[STORE_MEDIA].delete(key);
    } else {
        const tx = db.transaction(STORE_MEDIA, 'readwrite');
        tx.objectStore(STORE_MEDIA).delete(key);
        await _txComplete(tx);
    }
    _persistedMediaIds.delete(idStr);
    _persistedImageMap.delete(idStr);
    _persistedVideoMap.delete(idStr);
    _mediaBlobCache.delete(idStr);
}

export async function getAllMediaMap(kind = 'image') {
    const entries = await _readStoreEntries(STORE_MEDIA);
    const out = {};
    const conversions = [];
    for (const [k, rec] of entries) {
        if (!rec || !String(k).startsWith('media:')) continue;
        const id = rec.id || String(k).slice('media:'.length);
        const recKind = rec.kind || (String(rec.mime || '').startsWith('video/') ? 'video' : 'image');
        if (kind && recKind !== kind) continue;
        if (recKind === 'video') {
            out[id] = rec.blob || rec.rawDataUrl || '';
        } else if (rec.rawDataUrl) {
            out[id] = rec.rawDataUrl;
        } else if (rec.blob) {
            conversions.push(
                blobToDataUrl(rec.blob, rec.mime).then((dataUrl) => {
                    out[id] = dataUrl;
                }).catch(() => {})
            );
        }
    }
    if (conversions.length) await Promise.all(conversions);
    return out;
}

export async function loadWorkspace({ applyToState = true } = {}) {
    await openDb();
    let workspaceMeta = await getMeta('workspace');
    let migratedFromV1 = false;

    if (!workspaceMeta) {
        const hasV1 = await legacyLocalforageExists();
        if (hasV1) {
            const legacy = await readLegacyV1Bundle();
            if (legacy) {
                const res = await migrateV1ToV2(legacy);
                workspaceMeta = res.workspaceMeta;
                migratedFromV1 = res.migrated;
            }
        }
    }
    _workspaceMetaCache = workspaceMeta || null;

    const [projectEntries, mediaEntries, workersMeta, groupsMeta, moodpromptsMeta, settingsMeta] = await Promise.all([
        _readStoreEntries(STORE_PROJECTS),
        _readStoreEntries(STORE_MEDIA),
        getMeta('shared_workers'),
        getMeta('project_groups'),
        getMeta('moodprompts'),
        getMeta('settings'),
    ]);

    const rawBoards = projectEntries
        .filter(([k, v]) => String(k).startsWith('project:') && v && typeof v === 'object')
        .map(([, v]) => v);
    const order = Array.isArray(workspaceMeta?.boardOrder) ? workspaceMeta.boardOrder.map(String) : [];
    const rank = new Map();
    order.forEach((id, idx) => rank.set(id, idx));
    let loadedProjects = order.length > 0
        ? rawBoards.slice().sort((a, b) => {
            const ra = rank.has(String(a.id)) ? rank.get(String(a.id)) : Number.MAX_SAFE_INTEGER;
            const rb = rank.has(String(b.id)) ? rank.get(String(b.id)) : Number.MAX_SAFE_INTEGER;
            return ra - rb;
        })
        : rawBoards;

    const loadedImages = {};
    const loadedVideos = {};
    const loadedFiles = {};
    const imageConversions = [];

    if (applyToState) {
        _persistedBoardIds.clear();
        _writtenBoardSeq.clear();
        loadedProjects.forEach((b) => {
            const key = String(b.id);
            _persistedBoardIds.add(key);
            _writtenBoardSeq.set(key, _boardDirtySeq.get(key) || 0);
        });
        _persistedMediaIds.clear();
        _persistedImageMap.clear();
        _persistedVideoMap.clear();
        _persistedFileMap.clear();
        _mediaBlobCache.clear();
        for (const k of _mediaObjectUrlCache.keys()) {
            _revokeMediaObjectUrl(k);
        }
        for (const k of _fileObjectUrlCache.keys()) {
            _revokeFileObjectUrl(k);
        }
        clearAllLods();
        _persistedMoodpromptsOnce = Boolean(moodpromptsMeta);
    }

    for (const [k, rec] of mediaEntries) {
        if (!rec || !String(k).startsWith('media:')) continue;
        const id = rec.id || String(k).slice('media:'.length);
        if (applyToState) _persistedMediaIds.add(String(id));
        if (rec.kind === 'file') {
            const blob = rec.blob || null;
            if (blob) {
                const fileEntry = {
                    blob,
                    name: rec.name || 'attachment',
                    mime: rec.mime || blob.type || 'application/octet-stream',
                    size: Number(rec.bytes) || blob.size || 0,
                };
                loadedFiles[id] = fileEntry;
                if (applyToState) {
                    _persistedFileMap.set(String(id), fileEntry);
                    _mediaBlobCache.set(String(id), blob);
                }
            }
        } else if (rec.kind === 'video') {
            const val = rec.blob || rec.rawDataUrl;
            if (val != null) {
                loadedVideos[id] = val;
                if (applyToState) {
                    _persistedVideoMap.set(String(id), val);
                    if (rec.blob) _mediaBlobCache.set(String(id), rec.blob);
                }
            }
        } else {
            if (rec.rawDataUrl) {
                loadedImages[id] = rec.rawDataUrl;
                if (applyToState) _persistedImageMap.set(String(id), rec.rawDataUrl);
            } else if (rec.blob) {
                if (applyToState) _mediaBlobCache.set(String(id), rec.blob);
                if (applyToState && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                    _revokeMediaObjectUrl(id);
                    const objUrl = URL.createObjectURL(rec.blob);
                    _mediaObjectUrlCache.set(String(id), objUrl);
                    loadedImages[id] = objUrl;
                    _persistedImageMap.set(String(id), objUrl);
                } else {
                    imageConversions.push(
                        blobToDataUrl(rec.blob, rec.mime).then((dataUrl) => {
                            if (!dataUrl) return;
                            loadedImages[id] = dataUrl;
                            if (applyToState) _persistedImageMap.set(String(id), dataUrl);
                        }).catch(() => {})
                    );
                }
            }
        }
    }
    if (imageConversions.length > 0) {
        await Promise.all(imageConversions);
    }

    let loadedWorkers = Array.isArray(workersMeta)
        ? workersMeta.filter((name) => typeof name === 'string' && name.trim())
        : [];
    let loadedActiveTabId = workspaceMeta ? workspaceMeta.activeProjectId : null;
    let loadedProjectGroups = Array.isArray(groupsMeta)
        ? groupsMeta.filter((g) => g && typeof g === 'object').map((g) => normalizeProjectGroup(g))
        : [];
    let loadedMoodprompts = normalizeMoodpromptsStore(moodpromptsMeta);

    let recoveredFromPendingSnapshot = false;
    if (applyToState) {
        let rawPendingSnapshot = null;
        try {
            if (typeof localStorage !== 'undefined') {
                rawPendingSnapshot = localStorage.getItem(PENDING_AUTOSAVE_KEY);
            }
        } catch {
            rawPendingSnapshot = null;
        }
        if (rawPendingSnapshot) {
            try {
                const snapshot = JSON.parse(rawPendingSnapshot);
                const hasValidSnapTs = typeof snapshot?.savedAt === 'number' && Number.isFinite(snapshot.savedAt);
                const snapSavedAt = hasValidSnapTs ? snapshot.savedAt : 0;
                const maxIdbModified = loadedProjects.reduce((max, p) => {
                    const ts = Number(p?.data?._localModified) || 0;
                    return ts > max ? ts : max;
                }, 0);
                const projectsAreFresh = !maxIdbModified || (snapSavedAt > 0 && snapSavedAt >= maxIdbModified);
                let recoveredAny = false;
                if (snapshot && typeof snapshot === 'object') {
                    if (projectsAreFresh) {
                        if (snapshot.activeOnly && snapshot.project && typeof snapshot.project === 'object') {
                            const nextList = loadedProjects.slice();
                            const existingIdx = nextList.findIndex((p) => p && p.id === snapshot.project.id);
                            if (existingIdx >= 0) nextList[existingIdx] = snapshot.project;
                            else nextList.push(snapshot.project);
                            loadedProjects = nextList;
                            if (snapshot.activeProjectId != null) loadedActiveTabId = snapshot.activeProjectId;
                            else if (snapshot.project.id != null) loadedActiveTabId = snapshot.project.id;
                            if (Array.isArray(snapshot.workers)) {
                                loadedWorkers = snapshot.workers.filter((name) => typeof name === 'string' && name.trim());
                            }
                            if (Array.isArray(snapshot.projectGroups)) {
                                loadedProjectGroups = snapshot.projectGroups.filter((g) => g && typeof g === 'object').map((g) => normalizeProjectGroup(g));
                                markMetaDirty('project_groups');
                            }
                            markBoardDirty(snapshot.project.id);
                            recoveredAny = true;
                        } else if (Array.isArray(snapshot.projects) && snapshot.projects.length > 0) {
                            loadedProjects = snapshot.projects;
                            if (snapshot.activeProjectId != null) loadedActiveTabId = snapshot.activeProjectId;
                            if (Array.isArray(snapshot.workers)) {
                                loadedWorkers = snapshot.workers.filter((name) => typeof name === 'string' && name.trim());
                            }
                            if (Array.isArray(snapshot.projectGroups)) {
                                loadedProjectGroups = snapshot.projectGroups.filter((g) => g && typeof g === 'object').map((g) => normalizeProjectGroup(g));
                                markMetaDirty('project_groups');
                            }
                            loadedProjects.forEach((p) => { if (p && p.id != null) markBoardDirty(p.id); });
                            recoveredAny = true;
                        } else if (Array.isArray(snapshot.projectGroups) && snapshot.projectGroups.length > 0 && loadedProjectGroups.length === 0) {
                            loadedProjectGroups = snapshot.projectGroups.filter((g) => g && typeof g === 'object').map((g) => normalizeProjectGroup(g));
                            markMetaDirty('project_groups');
                            recoveredAny = true;
                        }
                    }
                    const hasSnapMoodprompts = Boolean(
                        snapshot.moodprompts
                        && typeof snapshot.moodprompts === 'object'
                        && !Array.isArray(snapshot.moodprompts)
                    );
                    const moodpromptsIdbUpdatedAt = Number(loadedMoodprompts?.updatedAt) || 0;
                    const moodpromptsIsFresh = hasValidSnapTs && snapSavedAt >= moodpromptsIdbUpdatedAt;
                    if (hasSnapMoodprompts && moodpromptsIsFresh) {
                        loadedMoodprompts = normalizeMoodpromptsStore(snapshot.moodprompts);
                        const hasRecoveredMpContent = Boolean(
                            loadedMoodprompts.prompts.length > 0
                            || Object.keys(loadedMoodprompts.variables || {}).length > 0
                            || loadedMoodprompts.customProviders.length > 0
                            || Object.keys(loadedMoodprompts.deletedPrompts || {}).length > 0
                            || Object.keys(loadedMoodprompts.deletedCustomProviders || {}).length > 0
                            || loadedMoodprompts._cloudDirty === true
                        );
                        if (!loadedMoodprompts.updatedAt && snapSavedAt > 0 && hasRecoveredMpContent) {
                            loadedMoodprompts.updatedAt = snapSavedAt;
                        }
                        markMetaDirty('moodprompts');
                        recoveredAny = true;
                    }
                    if (recoveredAny) {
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
    }

    if (applyToState) {
        state.globalImageCache = loadedImages;
        state.globalVideoCache = loadedVideos;
        state.globalFileCache = loadedFiles;
        state.sharedWorkers = loadedWorkers;
        state.projectGroups = loadedProjectGroups;
        state.moodpromptsStore = loadedMoodprompts;
        _lastSavedImageCacheSig = getCacheSignature(state.globalImageCache);
        _lastSavedVideoCacheSig = getCacheSignature(state.globalVideoCache);
    }

    return {
        projects: loadedProjects,
        activeProjectId: loadedActiveTabId,
        imageCache: loadedImages,
        videoCache: loadedVideos,
        fileCache: loadedFiles,
        sharedWorkers: loadedWorkers,
        projectGroups: loadedProjectGroups,
        moodprompts: loadedMoodprompts,
        settings: settingsMeta || null,
        migratedFromV1,
        recoveredFromPendingSnapshot,
    };
}

function _scanCanvasItemsMedia(arr, usedImages, usedVideos, usedFiles) {
    if (!Array.isArray(arr)) return;
    for (const it of arr) {
        if (!it || typeof it !== 'object') continue;
        if (it.type === 'image' && it.imageId) usedImages.add(it.imageId);
        else if (it.type === 'video' && it.videoId) usedVideos.add(it.videoId);
        else if ((it.type === 'pdf' || it.type === 'audio') && it.fileId && usedFiles) usedFiles.add(it.fileId);
        else if (it.type === 'grid' && it.cells && typeof it.cells === 'object') {
            for (const cell of Object.values(it.cells)) {
                if (cell && cell.imageId) usedImages.add(cell.imageId);
            }
        } else if (it.type === 'group' && Array.isArray(it.items)) {
            _scanCanvasItemsMedia(it.items, usedImages, usedVideos, usedFiles);
        }
    }
}

const _SNAP_IMAGE_ID_RE = /"(?:imageId|image1Id|image2Id|image1|image2|image|attachment)"\s*:\s*"([^"\\]+)"/g;
const _SNAP_VIDEO_ID_RE = /"videoId"\s*:\s*"([^"\\]+)"/g;
const _SNAP_FILE_ID_RE = /"fileId"\s*:\s*"([^"\\]+)"/g;

function _scanSnapshotStringMedia(snap, usedImages, usedVideos, usedFiles) {
    if (typeof snap !== 'string' || !snap) return;
    _SNAP_IMAGE_ID_RE.lastIndex = 0;
    let m;
    while ((m = _SNAP_IMAGE_ID_RE.exec(snap)) !== null) {
        const val = m[1];
        if (val && !val.startsWith('data:')) usedImages.add(val);
    }
    _SNAP_VIDEO_ID_RE.lastIndex = 0;
    while ((m = _SNAP_VIDEO_ID_RE.exec(snap)) !== null) {
        const val = m[1];
        if (val && !val.startsWith('data:')) usedVideos.add(val);
    }
    if (usedFiles) {
        _SNAP_FILE_ID_RE.lastIndex = 0;
        while ((m = _SNAP_FILE_ID_RE.exec(snap)) !== null) {
            const val = m[1];
            if (val && !val.startsWith('data:')) usedFiles.add(val);
        }
    }
}

export function collectLiveMediaIds() {
    const usedImages = new Set();
    const usedVideos = new Set();
    const usedFiles = new Set();

    const _addPromptMediaRef = (val) => {
        if (typeof val === 'string' && val && !val.startsWith('data:')) {
            usedImages.add(val);
        }
    };
    const _scanPromptListMedia = (prompts) => {
        if (!Array.isArray(prompts)) return;
        for (const pr of prompts) {
            if (!pr || typeof pr !== 'object') continue;
            _addPromptMediaRef(pr.image1Id);
            _addPromptMediaRef(pr.image2Id);
            _addPromptMediaRef(pr.image1);
            _addPromptMediaRef(pr.image2);
        }
    };

    for (const p of (state.projects || [])) {
        if (!p || !p.data) continue;
        if (p.type === 'moodinfinite') {
            _scanCanvasItemsMedia(p.id === state.activeProjectId ? state.items : p.data.items, usedImages, usedVideos, usedFiles);
            if (Array.isArray(p.data.snapshots)) {
                for (const bSnap of p.data.snapshots) {
                    if (bSnap && Array.isArray(bSnap.items)) {
                        _scanCanvasItemsMedia(bSnap.items, usedImages, usedVideos, usedFiles);
                    }
                }
            }
            if (Array.isArray(p.data.historyStack)) {
                for (const snap of p.data.historyStack) {
                    _scanSnapshotStringMedia(snap, usedImages, usedVideos, usedFiles);
                }
            }
        } else if (p.type === 'storyflow' && Array.isArray(p.data.frames)) {
            for (const frame of p.data.frames) {
                if (frame && typeof frame.image === 'string' && frame.image && !frame.image.startsWith('data:')) {
                    usedImages.add(frame.image);
                }
                if (frame && typeof frame.imageId === 'string' && frame.imageId && !frame.imageId.startsWith('data:')) {
                    usedImages.add(frame.imageId);
                }
            }
        } else if (p.type === 'moodgantt' && Array.isArray(p.data.groups)) {
            for (const g of p.data.groups) {
                for (const task of (g?.tasks || [])) {
                    if (task && typeof task.attachment === 'string' && task.attachment && !task.attachment.startsWith('data:')) {
                        usedImages.add(task.attachment);
                    }
                }
            }
        } else if (p.type === 'moodprompt' && Array.isArray(p.data.prompts)) {
            _scanPromptListMedia(p.data.prompts);
        }
    }

    if (state.moodpromptsStore && Array.isArray(state.moodpromptsStore.prompts)) {
        _scanPromptListMedia(state.moodpromptsStore.prompts);
    }

    if (typeof window !== 'undefined' && window.MoodpromptsManager && typeof window.MoodpromptsManager.getReferencedImageIds === 'function') {
        try {
            const extra = window.MoodpromptsManager.getReferencedImageIds();
            if (extra && typeof extra[Symbol.iterator] === 'function') {
                for (const id of extra) {
                    _addPromptMediaRef(id);
                }
            }
        } catch (_) {}
    }

    if (typeof _historySnapshotCollector === 'function') {
        try {
            const snaps = _historySnapshotCollector();
            if (snaps && typeof snaps[Symbol.iterator] === 'function') {
                for (const snap of snaps) {
                    _scanSnapshotStringMedia(snap, usedImages, usedVideos, usedFiles);
                }
            }
        } catch (_) {}
    }

    return { usedImages, usedVideos, usedFiles };
}

export function pruneUnusedMediaCaches({ deleteFromDb = true } = {}) {
    if (isShareReadOnly()) {
        return Promise.resolve({ removedImages: [], removedVideos: [], removedFiles: [], removedDbKeys: [] });
    }
    const { usedImages, usedVideos, usedFiles } = collectLiveMediaIds();
    const removedImages = [];
    const removedVideos = [];
    const removedFiles = [];

    for (const id of Object.keys(state.globalImageCache)) {
        if (!usedImages.has(id)) {
            delete state.globalImageCache[id];
            if (state._webpBlobCache) delete state._webpBlobCache[id];
            _persistedImageMap.delete(id);
            _mediaBlobCache.delete(id);
            _revokeMediaObjectUrl(id);
            evictImageLods(id);
            _mediaCacheDirty.image = true;
            removedImages.push(id);
        }
    }
    for (const id of Object.keys(state.globalVideoCache)) {
        if (!usedVideos.has(id)) {
            delete state.globalVideoCache[id];
            _persistedVideoMap.delete(id);
            _mediaBlobCache.delete(id);
            _mediaCacheDirty.video = true;
            removedVideos.push(id);
        }
    }
    for (const id of Object.keys(state.globalFileCache || {})) {
        if (!usedFiles.has(id)) {
            delete state.globalFileCache[id];
            _persistedFileMap.delete(id);
            _mediaBlobCache.delete(id);
            _revokeFileObjectUrl(id);
            _mediaCacheDirty.file = true;
            removedFiles.push(id);
        }
    }

    if (!deleteFromDb) {
        return Promise.resolve({ removedImages, removedVideos, removedFiles, removedDbKeys: [] });
    }

    return (async () => {
        const removedDbKeys = [];
        try {
            const db = await openDb();
            if (!db) {
                for (const key of Array.from(_memoryStores[STORE_MEDIA].keys())) {
                    const id = String(key).startsWith('media:') ? String(key).slice('media:'.length) : String(key);
                    if (!usedImages.has(id) && !usedVideos.has(id) && !usedFiles.has(id)) {
                        _memoryStores[STORE_MEDIA].delete(key);
                        _persistedMediaIds.delete(id);
                        removedDbKeys.push(key);
                    }
                }
                return { removedImages, removedVideos, removedFiles, removedDbKeys };
            }
            const readTx = db.transaction(STORE_MEDIA, 'readonly');
            const keys = await _reqToPromise(readTx.objectStore(STORE_MEDIA).getAllKeys());
            await _txComplete(readTx);
            const orphanKeys = keys.filter((k) => {
                const s = String(k);
                const id = s.startsWith('media:') ? s.slice('media:'.length) : s;
                return !usedImages.has(id) && !usedVideos.has(id) && !usedFiles.has(id);
            });
            if (orphanKeys.length > 0) {
                const delTx = db.transaction(STORE_MEDIA, 'readwrite');
                const store = delTx.objectStore(STORE_MEDIA);
                orphanKeys.forEach((k) => {
                    store.delete(k);
                    const id = String(k).startsWith('media:') ? String(k).slice('media:'.length) : String(k);
                    _persistedMediaIds.delete(id);
                    removedDbKeys.push(k);
                });
                await _txComplete(delTx);
            }
        } catch (err) {
            console.warn('pruneUnusedMediaCaches DB cleanup failed', err);
        }
        return { removedImages, removedVideos, removedFiles, removedDbKeys };
    })();
}

export function scheduleOrphanMediaPrune() {
    if (isShareReadOnly() || _pruneHandle !== null) return;
    const exec = () => {
        _pruneHandle = null;
        _pruneIsIdleCallback = false;
        void pruneUnusedMediaCaches({ deleteFromDb: true });
    };
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        _pruneIsIdleCallback = true;
        _pruneHandle = window.requestIdleCallback(exec, { timeout: 5000 });
    } else {
        _pruneIsIdleCallback = false;
        _pruneHandle = setTimeout(exec, 250);
    }
}

export async function saveWorkspace(opts = {}) {
    if (isShareReadOnly()) return;
    const targetProjects = Array.isArray(opts.projects) ? opts.projects : state.projects;
    const targetActiveId = opts.activeProjectId !== undefined ? opts.activeProjectId : state.activeProjectId;
    const targetImgCache = opts.globalImageCache || state.globalImageCache || {};
    const targetVidCache = opts.globalVideoCache || state.globalVideoCache || {};
    const targetWorkers = Array.isArray(opts.sharedWorkers) ? opts.sharedWorkers : getSharedWorkers();
    const targetGroups = Array.isArray(opts.projectGroups) ? opts.projectGroups : state.projectGroups;
    const forceAllBoards = Boolean(opts.forceAllBoards);
    const metaOnly = Boolean(opts.metaOnly);
    const shouldWriteMoodprompts = Boolean(
        opts.moodprompts !== undefined
        || forceAllBoards
        || metaOnly
        || _dirtyMetaKeys.has('moodprompts')
        || !_persistedMoodpromptsOnce
    );
    const targetMoodprompts = shouldWriteMoodprompts
        ? _cloneMoodpromptsForStorage(opts.moodprompts || state.moodpromptsStore)
        : null;

    const now = Date.now();
    const currentIdSet = new Set();
    const boardsToWrite = [];
    const capturedBoardSeqs = new Map();

    for (const p of targetProjects) {
        if (!p || p.id == null) continue;
        const idStr = String(p.id);
        currentIdSet.add(idStr);
        const dirtySeq = _boardDirtySeq.get(idStr) || 0;
        const writtenSeq = _writtenBoardSeq.get(idStr);
        const isDirty = forceAllBoards
            || (!metaOnly && p.id === targetActiveId)
            || !_persistedBoardIds.has(idStr)
            || dirtySeq !== writtenSeq
            || Boolean(p.data && p.data._isDirty);

        if (isDirty) {
            boardsToWrite.push(p);
            capturedBoardSeqs.set(idStr, dirtySeq);
        }
    }

    const removedBoardIds = [..._persistedBoardIds].filter((idStr) => !currentIdSet.has(idStr));

    // Pre-compute ALL serialized clones & media Blobs BEFORE opening IDB transaction
    const projectRecords = boardsToWrite.map((b) => {
        if (b.data && b.data._isDirty) b.data._isDirty = false;
        return {
            boardId: b.id,
            idStr: String(b.id),
            key: 'project:' + String(b.id),
            value: serializeBoardForStorage(b),
        };
    });

    const mediaRecordsToPut = [];
    const newPersistedImages = new Map();
    const newPersistedVideos = new Map();
    const pendingBlobFetches = [];

    for (const [id, val] of Object.entries(targetImgCache)) {
        if (typeof val !== 'string' || !val) continue;
        const sid = String(id);
        if (_persistedImageMap.get(id) !== val || !_persistedMediaIds.has(sid)) {
            const cachedBlob = _mediaBlobCache.get(sid);
            if (cachedBlob && typeof Blob !== 'undefined' && cachedBlob instanceof Blob) {
                const rec = dataUrlToMediaRecord(sid, cachedBlob, 'image', now);
                mediaRecordsToPut.push({ id: sid, key: 'media:' + sid, rec });
                newPersistedImages.set(sid, val);
            } else if (val.trim().toLowerCase().startsWith('blob:') && typeof fetch === 'function') {
                pendingBlobFetches.push(
                    fetch(val.trim()).then((r) => r.blob()).then((blob) => {
                        _mediaBlobCache.set(sid, blob);
                        const rec = dataUrlToMediaRecord(sid, blob, 'image', now);
                        mediaRecordsToPut.push({ id: sid, key: 'media:' + sid, rec });
                        newPersistedImages.set(sid, val);
                    }).catch(() => {})
                );
            } else {
                const rec = dataUrlToMediaRecord(sid, val, 'image', now);
                mediaRecordsToPut.push({ id: sid, key: 'media:' + sid, rec });
                newPersistedImages.set(sid, val);
            }
        }
    }
    if (pendingBlobFetches.length > 0) {
        await Promise.all(pendingBlobFetches);
    }

    for (const [id, val] of Object.entries(targetVidCache)) {
        if (val == null) continue;
        if (_persistedVideoMap.get(id) !== val || !_persistedMediaIds.has(String(id))) {
            const rec = dataUrlToMediaRecord(id, val, 'video', now);
            mediaRecordsToPut.push({ id: String(id), key: 'media:' + String(id), rec });
            newPersistedVideos.set(String(id), val);
        }
    }

    const targetFileCache = opts.fileCache || state.globalFileCache || {};
    const newPersistedFiles = new Map();
    for (const [id, entry] of Object.entries(targetFileCache)) {
        if (!entry) continue;
        const sid = String(id);
        const blob = entry.blob || (typeof Blob !== 'undefined' && entry instanceof Blob ? entry : null);
        if (!blob) continue;
        if (_persistedFileMap.get(sid) !== entry || !_persistedMediaIds.has(sid)) {
            const rec = fileEntryToMediaRecord(sid, entry, now);
            mediaRecordsToPut.push({ id: sid, key: 'media:' + sid, rec });
            newPersistedFiles.set(sid, entry);
        }
    }

    const workspaceMeta = {
        schemaVersion: 2,
        activeProjectId: targetActiveId ?? null,
        boardOrder: targetProjects.filter((p) => p && p.id != null).map((p) => p.id),
        migratedFromV1: Boolean(_workspaceMetaCache?.migratedFromV1),
        migratedAt: _workspaceMetaCache?.migratedAt ?? null,
        updatedAt: now,
    };

    const db = await openDb();
    if (!db) {
        for (const rec of projectRecords) _memoryStores[STORE_PROJECTS].set(rec.key, rec.value);
        for (const rmId of removedBoardIds) _memoryStores[STORE_PROJECTS].delete('project:' + rmId);
        for (const m of mediaRecordsToPut) _memoryStores[STORE_MEDIA].set(m.key, m.rec);
        _memoryStores[STORE_META].set('workspace', workspaceMeta);
        _memoryStores[STORE_META].set('shared_workers', targetWorkers);
        _memoryStores[STORE_META].set('project_groups', targetGroups || []);
        if (shouldWriteMoodprompts) _memoryStores[STORE_META].set('moodprompts', targetMoodprompts);
    } else {
        const tx = db.transaction([STORE_META, STORE_PROJECTS, STORE_MEDIA], 'readwrite');
        const metaStore = tx.objectStore(STORE_META);
        const projectsStore = tx.objectStore(STORE_PROJECTS);
        const mediaStore = tx.objectStore(STORE_MEDIA);

        for (const rec of projectRecords) {
            projectsStore.put(rec.value, rec.key);
        }
        for (const rmId of removedBoardIds) {
            projectsStore.delete('project:' + rmId);
        }
        for (const m of mediaRecordsToPut) {
            mediaStore.put(m.rec, m.key);
        }
        metaStore.put(workspaceMeta, 'workspace');
        metaStore.put(targetWorkers, 'shared_workers');
        if (targetGroups) metaStore.put(targetGroups, 'project_groups');
        if (shouldWriteMoodprompts) metaStore.put(targetMoodprompts, 'moodprompts');

        await _txComplete(tx);
    }

    if (shouldWriteMoodprompts) _persistedMoodpromptsOnce = true;

    _workspaceMetaCache = workspaceMeta;
    for (const rec of projectRecords) {
        _persistedBoardIds.add(rec.idStr);
        _writtenBoardSeq.set(rec.idStr, capturedBoardSeqs.get(rec.idStr) ?? (_boardDirtySeq.get(rec.idStr) || 0));
    }
    for (const rmId of removedBoardIds) {
        _persistedBoardIds.delete(rmId);
        _boardDirtySeq.delete(rmId);
        _writtenBoardSeq.delete(rmId);
    }
    for (const m of mediaRecordsToPut) {
        _persistedMediaIds.add(m.id);
        if (m.rec.blob) _mediaBlobCache.set(m.id, m.rec.blob);
    }
    for (const [id, val] of newPersistedImages.entries()) _persistedImageMap.set(id, val);
    for (const [id, val] of newPersistedVideos.entries()) _persistedVideoMap.set(id, val);
    for (const [id, val] of newPersistedFiles.entries()) _persistedFileMap.set(id, val);

    _dirtyMetaKeys.clear();
    _mediaCacheDirty.image = false;
    _mediaCacheDirty.video = false;
    _mediaCacheDirty.file = false;
    _lastSavedImageCacheSig = getCacheSignature(targetImgCache);
    _lastSavedVideoCacheSig = getCacheSignature(targetVidCache);
    _lastWriteBoardIds = projectRecords.map((r) => r.boardId);
    _completedSaveCount++;

    if (_completedSaveCount % 5 === 0) {
        scheduleOrphanMediaPrune();
    }
}

export function saveToBrowser(opts = {}) {
    if (isShareReadOnly()) return Promise.resolve();
    const metaOnly = Boolean(opts && opts.metaOnly);
    clearTimeout(autoSaveTimeout);
    autoSaveTimeout = null;
    _hasPendingAutoSave = true;
    const saveSeq = ++_pendingAutosaveSeq;

    if (metaOnly) {
        markMetaDirty('moodprompts');
    } else {
        _pendingBoardChanges = false;
        if (state.activeProjectId != null) {
            const currentProject = state.projects.find((p) => p.id === state.activeProjectId);
            if (currentProject) {
                if (!currentProject.data) currentProject.data = {};
                currentProject.data._localModified = Date.now();
                if (currentProject.type === 'moodinfinite') {
                    currentProject.data.items = state.items;
                    currentProject.data.cameraOffset = state.cameraOffset;
                    currentProject.data.cameraZoom = state.cameraZoom;
                }
                markBoardDirty(currentProject.id);
                if (currentProject.groupId) {
                    const grp = Array.isArray(state.projectGroups)
                        ? state.projectGroups.find((g) => g && String(g.id) === String(currentProject.groupId))
                        : null;
                    if (grp) grp._bundleDirty = true;
                }
            }
        }
    }

    return saveWorkspace({ metaOnly }).then(() => {
        if (_pendingAutosaveSeq === saveSeq && autoSaveTimeout === null) {
            _hasPendingAutoSave = false;
            _pendingBoardChanges = false;
            try {
                if (typeof localStorage !== 'undefined') {
                    localStorage.removeItem(PENDING_AUTOSAVE_KEY);
                }
            } catch {
                // ignore storage errors
            }
        }
    }).catch((err) => {
        console.error('saveToBrowser IndexedDB write failed', err);
        showToast('Failed to save locally (storage full or unavailable).', 'error');
    });
}

export function saveMoodpromptsStore(immediate = false, opts = {}) {
    if (isShareReadOnly()) return Promise.resolve();
    if (!state.moodpromptsStore || typeof state.moodpromptsStore !== 'object' || Array.isArray(state.moodpromptsStore)) {
        state.moodpromptsStore = createDefaultMoodpromptsStore();
    }
    const { uiOnly = false, fromCloudSync = false } = (opts && typeof opts === 'object') ? opts : {};
    const now = Date.now();
    state.moodpromptsStore.schemaVersion = 2;
    if (!uiOnly && !fromCloudSync) {
        state.moodpromptsStore.updatedAt = now;
        state.moodpromptsStore._cloudDirty = true;
    }
    markMetaDirty('moodprompts');
    const workersList = getSharedWorkers();
    const snapSeq = ++_pendingAutosaveSeq;
    _hasPendingAutoSave = true;
    const persistPromise = immediate
        ? (() => {
            clearTimeout(autoSaveTimeout);
            autoSaveTimeout = null;
            const flushMetaOnly = !_pendingBoardChanges;
            _writePendingAutosaveSnapshot(snapSeq, workersList, now, { metaOnly: flushMetaOnly });
            return saveToBrowser({ metaOnly: flushMetaOnly });
        })()
        : (() => {
            _writePendingAutosaveSnapshot(snapSeq, workersList, now, { metaOnly: true });
            scheduleAutoSave({ metaOnly: true });
            return Promise.resolve();
        })();
    if (!uiOnly && !fromCloudSync && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('moodprompts:content-changed', { detail: { updatedAt: now } }));
    }
    return persistPromise;
}

export function getStats() {
    return {
        dbName: DB_NAME,
        projectCount: _persistedBoardIds.size,
        mediaCount: _persistedMediaIds.size,
        saveCount: _completedSaveCount,
        lastWriteBoardIds: _lastWriteBoardIds.slice(),
    };
}

export async function seedWorkspaceForTest({
    projects = [],
    activeProjectId = null,
    imageCache = {},
    videoCache = {},
    fileCache = {},
    workers = [],
    projectGroups = [],
    moodprompts = createDefaultMoodpromptsStore(),
} = {}) {
    const now = Date.now();
    const cleanProjects = (Array.isArray(projects) ? projects : []).map((p) => serializeBoardForStorage(p));
    const cleanMoodprompts = _cloneMoodpromptsForStorage(moodprompts);
    const mediaRecords = [];
    for (const [id, val] of Object.entries(imageCache || {})) {
        if (typeof val === 'string' && val) mediaRecords.push(dataUrlToMediaRecord(id, val, 'image', now));
    }
    for (const [id, val] of Object.entries(videoCache || {})) {
        if (val != null) mediaRecords.push(dataUrlToMediaRecord(id, val, 'video', now));
    }
    for (const [id, val] of Object.entries(fileCache || {})) {
        if (val) mediaRecords.push(fileEntryToMediaRecord(id, val, now));
    }
    const workspaceMeta = {
        schemaVersion: 2,
        activeProjectId: activeProjectId ?? (cleanProjects[0]?.id ?? null),
        boardOrder: cleanProjects.map((p) => p.id),
        migratedFromV1: false,
        migratedAt: null,
        updatedAt: now,
    };

    const db = await openDb();
    if (!db) {
        _memoryStores[STORE_PROJECTS].clear();
        _memoryStores[STORE_MEDIA].clear();
        cleanProjects.forEach((b) => _memoryStores[STORE_PROJECTS].set('project:' + String(b.id), b));
        mediaRecords.forEach((m) => _memoryStores[STORE_MEDIA].set('media:' + String(m.id), m));
        _memoryStores[STORE_META].set('workspace', workspaceMeta);
        _memoryStores[STORE_META].set('shared_workers', Array.isArray(workers) ? workers : []);
        _memoryStores[STORE_META].set('project_groups', projectGroups);
        _memoryStores[STORE_META].set('moodprompts', cleanMoodprompts);
    } else {
        const tx = db.transaction([STORE_META, STORE_PROJECTS, STORE_MEDIA], 'readwrite');
        const metaStore = tx.objectStore(STORE_META);
        const projectsStore = tx.objectStore(STORE_PROJECTS);
        const mediaStore = tx.objectStore(STORE_MEDIA);
        projectsStore.clear();
        mediaStore.clear();
        cleanProjects.forEach((b) => projectsStore.put(b, 'project:' + String(b.id)));
        mediaRecords.forEach((m) => mediaStore.put(m, 'media:' + String(m.id)));
        metaStore.put(workspaceMeta, 'workspace');
        metaStore.put(Array.isArray(workers) ? workers : [], 'shared_workers');
        metaStore.put(projectGroups, 'project_groups');
        metaStore.put(cleanMoodprompts, 'moodprompts');
        await _txComplete(tx);
    }

    _workspaceMetaCache = workspaceMeta;
    _persistedBoardIds.clear();
    _writtenBoardSeq.clear();
    cleanProjects.forEach((b) => {
        const key = String(b.id);
        _persistedBoardIds.add(key);
        _writtenBoardSeq.set(key, _boardDirtySeq.get(key) || 0);
    });
    _persistedMediaIds.clear();
    mediaRecords.forEach((m) => _persistedMediaIds.add(String(m.id)));
}

export function saveSettings() {
    try {
        if (typeof localStorage === 'undefined') return;
        const savedSettings = localStorage.getItem('moodinfinite-settings');
        let settings = {};
        try {
            if (savedSettings) settings = JSON.parse(savedSettings);
        } catch (_) {}
        delete settings.baseStyle;
        delete settings.showUiBlur;
        Object.assign(settings, {
            showGrid: state.showGrid,
            snapToGrid: state.snapToGrid,
            showDropShadow: state.showDropShadow,
            showNotifications: state.showNotifications,
            minimapCollapsed: Boolean(state.minimapCollapsed),
            gridSize: state.gridSize,
            gridOpacity: state.gridOpacity,
            customFonts: Array.isArray(state.customFonts) ? state.customFonts : [],
        });
        localStorage.setItem('moodinfinite-settings', JSON.stringify(settings));
        void setMeta('settings', settings).catch(() => {});
    } catch (error) {
        console.error('Could not save settings to localStorage:', error);
    }
}

export function loadSettings() {
    try {
        if (typeof localStorage === 'undefined') return;
        const savedSettings = localStorage.getItem('moodinfinite-settings');
        if (savedSettings) {
            const settings = JSON.parse(savedSettings);
            state.showGrid = settings.showGrid ?? state.showGrid;
            state.snapToGrid = settings.snapToGrid ?? state.snapToGrid;
            state.showDropShadow = settings.showDropShadow ?? state.showDropShadow;
            state.showNotifications = settings.showNotifications ?? state.showNotifications;
            state.minimapCollapsed = Boolean(settings.minimapCollapsed ?? state.minimapCollapsed);
            state.gridSize = settings.gridSize ?? state.gridSize;
            state.gridOpacity = settings.gridOpacity ?? state.gridOpacity;
            if (Array.isArray(settings.customFonts)) state.customFonts = settings.customFonts;
            state.defaultCanvasBg = settings.defaultCanvasBg ?? state.defaultCanvasBg;
            state.defaultAccent = settings.defaultAccent ?? state.defaultAccent;
            state.defaultGridColor = settings.defaultGridColor ?? state.defaultGridColor;
            state.canvasBackgroundColor = state.defaultCanvasBg;
            state.accentColor = state.defaultAccent;
            state.gridColor = state.defaultGridColor;
        }
    } catch (error) {
        console.error('Could not load settings from localStorage:', error);
    }
}

export function saveDefaultTheme() {
    state.defaultCanvasBg = state.canvasBackgroundColor;
    state.defaultAccent = state.accentColor;
    state.defaultGridColor = state.gridColor;
    try {
        if (typeof localStorage !== 'undefined') {
            const savedSettings = localStorage.getItem('moodinfinite-settings');
            let settings = {};
            try {
                if (savedSettings) settings = JSON.parse(savedSettings);
            } catch (_) {}
            settings.defaultCanvasBg = state.defaultCanvasBg;
            settings.defaultAccent = state.defaultAccent;
            settings.defaultGridColor = state.defaultGridColor;
            localStorage.setItem('moodinfinite-settings', JSON.stringify(settings));
        }
    } catch (_) {}
    showToast('Current theme set as default for new boards.');
}

export function applySettingsToUI() {
    if (dom.showGridToggle) dom.showGridToggle.checked = state.showGrid;
    if (dom.snapGridToggle) dom.snapGridToggle.checked = state.snapToGrid;
    if (dom.dropShadowToggle) dom.dropShadowToggle.checked = state.showDropShadow;
    if (dom.showNotificationsToggle) dom.showNotificationsToggle.checked = state.showNotifications;
    if (dom.gridSizeSlider) dom.gridSizeSlider.value = state.gridSize;
    if (dom.gridSizeValue) dom.gridSizeValue.textContent = `${state.gridSize}px`;
    if (dom.gridOpacitySlider) dom.gridOpacitySlider.value = state.gridOpacity;
    if (dom.gridOpacityValue) dom.gridOpacityValue.textContent = `${Math.round(state.gridOpacity * 100)}%`;
    callHook('updateUIColors');
}

export function ensureImageInCache(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string') return null;
    const trimmed = dataUrl.trim();
    if (!trimmed) return null;
    if (Object.prototype.hasOwnProperty.call(state.globalImageCache, trimmed) && state.globalImageCache[trimmed]) {
        return trimmed;
    }
    const existingId = Object.keys(state.globalImageCache).find((k) => state.globalImageCache[k] === trimmed);
    if (existingId) return existingId;
    const id = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
    state.globalImageCache[id] = trimmed;
    markMediaCacheDirty('image');
    return id;
}

export function handleImageFile(file, callback) {
    if (file && file.type && file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = (e) => callback(e.target.result);
        reader.readAsDataURL(file);
    }
}

export function _detectImageMimeFromPath(path) {
    const lower = String(path || '').toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.avif')) return 'image/avif';
    if (lower.endsWith('.bmp')) return 'image/bmp';
    if (lower.endsWith('.svg')) return 'image/svg+xml';
    return 'image/webp';
}

export function _stripSyncMetadata(dataObj) {
    if (!dataObj || typeof dataObj !== 'object') return;
    delete dataObj.globalImageCache;
    delete dataObj.globalVideoCache;
    delete dataObj.globalFileCache;
    delete dataObj._cloudFileId;
    delete dataObj._cloudFileName;
    delete dataObj._cloudModifiedTime;
    delete dataObj._cloudVersion;
    delete dataObj._cloudSaved;
    delete dataObj._cloudSavedAt;
    delete dataObj._cloudAccountEmail;
    delete dataObj._cloudDirty;
    delete dataObj._cloudSynced;
    delete dataObj._cloudBundleFileId;
    delete dataObj._cloudBundleFileName;
    delete dataObj._cloudBundleModifiedTime;
    delete dataObj._cloudBundleVersion;
    delete dataObj._cloudBundleSaved;
    delete dataObj._shareBundleId;
    delete dataObj._bundleDirty;
    delete dataObj._localModified;
    delete dataObj._isDirty;
    delete dataObj._needsMergeOrReload;
    delete dataObj._shareId;
}

export const MoodStorage = {
    DB_NAME,
    DB_VERSION,
    STORE_META,
    STORE_PROJECTS,
    STORE_MEDIA,
    openDb,
    loadWorkspace,
    saveWorkspace,
    markBoardDirty,
    markMetaDirty,
    markMediaCacheDirty,
    scheduleAutoSave,
    flushPendingAutoSave,
    saveToBrowser,
    saveMoodpromptsStore,
    getAllProjects,
    getProject,
    putProjectRecord,
    deleteProjectRecord,
    getMedia,
    putMedia,
    deleteMedia,
    getAllMediaMap,
    getMediaBlob,
    registerImageBlob,
    resolveImageDataUrl,
    registerFileBlob,
    getFileBlob,
    getFileMeta,
    getFileObjectUrl,
    getMeta,
    setMeta,
    pruneUnusedMediaCaches,
    scheduleOrphanMediaPrune,
    getStats,
    seedWorkspaceForTest,
};
