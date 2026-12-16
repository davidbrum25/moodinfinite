// Layer 1 (Rank R13) — RAM-Only Universal Undo/Redo HistoryManager (All 4 Board Types + Global Scope)
// Imports only ./state.js (R10) and ./storage.js (R12). Never persisted to IndexedDB.

import {
    state,
    HISTORY_LIMIT as STATE_HISTORY_LIMIT,
    callHook,
    isShareReadOnly,
    _isSafeInlineImageDataUrl,
    _isSafeImageRenderSrc,
} from './state.js';
import {
    historyReplacer,
    createGridCellImageElement,
    restoreGridCells,
    sanitizeStoredGenMeta,
    configureVideoElement,
    _normalizeHydratedNode,
    scheduleAutoSave,
    markBoardDirty,
    setHistorySnapshotCollector,
    scheduleOrphanMediaPrune,
} from './storage.js';

export const HISTORY_LIMIT = STATE_HISTORY_LIMIT || 50;
export const COALESCE_WINDOW_MS = 600;

const _scopes = new Map();
const _handlers = new Map();
const _evictListeners = new Set();
let _historyListenersBound = false;

function _notifyEvict(scopeKey) {
    _evictListeners.forEach((fn) => {
        try { fn(scopeKey); } catch (err) { console.error('HistoryManager onEvict listener error', err); }
    });
}

export function getActiveHistoryScopeKey() {
    if (state.activeProjectId != null) {
        return 'board:' + String(state.activeProjectId);
    }
    return 'board:default';
}

export const HistoryManager = {
    HISTORY_LIMIT,
    COALESCE_WINDOW_MS,

    getRawScope(scopeKey) {
        return _scopes.get(String(scopeKey)) || null;
    },

    ensureRawScope(scopeKey) {
        const key = String(scopeKey);
        let entry = _scopes.get(key);
        if (!entry) {
            entry = {
                stack: [],
                index: -1,
                lastCoalesceKey: null,
                lastRecordAt: 0,
            };
            _scopes.set(key, entry);
        }
        return entry;
    },

    getScope(scopeKey) {
        return this.getRawScope(scopeKey);
    },

    ensureScope(scopeKey, initialSnapshot = null) {
        const key = String(scopeKey);
        const existing = _scopes.get(key);
        if (existing) {
            if ((!Array.isArray(existing.stack) || existing.stack.length === 0) && initialSnapshot != null) {
                existing.stack = [String(initialSnapshot)];
                existing.index = 0;
                existing.lastCoalesceKey = null;
                existing.lastRecordAt = 0;
                if (key === getActiveHistoryScopeKey()) updateUndoRedoButtonState();
                else if (key === 'moodprompts') updateMoodpromptsUndoRedoButtonState();
            }
            return existing;
        }
        const hasInit = initialSnapshot != null;
        const entry = {
            stack: hasInit ? [String(initialSnapshot)] : [],
            index: hasInit ? 0 : -1,
            lastCoalesceKey: null,
            lastRecordAt: 0,
        };
        _scopes.set(key, entry);
        if (key === getActiveHistoryScopeKey()) {
            updateUndoRedoButtonState();
        } else if (key === 'moodprompts') {
            updateMoodpromptsUndoRedoButtonState();
        }
        return entry;
    },

    record(scopeKey, snapshotStr, { coalesceKey = null, force = false } = {}) {
        if (isShareReadOnly()) return false;
        const key = String(scopeKey);
        const snap = String(snapshotStr);
        const entry = this.ensureRawScope(key);

        // Recover undefined/corrupt stack or non-finite index (T2-48 invariant)
        if (!Array.isArray(entry.stack)) {
            entry.stack = [];
            entry.index = -1;
        }
        if (typeof entry.index !== 'number' || !Number.isFinite(entry.index)) {
            entry.index = entry.stack.length - 1;
        }
        if (entry.index >= entry.stack.length) {
            entry.index = entry.stack.length - 1;
        }

        if (!force && entry.index === entry.stack.length - 1 && entry.index >= 0 && entry.stack[entry.index] === snap) {
            return false;
        }

        const now = Date.now();
        if (
            coalesceKey
            && coalesceKey === entry.lastCoalesceKey
            && (now - entry.lastRecordAt) <= COALESCE_WINDOW_MS
            && entry.index === entry.stack.length - 1
            && entry.index > 0
        ) {
            entry.stack[entry.index] = snap;
            entry.lastRecordAt = now;
            if (key === getActiveHistoryScopeKey()) updateUndoRedoButtonState();
            else if (key === 'moodprompts') updateMoodpromptsUndoRedoButtonState();
            return true;
        }

        let evicted = false;
        if (entry.index < entry.stack.length - 1) {
            entry.stack = entry.stack.slice(0, entry.index + 1);
            evicted = true;
        }
        if (!force && entry.stack.length > 0 && entry.stack[entry.stack.length - 1] === snap) {
            entry.index = entry.stack.length - 1;
            if (key === getActiveHistoryScopeKey()) updateUndoRedoButtonState();
            else if (key === 'moodprompts') updateMoodpromptsUndoRedoButtonState();
            return false;
        }

        entry.stack.push(snap);
        entry.index = entry.stack.length - 1;
        while (entry.stack.length > HISTORY_LIMIT) {
            entry.stack.shift();
            entry.index--;
            evicted = true;
        }
        entry.lastCoalesceKey = coalesceKey || null;
        entry.lastRecordAt = now;

        if (evicted) {
            _notifyEvict(key);
        }
        if (key === getActiveHistoryScopeKey()) {
            updateUndoRedoButtonState();
        } else if (key === 'moodprompts') {
            updateMoodpromptsUndoRedoButtonState();
        }
        return true;
    },

    undo(scopeKey, currentSnapshotStr = null) {
        if (isShareReadOnly()) return null;
        const key = String(scopeKey);
        const entry = _scopes.get(key);
        if (!entry || !Array.isArray(entry.stack)) return null;

        if (
            currentSnapshotStr != null
            && entry.index >= 0
            && entry.index < entry.stack.length
            && String(currentSnapshotStr) !== entry.stack[entry.index]
        ) {
            this.record(key, String(currentSnapshotStr));
        }

        if (entry.index <= 0) return null;
        entry.index--;
        entry.lastCoalesceKey = null;
        if (key === getActiveHistoryScopeKey()) updateUndoRedoButtonState();
        else if (key === 'moodprompts') updateMoodpromptsUndoRedoButtonState();
        return entry.stack[entry.index];
    },

    redo(scopeKey) {
        if (isShareReadOnly()) return null;
        const key = String(scopeKey);
        const entry = _scopes.get(key);
        if (!entry || !Array.isArray(entry.stack) || entry.index >= entry.stack.length - 1) {
            return null;
        }
        entry.index++;
        entry.lastCoalesceKey = null;
        if (key === getActiveHistoryScopeKey()) updateUndoRedoButtonState();
        else if (key === 'moodprompts') updateMoodpromptsUndoRedoButtonState();
        return entry.stack[entry.index];
    },

    canUndo(scopeKey) {
        const entry = _scopes.get(String(scopeKey));
        return Boolean(entry && Array.isArray(entry.stack) && entry.index > 0);
    },

    canRedo(scopeKey) {
        const entry = _scopes.get(String(scopeKey));
        return Boolean(entry && Array.isArray(entry.stack) && entry.index >= -1 && entry.index < entry.stack.length - 1);
    },

    resetScope(scopeKey, initialSnapshot = null) {
        const key = String(scopeKey);
        const hasInit = initialSnapshot != null;
        const entry = {
            stack: hasInit ? [String(initialSnapshot)] : [],
            index: hasInit ? 0 : -1,
            lastCoalesceKey: null,
            lastRecordAt: 0,
        };
        _scopes.set(key, entry);
        _notifyEvict(key);
        if (key === getActiveHistoryScopeKey()) updateUndoRedoButtonState();
        else if (key === 'moodprompts') updateMoodpromptsUndoRedoButtonState();
        return entry;
    },

    deleteScope(scopeKey) {
        const key = String(scopeKey);
        const existed = _scopes.delete(key);
        if (existed) _notifyEvict(key);
        if (key === getActiveHistoryScopeKey()) updateUndoRedoButtonState();
        else if (key === 'moodprompts') updateMoodpromptsUndoRedoButtonState();
        return existed;
    },

    clearAllScopes() {
        _scopes.clear();
        updateUndoRedoButtonState();
    },

    forEachSnapshot(fn) {
        if (typeof fn !== 'function') return;
        for (const [scopeKey, entry] of _scopes.entries()) {
            if (!entry || !Array.isArray(entry.stack)) continue;
            for (const snap of entry.stack) {
                if (typeof snap === 'string') fn(scopeKey, snap);
            }
        }
    },

    alignCurrentSnapshot(scopeKey, canonicalStr) {
        if (canonicalStr == null) return false;
        const entry = _scopes.get(String(scopeKey));
        if (entry && Array.isArray(entry.stack) && entry.index >= 0 && entry.index < entry.stack.length) {
            entry.stack[entry.index] = String(canonicalStr);
            return true;
        }
        return false;
    },

    registerScopeHandler(type, handler) {
        if (!type || !handler || typeof handler !== 'object') return;
        _handlers.set(String(type), handler);
    },

    getScopeHandler(type) {
        return _handlers.get(String(type)) || null;
    },

    onEvict(fn) {
        if (typeof fn !== 'function') return () => {};
        _evictListeners.add(fn);
        return () => _evictListeners.delete(fn);
    },
};

export function serializeBoardForHistory(project) {
    if (!project || typeof project !== 'object') return '[]';
    const custom = _handlers.get(project.type);
    if (custom && typeof custom.serialize === 'function') {
        return String(custom.serialize(project));
    }
    if (project.type === 'moodinfinite') {
        const sourceItems = project.id === state.activeProjectId
            ? state.items
            : (project.data && Array.isArray(project.data.items) ? project.data.items : []);
        return JSON.stringify(sourceItems || [], historyReplacer);
    }
    if (project.type === 'storyflow') {
        return JSON.stringify({ frames: (project.data && Array.isArray(project.data.frames)) ? project.data.frames : [] });
    }
    if (project.type === 'moodgantt') {
        return JSON.stringify({
            groups: (project.data && Array.isArray(project.data.groups)) ? project.data.groups : [],
            workers: (project.data && Array.isArray(project.data.workers)) ? project.data.workers : [],
        });
    }
    if (project.type === 'moodprompt') {
        return JSON.stringify({
            prompts: (project.data && Array.isArray(project.data.prompts)) ? project.data.prompts : [],
            variables: (project.data && project.data.variables && typeof project.data.variables === 'object') ? project.data.variables : {},
        });
    }
    return JSON.stringify(project.data || {});
}

export function applyBoardHistorySnapshot(project, snapStr) {
    if (!project || typeof project !== 'object') return;
    const custom = _handlers.get(project.type);
    if (custom && typeof custom.apply === 'function') {
        custom.apply(project, snapStr);
        return;
    }

    if (project.type === 'moodinfinite') {
        loadStateFromHistory(snapStr);
        return;
    }

    if (project.type === 'storyflow') {
        callHook('stopStoryflowAnimatic');
        callHook('stopStoryflowFullscreen');
        if (typeof window !== 'undefined' && typeof window.closeStoryLightbox === 'function') {
            window.closeStoryLightbox();
        }
        if (typeof window !== 'undefined') {
            window._hoveredStorySlot = null;
        }
        if (typeof document !== 'undefined') {
            const sfCtx = document.getElementById('storyflow-context-menu');
            if (sfCtx) sfCtx.style.display = 'none';
        }
        try {
            const parsed = JSON.parse(snapStr);
            if (!project.data) project.data = {};
            project.data.frames = Array.isArray(parsed?.frames) ? parsed.frames : [];
        } catch (err) {
            console.error('Failed to apply storyflow snapshot', err);
            return;
        }
        callHook('renderStoryflowView', project);
        markBoardDirty(project.id);
        scheduleAutoSave();
        return;
    }

    if (project.type === 'moodgantt') {
        if (typeof document !== 'undefined') {
            const gCtx = document.getElementById('gantt-context-menu');
            if (gCtx) gCtx.style.display = 'none';
        }
        state.ganttContextTarget = null;
        try {
            const parsed = JSON.parse(snapStr);
            if (!project.data) project.data = {};
            project.data.groups = Array.isArray(parsed?.groups) ? parsed.groups : [];
            if (Array.isArray(parsed?.workers)) {
                project.data.workers = parsed.workers;
            }
        } catch (err) {
            console.error('Failed to apply moodgantt snapshot', err);
            return;
        }
        callHook('ganttSyncOrCloseDetailOnHistory', project);
        callHook('renderGanttView', project);
        markBoardDirty(project.id);
        scheduleAutoSave();
        return;
    }

    if (project.type === 'moodprompt') {
        try {
            const parsed = JSON.parse(snapStr);
            if (!project.data) project.data = {};
            project.data.prompts = Array.isArray(parsed?.prompts) ? parsed.prompts : [];
            project.data.variables = (parsed?.variables && typeof parsed.variables === 'object') ? parsed.variables : {};
        } catch (err) {
            console.error('Failed to apply moodprompt snapshot', err);
            return;
        }
        callHook('renderMoodpromptView', project);
        markBoardDirty(project.id);
        scheduleAutoSave();
    }
}

export function __getHistoryStack() {
    const entry = HistoryManager.getRawScope(getActiveHistoryScopeKey());
    return entry ? entry.stack : [];
}

export function __setHistoryStack(val) {
    const scopeKey = getActiveHistoryScopeKey();
    const entry = HistoryManager.ensureRawScope(scopeKey);
    entry.stack = val;
    entry.lastCoalesceKey = null;
    entry.lastRecordAt = 0;
    updateUndoRedoButtonState();
}

export function __getHistoryIndex() {
    const entry = HistoryManager.getRawScope(getActiveHistoryScopeKey());
    return entry ? entry.index : -1;
}

export function __setHistoryIndex(val) {
    const scopeKey = getActiveHistoryScopeKey();
    const entry = HistoryManager.ensureRawScope(scopeKey);
    entry.index = val;
    entry.lastCoalesceKey = null;
    updateUndoRedoButtonState();
}

// Keep state.historyStack / state.historyIndex backed live without making them enumerable for JSON cloning
try {
    Object.defineProperty(state, 'historyStack', {
        configurable: true,
        enumerable: false,
        get: __getHistoryStack,
        set: __setHistoryStack,
    });
    Object.defineProperty(state, 'historyIndex', {
        configurable: true,
        enumerable: false,
        get: __getHistoryIndex,
        set: __setHistoryIndex,
    });
} catch (_) {}

export function saveStateForUndo(options = {}) {
    if (isShareReadOnly()) return;
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    const scopeKey = getActiveHistoryScopeKey();

    if (!activeProject || activeProject.type === 'moodinfinite') {
        const snap = (options && typeof options.snapshotStr === 'string')
            ? options.snapshotStr
            : JSON.stringify(state.items || [], historyReplacer);
        const recorded = HistoryManager.record(scopeKey, snap, options);
        if (!recorded) return;
        callHook('syncActiveMoodboard');
        if (state.activeProjectId != null) markBoardDirty(state.activeProjectId);
        scheduleAutoSave();
        callHook('requestUpdate');
        callHook('syncGenMetaSearchVisibility');
        updateUndoRedoButtonState();
        return;
    }

    const snap = serializeBoardForHistory(activeProject);
    const recorded = HistoryManager.record(scopeKey, snap, options);
    if (!recorded) return;
    markBoardDirty(activeProject.id);
    scheduleAutoSave();
    updateUndoRedoButtonState();
}

export function loadStateFromHistory(snapStr) {
    const parsed = JSON.parse(snapStr);
    state.selectedItems = [];
    callHook('updateSelectionToolbar');
    callHook('updateLeftBarState');

    const prevImagesById = new Map();
    const prevVideosByKey = new Map();
    const collectPrevMedia = (list) => {
        if (!Array.isArray(list)) return;
        for (let i = 0; i < list.length; i++) {
            const cur = list[i];
            if (!cur || typeof cur !== 'object') continue;
            if (cur.type === 'image' && cur.imageId && cur.img && !prevImagesById.has(cur.imageId)) {
                prevImagesById.set(cur.imageId, cur.img);
            } else if (cur.type === 'grid' && cur.cells && typeof cur.cells === 'object') {
                for (const cell of Object.values(cur.cells)) {
                    if (cell && cell.imageId && cell.img && !prevImagesById.has(cell.imageId)) {
                        prevImagesById.set(cell.imageId, cell.img);
                    }
                }
            } else if (cur.type === 'video' && cur.video) {
                const vKey = cur.id || cur.videoId;
                if (vKey && !prevVideosByKey.has(vKey)) {
                    prevVideosByKey.set(vKey, cur);
                }
            } else if (cur.type === 'group' && Array.isArray(cur.items)) {
                collectPrevMedia(cur.items);
            }
        }
    };
    collectPrevMedia(state.items);
    const reusedVideos = new Set();

    const hydrateItems = (arr) => {
        if (!Array.isArray(arr)) return [];
        return arr.map((e) => {
            if (!e || typeof e !== 'object') return e;
            const t = { ...(e.scaleX !== void 0 ? {} : { scaleX: 1, scaleY: 1 }), ...e };
            delete t._cachedBox;
            delete t.isHidden;
            t._isDirty = true;
            if (t.type === 'image') {
                const cacheSrc = (t.imageId && state.globalImageCache[t.imageId])
                    ? String(state.globalImageCache[t.imageId]).trim()
                    : '';
                const prevImg = (t.imageId && prevImagesById.get(t.imageId)) || null;
                if (prevImg && (!cacheSrc || prevImg.src === cacheSrc)) {
                    t.img = prevImg;
                } else {
                    const img = new Image();
                    img.decoding = 'async';
                    img.onload = () => callHook('requestUpdate');
                    if (cacheSrc && _isSafeImageRenderSrc(cacheSrc)) {
                        img.src = cacheSrc;
                    } else if (t.imgSrc && _isSafeInlineImageDataUrl(t.imgSrc)) {
                        img.src = t.imgSrc.trim();
                    }
                    t.img = img;
                }
                sanitizeStoredGenMeta(t);
            } else if (t.type === 'video') {
                const vKey = t.id || t.videoId;
                const prevVid = (vKey && prevVideosByKey.get(vKey)) || null;
                if (prevVid && prevVid.video) {
                    reusedVideos.add(prevVid.video);
                    t.isMuted = t.isMuted !== false;
                    t.isPlaying = t.isPlaying !== false;
                    t.video = prevVid.video;
                    t.video.muted = t.isMuted;
                    if (prevVid._offscreenCanvas) t._offscreenCanvas = prevVid._offscreenCanvas;
                    if (prevVid._offscreenCtx) t._offscreenCtx = prevVid._offscreenCtx;
                    if (prevVid._hasCachedFrame) t._hasCachedFrame = prevVid._hasCachedFrame;
                    if (prevVid._frameCacheTime !== undefined) t._frameCacheTime = prevVid._frameCacheTime;
                    if (prevVid._cachedFrameSeq !== undefined) t._cachedFrameSeq = prevVid._cachedFrameSeq;
                    if (prevVid._savedTime !== undefined) t._savedTime = prevVid._savedTime;
                } else {
                    const video = document.createElement('video');
                    const muted = t.isMuted !== false;
                    t.isMuted = muted;
                    t.isPlaying = t.isPlaying !== false;
                    t.video = video;
                    configureVideoElement(video, t);
                }
            } else if (t.type === 'link') {
                delete t.iconImage;
                delete t.iconLoading;
                delete t.iconError;
            } else if (t.type === 'grid' && t.cells && typeof t.cells === 'object') {
                for (const [k, cell] of Object.entries(t.cells)) {
                    if (!cell || (!cell.imageId && !cell.imgSrc)) {
                        delete t.cells[k];
                        continue;
                    }
                    cell.fit = cell.fit === 'contain' ? 'contain' : 'cover';
                    const cellCacheSrc = (cell.imageId && state.globalImageCache[cell.imageId])
                        ? String(state.globalImageCache[cell.imageId]).trim()
                        : '';
                    const prevCellImg = (cell.imageId && prevImagesById.get(cell.imageId)) || null;
                    if (prevCellImg && (!cellCacheSrc || prevCellImg.src === cellCacheSrc)) {
                        cell.img = prevCellImg;
                    } else {
                        cell.img = createGridCellImageElement(cell.imageId, cell.imgSrc || '');
                    }
                    delete cell.imgSrc;
                }
            } else if (t.type === 'moodtone' || t.type === 'genNode') {
                _normalizeHydratedNode(t);
            } else if (t.type === 'group') {
                t.items = Array.isArray(t.items) ? hydrateItems(t.items) : [];
            }
            return t;
        });
    };

    state.items = hydrateItems(parsed);
    for (const prevVid of prevVideosByKey.values()) {
        if (prevVid.video && !reusedVideos.has(prevVid.video)) {
            try { if (!prevVid.video.paused) prevVid.video.pause(); } catch (_) {}
        }
    }
    state._graphMutationSeq = (state._graphMutationSeq || 0) + 1;
    const scopeKey = getActiveHistoryScopeKey();
    HistoryManager.alignCurrentSnapshot(scopeKey, JSON.stringify(state.items, historyReplacer));
    callHook('syncActiveMoodboard');
    if (state.activeProjectId != null) markBoardDirty(state.activeProjectId);
    scheduleAutoSave();
    callHook('requestUpdate');
    callHook('syncGenMetaSearchVisibility');
    updateUndoRedoButtonState();
}

export function updateMoodpromptsUndoRedoButtonState() {
    if (typeof document === 'undefined') return;
    const readOnly = isShareReadOnly();
    const mpUndoDisabled = Boolean(readOnly || !HistoryManager.canUndo('moodprompts'));
    const mpRedoDisabled = Boolean(readOnly || !HistoryManager.canRedo('moodprompts'));
    const mpUndoBtn = document.getElementById('mp-undo-btn');
    const mpRedoBtn = document.getElementById('mp-redo-btn');
    if (mpUndoBtn) {
        mpUndoBtn.disabled = mpUndoDisabled;
        mpUndoBtn.setAttribute('aria-disabled', mpUndoDisabled ? 'true' : 'false');
        mpUndoBtn.hidden = readOnly;
    }
    if (mpRedoBtn) {
        mpRedoBtn.disabled = mpRedoDisabled;
        mpRedoBtn.setAttribute('aria-disabled', mpRedoDisabled ? 'true' : 'false');
        mpRedoBtn.hidden = readOnly;
    }
}

export function updateUndoRedoButtonState() {
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    const readOnly = isShareReadOnly();
    const scopeKey = getActiveHistoryScopeKey();
    const hasActiveBoard = Boolean(activeProject);
    const undoDisabled = Boolean(readOnly || !hasActiveBoard || !HistoryManager.canUndo(scopeKey));
    const redoDisabled = Boolean(readOnly || !hasActiveBoard || !HistoryManager.canRedo(scopeKey));

    if (typeof document !== 'undefined') {
        const undoBtn = document.getElementById('undo-btn');
        const redoBtn = document.getElementById('redo-btn');
        if (undoBtn) {
            undoBtn.disabled = undoDisabled;
            undoBtn.setAttribute('aria-disabled', undoDisabled ? 'true' : 'false');
            undoBtn.hidden = readOnly;
        }
        if (redoBtn) {
            redoBtn.disabled = redoDisabled;
            redoBtn.setAttribute('aria-disabled', redoDisabled ? 'true' : 'false');
            redoBtn.hidden = readOnly;
        }
    }
    updateMoodpromptsUndoRedoButtonState();
}

export function undoLastAction() {
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    if (isShareReadOnly() || !activeProject) return;
    const scopeKey = getActiveHistoryScopeKey();
    const currentSnapshot = serializeBoardForHistory(activeProject);
    const prevSnapshot = HistoryManager.undo(scopeKey, currentSnapshot);
    if (prevSnapshot == null) return;
    applyBoardHistorySnapshot(activeProject, prevSnapshot);
    updateUndoRedoButtonState();
}

export function redoLastAction() {
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    if (isShareReadOnly() || !activeProject) return;
    const scopeKey = getActiveHistoryScopeKey();
    const nextSnapshot = HistoryManager.redo(scopeKey);
    if (nextSnapshot == null) return;
    applyBoardHistorySnapshot(activeProject, nextSnapshot);
    updateUndoRedoButtonState();
}

export function setupHistoryListeners() {
    if (_historyListenersBound || typeof document === 'undefined') return;
    _historyListenersBound = true;
    document.getElementById('undo-btn')?.addEventListener('click', () => undoLastAction());
    document.getElementById('redo-btn')?.addEventListener('click', () => redoLastAction());
    updateUndoRedoButtonState();
}

// Register storage <-> history callbacks cleanly (zero circular imports)
setHistorySnapshotCollector(() => {
    const snapshots = [];
    HistoryManager.forEachSnapshot((_scopeKey, snapStr) => {
        snapshots.push(snapStr);
    });
    return snapshots;
});

HistoryManager.onEvict(() => {
    scheduleOrphanMediaPrune();
});
