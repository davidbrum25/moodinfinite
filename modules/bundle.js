// Layer 2 (Rank R22) — .mood ZIP Bundle Export/Import, Lossless GIF/SVG Preservation & Share Cloning
// Imports only ./state.js (R10), ./ui-modals.js (R11), ./storage.js (R12), ./history.js (R13), ./projects.js (R20).

import { t } from './i18n.js';
import {
    state,
    dom,
    callHook,
    isShareReadOnly,
    _isSafeInlineImageDataUrl,
    _isSafeInlineVideoDataUrl,
    getSharedWorkers,
    stripGenMetaFromItems,
    normalizeMoodpromptsStore,
} from './state.js';
import { showToast } from './ui-modals.js';
import {
    MoodStorage,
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
    migrateLegacyProject,
    nextProjectId,
    renderTabs,
    switchTab,
} from './projects.js';
import {
    importLegacyMoodpromptData,
    migrateLegacyMoodpromptTabs,
    openMoodprompts,
} from './moodprompts.js';

let _bundleListenersBound = false;

export function packImageEntryForZip(imgFolder, id, base64Str, localCache) {
    if (!base64Str || typeof base64Str !== 'string' || !base64Str.startsWith('data:image')) {
        localCache[id] = base64Str;
        return Promise.resolve();
    }

    const parsed = _parseDataImageUri(base64Str);
    if (parsed && (parsed.ext === 'gif' || parsed.ext === 'svg')) {
        imgFolder.file(`${id}.${parsed.ext}`, parsed.base64, { base64: true });
        localCache[id] = `images/${id}.${parsed.ext}`;
        return Promise.resolve();
    }

    if (state._webpBlobCache[id]) {
        imgFolder.file(`${id}.webp`, state._webpBlobCache[id]);
        localCache[id] = `images/${id}.webp`;
        return Promise.resolve();
    }

    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            const c = document.createElement('canvas');
            c.width = img.width;
            c.height = img.height;
            const cctx = c.getContext('2d');
            cctx.drawImage(img, 0, 0);
            c.toBlob((blob) => {
                if (blob) {
                    state._webpBlobCache[id] = blob;
                    imgFolder.file(`${id}.webp`, blob);
                    localCache[id] = `images/${id}.webp`;
                } else {
                    localCache[id] = base64Str;
                }
                resolve();
            }, 'image/webp', 0.9);
        };
        img.onerror = () => resolve();
        img.src = base64Str;
    });
}

export function saveProject(options) {
    if (isShareReadOnly()) {
        showToast('Descarga de .mood deshabilitada en modo solo lectura.', 'info');
        return;
    }
    const shareExport = !!(options && options.genMetaExport === true);
    const includeGenMeta = shareExport ? options.includeGenMeta === true : true;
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
        const usedImageIds = new Set();
        const usedVideoIds = new Set();
        const extractUsedIds = (arr) => {
            if (!Array.isArray(arr)) return;
            arr.forEach((item) => {
                if (!item || typeof item !== 'object') return;
                if (item.type === 'image' && item.imageId) usedImageIds.add(item.imageId);
                if (item.type === 'video' && item.videoId) usedVideoIds.add(item.videoId);
                if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                    Object.values(item.cells).forEach((cell) => {
                        if (cell && cell.imageId) usedImageIds.add(cell.imageId);
                    });
                }
                if (item.type === 'group' && Array.isArray(item.items)) extractUsedIds(item.items);
            });
        };
        extractUsedIds(state.items);

        showToast('Generating project export...', 'info');

        const promises = Array.from(usedImageIds).map((id) =>
            packImageEntryForZip(imgFolder, id, state.globalImageCache[id], localCache)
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

        Promise.all([...promises, ...videoPromises]).then(() => {
            _stripSyncMetadata(eJSON);
            eJSON.globalImageCache = localCache;
            eJSON.globalVideoCache = localVideoCache;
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
        if (activeBoard.type === 'moodgantt' && Array.isArray(eJSON.groups)) {
            const localCache = {};
            let inlineIdx = 0;
            for (const g of eJSON.groups) {
                for (const task of g?.tasks || []) {
                    if (!task || typeof task.attachment !== 'string' || !task.attachment.trim()) continue;
                    const att = task.attachment.trim();
                    let cacheId = null;
                    let dataUrl = null;
                    if (state.globalImageCache[att] && typeof state.globalImageCache[att] === 'string') {
                        cacheId = att;
                        dataUrl = state.globalImageCache[att];
                    } else if (_isSafeInlineImageDataUrl(att)) {
                        const existingKey = Object.keys(state.globalImageCache).find((k) => state.globalImageCache[k] === att);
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

export function _rewriteBoardMediaRefs(data, imgRemap, vidRemap) {
    if (!data || typeof data !== 'object') return;
    const hasImgRemap = imgRemap && Object.keys(imgRemap).length > 0;
    const hasVidRemap = vidRemap && Object.keys(vidRemap).length > 0;
    if (!hasImgRemap && !hasVidRemap) return;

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
    if (data.data && Array.isArray(data.data.items)) rewriteItems(data.data.items);

    const rewriteFrames = (frames) => {
        if (!hasImgRemap || !Array.isArray(frames)) return;
        frames.forEach((f) => {
            if (f && typeof f.image === 'string' && Object.prototype.hasOwnProperty.call(imgRemap, f.image)) {
                f.image = imgRemap[f.image];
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

    _rewriteBoardMediaRefs(data, imgRemap, vidRemap);
    return { imgRemap, vidRemap };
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

export function loadFileFromObject(t, opts = null) {
    if (t.name.endsWith('.zip') || t.name.endsWith('.mood')) {
        return window.JSZip.loadAsync(t).then(async (zip) => {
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
                delete data.globalImageCache;
                delete data.globalVideoCache;
                _stripSyncMetadata(data);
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

export async function loadSharedProjectFromBlob(blob, meta = {}) {
    if (!blob) throw new Error('Shared project payload is empty');

    let data = null;
    const extractedImages = {};
    const extractedVideos = {};

    let loadedAsZip = false;
    if (window.JSZip && typeof blob.arrayBuffer === 'function') {
        try {
            const zip = await window.JSZip.loadAsync(blob);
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
    state.projects = [];
    state.selectedItems = [];
    state.activeProjectId = null;

    const proj = {
        id: nextProjectId(),
        type: boardType,
        name: (meta && meta.boardTitle) || envelopeName || 'Tablero compartido',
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
    const [vidRes, imgRes, workersRes, projRes] = await Promise.allSettled([
        window.localforage.getItem('moodinfinite_video_cache'),
        window.localforage.getItem('moodinfinite_cache'),
        window.localforage.getItem('moodinfinite_workers'),
        window.localforage.getItem('moodinfinite_projects'),
    ]);
    return {
        videoCache: (vidRes.status === 'fulfilled' && vidRes.value && typeof vidRes.value === 'object') ? vidRes.value : {},
        imageCache: (imgRes.status === 'fulfilled' && imgRes.value && typeof imgRes.value === 'object') ? imgRes.value : {},
        workers: (workersRes.status === 'fulfilled' && Array.isArray(workersRes.value))
            ? workersRes.value.filter((n) => typeof n === 'string' && n.trim())
            : [],
        projects: (projRes.status === 'fulfilled' && Array.isArray(projRes.value)) ? projRes.value : [],
    };
}

export async function cloneSharedBoardToLocalWorkspace() {
    const activeProj = state.projects.find((p) => p.id === state.activeProjectId);
    if (!activeProj) {
        throw new Error('No active shared board to copy');
    }

    const sharedImages = { ...state.globalImageCache };
    const sharedVideos = { ...state.globalVideoCache };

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
    const collectItemMediaIds = (arr) => {
        if (!Array.isArray(arr)) return;
        arr.forEach((item) => {
            if (!item || typeof item !== 'object') return;
            if (item.imageId) usedImgIds.add(item.imageId);
            if (item.videoId) usedVidIds.add(item.videoId);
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
    setSavedCacheSignatures('', '');
    state.sharedWorkers = Array.from(mergedWorkers);
    // CRITICAL: Restore visitor's global Moodprompts store BEFORE saveToBrowser() so cloning never wipes it
    state.moodpromptsStore = normalizeMoodpromptsStore(v2Ws?.moodprompts);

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

    const rewriteMediaIds = (arr) => {
        if (!Array.isArray(arr)) return;
        arr.forEach((item) => {
            if (!item || typeof item !== 'object') return;
            if (item.imageId && imgRemap[item.imageId]) item.imageId = imgRemap[item.imageId];
            if (item.videoId && vidRemap[item.videoId]) item.videoId = vidRemap[item.videoId];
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

    const baseCopyName = `${activeProj.name || 'Tablero compartido'} (Copia)`;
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
