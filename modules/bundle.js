// Layer 2 (Rank R22): .mood ZIP Bundle Export/Import, Lossless GIF/SVG Preservation & Share Cloning
// Imports only ./state.js (R10), ./ui-modals.js (R11), ./storage.js (R12), ./history.js (R13), ./projects.js (R20).

import { t } from './i18n.js';
import {
    state,
    dom,
    callHook,
    isShareReadOnly,
    _isSafeInlineImageDataUrl,
    _isSafeImageRenderSrc,
    _isSafeInlineVideoDataUrl,
    getSharedWorkers,
    stripGenMetaFromItems,
    normalizeMoodpromptsStore,
    normalizeProjectGroup,
} from './state.js';
import { showToast } from './ui-modals.js';
import {
    MoodStorage,
    getMediaBlob,
    resolveImageDataUrl,
    registerFileBlob,
    getFileBlob,
    getFileMeta,
    markBoardDirty,
    markMetaDirty,
    markMediaCacheDirty,
    setSavedCacheSignatures,
    _detectImageMimeFromPath,
    _isSafeImportedCacheKey,
    _parseDataImageUri,
    _restoreProjectItemsAndAlignHistory,
    _sanitizeImportedBoardData,
    _stripSyncMetadata,
    pauseAndReleaseVideos,
    restoreImages,
    saveMoodpromptsStore,
    saveToBrowser,
    scheduleAutoSave,
    serializeItems,
    storageReplacer,
} from './storage.js';
import {
    HistoryManager,
    serializeBoardForHistory,
    saveStateForUndo,
    updateUndoRedoButtonState,
} from './history.js';
import {
    getDeduplicatedTabName,
    getDeduplicatedProjectGroupName,
    getBoardsInGroup,
    getProjectGroup,
    migrateLegacyProject,
    nextProjectGroupId,
    nextProjectId,
    _normalizeProjectOrdering,
    renderTabs,
    switchTab,
} from './projects.js';
import {
    importLegacyMoodpromptData,
    mergeCloudMoodpromptsData,
    migrateLegacyMoodpromptTabs,
    openMoodprompts,
} from './moodprompts.js';

let _bundleListenersBound = false;

export function packImageEntryForZip(imgFolder, id, base64Str, localCache, opts = {}) {
    const lookupId = (opts && opts.sourceCacheKey) ? opts.sourceCacheKey : id;
    const cachedBlob = getMediaBlob(lookupId) || getMediaBlob(id);
    const srcStr = typeof base64Str === 'string' ? base64Str.trim() : '';
    const isDataImg = srcStr.startsWith('data:image');
    const isBlobImg = srcStr.startsWith('blob:');
    const maxDim = (opts && Number(opts.maxDimension) > 0) ? Number(opts.maxDimension) : 0;
    const quality = (opts && Number(opts.quality) > 0) ? Number(opts.quality) : (maxDim > 0 ? 0.84 : 0.9);

    if (!isDataImg && !isBlobImg && !cachedBlob) {
        localCache[id] = base64Str;
        return Promise.resolve();
    }

    if (isDataImg) {
        const parsed = _parseDataImageUri(srcStr);
        if (parsed && (parsed.ext === 'gif' || parsed.ext === 'svg')) {
            imgFolder.file(`${id}.${parsed.ext}`, parsed.base64, { base64: true });
            localCache[id] = `images/${id}.${parsed.ext}`;
            return Promise.resolve();
        }
    } else if (cachedBlob && (cachedBlob.type === 'image/gif' || cachedBlob.type === 'image/svg+xml')) {
        const ext = cachedBlob.type === 'image/gif' ? 'gif' : 'svg';
        imgFolder.file(`${id}.${ext}`, cachedBlob);
        localCache[id] = `images/${id}.${ext}`;
        return Promise.resolve();
    }

    if (!maxDim && (state._webpBlobCache[lookupId] || state._webpBlobCache[id])) {
        imgFolder.file(`${id}.webp`, state._webpBlobCache[lookupId] || state._webpBlobCache[id]);
        localCache[id] = `images/${id}.webp`;
        return Promise.resolve();
    }

    return new Promise((resolve) => {
        let objectUrlForBlob = '';
        const loadSrc = (isDataImg || isBlobImg)
            ? srcStr
            : ((typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && cachedBlob)
                ? (objectUrlForBlob = URL.createObjectURL(cachedBlob))
                : '');
        const fallbackToDataUrl = () => {
            if (isDataImg) {
                localCache[id] = srcStr;
                resolve();
                return;
            }
            const tryResolveBlob = isBlobImg && typeof fetch === 'function'
                ? fetch(srcStr).then((r) => r.blob()).then((blob) => {
                    if (!blob || !blob.size) return '';
                    const ext = blob.type === 'image/jpeg' ? 'jpg'
                        : blob.type === 'image/png' ? 'png'
                            : blob.type === 'image/gif' ? 'gif'
                                : blob.type === 'image/svg+xml' ? 'svg' : 'webp';
                    imgFolder.file(`${id}.${ext}`, blob);
                    return `images/${id}.${ext}`;
                }).catch(() => '')
                : Promise.resolve('');
            tryResolveBlob.then((packedRel) => {
                if (packedRel) {
                    localCache[id] = packedRel;
                    resolve();
                    return;
                }
                Promise.resolve(resolveImageDataUrl(lookupId)).then((url) => {
                    if (url) localCache[id] = url;
                    else if (base64Str && !isBlobImg) localCache[id] = base64Str;
                    resolve();
                }).catch(() => resolve());
            });
        };
        if (!loadSrc || typeof Image === 'undefined' || typeof document === 'undefined') {
            fallbackToDataUrl();
            return;
        }
        const cleanup = () => {
            if (objectUrlForBlob && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                try { URL.revokeObjectURL(objectUrlForBlob); } catch (_) {}
            }
        };
        const img = new Image();
        img.onload = () => {
            try {
                const rawW = img.width || 1;
                const rawH = img.height || 1;
                const scale = (maxDim > 0 && Math.max(rawW, rawH) > maxDim)
                    ? (maxDim / Math.max(rawW, rawH))
                    : 1;
                const c = document.createElement('canvas');
                c.width = Math.max(1, Math.round(rawW * scale));
                c.height = Math.max(1, Math.round(rawH * scale));
                const cctx = c.getContext('2d');
                cctx.drawImage(img, 0, 0, c.width, c.height);
                c.toBlob((blob) => {
                    cleanup();
                    if (blob) {
                        if (!maxDim) state._webpBlobCache[id] = blob;
                        imgFolder.file(`${id}.webp`, blob);
                        localCache[id] = `images/${id}.webp`;
                        resolve();
                    } else {
                        fallbackToDataUrl();
                    }
                }, 'image/webp', quality);
            } catch (_) {
                cleanup();
                fallbackToDataUrl();
            }
        };
        img.onerror = () => {
            cleanup();
            fallbackToDataUrl();
        };
        img.src = loadSrc;
    });
}

export function saveProject(options) {
    if (isShareReadOnly()) {
        showToast('Descarga de .mood deshabilitada en modo solo lectura.', 'info');
        return;
    }
    const shareExport = !!(options && options.genMetaExport === true);
    const includeGenMeta = shareExport ? options.includeGenMeta === true : true;
    const optimizeForShare = Boolean(options && options.optimizeForShare === true);
    const packOpts = optimizeForShare ? { maxDimension: 2048, quality: 0.84 } : {};
    const activeBoard = state.projects.find((e) => e.id === state.activeProjectId);
    if (!activeBoard) {
        showToast('No active project to save.', 'error');
        return;
    }
    const fileName = `${activeBoard.name}.mood`;

    const zip = new window.JSZip();
    const folderName = activeBoard.name.replace(/[^a-z0-9]/gi, '_').toLowerCase() || 'moodboard';
    const rootDir = zip.folder(folderName);
    const imgFolder = rootDir.folder('images');
    let eJSON;

    if (activeBoard.type === 'moodinfinite') {
        activeBoard.data.items = state.items;
        activeBoard.data.cameraOffset = state.cameraOffset;
        activeBoard.data.cameraZoom = state.cameraZoom;

        const serializedItems = includeGenMeta ? serializeItems(state.items) : stripGenMetaFromItems(serializeItems(state.items));
        eJSON = {
            items: serializedItems,
            bookmarks: Array.isArray(activeBoard.data.bookmarks) ? activeBoard.data.bookmarks : [],
            snapshots: Array.isArray(activeBoard.data.snapshots) ? activeBoard.data.snapshots : [],
            cameraOffset: state.cameraOffset,
            cameraZoom: state.cameraZoom,
            canvasBackgroundColor: state.canvasBackgroundColor,
            accentColor: state.accentColor,
            gridColor: state.gridColor,
            showGrid: state.showGrid,
            snapToGrid: state.snapToGrid,
            showDropShadow: state.showDropShadow,
            gridSize: state.gridSize,
            gridOpacity: state.gridOpacity,
        };

        const localCache = {};
        const localVideoCache = {};
        const localFileCache = {};
        const usedImageIds = new Set();
        const usedVideoIds = new Set();
        const usedFileIds = new Set();
        const extractUsedIds = (arr) => {
            if (!Array.isArray(arr)) return;
            arr.forEach((item) => {
                if (!item || typeof item !== 'object') return;
                if (item.type === 'image' && item.imageId) usedImageIds.add(item.imageId);
                if (item.type === 'video' && item.videoId) usedVideoIds.add(item.videoId);
                if ((item.type === 'pdf' || item.type === 'audio') && item.fileId) usedFileIds.add(item.fileId);
                if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                    Object.values(item.cells).forEach((cell) => {
                        if (cell && cell.imageId) usedImageIds.add(cell.imageId);
                    });
                }
                if (item.type === 'group' && Array.isArray(item.items)) extractUsedIds(item.items);
            });
        };
        extractUsedIds(state.items);
        if (Array.isArray(activeBoard.data.snapshots)) {
            activeBoard.data.snapshots.forEach((snap) => extractUsedIds(snap?.items));
        }

        showToast('Generating project export...', 'info');

        const promises = Array.from(usedImageIds).map((id) =>
            packImageEntryForZip(imgFolder, id, state.globalImageCache[id], localCache, packOpts)
        );

        const videoFolder = rootDir.folder('videos');
        const videoPromises = Array.from(usedVideoIds).map((id) => new Promise((resolve) => {
            const videoData = state.globalVideoCache[id];
            if (!videoData) return resolve();
            if (typeof Blob !== 'undefined' && videoData instanceof Blob) {
                videoFolder.file(`${id}.bin`, videoData);
                localVideoCache[id] = `videos/${id}.bin`;
                resolve();
            } else {
                localVideoCache[id] = videoData;
                resolve();
            }
        }));

        const fileFolder = rootDir.folder('files');
        Array.from(usedFileIds).forEach((fid) => {
            const meta = getFileMeta(fid);
            const blob = meta?.blob || getFileBlob(fid);
            if (!blob) return;
            const ext = _fileExtensionFromMeta(meta, blob);
            fileFolder.file(`${fid}.${ext}`, blob);
            localFileCache[fid] = {
                path: `files/${fid}.${ext}`,
                name: meta?.name || `${fid}.${ext}`,
                mime: meta?.mime || blob.type || 'application/octet-stream',
                size: Number(meta?.size) || blob.size || 0,
            };
        });

        Promise.all([...promises, ...videoPromises]).then(() => {
            _stripSyncMetadata(eJSON);
            eJSON.globalImageCache = localCache;
            eJSON.globalVideoCache = localVideoCache;
            eJSON.globalFileCache = localFileCache;
            rootDir.file('data.json', JSON.stringify(eJSON, null, 2));
            zip.generateAsync({ type: 'blob' }).then((content) => {
                const link = document.createElement('a');
                link.href = URL.createObjectURL(content);
                link.download = fileName;
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
                URL.revokeObjectURL(link.href);
                window.MoodMetrics?.track?.('export_mood', { boardType: activeBoard?.type });
                showToast(shareExport ? 'Export listo para compartir.' : 'Project exported successfully.');
            }).catch((err) => {
                console.error('saveProject export failed:', err);
                showToast('Failed to export project.', 'error');
            });
        }).catch((err) => {
            console.error('saveProject packaging failed:', err);
            showToast('Failed to export project.', 'error');
        });
    } else if (activeBoard.type === 'storyflow' || activeBoard.type === 'moodgantt') {
        eJSON = JSON.parse(JSON.stringify(activeBoard.data || {}, (k, v) => (k === 'historyStack' || k === 'historyIndex') ? undefined : v));
        _stripSyncMetadata(eJSON);
        const localCache = {};
        const packPromises = [];
        const queuedIds = new Set();
        const assignedBySrc = new Map();
        let inlineIdx = 0;

        const resolveExportRef = (rawRef, fallbackPrefix) => {
            const trimmed = typeof rawRef === 'string' ? rawRef.trim() : '';
            if (!trimmed) return null;
            if (Object.prototype.hasOwnProperty.call(state.globalImageCache, trimmed) && state.globalImageCache[trimmed]) {
                return { cacheId: trimmed, srcVal: state.globalImageCache[trimmed], sourceCacheKey: trimmed };
            }
            const reverseKey = Object.keys(state.globalImageCache).find((k) => state.globalImageCache[k] === trimmed);
            if (reverseKey) {
                return { cacheId: reverseKey, srcVal: state.globalImageCache[reverseKey], sourceCacheKey: reverseKey };
            }
            if (getMediaBlob(trimmed)) {
                return { cacheId: trimmed, srcVal: '', sourceCacheKey: trimmed };
            }
            if (_isSafeInlineImageDataUrl(trimmed) || trimmed.startsWith('blob:')) {
                if (assignedBySrc.has(trimmed)) return assignedBySrc.get(trimmed);
                const cacheId = `${fallbackPrefix}_${Date.now()}_${inlineIdx++}`;
                const info = { cacheId, srcVal: trimmed, sourceCacheKey: null };
                assignedBySrc.set(trimmed, info);
                return info;
            }
            return null;
        };

        const queueExportPack = (info) => {
            if (!info || !info.cacheId || queuedIds.has(info.cacheId)) return;
            queuedIds.add(info.cacheId);
            packPromises.push(
                packImageEntryForZip(imgFolder, info.cacheId, info.srcVal, localCache, {
                    ...packOpts,
                    sourceCacheKey: info.sourceCacheKey,
                })
            );
        };

        if (activeBoard.type === 'moodgantt' && Array.isArray(eJSON.groups)) {
            for (const g of eJSON.groups) {
                for (const task of g?.tasks || []) {
                    if (!task || typeof task.attachment !== 'string' || !task.attachment.trim()) continue;
                    const info = resolveExportRef(task.attachment, 'gantt_att');
                    if (info) {
                        task.attachment = info.cacheId;
                        queueExportPack(info);
                    }
                }
            }
        } else if (activeBoard.type === 'storyflow' && Array.isArray(eJSON.frames)) {
            for (const frame of eJSON.frames) {
                if (!frame || typeof frame !== 'object') continue;
                const rawRef = (typeof frame.image === 'string' && frame.image.trim())
                    || (typeof frame.imageId === 'string' && frame.imageId.trim())
                    || '';
                const info = resolveExportRef(rawRef, 'sf_img');
                if (info) {
                    frame.image = info.cacheId;
                    frame.imageId = info.cacheId;
                    queueExportPack(info);
                }
            }
        }

        Promise.all(packPromises).then(() => {
            if (Object.keys(localCache).length > 0) {
                eJSON.globalImageCache = localCache;
            }
            rootDir.file('data.json', JSON.stringify(eJSON, null, 2));
            zip.generateAsync({ type: 'blob' }).then((content) => {
                const link = document.createElement('a');
                link.href = URL.createObjectURL(content);
                link.download = fileName;
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
                URL.revokeObjectURL(link.href);
                window.MoodMetrics?.track?.('export_mood', { boardType: activeBoard?.type });
                showToast('Project exported successfully.');
            }).catch((err) => {
                console.error('saveProject export failed:', err);
                showToast('Failed to export project.', 'error');
            });
        }).catch((err) => {
            console.error('saveProject packaging failed:', err);
            showToast('Failed to export project.', 'error');
        });
    }
}

export function _detectImageMimeFromBytes(bytes, fallbackPath = '') {
    if (bytes && bytes.length >= 12) {
        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47
            && bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) {
            return 'image/png';
        }
        if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
            return 'image/jpeg';
        }
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
            return 'image/gif';
        }
        if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
            && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
            return 'image/webp';
        }
        if (bytes[0] === 0x42 && bytes[1] === 0x4D) {
            return 'image/bmp';
        }
    } else if (bytes && bytes.length >= 4) {
        if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg';
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
        if (bytes[0] === 0x42 && bytes[1] === 0x4D) return 'image/bmp';
    }
    if (bytes && bytes.length >= 4) {
        try {
            const headLen = Math.min(bytes.length, 1024);
            let head = '';
            for (let i = 0; i < headLen; i++) head += String.fromCharCode(bytes[i]);
            const trimmed = head.replace(/^\uFEFF/, '').trimStart().toLowerCase();
            if (trimmed.startsWith('<svg') || (trimmed.startsWith('<?xml') && trimmed.includes('<svg')) || trimmed.includes('<svg')) {
                return 'image/svg+xml';
            }
        } catch (_) {}
    }
    return _detectImageMimeFromPath(fallbackPath);
}

export function _bytesToBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

export function _allocateUniqueCacheKey(cacheObj, prefix) {
    let key;
    do {
        const rand = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
            ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
            : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        key = `${prefix}_${rand}`;
    } while (Object.prototype.hasOwnProperty.call(cacheObj, key));
    return key;
}

export function _rewriteBoardMediaRefs(data, imgRemap, vidRemap, fileRemap = null) {
    if (!data || typeof data !== 'object') return;
    const hasImgRemap = imgRemap && Object.keys(imgRemap).length > 0;
    const hasVidRemap = vidRemap && Object.keys(vidRemap).length > 0;
    const hasFileRemap = fileRemap && Object.keys(fileRemap).length > 0;
    if (!hasImgRemap && !hasVidRemap && !hasFileRemap) return;

    const rewriteItems = (arr) => {
        if (!Array.isArray(arr)) return;
        arr.forEach((item) => {
            if (!item || typeof item !== 'object') return;
            if (hasImgRemap && typeof item.imageId === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, item.imageId)) {
                item.imageId = imgRemap[item.imageId];
            }
            if (hasVidRemap && typeof item.videoId === 'string' && Object.prototype.hasOwnProperty.call(vidRemap, item.videoId)) {
                item.videoId = vidRemap[item.videoId];
            }
            if (hasFileRemap && typeof item.fileId === 'string' && Object.prototype.hasOwnProperty.call(fileRemap, item.fileId)) {
                item.fileId = fileRemap[item.fileId];
            }
            if (hasImgRemap && item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                Object.values(item.cells).forEach((cell) => {
                    if (cell && typeof cell.imageId === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, cell.imageId)) {
                        cell.imageId = imgRemap[cell.imageId];
                    }
                });
            }
            if (Array.isArray(item.items)) rewriteItems(item.items);
        });
    };

    if (Array.isArray(data.items)) rewriteItems(data.items);
    if (Array.isArray(data.snapshots)) data.snapshots.forEach((snap) => rewriteItems(snap?.items));
    if (data.data && Array.isArray(data.data.items)) rewriteItems(data.data.items);
    if (data.data && Array.isArray(data.data.snapshots)) data.data.snapshots.forEach((snap) => rewriteItems(snap?.items));

    const rewriteFrames = (frames) => {
        if (!hasImgRemap || !Array.isArray(frames)) return;
        frames.forEach((f) => {
            if (!f || typeof f !== 'object') return;
            if (typeof f.image === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, f.image)) {
                f.image = imgRemap[f.image];
                if (f.imageId != null) f.imageId = f.image;
            }
            if (typeof f.imageId === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, f.imageId)) {
                f.imageId = imgRemap[f.imageId];
            }
        });
    };
    rewriteFrames(data.frames);
    if (data.data) rewriteFrames(data.data.frames);

    const rewritePrompts = (prompts) => {
        if (!hasImgRemap || !Array.isArray(prompts)) return;
        prompts.forEach((p) => {
            if (!p || typeof p !== 'object') return;
            for (const key of ['image1Id', 'image2Id', 'image1', 'image2']) {
                if (typeof p[key] === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, p[key])) {
                    p[key] = imgRemap[p[key]];
                }
            }
        });
    };
    rewritePrompts(data.prompts);
    if (data.data) rewritePrompts(data.data.prompts);
    if (data.moodprompts) rewritePrompts(data.moodprompts.prompts);

    const rewriteGanttGroups = (groups) => {
        if (!hasImgRemap || !Array.isArray(groups)) return;
        groups.forEach((g) => {
            if (!g || !Array.isArray(g.tasks)) return;
            g.tasks.forEach((task) => {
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
        cards.forEach((card) => {
            if (card && typeof card.image === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, card.image)) {
                card.image = imgRemap[card.image];
            }
        });
    };
    rewriteCards(data.cards);
    if (data.data) rewriteCards(data.data.cards);
}

export function _mergeInlineCachesWithRemap(data) {
    if (!data || typeof data !== 'object') return;
    const imgRemap = {};
    const vidRemap = {};
    if (data.globalImageCache && typeof data.globalImageCache === 'object') {
        for (const [id, val] of Object.entries(data.globalImageCache)) {
            if (!_isSafeImportedCacheKey(id) || !_isSafeInlineImageDataUrl(val)) continue;
            const cleanVal = val.trim();
            let targetId = id;
            if (Object.prototype.hasOwnProperty.call(state.globalImageCache, targetId) && state.globalImageCache[targetId] !== cleanVal) {
                targetId = _allocateUniqueCacheKey(state.globalImageCache, 'imp_img');
                imgRemap[id] = targetId;
            }
            state.globalImageCache[targetId] = cleanVal;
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
            if (Object.prototype.hasOwnProperty.call(state.globalVideoCache, targetId) && state.globalVideoCache[targetId] !== cleanVal) {
                targetId = _allocateUniqueCacheKey(state.globalVideoCache, 'imp_vid');
                vidRemap[id] = targetId;
            }
            state.globalVideoCache[targetId] = cleanVal;
            markMediaCacheDirty('video');
        }
    }
    _rewriteBoardMediaRefs(data, imgRemap, vidRemap);
}

export async function _extractZipMediaWithRemap(zip, rootDirName, data) {
    const imgRemap = {};
    const vidRemap = {};
    const fileRemap = {};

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
        if (Object.prototype.hasOwnProperty.call(state.globalImageCache, targetId) && state.globalImageCache[targetId] !== dataUrl) {
            targetId = _allocateUniqueCacheKey(state.globalImageCache, 'imp_img');
            imgRemap[id] = targetId;
        }
        state.globalImageCache[targetId] = dataUrl;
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
        if (Object.prototype.hasOwnProperty.call(state.globalVideoCache, targetId) && state.globalVideoCache[targetId] !== videoVal) {
            targetId = _allocateUniqueCacheKey(state.globalVideoCache, 'imp_vid');
            vidRemap[id] = targetId;
        }
        state.globalVideoCache[targetId] = videoVal;
        markMediaCacheDirty('video');
    }));

    const fileEntries = Object.entries(data.globalFileCache || {});
    await Promise.all(fileEntries.map(async ([id, metaVal]) => {
        if (!_isSafeImportedCacheKey(id)) return;
        const rel = typeof metaVal === 'string' ? metaVal.trim() : String(metaVal?.path || '').trim();
        if (!rel.startsWith('files/')) return;
        const zf = zip.file(rootDirName + rel) || zip.file(rel);
        if (!zf) return;
        const rawBlob = await zf.async('blob');
        const mime = String(metaVal?.mime || rawBlob.type || 'application/octet-stream');
        const typedBlob = rawBlob.type === mime ? rawBlob : new Blob([rawBlob], { type: mime });
        let targetId = id;
        if (Object.prototype.hasOwnProperty.call(state.globalFileCache, targetId)) {
            targetId = _allocateUniqueCacheKey(state.globalFileCache, 'imp_file');
            fileRemap[id] = targetId;
        }
        registerFileBlob(targetId, typedBlob, {
            name: String(metaVal?.name || rel.split('/').pop() || 'attachment'),
            mime,
            size: Number(metaVal?.size) || typedBlob.size || 0,
        });
    }));

    _rewriteBoardMediaRefs(data, imgRemap, vidRemap, fileRemap);
    return { imgRemap, vidRemap, fileRemap };
}

async function _extractMoodpromptZipImages(zip, rootDirName, data) {
    const extractedImages = {};
    const imgEntries = Object.entries(data?.globalImageCache || {});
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
        if (dataUrl && _isSafeInlineImageDataUrl(dataUrl)) {
            extractedImages[id] = dataUrl;
        }
    }));

    let relSeq = 0;
    const promptsList = Array.isArray(data?.prompts) ? data.prompts : [];
    for (const p of promptsList) {
        if (!p || typeof p !== 'object') continue;
        for (const key of ['image1Id', 'image2Id', 'image1', 'image2']) {
            const val = p[key];
            if (typeof val === 'string' && val.startsWith('images/')) {
                const file = zip.file(rootDirName + val) || zip.file(val);
                if (file) {
                    const bytes = await file.async('uint8array');
                    const mime = _detectImageMimeFromBytes(bytes, val);
                    const b64 = _bytesToBase64(bytes);
                    const dataUrl = `data:${mime};base64,${b64}`;
                    if (_isSafeInlineImageDataUrl(dataUrl)) {
                        const syntheticKey = `imp_rel_${Date.now()}_${relSeq++}`;
                        extractedImages[syntheticKey] = dataUrl;
                        p[key] = syntheticKey;
                    }
                }
            }
        }
    }
    return extractedImages;
}

export async function unpackMoodpromptsBlob(blob) {
    if (!blob || typeof window === 'undefined' || typeof window.JSZip?.loadAsync !== 'function') {
        return null;
    }
    const zip = await window.JSZip.loadAsync(blob);
    const rootKey = Object.keys(zip.files).find((k) => k.endsWith('data.json'));
    if (!rootKey) return null;
    const rootDirName = rootKey.split('data.json')[0];
    const jsonStr = await zip.file(rootKey).async('string');
    const data = JSON.parse(jsonStr);
    if (!data || typeof data !== 'object' || !Array.isArray(data.prompts)) return null;

    const imageMap = await _extractMoodpromptZipImages(zip, rootDirName, data);
    if (data.globalImageCache && typeof data.globalImageCache === 'object') {
        for (const [id, val] of Object.entries(data.globalImageCache)) {
            if (_isSafeImportedCacheKey(id) && _isSafeInlineImageDataUrl(val) && !Object.prototype.hasOwnProperty.call(imageMap, id)) {
                imageMap[id] = val.trim();
            }
        }
    }
    delete data.globalImageCache;
    delete data.globalVideoCache;
    _stripSyncMetadata(data);
    _sanitizeImportedBoardData(data, { ...state.globalImageCache, ...imageMap }, state.globalVideoCache);
    return { data, imageMap };
}

export function loadFileAsNewTab(fileContent, fileName, opts = null) {
    try {
        const data = typeof fileContent === 'string' ? JSON.parse(fileContent) : fileContent;
        if (!data || typeof data !== 'object') {
            showToast('Failed to load project. Unknown format.', 'error');
            return null;
        }
        const rawName = (fileName && fileName.includes('.') ? fileName.split('.').slice(0, -1).join('.') : (fileName || '')) || 'Loaded Project';

        if (data.prompts && Array.isArray(data.prompts)) {
            const inlineImageMap = { ...((opts && opts.imageMap && typeof opts.imageMap === 'object') ? opts.imageMap : {}) };
            if (data.globalImageCache && typeof data.globalImageCache === 'object') {
                for (const [id, val] of Object.entries(data.globalImageCache)) {
                    if (_isSafeImportedCacheKey(id) && _isSafeInlineImageDataUrl(val) && !Object.prototype.hasOwnProperty.call(inlineImageMap, id)) {
                        inlineImageMap[id] = val.trim();
                    }
                }
            }
            _stripSyncMetadata(data);
            _sanitizeImportedBoardData(data, { ...state.globalImageCache, ...inlineImageMap }, state.globalVideoCache);

            const importRes = importLegacyMoodpromptData(data, {
                sourceName: rawName,
                imageMap: inlineImageMap,
                skipSave: true,
                skipOpen: true,
                skipToast: true,
            });
            if (!opts || !opts.deferSave) {
                void saveMoodpromptsStore(true);
            }
            const isDesktop = typeof window === 'undefined' || !window.matchMedia || !window.matchMedia('(max-width: 768px)').matches;
            const activeProj = state.projects.find((p) => p && (p.id === state.activeProjectId || String(p.id) === String(state.activeProjectId)));
            if (!isShareReadOnly() && isDesktop && (!activeProj || activeProj.type === 'moodinfinite' || activeProj.type === 'storyflow')) {
                openMoodprompts({ focus: false });
            }
            if (!opts || !opts.silentToast) {
                const msg = t('importedFilePromptsToast', { count: importRes.importedCount, name: importRes.sourceName });
                showToast(msg && msg !== 'importedFilePromptsToast' ? msg : `Imported ${importRes.importedCount} prompts from "${importRes.sourceName}" into Moodprompts.`);
            }
            return {
                importedToMoodprompts: true,
                importedCount: importRes.importedCount,
                variableCount: importRes.variableCount,
                sourceName: importRes.sourceName,
            };
        }

        _mergeInlineCachesWithRemap(data);
        _stripSyncMetadata(data);
        _sanitizeImportedBoardData(data, state.globalImageCache, state.globalVideoCache);
        const name = getDeduplicatedTabName(rawName);
        if (data.frames && Array.isArray(data.frames)) {
            const newId = nextProjectId();
            const newProject = {
                id: newId,
                type: 'storyflow',
                name,
                data: { ...data, frames: data.frames, canvasBackgroundColor: data.canvasBackgroundColor || '#121110' },
            };
            state.projects.push(newProject);
            markBoardDirty(newId);
            markMetaDirty('workspace');
            HistoryManager.ensureScope('board:' + String(newId), serializeBoardForHistory(newProject));
            renderTabs();
            switchTab(newId);
            showToast('StoryFlow file loaded successfully.');
            return newProject;
        }
        if (data.items && Array.isArray(data.items)) {
            const newId = nextProjectId();
            const newProject = { id: newId, type: 'moodinfinite', name, data: { items: [], cameraOffset: {}, cameraZoom: 1 } };
            state.projects.push(newProject);
            markBoardDirty(newId);
            markMetaDirty('workspace');
            renderTabs();
            switchTab(newId);
            loadProject(data);
            return newProject;
        }
        if (data.cards && Array.isArray(data.cards)) {
            const newId = nextProjectId();
            const newProject = { id: newId, type: 'moodlist', name, data: { ...data, cards: data.cards, canvasBackgroundColor: data.canvasBackgroundColor || '#121110' } };
            migrateLegacyProject(newProject);
            state.projects.push(newProject);
            markBoardDirty(newId);
            markMetaDirty('workspace');
            renderTabs();
            switchTab(newId);
            scheduleAutoSave();
            showToast('Legacy Moodlist imported as Moodboard.');
            return newProject;
        }
        if (data.groups && Array.isArray(data.groups)) {
            const newId = nextProjectId();
            const newProject = { id: newId, type: 'moodgantt', name, data };
            state.projects.push(newProject);
            markBoardDirty(newId);
            markMetaDirty('workspace');
            HistoryManager.ensureScope('board:' + String(newId), serializeBoardForHistory(newProject));
            renderTabs();
            switchTab(newId);
            showToast('Moodgantt file loaded successfully.');
            return newProject;
        }
        if (data.baseColor && data.mode && Array.isArray(data.colors)) {
            const newId = nextProjectId();
            const newProject = { id: newId, type: 'colorseeker', name, data };
            migrateLegacyProject(newProject);
            state.projects.push(newProject);
            markBoardDirty(newId);
            markMetaDirty('workspace');
            renderTabs();
            switchTab(newId);
            scheduleAutoSave();
            showToast('Legacy Moodtone imported as Moodboard.');
            return newProject;
        }
        showToast('Failed to load project. Unknown format.', 'error');
        return null;
    } catch (err) {
        console.error('Failed to load project:', err);
        showToast('Failed to load project. Invalid JSON.', 'error');
        return null;
    }
}

export function loadProject(e) {
    try {
        const t = typeof e === 'string' ? JSON.parse(e) : e;
        const o = state.projects.find((proj) => proj.id === state.activeProjectId);
        if (!o || o.type !== 'moodinfinite' || !t) return;
        _mergeInlineCachesWithRemap(t);
        _sanitizeImportedBoardData(t, state.globalImageCache, state.globalVideoCache);
        o.data.cameraOffset = t.cameraOffset || (t.data && t.data.cameraOffset) || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
        o.data.cameraZoom = t.cameraZoom || (t.data && t.data.cameraZoom) || 1;
        state.canvasBackgroundColor = t.canvasBackgroundColor || (t.data && t.data.canvasBackgroundColor) || '#121110';
        state.accentColor = t.accentColor || (t.data && t.data.accentColor) || '#D4A359';
        state.gridColor = t.gridColor || (t.data && t.data.gridColor) || '#F4F1EA';
        o.data.canvasBackgroundColor = state.canvasBackgroundColor;
        o.data.accentColor = state.accentColor;
        o.data.gridColor = state.gridColor;
        state.showGrid = t.showGrid ?? (t.data && t.data.showGrid) ?? true;
        state.snapToGrid = t.snapToGrid ?? (t.data && t.data.snapToGrid) ?? true;
        state.showDropShadow = t.showDropShadow ?? (t.data && t.data.showDropShadow) ?? true;
        state.gridSize = t.gridSize || (t.data && t.data.gridSize) || 50;
        state.gridOpacity = t.gridOpacity || (t.data && t.data.gridOpacity) || 0.05;
        const processedItems = t.items || (t.data && t.data.items) || [];
        restoreImages(processedItems);
        o.data.items = [
            ...processedItems.filter((i) => i.type !== 'comment'),
            ...processedItems.filter((i) => i.type === 'comment'),
        ];
        const rawBookmarks = Array.isArray(t.bookmarks) ? t.bookmarks : (Array.isArray(t.data?.bookmarks) ? t.data.bookmarks : []);
        const rawSnapshots = Array.isArray(t.snapshots) ? t.snapshots : (Array.isArray(t.data?.snapshots) ? t.data.snapshots : []);
        o.data.bookmarks = JSON.parse(JSON.stringify(rawBookmarks, storageReplacer));
        o.data.snapshots = JSON.parse(JSON.stringify(rawSnapshots, storageReplacer));
        state.items = o.data.items;
        delete o.data.historyStack;
        delete o.data.historyIndex;
        HistoryManager.resetScope('board:' + String(o.id), null);
        markBoardDirty(o.id);
        switchTab(state.activeProjectId, { force: true });
        callHook('updateUIColors');
        saveStateForUndo();
        showToast('Project loaded successfully.');
    } catch (err) {
        console.error('Failed to load project:', err);
        showToast('Failed to load project. Invalid file.', 'error');
    }
}

function _rewriteStoryflowImageIds(data, imgRemap) {
    if (!data || !imgRemap || Object.keys(imgRemap).length === 0) return;
    const rewriteFrames = (frames) => {
        if (!Array.isArray(frames)) return;
        frames.forEach((f) => {
            if (!f || typeof f !== 'object') return;
            if (typeof f.imageId === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, f.imageId)) {
                f.imageId = imgRemap[f.imageId];
            }
            if (typeof f.image === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, f.image)) {
                f.image = imgRemap[f.image];
            }
        });
    };
    rewriteFrames(data.frames);
    if (data.data) rewriteFrames(data.data.frames);
}

function _remapBundleCrossBoardRefs(data, boardType, boardIdRemap) {
    if (!data || typeof data !== 'object' || !(boardIdRemap instanceof Map) || boardIdRemap.size === 0) return;
    if (boardType === 'moodinfinite' && Array.isArray(data.items)) {
        const walkItems = (arr) => {
            if (!Array.isArray(arr)) return;
            arr.forEach((item) => {
                if (!item || typeof item !== 'object') return;
                if (item.ganttLink && typeof item.ganttLink === 'object' && item.ganttLink.projectId != null) {
                    const remapped = boardIdRemap.get(String(item.ganttLink.projectId));
                    if (remapped) item.ganttLink.projectId = remapped;
                }
                if (item.type === 'portal' && item.targetBoardId != null) {
                    const remappedPortal = boardIdRemap.get(String(item.targetBoardId));
                    if (remappedPortal) item.targetBoardId = remappedPortal;
                }
                if (Array.isArray(item.items)) walkItems(item.items);
            });
        };
        walkItems(data.items);
        if (Array.isArray(data.snapshots)) {
            data.snapshots.forEach((snap) => walkItems(snap?.items));
        }
    } else if (boardType === 'storyflow') {
        if (data.linkedGanttBoardId != null) {
            const remapped = boardIdRemap.get(String(data.linkedGanttBoardId));
            if (remapped) data.linkedGanttBoardId = remapped;
        }
    } else if (boardType === 'moodgantt' && Array.isArray(data.groups)) {
        data.groups.forEach((g) => {
            if (!g || typeof g !== 'object') return;
            if (g.sourceBoardId != null) {
                const remapped = boardIdRemap.get(String(g.sourceBoardId));
                if (remapped) g.sourceBoardId = remapped;
            }
            (g.tasks || []).forEach((task) => {
                if (task && typeof task === 'object' && task.sourceBoardId != null) {
                    const remapped = boardIdRemap.get(String(task.sourceBoardId));
                    if (remapped) task.sourceBoardId = remapped;
                }
            });
        });
    }
}

function _mergeBundleMoodpromptsIntoStore(bundleMp, imgRemap, targetGroupId) {
    if (!bundleMp || typeof bundleMp !== 'object') return;
    const store = normalizeMoodpromptsStore(state.moodpromptsStore || {});
    if (!Array.isArray(store.customProviders)) store.customProviders = [];
    if (!Array.isArray(store.prompts)) store.prompts = [];

    const providerIdRemap = new Map();
    const rawCps = Array.isArray(bundleMp.customProviders) ? bundleMp.customProviders : [];
    rawCps.forEach((rawCp) => {
        if (!rawCp || typeof rawCp !== 'object' || !rawCp.name) return;
        const cleanName = String(rawCp.name).trim().slice(0, 60);
        if (!cleanName) return;
        const rawId = typeof rawCp.id === 'string' && rawCp.id.trim()
            ? rawCp.id.trim()
            : `custom_${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36)}`;
        const existing = store.customProviders.find(
            (cp) => cp && (cp.id === rawId || String(cp.name || '').trim().toLowerCase() === cleanName.toLowerCase())
        );
        if (existing) {
            providerIdRemap.set(rawId, existing.id);
        } else {
            store.customProviders.push({
                id: rawId,
                name: cleanName,
                category: 'custom',
                createdAt: Number(rawCp.createdAt) || Date.now(),
            });
            providerIdRemap.set(rawId, rawId);
        }
    });

    const seenPromptIds = new Set(store.prompts.map((p) => String(p.id)));
    const rawPrompts = Array.isArray(bundleMp.prompts) ? bundleMp.prompts : [];
    rawPrompts.forEach((rawP) => {
        if (!rawP || typeof rawP !== 'object') return;
        const cloned = JSON.parse(JSON.stringify(rawP));
        if (cloned.platform && providerIdRemap.has(String(cloned.platform))) {
            cloned.platform = providerIdRemap.get(String(cloned.platform));
        }
        for (const k of ['image1Id', 'image2Id', 'image1', 'image2']) {
            if (typeof cloned[k] === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, cloned[k])) {
                cloned[k] = imgRemap[cloned[k]];
            }
        }
        cloned.projectGroupId = targetGroupId;
        let pid = typeof cloned.id === 'string' && cloned.id.trim() ? cloned.id.trim() : '';
        if (!pid || seenPromptIds.has(pid)) {
            pid = `mp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        }
        seenPromptIds.add(pid);
        cloned.id = pid;
        store.prompts.push(cloned);
    });

    store.updatedAt = Date.now();
    state.moodpromptsStore = store;
    // Normalize eagerly via MoodpromptsManager if loaded
    window.MoodpromptsManager?.getStore?.();
}

async function _extractBundleZipMediaForReadonly(zip, rootDir, manifest, existingImages = {}, existingVideos = {}) {
    const extractedImages = {};
    const extractedVideos = {};
    const imgRemap = {};
    const vidRemap = {};

    const manifestImages = (manifest?.media && manifest.media.images && typeof manifest.media.images === 'object')
        ? manifest.media.images
        : {};
    const manifestVideos = (manifest?.media && manifest.media.videos && typeof manifest.media.videos === 'object')
        ? manifest.media.videos
        : {};

    const combinedImgCheck = () => ({ ...existingImages, ...extractedImages });
    const combinedVidCheck = () => ({ ...existingVideos, ...extractedVideos });

    const seenZipPaths = new Set();
    const resolveImageEntry = async (keyHint, relPath) => {
        const cleanRel = typeof relPath === 'string' ? relPath.trim() : '';
        const entry = cleanRel
            ? (zip.file(rootDir + cleanRel) || zip.file(cleanRel) || zip.file(rootDir + 'media/' + cleanRel))
            : null;
        if (entry) {
            seenZipPaths.add(entry.name);
            const bytes = await entry.async('uint8array');
            const mime = _detectImageMimeFromBytes(bytes, cleanRel);
            const dataUrl = `data:${mime};base64,${_bytesToBase64(bytes)}`;
            let targetKey = keyHint;
            const currentAll = combinedImgCheck();
            if (!_isSafeImportedCacheKey(targetKey)
                || (Object.prototype.hasOwnProperty.call(currentAll, targetKey) && currentAll[targetKey] !== dataUrl)) {
                targetKey = _allocateUniqueCacheKey(currentAll, 'bundle_img');
            }
            extractedImages[targetKey] = dataUrl;
            if (keyHint) imgRemap[keyHint] = targetKey;
            if (cleanRel) imgRemap[cleanRel] = targetKey;
        } else if (_isSafeInlineImageDataUrl(cleanRel)) {
            const currentAll = combinedImgCheck();
            let targetKey = keyHint;
            if (!_isSafeImportedCacheKey(targetKey)
                || (Object.prototype.hasOwnProperty.call(currentAll, targetKey) && currentAll[targetKey] !== cleanRel)) {
                targetKey = _allocateUniqueCacheKey(currentAll, 'bundle_img');
            }
            extractedImages[targetKey] = cleanRel;
            if (keyHint) imgRemap[keyHint] = targetKey;
        }
    };

    for (const [key, rel] of Object.entries(manifestImages)) {
        await resolveImageEntry(key, rel);
    }

    // Fallback scan for any loose files under media/images/ not indexed in manifest.media.images
    for (const [zipName, zObj] of Object.entries(zip.files)) {
        if (zObj.dir || seenZipPaths.has(zipName)) continue;
        const prefix = rootDir + 'media/images/';
        if (zipName.startsWith(prefix) || zipName.startsWith('media/images/')) {
            const rel = zipName.startsWith(rootDir) ? zipName.slice(rootDir.length) : zipName;
            const stem = rel.split('/').pop().replace(/\.[^.]+$/, '');
            await resolveImageEntry(stem, rel);
        }
    }

    for (const [key, rel] of Object.entries(manifestVideos)) {
        const cleanRel = typeof rel === 'string' ? rel.trim() : '';
        const entry = cleanRel ? (zip.file(rootDir + cleanRel) || zip.file(cleanRel)) : null;
        if (entry) {
            const blob = await entry.async('blob');
            const currentAll = combinedVidCheck();
            let targetKey = key;
            if (!_isSafeImportedCacheKey(targetKey) || Object.prototype.hasOwnProperty.call(currentAll, targetKey)) {
                targetKey = _allocateUniqueCacheKey(currentAll, 'bundle_vid');
            }
            extractedVideos[targetKey] = blob;
            if (key) vidRemap[key] = targetKey;
            if (cleanRel) vidRemap[cleanRel] = targetKey;
        } else if (_isSafeInlineVideoDataUrl(cleanRel)) {
            const currentAll = combinedVidCheck();
            let targetKey = key;
            if (!_isSafeImportedCacheKey(targetKey) || Object.prototype.hasOwnProperty.call(currentAll, targetKey)) {
                targetKey = _allocateUniqueCacheKey(currentAll, 'bundle_vid');
            }
            extractedVideos[targetKey] = cleanRel;
            if (key) vidRemap[key] = targetKey;
        }
    }

    const extractedFiles = {};
    const fileRemap = {};
    const manifestFiles = (manifest?.media && manifest.media.files && typeof manifest.media.files === 'object')
        ? manifest.media.files
        : {};
    for (const [key, metaVal] of Object.entries(manifestFiles)) {
        const cleanRel = typeof metaVal === 'string' ? metaVal.trim() : String(metaVal?.path || '').trim();
        const entry = cleanRel ? (zip.file(rootDir + cleanRel) || zip.file(cleanRel)) : null;
        if (entry) {
            const rawBlob = await entry.async('blob');
            const mime = String(metaVal?.mime || rawBlob.type || 'application/octet-stream');
            const typedBlob = rawBlob.type === mime ? rawBlob : new Blob([rawBlob], { type: mime });
            let targetKey = key;
            const currentFiles = { ...(state.globalFileCache || {}), ...extractedFiles };
            if (!_isSafeImportedCacheKey(targetKey) || Object.prototype.hasOwnProperty.call(currentFiles, targetKey)) {
                targetKey = _allocateUniqueCacheKey(currentFiles, 'bundle_file');
            }
            extractedFiles[targetKey] = {
                blob: typedBlob,
                name: String(metaVal?.name || cleanRel.split('/').pop() || 'attachment'),
                mime,
                size: Number(metaVal?.size) || typedBlob.size || 0,
            };
            if (key) fileRemap[key] = targetKey;
            if (cleanRel) fileRemap[cleanRel] = targetKey;
        }
    }

    return { extractedImages, extractedVideos, extractedFiles, imgRemap, vidRemap, fileRemap };
}

function _fileExtensionFromMeta(entry, blob) {
    const mime = String(entry?.mime || blob?.type || '').toLowerCase();
    if (mime.includes('pdf')) return 'pdf';
    if (mime.includes('webm')) return 'webm';
    if (mime.includes('ogg')) return 'ogg';
    if (mime.includes('mpeg')) return 'mp3';
    if (mime.includes('wav')) return 'wav';
    const name = String(entry?.name || '');
    const m = /\.([a-z0-9]{1,8})$/i.exec(name);
    return m ? m[1].toLowerCase() : 'bin';
}

export async function buildProjectBundleBlob(groupId, { includeGenMeta = true, includeMoodprompts = true, optimizeForShare = false } = {}) {
    const group = getProjectGroup(groupId);
    const boards = group ? getBoardsInGroup(group.id) : [];
    if (!group || boards.length === 0) return null;
    const packOpts = optimizeForShare ? { maxDimension: 2048, quality: 0.84 } : {};

    // Sync active board live canvas state before packaging
    const activeBoard = state.projects.find((p) => p && String(p.id) === String(state.activeProjectId));
    if (activeBoard && activeBoard.type === 'moodinfinite') {
        if (!activeBoard.data || typeof activeBoard.data !== 'object') activeBoard.data = {};
        activeBoard.data.items = state.items;
        activeBoard.data.cameraOffset = state.cameraOffset;
        activeBoard.data.cameraZoom = state.cameraZoom;
        activeBoard.data.canvasBackgroundColor = state.canvasBackgroundColor;
        activeBoard.data.accentColor = state.accentColor;
        activeBoard.data.gridColor = state.gridColor;
        activeBoard.data.showGrid = state.showGrid;
        activeBoard.data.snapToGrid = state.snapToGrid;
        activeBoard.data.showDropShadow = state.showDropShadow;
        activeBoard.data.gridSize = state.gridSize;
        activeBoard.data.gridOpacity = state.gridOpacity;
    }

    const zip = new window.JSZip();
    const mediaImgFolder = zip.folder('media/images');
    const mediaVidFolder = zip.folder('media/videos');
    const mediaFilesFolder = zip.folder('media/files');

    const canonicalByDataUrl = new Map();
    const usedImgKeys = new Set();
    const mediaImagesManifest = {};
    const tempImgCache = {};
    const packPromises = [];

    const usedVidKeys = new Set();
    const mediaVideosManifest = {};
    const usedFileKeys = new Set();
    const mediaFilesManifest = {};

    const registerImageRef = (preferredKey, rawRef) => {
        let dataUrl = null;
        let sourceCacheKey = null;
        let keyHint = (typeof preferredKey === 'string' && _isSafeImportedCacheKey(preferredKey)) ? preferredKey : '';
        if (typeof rawRef === 'string' && rawRef.trim()) {
            const trimmed = rawRef.trim();
            if (Object.prototype.hasOwnProperty.call(state.globalImageCache, trimmed) && _isSafeImageRenderSrc(state.globalImageCache[trimmed])) {
                dataUrl = state.globalImageCache[trimmed].trim();
                sourceCacheKey = trimmed;
                if (!keyHint && _isSafeImportedCacheKey(trimmed)) keyHint = trimmed;
            } else {
                const reverseKey = Object.keys(state.globalImageCache).find((k) => state.globalImageCache[k] === trimmed);
                if (reverseKey && _isSafeImageRenderSrc(state.globalImageCache[reverseKey])) {
                    dataUrl = state.globalImageCache[reverseKey].trim();
                    sourceCacheKey = reverseKey;
                    if (!keyHint && _isSafeImportedCacheKey(reverseKey)) keyHint = reverseKey;
                } else if (getMediaBlob(trimmed)) {
                    dataUrl = '';
                    sourceCacheKey = trimmed;
                    if (!keyHint && _isSafeImportedCacheKey(trimmed)) keyHint = trimmed;
                } else if (_isSafeInlineImageDataUrl(trimmed) || trimmed.startsWith('blob:')) {
                    dataUrl = trimmed;
                }
            }
        }
        if (dataUrl === null && keyHint) {
            if (Object.prototype.hasOwnProperty.call(state.globalImageCache, keyHint) && _isSafeImageRenderSrc(state.globalImageCache[keyHint])) {
                dataUrl = state.globalImageCache[keyHint].trim();
                sourceCacheKey = keyHint;
            } else if (getMediaBlob(keyHint)) {
                dataUrl = '';
                sourceCacheKey = keyHint;
            }
        }
        if (dataUrl === null) return null;

        const dedupKey = sourceCacheKey ? `key:${sourceCacheKey}` : `src:${dataUrl}`;
        if (canonicalByDataUrl.has(dedupKey)) {
            return canonicalByDataUrl.get(dedupKey);
        }

        let key = keyHint && !usedImgKeys.has(keyHint) ? keyHint : '';
        if (!key) {
            let idx = usedImgKeys.size + 1;
            do {
                key = `img_${idx++}`;
            } while (usedImgKeys.has(key));
        }
        usedImgKeys.add(key);

        const rec = { key, zipPath: '' };
        canonicalByDataUrl.set(dedupKey, rec);

        packPromises.push(
            packImageEntryForZip(mediaImgFolder, key, dataUrl, tempImgCache, {
                ...packOpts,
                sourceCacheKey,
            }).then(() => {
                const rawRel = tempImgCache[key];
                const finalPath = (typeof rawRel === 'string' && rawRel.startsWith('images/'))
                    ? 'media/' + rawRel
                    : (typeof rawRel === 'string' ? rawRel : `media/images/${key}.png`);
                rec.zipPath = finalPath;
                mediaImagesManifest[key] = finalPath;
            })
        );
        return rec;
    };

    const registerVideoRef = (videoId) => {
        if (!videoId || typeof videoId !== 'string') return null;
        if (mediaVideosManifest[videoId]) return videoId;
        const videoData = state.globalVideoCache[videoId];
        if (!videoData) return null;
        if (usedVidKeys.has(videoId)) return videoId;
        usedVidKeys.add(videoId);
        if (typeof Blob !== 'undefined' && videoData instanceof Blob) {
            mediaVidFolder.file(`${videoId}.bin`, videoData);
            mediaVideosManifest[videoId] = `media/videos/${videoId}.bin`;
        } else {
            mediaVideosManifest[videoId] = videoData;
        }
        return videoId;
    };

    const registerFileRef = (fileId) => {
        if (!fileId || typeof fileId !== 'string') return null;
        if (mediaFilesManifest[fileId]) return fileId;
        const meta = getFileMeta(fileId);
        const blob = meta?.blob || getFileBlob(fileId);
        if (!blob) return null;
        if (usedFileKeys.has(fileId)) return fileId;
        usedFileKeys.add(fileId);
        const ext = _fileExtensionFromMeta(meta, blob);
        const relPath = `media/files/${fileId}.${ext}`;
        mediaFilesFolder.file(`${fileId}.${ext}`, blob);
        mediaFilesManifest[fileId] = {
            path: relPath,
            name: meta?.name || `${fileId}.${ext}`,
            mime: meta?.mime || blob.type || 'application/octet-stream',
            size: Number(meta?.size) || blob.size || 0,
        };
        return fileId;
    };

    const boardPayloads = [];
    for (let i = 0; i < boards.length; i++) {
        const b = boards[i];
        let boardData;
        const boardImgEntries = new Set();
        const boardVidIds = new Set();
        const boardFileIds = new Set();

        if (b.type === 'moodinfinite') {
            const rawItems = Array.isArray(b.data?.items) ? b.data.items : [];
            const serializedItems = includeGenMeta ? serializeItems(rawItems) : stripGenMetaFromItems(serializeItems(rawItems));
            boardData = {
                items: serializedItems,
                bookmarks: Array.isArray(b.data?.bookmarks) ? b.data.bookmarks : [],
                snapshots: Array.isArray(b.data?.snapshots) ? b.data.snapshots : [],
                cameraOffset: b.data?.cameraOffset || { x: 0, y: 0 },
                cameraZoom: b.data?.cameraZoom || 1,
                canvasBackgroundColor: b.data?.canvasBackgroundColor || state.defaultCanvasBg,
                accentColor: b.data?.accentColor || state.defaultAccent,
                gridColor: b.data?.gridColor || state.defaultGridColor,
                showGrid: b.data?.showGrid !== undefined ? b.data.showGrid : true,
                snapToGrid: Boolean(b.data?.snapToGrid),
                showDropShadow: Boolean(b.data?.showDropShadow),
                gridSize: b.data?.gridSize || 40,
                gridOpacity: b.data?.gridOpacity ?? 0.08,
            };
            const walkItems = (arr) => {
                if (!Array.isArray(arr)) return;
                arr.forEach((item) => {
                    if (!item || typeof item !== 'object') return;
                    if (item.type === 'image' && item.imageId) {
                        const rec = registerImageRef(item.imageId, item.imageId);
                        if (rec) {
                            item.imageId = rec.key;
                            boardImgEntries.add(rec);
                        }
                    }
                    if (item.type === 'video' && item.videoId) {
                        const vidKey = registerVideoRef(item.videoId);
                        if (vidKey) boardVidIds.add(vidKey);
                    }
                    if ((item.type === 'pdf' || item.type === 'audio') && item.fileId) {
                        const fKey = registerFileRef(item.fileId);
                        if (fKey) boardFileIds.add(fKey);
                    }
                    if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                        Object.values(item.cells).forEach((cell) => {
                            if (cell && cell.imageId) {
                                const rec = registerImageRef(cell.imageId, cell.imageId);
                                if (rec) {
                                    cell.imageId = rec.key;
                                    boardImgEntries.add(rec);
                                }
                            }
                        });
                    }
                    if (item.type === 'group' && Array.isArray(item.items)) walkItems(item.items);
                });
            };
            walkItems(boardData.items);
            if (Array.isArray(boardData.snapshots)) {
                boardData.snapshots.forEach((snap) => walkItems(snap?.items));
            }
        } else {
            boardData = JSON.parse(JSON.stringify(b.data || {}, (k, v) => (k === 'historyStack' || k === 'historyIndex') ? undefined : v));
            if (b.type === 'storyflow' && Array.isArray(boardData.frames)) {
                boardData.frames.forEach((frame, fIdx) => {
                    if (!frame || typeof frame !== 'object') return;
                    const primaryRef = (typeof frame.image === 'string' && frame.image.trim())
                        || (typeof frame.imageId === 'string' && frame.imageId.trim())
                        || '';
                    if (!primaryRef) return;
                    const preferred = (_isSafeImportedCacheKey(primaryRef) && !primaryRef.startsWith('data:') && !primaryRef.startsWith('blob:'))
                        ? primaryRef
                        : `frame_img_${fIdx}`;
                    const rec = registerImageRef(preferred, primaryRef);
                    if (rec) {
                        frame.image = rec.key;
                        frame.imageId = rec.key;
                        boardImgEntries.add(rec);
                    }
                });
            } else if (b.type === 'moodgantt' && Array.isArray(boardData.groups)) {
                boardData.groups.forEach((g) => {
                    (g?.tasks || []).forEach((task, tIdx) => {
                        if (!task || typeof task.attachment !== 'string' || !task.attachment.trim()) return;
                        const rec = registerImageRef(task.attachment, task.attachment)
                            || registerImageRef(`gantt_att_${tIdx}`, task.attachment);
                        if (rec) {
                            task.attachment = rec.key;
                            boardImgEntries.add(rec);
                        }
                    });
                });
            }
        }

        _stripSyncMetadata(boardData);
        boardPayloads.push({
            meta: {
                id: String(b.id),
                type: b.type,
                name: b.name,
                path: `boards/${b.id}/data.json`,
                order: i,
                pinned: Boolean(b.pinned),
            },
            data: boardData,
            imgRecs: Array.from(boardImgEntries),
            vidIds: Array.from(boardVidIds),
            fileIds: Array.from(boardFileIds),
        });
    }

    const bundledPrompts = [];
    const bundledCustomProviders = [];
    if (includeMoodprompts && state.moodpromptsStore && Array.isArray(state.moodpromptsStore.prompts)) {
        const seenCpIds = new Set();
        const allCps = Array.isArray(state.moodpromptsStore.customProviders) ? state.moodpromptsStore.customProviders : [];
        state.moodpromptsStore.prompts.forEach((p) => {
            if (!p || String(p.projectGroupId || '') !== String(group.id)) return;
            const cloned = JSON.parse(JSON.stringify(p));
            for (const slotKey of ['image1Id', 'image2Id']) {
                if (typeof cloned[slotKey] === 'string' && cloned[slotKey]) {
                    const rec = registerImageRef(cloned[slotKey], cloned[slotKey]);
                    if (rec) cloned[slotKey] = rec.key;
                }
            }
            bundledPrompts.push(cloned);
            if (cloned.platform && !seenCpIds.has(String(cloned.platform))) {
                const cpMatch = allCps.find((cp) => cp && String(cp.id) === String(cloned.platform));
                if (cpMatch) {
                    seenCpIds.add(String(cpMatch.id));
                    bundledCustomProviders.push(JSON.parse(JSON.stringify(cpMatch)));
                }
            }
        });
        allCps.forEach((cp) => {
            if (!cp || !cp.id || seenCpIds.has(String(cp.id))) return;
            seenCpIds.add(String(cp.id));
            bundledCustomProviders.push(JSON.parse(JSON.stringify(cp)));
        });
    }

    await Promise.all(packPromises);

    boardPayloads.forEach((bp) => {
        const gImg = {};
        bp.imgRecs.forEach((rec) => {
            if (rec && rec.key && mediaImagesManifest[rec.key]) {
                gImg[rec.key] = mediaImagesManifest[rec.key];
            }
        });
        const gVid = {};
        bp.vidIds.forEach((vk) => {
            if (mediaVideosManifest[vk]) gVid[vk] = mediaVideosManifest[vk];
        });
        const gFile = {};
        bp.fileIds.forEach((fk) => {
            if (mediaFilesManifest[fk]) gFile[fk] = mediaFilesManifest[fk];
        });
        bp.data.globalImageCache = gImg;
        bp.data.globalVideoCache = gVid;
        bp.data.globalFileCache = gFile;
        zip.file(bp.meta.path, JSON.stringify(bp.data, null, 2));
    });

    const manifest = {
        format: 'moodbundle',
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        includeGenMeta: Boolean(includeGenMeta),
        projectGroup: {
            id: String(group.id),
            name: group.name,
            color: group.color || 'gold',
            sharedNotes: group.sharedNotes || '',
            sharedWorkers: Array.isArray(group.sharedWorkers) ? group.sharedWorkers.slice() : [],
            sharedVariables: (group.sharedVariables && typeof group.sharedVariables === 'object') ? { ...group.sharedVariables } : {},
        },
        boards: boardPayloads.map((bp) => bp.meta),
        moodprompts: {
            prompts: bundledPrompts,
            customProviders: bundledCustomProviders,
        },
        media: {
            images: mediaImagesManifest,
            videos: mediaVideosManifest,
            files: mediaFilesManifest,
        },
    };

    zip.file('bundle.json', JSON.stringify(manifest, null, 2));
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

export async function exportProjectBundle(groupId, opts = {}) {
    if (isShareReadOnly()) {
        showToast('Descarga de .moodbundle deshabilitada en modo solo lectura.', 'info');
        return null;
    }
    const group = getProjectGroup(groupId);
    if (!group) {
        showToast('No project group found to export.', 'error');
        return null;
    }
    try {
        const blob = await buildProjectBundleBlob(group.id, opts);
        if (!blob) return null;
        const safeName = (group.name || 'project').replace(/[^a-z0-9 _-]/gi, '_').trim() || 'project';
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `${safeName}.moodbundle`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(link.href);
        showToast(t('toastBundleExported'));
        return blob;
    } catch (err) {
        console.error('exportProjectBundle failed:', err);
        showToast('Failed to export project bundle.', 'error');
        return null;
    }
}

export async function importProjectBundle(zip, fileName = 'Project.moodbundle', opts = {}) {
    if (!zip || !zip.files) throw new Error('Invalid bundle archive');
    const bundleKey = Object.keys(zip.files).find((k) => !zip.files[k].dir && (k === 'bundle.json' || k.endsWith('/bundle.json')));
    if (!bundleKey) throw new Error('Archive missing bundle.json');

    const rootDir = bundleKey.slice(0, bundleKey.length - 'bundle.json'.length);
    const manifestStr = await zip.file(bundleKey).async('string');
    const manifest = JSON.parse(manifestStr);
    if (!manifest || manifest.format !== 'moodbundle' || !Array.isArray(manifest.boards) || manifest.boards.length === 0) {
        throw new Error('Invalid .moodbundle manifest');
    }

    const { extractedImages, extractedVideos, extractedFiles, imgRemap, vidRemap, fileRemap } = await _extractBundleZipMediaForReadonly(
        zip,
        rootDir,
        manifest,
        state.globalImageCache,
        state.globalVideoCache
    );

    const newGroupId = nextProjectGroupId();
    const boardIdRemap = new Map();
    manifest.boards.forEach((entry) => {
        if (entry && entry.id != null) {
            boardIdRemap.set(String(entry.id), nextProjectId());
        }
    });

    const mergedCachePreview = () => ({ ...state.globalImageCache, ...extractedImages });
    const parsedBoards = [];
    for (let i = 0; i < manifest.boards.length; i++) {
        const entry = manifest.boards[i];
        if (!entry || entry.id == null) continue;
        const boardPath = entry.path || `boards/${entry.id}/data.json`;
        const zipEntry = zip.file(rootDir + boardPath) || zip.file(boardPath);
        if (!zipEntry) {
            throw new Error(`Missing board payload: ${boardPath}`);
        }
        const rawStr = await zipEntry.async('string');
        const data = JSON.parse(rawStr);
        if (!data || typeof data !== 'object') {
            throw new Error(`Invalid board JSON: ${boardPath}`);
        }

        if (data.globalImageCache && typeof data.globalImageCache === 'object') {
            for (const [k, v] of Object.entries(data.globalImageCache)) {
                if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, v)) {
                    imgRemap[k] = imgRemap[v];
                } else if (typeof v === 'string' && _isSafeInlineImageDataUrl(v)) {
                    const cleanVal = v.trim();
                    const cur = mergedCachePreview();
                    let targetKey = k;
                    if (!_isSafeImportedCacheKey(targetKey)
                        || (Object.prototype.hasOwnProperty.call(cur, targetKey) && cur[targetKey] !== cleanVal)) {
                        targetKey = _allocateUniqueCacheKey(cur, 'bundle_img');
                    }
                    extractedImages[targetKey] = cleanVal;
                    imgRemap[k] = targetKey;
                }
            }
            delete data.globalImageCache;
        }
        if (data.globalVideoCache && typeof data.globalVideoCache === 'object') {
            for (const [k, v] of Object.entries(data.globalVideoCache)) {
                if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(vidRemap, v)) {
                    vidRemap[k] = vidRemap[v];
                }
            }
            delete data.globalVideoCache;
        }
        if (data.globalFileCache && typeof data.globalFileCache === 'object') {
            for (const [k, v] of Object.entries(data.globalFileCache)) {
                const rel = typeof v === 'string' ? v : v?.path;
                if (rel && Object.prototype.hasOwnProperty.call(fileRemap, rel)) {
                    fileRemap[k] = fileRemap[rel];
                }
            }
            delete data.globalFileCache;
        }

        _stripSyncMetadata(data);
        _rewriteBoardMediaRefs(data, imgRemap, vidRemap, fileRemap);
        _rewriteStoryflowImageIds(data, imgRemap);
        _sanitizeImportedBoardData(data, { ...state.globalImageCache, ...extractedImages }, { ...state.globalVideoCache, ...extractedVideos });

        const boardType = entry.type || (Array.isArray(data.frames) ? 'storyflow' : (Array.isArray(data.groups) ? 'moodgantt' : 'moodinfinite'));
        const newBoardId = boardIdRemap.get(String(entry.id)) || nextProjectId();
        _remapBundleCrossBoardRefs(data, boardType, boardIdRemap);

        parsedBoards.push({
            id: newBoardId,
            type: boardType,
            name: getDeduplicatedTabName(entry.name || `Board ${i + 1}`),
            pinned: Boolean(entry.pinned),
            groupId: newGroupId,
            order: state.projects.length + i,
            data,
        });
    }

    if (parsedBoards.length === 0) {
        throw new Error('Bundle contains no valid boards');
    }

    // All validation passed: commit atomically
    for (const [k, v] of Object.entries(extractedImages)) {
        state.globalImageCache[k] = v;
        markMediaCacheDirty('image');
    }
    for (const [k, v] of Object.entries(extractedVideos)) {
        state.globalVideoCache[k] = v;
        markMediaCacheDirty('video');
    }
    for (const [k, v] of Object.entries(extractedFiles)) {
        state.globalFileCache[k] = v;
        markMediaCacheDirty('file');
    }

    const baseGroupName = (manifest.projectGroup && manifest.projectGroup.name)
        ? manifest.projectGroup.name
        : String(fileName || 'Imported Project').replace(/\.moodbundle$/i, '');
    const newGroup = normalizeProjectGroup({
        ...(manifest.projectGroup && typeof manifest.projectGroup === 'object' ? manifest.projectGroup : {}),
        id: newGroupId,
        name: getDeduplicatedProjectGroupName(baseGroupName),
        collapsed: false,
    });
    if (!Array.isArray(state.projectGroups)) state.projectGroups = [];
    state.projectGroups.push(newGroup);
    state.sharedWorkers = getSharedWorkers();

    if (state.projects.length === 1) {
        const only = state.projects[0];
        const activeItemsCount = (only && String(state.activeProjectId) === String(only.id) && Array.isArray(state.items))
            ? state.items.length
            : 0;
        const storedItemsCount = Array.isArray(only?.data?.items) ? only.data.items.length : 0;
        const isUntouchedEmptyDefault = Boolean(
            only
            && only.type === 'moodinfinite'
            && !only.groupId
            && !only.pinned
            && !only.data?._cloudFileId
            && activeItemsCount === 0
            && storedItemsCount === 0
        );
        if (isUntouchedEmptyDefault) {
            state.projects.splice(0, 1);
            if (typeof HistoryManager.removeScope === 'function') {
                HistoryManager.removeScope('board:' + String(only.id));
            }
        }
    }

    parsedBoards.forEach((b) => {
        migrateLegacyProject(b);
        if (b.type === 'moodinfinite' && Array.isArray(b.data?.items)) {
            restoreImages(b.data.items);
        }
        state.projects.push(b);
        markBoardDirty(b.id);
        HistoryManager.ensureScope('board:' + String(b.id), serializeBoardForHistory(b));
    });
    _normalizeProjectOrdering();

    if (manifest.moodprompts && typeof manifest.moodprompts === 'object') {
        _mergeBundleMoodpromptsIntoStore(manifest.moodprompts, imgRemap, newGroupId);
        await saveMoodpromptsStore(false);
        markMetaDirty('moodprompts');
        window.MoodpromptsManager?.renderPanel?.();
    }

    markMetaDirty('workspace');
    markMetaDirty('shared_workers');
    renderTabs();
    switchTab(parsedBoards[0].id, { force: true });
    await saveToBrowser();
    if (!opts?.silentToast) {
        showToast(t('toastBundleImported', { name: newGroup.name, count: parsedBoards.length }));
    }
    return { importedProjectBundle: true, group: newGroup, boards: parsedBoards };
}

export async function reloadProjectGroupFromBlob(blob, targetGroupId) {
    const group = getProjectGroup(targetGroupId);
    if (!group || !blob || typeof window === 'undefined' || !window.JSZip) return false;

    const zip = await window.JSZip.loadAsync(blob);
    const bundleKey = Object.keys(zip.files).find((k) => !zip.files[k].dir && (k === 'bundle.json' || k.endsWith('/bundle.json')));
    if (!bundleKey) return false;

    const rootDir = bundleKey.slice(0, bundleKey.length - 'bundle.json'.length);
    const manifestStr = await zip.file(bundleKey).async('string');
    const manifest = JSON.parse(manifestStr);
    if (!manifest || manifest.format !== 'moodbundle' || !Array.isArray(manifest.boards) || manifest.boards.length === 0) {
        return false;
    }

    const { extractedImages, extractedVideos, extractedFiles, imgRemap, vidRemap, fileRemap } = await _extractBundleZipMediaForReadonly(
        zip,
        rootDir,
        manifest,
        state.globalImageCache,
        state.globalVideoCache
    );

    const boardIdRemap = new Map();
    manifest.boards.forEach((entry) => {
        if (entry && entry.id != null) {
            boardIdRemap.set(String(entry.id), nextProjectId());
        }
    });

    const mergedCachePreview = () => ({ ...state.globalImageCache, ...extractedImages });
    const parsedBoards = [];
    for (let i = 0; i < manifest.boards.length; i++) {
        const entry = manifest.boards[i];
        if (!entry || entry.id == null) continue;
        const boardPath = entry.path || `boards/${entry.id}/data.json`;
        const zipEntry = zip.file(rootDir + boardPath) || zip.file(boardPath);
        if (!zipEntry) continue;
        const rawStr = await zipEntry.async('string');
        const data = JSON.parse(rawStr);
        if (!data || typeof data !== 'object') continue;

        if (data.globalImageCache && typeof data.globalImageCache === 'object') {
            for (const [k, v] of Object.entries(data.globalImageCache)) {
                if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, v)) {
                    imgRemap[k] = imgRemap[v];
                } else if (typeof v === 'string' && _isSafeInlineImageDataUrl(v)) {
                    const cleanVal = v.trim();
                    const cur = mergedCachePreview();
                    let targetKey = k;
                    if (!_isSafeImportedCacheKey(targetKey)
                        || (Object.prototype.hasOwnProperty.call(cur, targetKey) && cur[targetKey] !== cleanVal)) {
                        targetKey = _allocateUniqueCacheKey(cur, 'bundle_img');
                    }
                    extractedImages[targetKey] = cleanVal;
                    imgRemap[k] = targetKey;
                }
            }
            delete data.globalImageCache;
        }
        if (data.globalVideoCache && typeof data.globalVideoCache === 'object') {
            for (const [k, v] of Object.entries(data.globalVideoCache)) {
                if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(vidRemap, v)) {
                    vidRemap[k] = vidRemap[v];
                }
            }
            delete data.globalVideoCache;
        }
        if (data.globalFileCache && typeof data.globalFileCache === 'object') {
            for (const [k, v] of Object.entries(data.globalFileCache)) {
                const rel = typeof v === 'string' ? v : v?.path;
                if (rel && Object.prototype.hasOwnProperty.call(fileRemap, rel)) {
                    fileRemap[k] = fileRemap[rel];
                }
            }
            delete data.globalFileCache;
        }

        _stripSyncMetadata(data);
        _rewriteBoardMediaRefs(data, imgRemap, vidRemap, fileRemap);
        _rewriteStoryflowImageIds(data, imgRemap);
        _sanitizeImportedBoardData(data, { ...state.globalImageCache, ...extractedImages }, { ...state.globalVideoCache, ...extractedVideos });

        const boardType = entry.type || (Array.isArray(data.frames) ? 'storyflow' : (Array.isArray(data.groups) ? 'moodgantt' : 'moodinfinite'));
        const newBoardId = boardIdRemap.get(String(entry.id)) || nextProjectId();
        _remapBundleCrossBoardRefs(data, boardType, boardIdRemap);

        parsedBoards.push({
            id: newBoardId,
            type: boardType,
            name: entry.name || `Board ${i + 1}`,
            pinned: Boolean(entry.pinned),
            groupId: group.id,
            order: i,
            data,
        });
    }

    if (parsedBoards.length === 0) return false;

    const oldBoards = getBoardsInGroup(group.id);
    const oldIdSet = new Set(oldBoards.map((b) => String(b.id)));
    const activeIdxInGroup = oldBoards.findIndex((b) => String(b.id) === String(state.activeProjectId));
    const wasActiveInGroup = activeIdxInGroup >= 0;
    const insertAt = state.projects.findIndex((p) => p && String(p.groupId) === String(group.id));

    for (const [k, v] of Object.entries(extractedImages)) {
        state.globalImageCache[k] = v;
        markMediaCacheDirty('image');
    }
    for (const [k, v] of Object.entries(extractedVideos)) {
        state.globalVideoCache[k] = v;
        markMediaCacheDirty('video');
    }
    for (const [k, v] of Object.entries(extractedFiles)) {
        state.globalFileCache[k] = v;
        markMediaCacheDirty('file');
    }

    oldBoards.forEach((b) => {
        if (b && b.type === 'moodinfinite') {
            pauseAndReleaseVideos(String(b.id) === String(state.activeProjectId) ? state.items : b.data?.items);
        }
        HistoryManager.deleteScope('board:' + String(b.id));
    });

    const nextProjects = state.projects.filter((p) => !p || !oldIdSet.has(String(p.id)));
    const safeInsertAt = insertAt >= 0 ? Math.min(insertAt, nextProjects.length) : nextProjects.length;
    nextProjects.splice(safeInsertAt, 0, ...parsedBoards);
    state.projects = nextProjects;

    if (manifest.projectGroup && typeof manifest.projectGroup === 'object') {
        const mg = manifest.projectGroup;
        if (typeof mg.name === 'string' && mg.name.trim()) group.name = mg.name.trim();
        if (typeof mg.color === 'string' && mg.color.trim()) group.color = mg.color.trim();
        if (mg.sharedNotes != null) group.sharedNotes = String(mg.sharedNotes);
        if (Array.isArray(mg.sharedWorkers)) group.sharedWorkers = mg.sharedWorkers.slice();
        if (mg.sharedVariables && typeof mg.sharedVariables === 'object' && !Array.isArray(mg.sharedVariables)) {
            group.sharedVariables = { ...mg.sharedVariables };
        }
    }
    state.sharedWorkers = getSharedWorkers();

    parsedBoards.forEach((b) => {
        migrateLegacyProject(b);
        if (b.type === 'moodinfinite' && Array.isArray(b.data?.items)) {
            restoreImages(b.data.items);
        }
        markBoardDirty(b.id);
        HistoryManager.ensureScope('board:' + String(b.id), serializeBoardForHistory(b));
    });
    _normalizeProjectOrdering();

    if (manifest.moodprompts && typeof manifest.moodprompts === 'object') {
        _mergeBundleMoodpromptsIntoStore(manifest.moodprompts, imgRemap, group.id);
        await saveMoodpromptsStore(false);
        markMetaDirty('moodprompts');
        window.MoodpromptsManager?.renderPanel?.();
    }

    markMetaDirty('project_groups');
    markMetaDirty('workspace');
    markMetaDirty('shared_workers');
    renderTabs();

    if (wasActiveInGroup) {
        const targetBoard = parsedBoards[Math.min(activeIdxInGroup, parsedBoards.length - 1)] || parsedBoards[0];
        if (targetBoard) switchTab(targetBoard.id, { force: true });
    }
    return true;
}

export function loadFileFromObject(t, opts = null) {
    const lowerName = String(t?.name || '').toLowerCase();
    if (lowerName.endsWith('.zip') || lowerName.endsWith('.mood') || lowerName.endsWith('.moodbundle')) {
        return window.JSZip.loadAsync(t).then(async (zip) => {
            const bundleKey = Object.keys(zip.files).find((k) => !zip.files[k].dir && (k === 'bundle.json' || k.endsWith('/bundle.json')));
            if (bundleKey) {
                return await importProjectBundle(zip, t.name, opts || {});
            }
            const rootKey = Object.keys(zip.files).find((k) => k.endsWith('data.json'));
            if (!rootKey) {
                showToast('Invalid project format', 'error');
                return null;
            }
            const rootDirName = rootKey.split('data.json')[0];
            const jsonStr = await zip.file(rootKey).async('string');
            const data = JSON.parse(jsonStr);

            if (data && Array.isArray(data.prompts)) {
                const extractedImages = await _extractMoodpromptZipImages(zip, rootDirName, data);
                if (data.globalImageCache && typeof data.globalImageCache === 'object') {
                    for (const [id, val] of Object.entries(data.globalImageCache)) {
                        if (_isSafeImportedCacheKey(id) && _isSafeInlineImageDataUrl(val) && !Object.prototype.hasOwnProperty.call(extractedImages, id)) {
                            extractedImages[id] = val.trim();
                        }
                    }
                }
                delete data.globalImageCache;
                delete data.globalVideoCache;
                _stripSyncMetadata(data);
                if (opts && opts.mergeGlobalSync === true) {
                    _sanitizeImportedBoardData(data, { ...state.globalImageCache, ...extractedImages }, state.globalVideoCache);
                    const mergeRes = await mergeCloudMoodpromptsData(data, {
                        imageMap: extractedImages,
                        skipSave: true,
                    });
                    await saveMoodpromptsStore(true, { fromCloudSync: true });
                    const isDesktop = typeof window === 'undefined' || !window.matchMedia || !window.matchMedia('(max-width: 768px)').matches;
                    const activeProj = state.projects.find((p) => p && (p.id === state.activeProjectId || String(p.id) === String(state.activeProjectId)));
                    if (!isShareReadOnly() && isDesktop && (!activeProj || activeProj.type === 'moodinfinite' || activeProj.type === 'storyflow')) {
                        openMoodprompts({ focus: false });
                    }
                    return {
                        importedToMoodprompts: true,
                        mergedCloudSync: true,
                        importedCount: (mergeRes.addedFromRemote || 0) + (mergeRes.updatedFromRemote || 0),
                        mergeResult: mergeRes,
                    };
                }
                const created = loadFileAsNewTab(data, t.name, {
                    imageMap: extractedImages,
                    deferSave: true,
                    silentToast: Boolean(opts && opts.silentToast),
                });
                await saveMoodpromptsStore(true);
                return created;
            }

            await _extractZipMediaWithRemap(zip, rootDirName, data);
            delete data.globalImageCache;
            delete data.globalVideoCache;
            _stripSyncMetadata(data);
            _sanitizeImportedBoardData(data, state.globalImageCache, state.globalVideoCache);
            const created = loadFileAsNewTab(data, t.name, opts);
            scheduleAutoSave();
            return created;
        }).catch((err) => {
            console.error('Failed to unpack project:', err);
            showToast('Failed to unpack project', 'error');
            return null;
        });
    }
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = async (ev) => {
            const created = loadFileAsNewTab(ev.target.result, t.name, {
                deferSave: true,
                silentToast: Boolean(opts && opts.silentToast),
            });
            if (created && created.importedToMoodprompts) {
                await saveMoodpromptsStore(true);
            } else if (created) {
                scheduleAutoSave();
            }
            resolve(created);
        };
        reader.onerror = () => {
            showToast('Failed to read project file', 'error');
            resolve(null);
        };
        reader.readAsText(t);
    });
}

async function _realReloadCurrentProjectFromBlob(blob, targetProjectId = null) {
    const expectedId = targetProjectId ?? state.activeProjectId;
    const targetProject = state.projects.find((p) => p.id === expectedId);
    if (!targetProject) return false;

    try {
        const zip = await window.JSZip.loadAsync(blob);
        const rootKey = Object.keys(zip.files).find((k) => k.endsWith('data.json'));
        if (!rootKey) return false;

        const rootDirName = rootKey.split('data.json')[0];
        const jsonStr = await zip.file(rootKey).async('string');
        const data = JSON.parse(jsonStr);

        await _extractZipMediaWithRemap(zip, rootDirName, data);
        delete data.globalImageCache;
        delete data.globalVideoCache;
        _sanitizeImportedBoardData(data, state.globalImageCache, state.globalVideoCache);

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

            pauseAndReleaseVideos(state.activeProjectId === targetProject.id ? state.items : targetProject.data.items);
            targetProject.data.items = [
                ...processedItems.filter((i) => i.type !== 'comment'),
                ...processedItems.filter((i) => i.type === 'comment'),
            ];
            delete targetProject.data.historyStack;
            delete targetProject.data.historyIndex;
            HistoryManager.resetScope('board:' + String(targetProject.id), null);
            markBoardDirty(targetProject.id);

            if (state.activeProjectId === targetProject.id) {
                state.canvasBackgroundColor = bg;
                state.accentColor = acc;
                state.gridColor = grd;
                state.showGrid = t.showGrid ?? true;
                state.snapToGrid = t.snapToGrid ?? true;
                state.showDropShadow = t.showDropShadow ?? true;
                state.gridSize = t.gridSize || 50;
                state.gridOpacity = t.gridOpacity || 0.05;
                if (t.cameraOffset) state.cameraOffset = t.cameraOffset;
                if (t.cameraZoom) state.cameraZoom = t.cameraZoom;
                state.selectedItems = [];
                callHook('updateSelectionToolbar');
                state.items = targetProject.data.items;
                callHook('updateUIColors');
                saveStateForUndo();
                callHook('requestUpdate');
            }
        } else {
            _stripSyncMetadata(data);
            targetProject.data = { ...targetProject.data, ...data };
            HistoryManager.resetScope('board:' + String(targetProject.id), serializeBoardForHistory(targetProject));
            markBoardDirty(targetProject.id);
            if (state.activeProjectId === targetProject.id) {
                switchTab(state.activeProjectId, { force: true });
            }
        }
        return true;
    } catch (e) {
        console.error('Failed to reload project from blob:', e);
        return false;
    }
}

let _reloadCurrentProjectFromBlobImpl = _realReloadCurrentProjectFromBlob;

export function reloadCurrentProjectFromBlob(...args) {
    return _reloadCurrentProjectFromBlobImpl.apply(this, args);
}

export function __getReloadCurrentProjectFromBlob() {
    return _reloadCurrentProjectFromBlobImpl;
}

export function __setReloadCurrentProjectFromBlob(next) {
    _reloadCurrentProjectFromBlobImpl = typeof next === 'function' ? next : _realReloadCurrentProjectFromBlob;
}

async function _loadSharedBundleFromZip(zip, bundleKey, meta = {}) {
    const rootDir = bundleKey.slice(0, bundleKey.length - 'bundle.json'.length);
    const manifestStr = await zip.file(bundleKey).async('string');
    const manifest = JSON.parse(manifestStr);
    if (!manifest || manifest.format !== 'moodbundle' || !Array.isArray(manifest.boards) || manifest.boards.length === 0) {
        throw new Error('Invalid shared .moodbundle manifest');
    }

    const { extractedImages, extractedVideos, extractedFiles, imgRemap, vidRemap, fileRemap } = await _extractBundleZipMediaForReadonly(zip, rootDir, manifest);
    const includeGenMeta = manifest.includeGenMeta === true;

    const loadedBoards = [];
    for (let i = 0; i < manifest.boards.length; i++) {
        const entry = manifest.boards[i];
        if (!entry || entry.id == null) continue;
        const boardPath = entry.path || `boards/${entry.id}/data.json`;
        const zipEntry = zip.file(rootDir + boardPath) || zip.file(boardPath);
        if (!zipEntry) continue;
        const rawStr = await zipEntry.async('string');
        const data = JSON.parse(rawStr);
        if (!data || typeof data !== 'object') continue;

        if (data.globalImageCache && typeof data.globalImageCache === 'object') {
            for (const [k, v] of Object.entries(data.globalImageCache)) {
                if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, v)) {
                    imgRemap[k] = imgRemap[v];
                } else if (typeof v === 'string' && _isSafeInlineImageDataUrl(v) && !extractedImages[k]) {
                    extractedImages[k] = v.trim();
                }
            }
            delete data.globalImageCache;
        }
        if (data.globalVideoCache && typeof data.globalVideoCache === 'object') {
            for (const [k, v] of Object.entries(data.globalVideoCache)) {
                if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(vidRemap, v)) {
                    vidRemap[k] = vidRemap[v];
                } else if (typeof v === 'string' && _isSafeInlineVideoDataUrl(v) && !extractedVideos[k]) {
                    extractedVideos[k] = v.trim();
                }
            }
            delete data.globalVideoCache;
        }
        if (data.globalFileCache && typeof data.globalFileCache === 'object') {
            for (const [k, metaVal] of Object.entries(data.globalFileCache)) {
                const rel = typeof metaVal === 'string' ? metaVal : metaVal?.path;
                if (rel && Object.prototype.hasOwnProperty.call(fileRemap, rel)) {
                    fileRemap[k] = fileRemap[rel];
                }
            }
            delete data.globalFileCache;
        }

        _stripSyncMetadata(data);
        _rewriteBoardMediaRefs(data, imgRemap, vidRemap, fileRemap);
        _rewriteStoryflowImageIds(data, imgRemap);
        _sanitizeImportedBoardData(data, extractedImages, extractedVideos);

        const boardType = entry.type || (Array.isArray(data.frames) ? 'storyflow' : (Array.isArray(data.groups) ? 'moodgantt' : 'moodinfinite'));
        const proj = {
            id: String(entry.id),
            type: boardType,
            name: entry.name || `Board ${i + 1}`,
            pinned: Boolean(entry.pinned),
            order: Number.isFinite(Number(entry.order)) ? Number(entry.order) : i,
            data,
        };
        migrateLegacyProject(proj);

        if (proj.type === 'moodinfinite') {
            const rawItems = Array.isArray(proj.data.items) ? proj.data.items : [];
            const cleanItems = includeGenMeta ? rawItems : stripGenMetaFromItems(rawItems);
            proj.data.items = [
                ...cleanItems.filter((item) => item.type !== 'comment'),
                ...cleanItems.filter((item) => item.type === 'comment'),
            ];
            proj.data.canvasBackgroundColor = proj.data.canvasBackgroundColor || '#121110';
            proj.data.accentColor = proj.data.accentColor || '#D4A359';
            proj.data.gridColor = proj.data.gridColor || '#F4F1EA';
            proj.data.cameraOffset = proj.data.cameraOffset || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
            proj.data.cameraZoom = proj.data.cameraZoom || 1;
            delete proj.data.historyStack;
            delete proj.data.historyIndex;
        } else if (proj.type === 'storyflow') {
            proj.data.frames = Array.isArray(proj.data.frames) ? proj.data.frames : [];
            proj.data.canvasBackgroundColor = proj.data.canvasBackgroundColor || '#121110';
        } else if (proj.type === 'moodgantt') {
            proj.data.groups = Array.isArray(proj.data.groups) ? proj.data.groups : [];
        }
        loadedBoards.push(proj);
    }

    if (loadedBoards.length === 0) {
        throw new Error('Shared .moodbundle contains no valid boards');
    }

    const groupObj = normalizeProjectGroup({
        ...(manifest.projectGroup && typeof manifest.projectGroup === 'object' ? manifest.projectGroup : {}),
        id: (manifest.projectGroup && manifest.projectGroup.id) ? String(manifest.projectGroup.id) : nextProjectGroupId(),
        name: (manifest.projectGroup && manifest.projectGroup.name) || meta.boardTitle || t('bundleSharedProject'),
        collapsed: false,
    });
    loadedBoards.forEach((b) => { b.groupId = groupObj.id; });

    pauseAndReleaseVideos(state.items);
    state.projects.forEach((p) => pauseAndReleaseVideos(p?.data?.items));
    HistoryManager.clearAllScopes();

    state.globalImageCache = extractedImages;
    state.globalVideoCache = extractedVideos;
    state.globalFileCache = extractedFiles;
    state.projectGroups = [groupObj];
    state.projects = loadedBoards;
    _normalizeProjectOrdering();
    state.selectedItems = [];
    state.activeProjectId = null;
    state._sharedBundleMeta = { manifest, group: groupObj, boards: loadedBoards };
    state._sharedBundleMoodprompts = (manifest.moodprompts && typeof manifest.moodprompts === 'object')
        ? manifest.moodprompts
        : null;

    loadedBoards.forEach((b) => {
        if (b.type === 'moodinfinite') restoreImages(b.data.items);
    });

    renderTabs();
    const firstBoard = state.projects[0];
    switchTab(firstBoard.id, { force: true });
    updateUndoRedoButtonState();
    callHook('resizeCanvas');
    callHook('updateUIColors');

    requestAnimationFrame(() => {
        if (firstBoard.type === 'moodinfinite') {
            if (state.items.length > 0) callHook('focusOnSelection');
            else callHook('centerView');
        }
        callHook('syncGenMetaSearchVisibility');
        updateUndoRedoButtonState();
        callHook('requestUpdate');
    });

    return { isBundle: true, group: groupObj, boards: loadedBoards, primary: firstBoard };
}

export async function loadSharedProjectFromBlob(blob, meta = {}) {
    if (!blob) throw new Error('Shared project payload is empty');

    let data = null;
    const extractedImages = {};
    const extractedVideos = {};
    const extractedFiles = {};

    let loadedAsZip = false;
    if (window.JSZip && typeof blob.arrayBuffer === 'function') {
        try {
            const zip = await window.JSZip.loadAsync(blob);
            const bundleKey = Object.keys(zip.files).find((k) => !zip.files[k].dir && (k === 'bundle.json' || k.endsWith('/bundle.json')));
            if (bundleKey) {
                loadedAsZip = true;
                return await _loadSharedBundleFromZip(zip, bundleKey, meta);
            }
            const rootKey = Object.keys(zip.files).find((k) => !zip.files[k].dir && (k === 'data.json' || k.endsWith('/data.json')));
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
                        const bytes = await entry.async('uint8array');
                        const mime = _detectImageMimeFromBytes(bytes, rel);
                        const b64 = _bytesToBase64(bytes);
                        extractedImages[id] = `data:${mime};base64,${b64}`;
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

            const fileEntries = Object.entries(data.globalFileCache || {});
            await Promise.all(fileEntries.map(async ([id, metaVal]) => {
                if (!_isSafeImportedCacheKey(id)) return;
                const rel = typeof metaVal === 'string' ? metaVal : metaVal?.path;
                if (typeof rel === 'string' && rel.startsWith('files/')) {
                    const entry = zip.file(rootDirName + rel) || zip.file(rel);
                    if (entry) {
                        const rawBlob = await entry.async('blob');
                        const mime = String(metaVal?.mime || rawBlob.type || 'application/octet-stream');
                        const typedBlob = rawBlob.type === mime ? rawBlob : new Blob([rawBlob], { type: mime });
                        extractedFiles[id] = {
                            blob: typedBlob,
                            name: String(metaVal?.name || rel.split('/').pop() || 'attachment'),
                            mime,
                            size: Number(metaVal?.size) || typedBlob.size || 0,
                        };
                    }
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

    pauseAndReleaseVideos(state.items);
    state.projects.forEach((p) => pauseAndReleaseVideos(p?.data?.items));
    HistoryManager.clearAllScopes();

    state.globalImageCache = extractedImages;
    state.globalVideoCache = extractedVideos;
    state.globalFileCache = extractedFiles;
    state.projects = [];
    state.selectedItems = [];
    state.activeProjectId = null;

    const proj = {
        id: nextProjectId(),
        type: boardType,
        name: (meta && meta.boardTitle) || envelopeName || t('bundleSharedBoard'),
        pinned: false,
        data,
    };

    migrateLegacyProject(proj);

    if (proj.type === 'moodinfinite') {
        const rawItems = Array.isArray(proj.data.items) ? proj.data.items : [];
        const cleanItems = stripGenMetaFromItems(rawItems);
        restoreImages(cleanItems);
        proj.data.items = [
            ...cleanItems.filter((i) => i.type !== 'comment'),
            ...cleanItems.filter((i) => i.type === 'comment'),
        ];
        proj.data.canvasBackgroundColor = proj.data.canvasBackgroundColor || '#121110';
        proj.data.accentColor = proj.data.accentColor || '#D4A359';
        proj.data.gridColor = proj.data.gridColor || '#F4F1EA';
        proj.data.cameraOffset = proj.data.cameraOffset || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
        proj.data.cameraZoom = proj.data.cameraZoom || 1;
        delete proj.data.historyStack;
        delete proj.data.historyIndex;
    } else if (proj.type === 'moodprompt') {
        proj.data.prompts = Array.isArray(proj.data.prompts) ? proj.data.prompts : [];
        proj.data.canvasBackgroundColor = proj.data.canvasBackgroundColor || '#121110';
    } else if (proj.type === 'storyflow') {
        proj.data.frames = Array.isArray(proj.data.frames) ? proj.data.frames : [];
        proj.data.canvasBackgroundColor = proj.data.canvasBackgroundColor || '#121110';
    } else if (proj.type === 'moodgantt') {
        proj.data.groups = Array.isArray(proj.data.groups) ? proj.data.groups : [];
    }

    state.projects.push(proj);
    renderTabs();
    switchTab(proj.id, { force: true });
    updateUndoRedoButtonState();
    callHook('resizeCanvas');
    callHook('updateUIColors');

    requestAnimationFrame(() => {
        if (proj.type === 'moodinfinite') {
            if (state.items.length > 0) callHook('focusOnSelection');
            else callHook('centerView');
        }
        callHook('syncGenMetaSearchVisibility');
        updateUndoRedoButtonState();
        callHook('requestUpdate');
    });

    return proj;
}

async function _readLegacyLocalforageIfPresent() {
    if (typeof window === 'undefined' || !window.localforage || typeof window.localforage.getItem !== 'function') {
        return null;
    }
    if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
        try {
            const dbs = await indexedDB.databases();
            if (!Array.isArray(dbs) || !dbs.some((d) => d && d.name === 'localforage')) {
                return null;
            }
        } catch (_) {
            // proceed with safe read
        }
    }
    const [vidRes, imgRes, workersRes, projRes, mpRes] = await Promise.allSettled([
        window.localforage.getItem('moodinfinite_video_cache'),
        window.localforage.getItem('moodinfinite_cache'),
        window.localforage.getItem('moodinfinite_workers'),
        window.localforage.getItem('moodinfinite_projects'),
        window.localforage.getItem('moodinfinite_moodprompts'),
    ]);
    return {
        videoCache: (vidRes.status === 'fulfilled' && vidRes.value && typeof vidRes.value === 'object') ? vidRes.value : {},
        imageCache: (imgRes.status === 'fulfilled' && imgRes.value && typeof imgRes.value === 'object') ? imgRes.value : {},
        workers: (workersRes.status === 'fulfilled' && Array.isArray(workersRes.value))
            ? workersRes.value.filter((n) => typeof n === 'string' && n.trim())
            : [],
        projects: (projRes.status === 'fulfilled' && Array.isArray(projRes.value)) ? projRes.value : [],
        moodprompts: (mpRes.status === 'fulfilled' && mpRes.value && typeof mpRes.value === 'object') ? mpRes.value : null,
    };
}

function _mergeRestoredMoodprompts(v2Raw, legacyRaw) {
    const v2Mp = normalizeMoodpromptsStore(v2Raw);
    const legMp = legacyRaw ? normalizeMoodpromptsStore(legacyRaw) : null;
    if (!legMp) return v2Mp;

    const seenPromptIds = new Set(v2Mp.prompts.map((p) => (p && p.id != null ? String(p.id) : '')).filter(Boolean));
    for (const p of legMp.prompts) {
        if (!p || typeof p !== 'object') continue;
        const pid = p.id != null ? String(p.id) : '';
        if (pid && seenPromptIds.has(pid)) continue;
        if (pid) seenPromptIds.add(pid);
        v2Mp.prompts.push(p);
    }

    for (const [k, v] of Object.entries(legMp.variables || {})) {
        if (k && k !== '__proto__' && k !== 'constructor' && k !== 'prototype' && !Object.prototype.hasOwnProperty.call(v2Mp.variables, k)) {
            v2Mp.variables[k] = v;
        }
    }

    const seenProvIds = new Set(v2Mp.customProviders.map((cp) => (cp && cp.id ? String(cp.id) : '')).filter(Boolean));
    const seenProvNames = new Set(v2Mp.customProviders.map((cp) => (cp && cp.name ? String(cp.name).trim().toLowerCase() : '')).filter(Boolean));
    for (const cp of legMp.customProviders) {
        if (!cp || typeof cp !== 'object') continue;
        const cpId = cp.id ? String(cp.id) : '';
        const cpName = cp.name ? String(cp.name).trim().toLowerCase() : '';
        if ((cpId && seenProvIds.has(cpId)) || (cpName && seenProvNames.has(cpName))) continue;
        if (cpId) seenProvIds.add(cpId);
        if (cpName) seenProvNames.add(cpName);
        v2Mp.customProviders.push(cp);
    }

    return v2Mp;
}

async function _cloneSharedBundleToLocalWorkspace() {
    const bundleMeta = state._sharedBundleMeta;
    const bundleGroup = bundleMeta?.group || { name: 'Shared Project', color: 'gold' };
    const bundleBoards = state.projects.slice();
    const bundleMp = state._sharedBundleMoodprompts;
    const sharedImages = { ...state.globalImageCache };
    const sharedVideos = { ...state.globalVideoCache };
    const sharedFiles = { ...(state.globalFileCache || {}) };

    // Sync active canvas items if currently on a moodinfinite board
    const curActive = bundleBoards.find((p) => p && String(p.id) === String(state.activeProjectId));
    if (curActive && curActive.type === 'moodinfinite') {
        if (!curActive.data || typeof curActive.data !== 'object') curActive.data = {};
        curActive.data.items = serializeItems(state.items);
        curActive.data.cameraOffset = { ...state.cameraOffset };
        curActive.data.cameraZoom = state.cameraZoom;
    }

    pauseAndReleaseVideos(state.items);
    bundleBoards.forEach((p) => pauseAndReleaseVideos(p?.data?.items));

    const [v2Ws, legacyBundle] = await Promise.all([
        MoodStorage.loadWorkspace({ applyToState: false }),
        _readLegacyLocalforageIfPresent(),
    ]);

    window.__moodShareViewerMode = false;
    window.__pendingShareId = null;
    state._sharedBundleMeta = null;
    state._sharedBundleMoodprompts = null;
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

    const mergedImages = { ...(v2Ws?.imageCache || {}) };
    const mergedVideos = { ...(v2Ws?.videoCache || {}) };
    const mergedFiles = { ...(v2Ws?.fileCache || {}) };
    const mergedProjects = Array.isArray(v2Ws?.projects) ? v2Ws.projects.slice() : [];
    const mergedGroups = Array.isArray(v2Ws?.projectGroups) ? v2Ws.projectGroups.map((g) => normalizeProjectGroup(g)).filter(Boolean) : [];
    const seenProjectIds = new Set(mergedProjects.map((p) => String(p.id)));
    const mergedWorkers = new Set(Array.isArray(v2Ws?.sharedWorkers) ? v2Ws.sharedWorkers : []);

    if (legacyBundle) {
        for (const [k, v] of Object.entries(legacyBundle.imageCache)) {
            if (!Object.prototype.hasOwnProperty.call(mergedImages, k)) mergedImages[k] = v;
        }
        for (const [k, v] of Object.entries(legacyBundle.videoCache)) {
            if (!Object.prototype.hasOwnProperty.call(mergedVideos, k)) mergedVideos[k] = v;
        }
        for (const lp of legacyBundle.projects) {
            if (lp && lp.id != null && !seenProjectIds.has(String(lp.id))) {
                seenProjectIds.add(String(lp.id));
                mergedProjects.push(lp);
                markBoardDirty(lp.id);
            }
        }
        for (const w of legacyBundle.workers) mergedWorkers.add(w);
    }

    state.globalVideoCache = mergedVideos;
    state.globalImageCache = mergedImages;
    state.globalFileCache = mergedFiles;
    setSavedCacheSignatures('', '');
    state.sharedWorkers = Array.from(mergedWorkers);
    state.projectGroups = mergedGroups;
    state.moodpromptsStore = _mergeRestoredMoodprompts(v2Ws?.moodprompts, legacyBundle?.moodprompts);

    mergedProjects.forEach((p) => {
        migrateLegacyProject(p);
        _restoreProjectItemsAndAlignHistory(p);
    });
    if (mergedProjects.some((p) => p && (p.type === 'moodprompt' || Array.isArray(p.data?.prompts)))) {
        await migrateLegacyMoodpromptTabs(mergedProjects, { activeProjectId: v2Ws?.activeProjectId ?? null });
    }

    // Remap shared images, videos & files cleanly into local workspace caches
    const imgRemap = {};
    for (const [oldId, val] of Object.entries(sharedImages)) {
        if (!val) continue;
        let targetId = oldId;
        if (Object.prototype.hasOwnProperty.call(state.globalImageCache, targetId) && state.globalImageCache[targetId] !== val) {
            targetId = _allocateUniqueCacheKey(state.globalImageCache, 'copy_img');
            imgRemap[oldId] = targetId;
        }
        state.globalImageCache[targetId] = val;
        markMediaCacheDirty('image');
    }
    const vidRemap = {};
    for (const [oldId, val] of Object.entries(sharedVideos)) {
        if (!val) continue;
        let targetId = oldId;
        if (Object.prototype.hasOwnProperty.call(state.globalVideoCache, targetId) && state.globalVideoCache[targetId] !== val) {
            targetId = _allocateUniqueCacheKey(state.globalVideoCache, 'copy_vid');
            vidRemap[oldId] = targetId;
        }
        state.globalVideoCache[targetId] = val;
        markMediaCacheDirty('video');
    }
    const fileRemap = {};
    for (const [oldId, val] of Object.entries(sharedFiles)) {
        if (!val) continue;
        let targetId = oldId;
        if (Object.prototype.hasOwnProperty.call(state.globalFileCache, targetId)) {
            targetId = _allocateUniqueCacheKey(state.globalFileCache, 'copy_file');
            fileRemap[oldId] = targetId;
        }
        state.globalFileCache[targetId] = (val && typeof val === 'object' && !(typeof Blob !== 'undefined' && val instanceof Blob)) ? { ...val } : val;
        markMediaCacheDirty('file');
    }

    state.projects = mergedProjects;
    const newGroupId = nextProjectGroupId();
    const clonedGroupName = getDeduplicatedProjectGroupName(bundleGroup?.name || 'Shared Project');
    const newGroup = normalizeProjectGroup({
        ...bundleGroup,
        id: newGroupId,
        name: clonedGroupName,
        collapsed: false,
    });
    if (newGroup.sharedWorkers.length) {
        newGroup.sharedWorkers.forEach((w) => mergedWorkers.add(w));
    }
    state.projectGroups.push(newGroup);
    state.sharedWorkers = getSharedWorkers();

    const boardIdRemap = new Map();
    bundleBoards.forEach((b) => {
        if (b && b.id != null) boardIdRemap.set(String(b.id), nextProjectId());
    });

    const clonedBoards = [];
    bundleBoards.forEach((b, idx) => {
        if (!b) return;
        const newId = boardIdRemap.get(String(b.id)) || nextProjectId();
        let dataClone = JSON.parse(JSON.stringify(b.data || {}, storageReplacer));
        _stripSyncMetadata(dataClone);
        _rewriteBoardMediaRefs(dataClone, imgRemap, vidRemap, fileRemap);
        _rewriteStoryflowImageIds(dataClone, imgRemap);
        _remapBundleCrossBoardRefs(dataClone, b.type, boardIdRemap);
        const clonedBoard = {
            id: newId,
            type: b.type || 'moodinfinite',
            name: getDeduplicatedTabName(b.name || `Board ${idx + 1}`),
            pinned: Boolean(b.pinned),
            groupId: newGroupId,
            order: mergedProjects.length + idx,
            data: dataClone,
        };
        migrateLegacyProject(clonedBoard);
        if (clonedBoard.type === 'moodinfinite') {
            clonedBoard.data.items = stripGenMetaFromItems(Array.isArray(clonedBoard.data.items) ? clonedBoard.data.items : []);
            restoreImages(clonedBoard.data.items);
        }
        mergedProjects.push(clonedBoard);
        clonedBoards.push(clonedBoard);
    });

    // Merge bundled Moodprompts & Custom Providers into local global Moodprompts store
    if (bundleMp && typeof bundleMp === 'object') {
        _mergeBundleMoodpromptsIntoStore(bundleMp, imgRemap, newGroupId);
    }

    _normalizeProjectOrdering();
    state.activeProjectId = null;
    HistoryManager.clearAllScopes();
    state.projects.forEach((p) => {
        if (p && p.id != null) {
            markBoardDirty(p.id);
            HistoryManager.ensureScope('board:' + String(p.id), serializeBoardForHistory(p));
        }
    });
    markMetaDirty('workspace');
    markMetaDirty('shared_workers');
    markMetaDirty('moodprompts');

    renderTabs();
    const firstBoard = clonedBoards[0] || state.projects[0];
    if (firstBoard) {
        switchTab(firstBoard.id, { force: true });
    }
    callHook('resizeCanvas');
    callHook('updateUIColors');
    await saveToBrowser();
    await saveMoodpromptsStore(true);
    window.MoodpromptsManager?.renderPanel?.();

    if (window.CloudSync && typeof window.CloudSync.init === 'function') {
        window.CloudSync.init();
    }
    return { group: newGroup, boards: clonedBoards };
}

export async function cloneSharedBoardToLocalWorkspace() {
    if (state._sharedBundleMeta) {
        return _cloneSharedBundleToLocalWorkspace();
    }
    const activeProj = state.projects.find((p) => p.id === state.activeProjectId);
    if (!activeProj) {
        throw new Error('No active shared board to copy');
    }

    const sharedImages = { ...state.globalImageCache };
    const sharedVideos = { ...state.globalVideoCache };
    const sharedFiles = { ...(state.globalFileCache || {}) };

    let clonedData;
    if (activeProj.type === 'moodinfinite') {
        clonedData = JSON.parse(JSON.stringify({ ...activeProj.data, items: [] }, storageReplacer));
        clonedData.items = stripGenMetaFromItems(serializeItems(state.items));
        delete clonedData.historyStack;
        delete clonedData.historyIndex;
    } else {
        clonedData = JSON.parse(JSON.stringify(activeProj.data || {}, storageReplacer));
    }
    _stripSyncMetadata(clonedData);

    const usedImgIds = new Set();
    const usedVidIds = new Set();
    const usedFileIds = new Set();
    const collectItemMediaIds = (arr) => {
        if (!Array.isArray(arr)) return;
        arr.forEach((item) => {
            if (!item || typeof item !== 'object') return;
            if (item.imageId) usedImgIds.add(item.imageId);
            if (item.videoId) usedVidIds.add(item.videoId);
            if (item.fileId) usedFileIds.add(item.fileId);
            if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                Object.values(item.cells).forEach((cell) => {
                    if (cell && cell.imageId) usedImgIds.add(cell.imageId);
                });
            }
            if (Array.isArray(item.items)) collectItemMediaIds(item.items);
        });
    };

    const isCloningLegacyMoodprompt = activeProj.type === 'moodprompt' || Array.isArray(activeProj.data?.prompts);

    if (activeProj.type === 'moodinfinite') {
        collectItemMediaIds(clonedData.items);
        if (Array.isArray(clonedData.snapshots)) {
            clonedData.snapshots.forEach((snap) => collectItemMediaIds(snap?.items));
        }
    } else if (activeProj.type === 'storyflow') {
        (clonedData.frames || []).forEach((f) => {
            if (f && typeof f.image === 'string' && Object.prototype.hasOwnProperty.call(sharedImages, f.image)) {
                usedImgIds.add(f.image);
            }
        });
    } else if (activeProj.type === 'moodgantt') {
        (clonedData.groups || []).forEach((g) => {
            (g.tasks || []).forEach((t) => {
                if (t && t.attachment && sharedImages[t.attachment]) usedImgIds.add(t.attachment);
            });
        });
    } else if (isCloningLegacyMoodprompt) {
        (clonedData.prompts || []).forEach((p) => {
            if (p?.image1Id && sharedImages[p.image1Id]) usedImgIds.add(p.image1Id);
            if (p?.image2Id && sharedImages[p.image2Id]) usedImgIds.add(p.image2Id);
            if (p?.image1 && sharedImages[p.image1]) usedImgIds.add(p.image1);
            if (p?.image2 && sharedImages[p.image2]) usedImgIds.add(p.image2);
        });
    }

    pauseAndReleaseVideos(state.items);

    const [v2Ws, legacyBundle] = await Promise.all([
        MoodStorage.loadWorkspace({ applyToState: false }),
        _readLegacyLocalforageIfPresent(),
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

    const mergedImages = { ...(v2Ws?.imageCache || {}) };
    const mergedVideos = { ...(v2Ws?.videoCache || {}) };
    const mergedFiles = { ...(v2Ws?.fileCache || {}) };
    const mergedProjects = Array.isArray(v2Ws?.projects) ? v2Ws.projects.slice() : [];
    const seenProjectIds = new Set(mergedProjects.map((p) => String(p.id)));
    const mergedWorkers = new Set(Array.isArray(v2Ws?.sharedWorkers) ? v2Ws.sharedWorkers : []);

    if (legacyBundle) {
        for (const [k, v] of Object.entries(legacyBundle.imageCache)) {
            if (!Object.prototype.hasOwnProperty.call(mergedImages, k)) {
                mergedImages[k] = v;
            }
        }
        for (const [k, v] of Object.entries(legacyBundle.videoCache)) {
            if (!Object.prototype.hasOwnProperty.call(mergedVideos, k)) {
                mergedVideos[k] = v;
            }
        }
        for (const lp of legacyBundle.projects) {
            if (lp && lp.id != null && !seenProjectIds.has(String(lp.id))) {
                seenProjectIds.add(String(lp.id));
                mergedProjects.push(lp);
                markBoardDirty(lp.id);
            }
        }
        for (const w of legacyBundle.workers) mergedWorkers.add(w);
    }

    state.globalVideoCache = mergedVideos;
    state.globalImageCache = mergedImages;
    state.globalFileCache = mergedFiles;
    setSavedCacheSignatures('', '');
    state.sharedWorkers = Array.from(mergedWorkers);
    // CRITICAL: Restore visitor's global Moodprompts store BEFORE saveToBrowser() so cloning never wipes it
    state.moodpromptsStore = _mergeRestoredMoodprompts(v2Ws?.moodprompts, legacyBundle?.moodprompts);

    mergedProjects.forEach((p) => {
        migrateLegacyProject(p);
        _restoreProjectItemsAndAlignHistory(p);
    });

    if (mergedProjects.some((p) => p && (p.type === 'moodprompt' || Array.isArray(p.data?.prompts)))) {
        await migrateLegacyMoodpromptTabs(mergedProjects, { activeProjectId: v2Ws?.activeProjectId ?? null });
    }

    if (isCloningLegacyMoodprompt) {
        importLegacyMoodpromptData(clonedData, {
            sourceName: activeProj.name || 'Shared Moodprompts',
            imageMap: sharedImages,
            skipSave: true,
            skipOpen: true,
            skipToast: true,
        });

        state.projects = mergedProjects;
        state.sharedWorkers = getSharedWorkers();

        if (!state.projects.some((p) => p && p.type === 'moodinfinite')) {
            const defaultBoard = {
                id: nextProjectId(),
                type: 'moodinfinite',
                name: getDeduplicatedTabName('Board 1'),
                pinned: false,
                data: {
                    items: [],
                    cameraOffset: { x: window.innerWidth / 2, y: (window.innerHeight - 48) / 2 },
                    cameraZoom: 1,
                    canvasBackgroundColor: state.defaultCanvasBg,
                    accentColor: state.defaultAccent,
                    gridColor: state.defaultGridColor,
                },
            };
            state.projects.push(defaultBoard);
        }

        const preferredExisting = (v2Ws?.activeProjectId != null)
            ? state.projects.find((p) => p && (p.id === v2Ws.activeProjectId || String(p.id) === String(v2Ws.activeProjectId)) && p.type !== 'moodgantt')
            : null;
        const targetBoard = preferredExisting
            || state.projects.find((p) => p && p.type === 'moodinfinite')
            || state.projects.find((p) => p && p.type === 'storyflow')
            || state.projects[0];

        state.activeProjectId = null;
        HistoryManager.clearAllScopes();
        state.projects.forEach((p) => {
            if (p && p.id != null) {
                markBoardDirty(p.id);
                HistoryManager.ensureScope('board:' + String(p.id), serializeBoardForHistory(p));
            }
        });
        markMetaDirty('workspace');
        markMetaDirty('shared_workers');
        markMetaDirty('moodprompts');

        renderTabs();
        switchTab(targetBoard.id, { force: true });
        callHook('resizeCanvas');
        callHook('updateUIColors');
        await saveToBrowser();
        await saveMoodpromptsStore(true);

        if (window.CloudSync && typeof window.CloudSync.init === 'function') {
            window.CloudSync.init();
        }
        const isDesktop = typeof window === 'undefined' || !window.matchMedia || !window.matchMedia('(max-width: 768px)').matches;
        if (isDesktop) {
            openMoodprompts({ focus: false });
        }
        return targetBoard;
    }

    const imgRemap = {};
    usedImgIds.forEach((oldId) => {
        if (sharedImages[oldId] == null) return;
        let targetId = oldId;
        if (Object.prototype.hasOwnProperty.call(state.globalImageCache, targetId)) {
            targetId = `copy_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            imgRemap[oldId] = targetId;
        }
        state.globalImageCache[targetId] = sharedImages[oldId];
        markMediaCacheDirty('image');
    });

    const vidRemap = {};
    usedVidIds.forEach((oldId) => {
        if (sharedVideos[oldId] == null) return;
        let targetId = oldId;
        if (Object.prototype.hasOwnProperty.call(state.globalVideoCache, targetId)) {
            targetId = `copy_vid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            vidRemap[oldId] = targetId;
        }
        state.globalVideoCache[targetId] = sharedVideos[oldId];
        markMediaCacheDirty('video');
    });

    const fileRemap = {};
    usedFileIds.forEach((oldId) => {
        const val = sharedFiles[oldId];
        if (val == null) return;
        let targetId = oldId;
        if (Object.prototype.hasOwnProperty.call(state.globalFileCache, targetId)) {
            targetId = _allocateUniqueCacheKey(state.globalFileCache, 'copy_file');
            fileRemap[oldId] = targetId;
        }
        state.globalFileCache[targetId] = (val && typeof val === 'object' && !(typeof Blob !== 'undefined' && val instanceof Blob)) ? { ...val } : val;
        markMediaCacheDirty('file');
    });

    const rewriteMediaIds = (arr) => {
        if (!Array.isArray(arr)) return;
        arr.forEach((item) => {
            if (!item || typeof item !== 'object') return;
            if (item.imageId && imgRemap[item.imageId]) item.imageId = imgRemap[item.imageId];
            if (item.videoId && vidRemap[item.videoId]) item.videoId = vidRemap[item.videoId];
            if (item.fileId && fileRemap[item.fileId]) item.fileId = fileRemap[item.fileId];
            if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                Object.values(item.cells).forEach((cell) => {
                    if (cell && cell.imageId && imgRemap[cell.imageId]) cell.imageId = imgRemap[cell.imageId];
                });
            }
            if (Array.isArray(item.items)) rewriteMediaIds(item.items);
        });
    };

    if (activeProj.type === 'moodinfinite') {
        rewriteMediaIds(clonedData.items);
        if (Array.isArray(clonedData.snapshots)) {
            clonedData.snapshots.forEach((snap) => rewriteMediaIds(snap?.items));
        }
    } else if (activeProj.type === 'storyflow') {
        (clonedData.frames || []).forEach((f) => {
            if (f && typeof f.image === 'string' && imgRemap[f.image]) {
                f.image = imgRemap[f.image];
            }
        });
    } else if (activeProj.type === 'moodgantt') {
        (clonedData.groups || []).forEach((g) => {
            (g.tasks || []).forEach((t) => {
                if (t && t.attachment && imgRemap[t.attachment]) t.attachment = imgRemap[t.attachment];
            });
        });
    }

    state.projects = mergedProjects;
    state.sharedWorkers = getSharedWorkers();

    const baseCopyName = `${activeProj.name || t('bundleSharedBoard')} (${t('bundleCopySuffix')})`;
    const clonedProj = {
        id: nextProjectId(),
        type: activeProj.type,
        name: getDeduplicatedTabName(baseCopyName),
        pinned: false,
        data: clonedData,
    };
    if (clonedProj.type === 'moodinfinite') {
        restoreImages(clonedProj.data.items);
    }
    state.projects.push(clonedProj);
    state.activeProjectId = null;

    HistoryManager.clearAllScopes();
    state.projects.forEach((p) => {
        if (p && p.id != null) {
            markBoardDirty(p.id);
            HistoryManager.ensureScope('board:' + String(p.id), serializeBoardForHistory(p));
        }
    });
    markMetaDirty('workspace');
    markMetaDirty('shared_workers');

    renderTabs();
    switchTab(clonedProj.id, { force: true });
    callHook('resizeCanvas');
    callHook('updateUIColors');
    await saveToBrowser();

    if (window.CloudSync && typeof window.CloudSync.init === 'function') {
        window.CloudSync.init();
    }
    return clonedProj;
}

export function handleProjectUpload(e) {
    const file = e.target && e.target.files && e.target.files[0];
    if (!file) return;
    loadFileFromObject(file);
    if (dom.projectInput) dom.projectInput.value = '';
}

export function setupBundleListeners() {
    if (_bundleListenersBound || typeof document === 'undefined') return;
    _bundleListenersBound = true;
    if (dom.saveProjectBtn) dom.saveProjectBtn.addEventListener('click', saveProject);
    if (dom.loadProjectBtn) dom.loadProjectBtn.addEventListener('click', () => dom.projectInput?.click());
    if (dom.projectInput) dom.projectInput.addEventListener('change', handleProjectUpload);
}
