// Layer 3 (Rank R33): Canvas Pointer/Keyboard/Touch Interaction, Editing, Clipboard & Overlays
// Strictly imports only <= R32 (color-utils, state, ui-modals, storage, history, projects, bundle, canvas-core, canvas-export).

import { t } from './i18n.js';
import {
    getLuminance,
    getDarkMineralInk,
    rgbToHex,
    hexToRgba,
} from './color-utils.js';
import {
    state,
    dom,
    SCROLL_SENSITIVITY,
    COLORABLE_ITEM_TYPES,
    callHook,
    hasHook,
    isShareReadOnly,
    _isSafeInlineImageDataUrl,
    _isSafeImageRenderSrc,
    isItemHidden,
    _isSafeInlineVideoDataUrl,
    _resolveGanttLinkDisplay,
    _coerceNoteStr,
} from './state.js';
import {
    openModal,
    closeModal,
    isModalOpen,
    hasOpenModalDialog,
    openLightbox,
    showAndPositionMenu,
    showToast,
    isDialogElement,
} from './ui-modals.js';
import {
    DRAG_SCRATCH_KEYS,
    storageReplacer,
    historyReplacer,
    markMediaCacheDirty,
    markBoardDirty,
    registerImageBlob,
    scheduleAutoSave,
    saveSettings,
    sanitizeStoredGenMeta,
    createGridCellImageElement,
    restoreGridCells,
    _normalizeHydratedNode,
    DEFAULT_VIDEO_FRAME_STEP,
    captureVideoFrameCache,
    configureVideoElement,
    ensureVideoSrc,
    _isSafeImportedCacheKey,
} from './storage.js';
import {
    __getHistoryStack,
    __getHistoryIndex,
    saveStateForUndo,
    undoLastAction,
    redoLastAction,
} from './history.js';
import {
    isTabSwitcherOpen,
    showTabSwitcher,
    cycleTabSwitcher,
    cycleTabSwitcherReverse,
    executeTabSwitch,
    closeTabSwitcher,
    openAssetLibrary,
    closePalettePopup,
    closeNewBoardPanel,
} from './projects.js';
import {
    saveProject,
    loadFileFromObject,
    _allocateUniqueCacheKey,
} from './bundle.js';
import {
    requestUpdate,
    requestOverlayUpdate,
    invalidateCanvasRect,
    getCachedCanvasRect,
    getCanvasViewSize,
    resizeCanvas,
    registerVideoFrameCallback,
    markCanvasNavigating,
    scheduleVideoMaintenance,
    setPointerHeldFromEvent,
    normalizeTextNoteDimensions,
    _getItemSelectionFrame,
    getItemBoundingBox,
    getGridDimensions,
    getTextListLayout,
    getItemPorts,
    createSimpleConnector,
    findItemAndGroupRecursively,
    connectorPortDirection,
    getEventLocation,
    confirmNewBoard,
    addItemToLayeredItems,
    reorderSelectedToFront,
    bringSelectedToFront,
    sendSelectedToBack,
    moveSelectedUp,
    moveSelectedDown,
    flipHorizontal,
    flipVertical,
    autoAlignSelection,
    alignHorizontalRow,
    alignVerticalColumn,
    alignLeft,
    alignCenterH,
    alignRight,
    alignTop,
    alignMiddleV,
    alignBottom,
    distributeHorizontally,
    distributeVertically,
    updateLeftBarState,
    updateUIColors,
    ensureCanvasFontLoaded,
    groupSelectedItems,
    groupOrderedItems,
    ungroupSelectedItems,
    screenToWorld,
    worldToScreen,
    reattachImages,
    getHoveredPort,
    getHoveredConnector,
    getItemAtPosition,
    getGizmoAtPosition,
    getGizmoHandleAtPosition,
    getArrowHandleAtPosition,
    getCollectiveBoundingBox,
    getNormalizedSelectionBox,
    rectsIntersect,
    adjustZoom,
    resetCanvasZoom,
    centerView,
    focusOnSelection,
    fitAllToView,
    syncSnapIndicator,
    setupCanvasCoreListeners,
    spatialIndex,
    syncSpatialIndex,
    stopCameraMotion,
    startCameraInertia,
    getCropHandleAtPosition,
    getArrowCurveGeometry,
    _nowMs,
} from './canvas-core.js';
import { collectSnapTargets, computeMoveSnap, computeScaleSnap } from './snap-engine.js';
import {
    getTransformCursor,
    isItemTransformable,
    isItemScalable,
    worldToFrameLocal,
    frameLocalToWorld,
} from './transform-gizmo.js';
import { LaserManager } from './laser.js';
import {
    computeTableDimensions,
    getPortalOpenBtnHit,
    getTableCellHit,
    getPdfActionHit,
    getAudioPlayBtnHit,
} from './canvas-widgets.js';
import { isVideoPlayButtonHit } from './canvas-render.js';
import {
    normalizeBlendMode,
    normalizeMaskShape,
    DEFAULT_IMAGE_FX,
    normalizeImageFx,
    LUT_PRESETS,
    DUOTONE_PRESETS,
    SHADER_PRESETS,
    SHADER_PRESET_MAP,
    parseCubeLut,
    computeMatchColorStats,
    evictImageFxCache,
    normalizeShaderFill,
} from './image-fx.js';
import { removeImageBackgroundLocal } from './bg-remove-local.js';
import {
    normalizeFrameAutoLayout,
    findEnclosingAutoLayoutFrame,
    applyFrameAutoLayout,
    reorderAutoLayoutChild,
} from './auto-layout.js';
import {
    openFontStudioDialog,
    importLocalFontFile,
    ensureFontLoaded,
    syncFontFamilySelectOptions,
    pickReadableTextColorAt,
} from './font-studio.js';
import {
    getBoardMoodtonePalettes,
    bindItemColorToken,
    unbindItemColorToken,
    getTokenBindingLabel,
} from './design-tokens.js';
import {
    copySelectionToClipboard,
    copyToClipboard,
    saveAsPng,
    setupCanvasExportListeners,
    exportBoardAsSvg,
} from './canvas-export.js';

let _interactListenersBound = false;
let _activeGenNodeDragCleanup = null;
let _finishingInlineListEdit = false;
let finishingTextEdit = false;
let activeLinkEdit = null;
let _hoveredLinkItem = null;
let _panVel = null;
let _lastMoveSnap = null;
let _cropDragState = null;
let _isMiddleMouseDown = false;
let _lastMiddleMouseAt = -Infinity;
let _lastKeyboardPasteAt = -Infinity;
const MIDDLE_PASTE_GUARD_MS = 400;

export function shouldSuppressMiddleClickPaste(now = _nowMs()) {
    const activeOrRecentMiddle = _isMiddleMouseDown || (now - _lastMiddleMouseAt) < MIDDLE_PASTE_GUARD_MS;
    if (!activeOrRecentMiddle) return false;
    if (_lastKeyboardPasteAt > _lastMiddleMouseAt && (now - _lastKeyboardPasteAt) < 600) {
        return false;
    }
    return true;
}

function _collectIdsIntoSet(item, outIds) {
    if (!item || typeof item !== 'object') return;
    if (item.id != null) outIds.add(item.id);
    if (item.type === 'group' && Array.isArray(item.items)) {
        for (let i = 0; i < item.items.length; i++) {
            _collectIdsIntoSet(item.items[i], outIds);
        }
    }
}

function beginActiveOverlayItems(seedItems) {
    const activeSet = new Set();
    const activeIds = new Set();
    const addRoot = (it) => {
        if (!it || typeof it !== 'object') return;
        activeSet.add(it);
        _collectIdsIntoSet(it, activeIds);
        if (it.type === 'frame' && Array.isArray(it._dragFrameChildren)) {
            for (let i = 0; i < it._dragFrameChildren.length; i++) {
                addRoot(it._dragFrameChildren[i]);
            }
        }
    };
    if (Array.isArray(seedItems)) {
        for (let i = 0; i < seedItems.length; i++) addRoot(seedItems[i]);
    } else if (seedItems) {
        addRoot(seedItems);
    }
    if (activeIds.size > 0 && Array.isArray(state.items)) {
        for (let i = 0; i < state.items.length; i++) {
            const it = state.items[i];
            if (it && it.type === 'connector' && (activeIds.has(it.sourceId) || activeIds.has(it.targetId))) {
                activeSet.add(it);
            }
        }
    }
    state._activeOverlayItems = activeSet.size > 0 ? activeSet : null;
}

function endActiveOverlayItems() {
    if (state.editingCropItem) {
        beginActiveOverlayItems([state.editingCropItem]);
        return;
    }
    state._activeOverlayItems = null;
}

function _syncDomNodePositionIfMoved(item) {
    if (!item || typeof window === 'undefined') return;
    if (item.type === 'genNode' && window.ComfyGenNodeManager && typeof window.ComfyGenNodeManager.syncSingleNodeDom === 'function') {
        window.ComfyGenNodeManager.syncSingleNodeDom(item);
    } else if (item.type === 'moodtone' && window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager.syncSingleNodeDom === 'function') {
        window.MoodtoneNodeManager.syncSingleNodeDom(item);
    }
}

let lastTapPos = null;
let longPressTimer = null;
let isPinching = false;
let initialPinchDistance = null;
let lastPinchCenter = null;
let initialCameraZoomOnPinch = 1;

let _lastVideoTimeText = '';
let _lastVideoSliderVal = '';
let _lastVideoSliderMax = '';
const _cachedToolbarSize = { w: 0, h: 0 };
let _toolbarSizeDirty = true;
const _lastToolbarPos = { left: '', top: '' };

let _lastGridOverlayCache = {
    visible: false,
    left: '',
    top: '',
    compact: null,
    hasImg: null,
    fit: null,
};

if (typeof window !== 'undefined') {
    window.addEventListener('moodinfinite:lang-change', () => {
        _lastGridOverlayCache.fit = null;
        if (typeof syncGridCellOverlay === 'function') syncGridCellOverlay();
    });
}

const _lastFlowOverlayCache = { visible: false, sides: {} };

function _canvasEl() {
    return dom.canvas || state.canvas || (typeof document !== 'undefined' ? document.getElementById('moodboard-canvas') : null);
}

function _ctx2d() {
    if (dom.ctx) return dom.ctx;
    if (state.ctx) return state.ctx;
    const cv = _canvasEl();
    return cv && typeof cv.getContext === 'function' ? cv.getContext('2d') : null;
}

function _invokeHookOrWindow(name, ...args) {
    if (hasHook(name)) return callHook(name, ...args);
    if (typeof window !== 'undefined' && typeof window[name] === 'function') return window[name](...args);
    return undefined;
}

// ── Exported Helpers for Bridges / Debug ────────────────────────────────────

export function markToolbarSizeDirty() {
    _toolbarSizeDirty = true;
}

export function getSelectedVideoItem() {
    return (Array.isArray(state.selectedItems) && state.selectedItems.length === 1 && state.selectedItems[0] && state.selectedItems[0].type === 'video')
        ? state.selectedItems[0]
        : null;
}

export function formatVideoTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const totalSec = Math.floor(seconds);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const secStr = String(secs).padStart(2, '0');
    if (hrs > 0) {
        return `${hrs}:${String(mins).padStart(2, '0')}:${secStr}`;
    }
    return `${mins}:${secStr}`;
}

export function syncVideoToolbarPlayback(item, opts = {}) {
    if (!item || item.type !== 'video' || !item.video) return;
    if (dom.videoPlayPauseBtn) {
        const playPauseIcon = dom.videoPlayPauseBtn.querySelector('iconify-icon');
        const nextIcon = (item.video.paused && !item.video._playPending) ? 'lucide:play' : 'lucide:pause';
        if (playPauseIcon && (opts.force || playPauseIcon.getAttribute('icon') !== nextIcon)) {
            playPauseIcon.setAttribute('icon', nextIcon);
        }
    }
    if (dom.videoMuteBtn) {
        const muteIcon = dom.videoMuteBtn.querySelector('iconify-icon');
        const nextMuteIcon = item.video.muted ? 'lucide:volume-x' : 'lucide:volume-2';
        if (muteIcon && (opts.force || muteIcon.getAttribute('icon') !== nextMuteIcon)) {
            muteIcon.setAttribute('icon', nextMuteIcon);
        }
    }
    const dur = Number.isFinite(item.video.duration) && item.video.duration > 0 ? item.video.duration : 0;
    const curRaw = (opts.overrideTime !== undefined)
        ? opts.overrideTime
        : (Number.isFinite(item.video.currentTime) ? item.video.currentTime : (item._savedTime || 0));
    const cur = Math.max(0, dur > 0 ? Math.min(dur, curRaw) : curRaw);
    const durText = dur > 0 ? formatVideoTime(dur) : '--:--';
    const timeText = `${formatVideoTime(cur)} / ${durText}`;
    if (dom.videoTimeDisplay && (opts.force || _lastVideoTimeText !== timeText)) {
        _lastVideoTimeText = timeText;
        dom.videoTimeDisplay.textContent = timeText;
    }
    if (dom.videoSeekSlider && (!state.isScrubbingVideoSlider || opts.overrideTime !== undefined || opts.force)) {
        const hasDur = dur > 0;
        dom.videoSeekSlider.disabled = !hasDur;
        const maxStr = hasDur ? String(dur) : '100';
        if (opts.force || _lastVideoSliderMax !== maxStr) {
            dom.videoSeekSlider.min = '0';
            dom.videoSeekSlider.max = maxStr;
            dom.videoSeekSlider.style.setProperty('--attr-min', '0');
            dom.videoSeekSlider.style.setProperty('--attr-max', maxStr);
            _lastVideoSliderMax = maxStr;
        }
        const valStr = hasDur ? cur.toFixed(3) : '0';
        if (opts.force || _lastVideoSliderVal !== valStr) {
            dom.videoSeekSlider.value = valStr;
            dom.videoSeekSlider.style.setProperty('--control-value', valStr);
            dom.videoSeekSlider.setAttribute('aria-valuetext', timeText);
            _lastVideoSliderVal = valStr;
        }
    }
}

export function playVideoItem(item) {
    if (!item || item.type !== 'video' || !item.video) return;
    ensureVideoSrc(item);
    item._hasCachedFrame = false;
    item._offscreenSince = 0;
    item.isPlaying = true;
    if (item._savedTime > 0 && item.video.readyState >= 1 && (item.video.currentTime || 0) === 0) {
        const dur = Number.isFinite(item.video.duration) && item.video.duration > 0 ? item.video.duration : 0;
        item.video.currentTime = dur > 0 ? Math.min(item._savedTime, Math.max(0, dur - 0.05)) : item._savedTime;
        item._savedTime = 0;
    }
    item.video._playPending = true;
    const p = item.video.play();
    if (p && typeof p.then === 'function') {
        p.then(() => {
            item.video._playPending = false;
            registerVideoFrameCallback(item.video);
            if (getSelectedVideoItem() === item) syncVideoToolbarPlayback(item, { force: true });
            requestUpdate();
        }).catch(() => {
            item.video._playPending = false;
            if (item.video.paused) item.isPlaying = false;
            if (getSelectedVideoItem() === item) syncVideoToolbarPlayback(item, { force: true });
            requestUpdate();
        });
    } else {
        item.video._playPending = false;
        registerVideoFrameCallback(item.video);
    }
    if (getSelectedVideoItem() === item) syncVideoToolbarPlayback(item, { force: true });
    requestUpdate();
}

export function pauseVideoItem(item) {
    if (!item || item.type !== 'video' || !item.video) return;
    item.isPlaying = false;
    item.video._playPending = false;
    if (!item.video.paused) item.video.pause();
    if (item.video.readyState >= 2) captureVideoFrameCache(item);
    if (getSelectedVideoItem() === item) syncVideoToolbarPlayback(item, { force: true });
    requestUpdate();
}

export function toggleVideoPlayPause(item) {
    if (!item || item.type !== 'video' || !item.video) return;
    if (item.video.paused && !item.video._playPending) {
        playVideoItem(item);
    } else {
        pauseVideoItem(item);
    }
}

export function stepVideoFrame(item, direction) {
    if (!item || item.type !== 'video' || !item.video) return;
    ensureVideoSrc(item);
    if (!item.video.paused || item.isPlaying) {
        pauseVideoItem(item);
    }
    const step = (item.video._detectedFrameDuration && item.video._detectedFrameDuration >= 0.008 && item.video._detectedFrameDuration <= 0.1)
        ? item.video._detectedFrameDuration
        : DEFAULT_VIDEO_FRAME_STEP;
    const duration = Number.isFinite(item.video.duration) && item.video.duration > 0 ? item.video.duration : 0;
    const current = Number.isFinite(item.video.currentTime) ? item.video.currentTime : (item._savedTime || 0);
    let nextTime = current + (direction >= 0 ? step : -step);
    if (nextTime < 0) nextTime = 0;
    if (duration > 0 && nextTime > duration) nextTime = duration;
    item._hasCachedFrame = false;
    if (item.video.readyState < 1) {
        item._savedTime = nextTime;
    } else {
        item.video.currentTime = nextTime;
    }
    syncVideoToolbarPlayback(item, { overrideTime: nextTime, force: true });
    requestUpdate();
}

export function extractVideoFrame(item) {
    if (isShareReadOnly() || !item || item.type !== 'video' || typeof document === 'undefined') return null;
    const hasLiveFrame = Boolean(item.video && item.video.readyState >= 2);
    const hasCached = Boolean(item._hasCachedFrame && item._offscreenCanvas);
    if (!hasLiveFrame && !hasCached) {
        showToast('Video is still loading. Try again in a moment.', 'error');
        return null;
    }
    const srcEl = hasLiveFrame ? item.video : item._offscreenCanvas;
    const naturalW = Math.max(1, hasLiveFrame ? (item.video.videoWidth || Math.round(Math.abs(item.width)) || 320) : (item._offscreenCanvas.width || 320));
    const naturalH = Math.max(1, hasLiveFrame ? (item.video.videoHeight || Math.round(Math.abs(item.height)) || 180) : (item._offscreenCanvas.height || 180));
    const extractCanvas = document.createElement('canvas');
    extractCanvas.width = naturalW;
    extractCanvas.height = naturalH;
    const extractCtx = extractCanvas.getContext('2d');
    if (!extractCtx) {
        showToast('Cannot extract frame from this video source.', 'error');
        return null;
    }
    let dataUrl;
    try {
        extractCtx.drawImage(srcEl, 0, 0, naturalW, naturalH);
        dataUrl = extractCanvas.toDataURL('image/png');
    } catch (_) {
        showToast('Cannot extract frame from this video source.', 'error');
        return null;
    }

    const imageId = 'frame_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
    state.globalImageCache[imageId] = dataUrl;
    markMediaCacheDirty('image');

    const bbox = getItemBoundingBox(item);
    const gap = 24;
    const cardW = Math.abs(item.width || 320);
    const cardH = Math.abs(item.height || 180);
    let targetX = bbox.x + bbox.width + gap;
    const targetY = bbox.y;
    for (let slot = 0; slot < 20; slot++) {
        const occupied = state.items.some((existing) =>
            existing && existing.type === 'image' &&
            Math.abs(existing.x - targetX) < 10 &&
            Math.abs(existing.y - targetY) < 10
        );
        if (!occupied) break;
        targetX += cardW + gap;
    }

    const img = new Image();
    img.onload = () => requestUpdate();
    img.src = dataUrl;

    const imageItem = {
        id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
        type: 'image',
        imageId,
        img,
        x: targetX,
        y: targetY,
        width: cardW,
        height: cardH,
        originalWidth: cardW,
        originalHeight: cardH,
        rotation: 0,
        isPinned: false,
        opacity: 1,
        scaleX: 1,
        scaleY: 1,
    };
    addItemToLayeredItems(imageItem);
    saveStateForUndo();
    _invokeHookOrWindow('syncGenMetaSearchVisibility');
    requestUpdate();
    showToast('Frame extracted.');
    return imageItem;
}

export function __getHoveredItem() {
    return state.hoveredItem;
}

export function clearGridCellHover() {
    state.hoveredGridCell = null;
    state.isTouchGridCellActive = false;
    state.isPointerOnGridOverlay = false;
}

export function createPromptNoteOnCanvas({ title = '', text = '' } = {}) {
    if (isShareReadOnly()) return { ok: false, reason: 'readonly' };
    const activeProject = state.projects.find((p) => p && (p.id === state.activeProjectId || String(p.id) === String(state.activeProjectId)));
    if (!activeProject || activeProject.type !== 'moodinfinite') {
        return { ok: false, reason: 'not-moodinfinite' };
    }
    const canvas = _canvasEl();
    const viewSize = canvas ? getCanvasViewSize(canvas) : { width: 0, height: 0 };
    const screenW = viewSize.width || (typeof window !== 'undefined' ? window.innerWidth : 1280);
    const screenH = viewSize.height || (typeof window !== 'undefined' ? window.innerHeight : 800);
    const center = screenToWorld({ x: screenW / 2, y: screenH / 2 });
    const noteW = 240;
    const noteH = 180;
    const item = {
        id: 'group_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
        type: 'text',
        title: title == null ? '' : String(title).trim(),
        text: (text == null || String(text).trim() === '') ? 'Write your note here...' : String(text),
        x: Math.round(center.x - noteW / 2),
        y: Math.round(center.y - noteH / 2),
        width: noteW,
        height: noteH,
        fontSize: 16,
        rotation: 0,
        isPinned: false,
        opacity: 1,
        fontFamily: 'Nunito',
        color: state.accentColor || '#D4A359',
        scaleX: 1,
        scaleY: 1,
    };
    normalizeTextNoteDimensions(item, { preserveLargerHeight: false, padding: 50 });
    addItemToLayeredItems(item);
    state.selectedItems = [item];
    updateSelectionToolbar();
    updateLeftBarState();
    saveStateForUndo();
    requestUpdate();
    scheduleAutoSave();
    return { ok: true, itemId: item.id };
}

// ── Grid Cell Helpers & Overlay ─────────────────────────────────────────────

export function getGridCellAtPosition(item, worldPos) {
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

export function getGridCellScreenMetrics(item, row, col) {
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
        y: item.y + item.height / 2 + (localCenterX * sin + localCenterY * cos),
    };
    const screen = worldToScreen(worldCenter);
    const zoom = state.cameraZoom || 1;
    return {
        x: screen.x,
        y: screen.y,
        cellScreenW: Math.abs(cellW * sx) * zoom,
        cellScreenH: Math.abs(cellH * sy) * zoom,
    };
}

export function ensureImageInCache(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string') return null;
    const existingId = Object.keys(state.globalImageCache).find((k) => state.globalImageCache[k] === dataUrl);
    if (existingId) return existingId;
    const id = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
    state.globalImageCache[id] = dataUrl;
    markMediaCacheDirty('image');
    return id;
}

export function setGridCellImage(gridItem, row, col, dataUrl, opts = {}) {
    if (!gridItem || gridItem.type !== 'grid' || typeof dataUrl !== 'string' || !dataUrl) return;
    const imageId = opts.imageId || ensureImageInCache(dataUrl);
    if (!imageId) return;
    const key = `${row},${col}`;
    if (!gridItem.cells || typeof gridItem.cells !== 'object') gridItem.cells = {};
    const prevFit = gridItem.cells[key]?.fit === 'contain' ? 'contain' : 'cover';
    gridItem.cells[key] = {
        imageId,
        fit: prevFit,
        img: createGridCellImageElement(imageId, dataUrl),
    };
    if (!opts.skipUndo) saveStateForUndo();
    requestUpdate();
    syncGridCellOverlay();
}

export function removeGridCellImage(gridItem, row, col) {
    if (!gridItem || gridItem.type !== 'grid' || !gridItem.cells) return;
    const key = `${row},${col}`;
    if (!gridItem.cells[key]) return;
    delete gridItem.cells[key];
    if (Object.keys(gridItem.cells).length === 0) delete gridItem.cells;
    saveStateForUndo();
    requestUpdate();
    syncGridCellOverlay();
}

export function toggleGridCellFit(gridItem, row, col) {
    if (!gridItem || gridItem.type !== 'grid' || !gridItem.cells) return;
    const cell = gridItem.cells[`${row},${col}`];
    if (!cell || !cell.imageId) return;
    cell.fit = cell.fit === 'contain' ? 'cover' : 'contain';
    saveStateForUndo();
    requestUpdate();
    syncGridCellOverlay();
}

export function getTargetGridCellForUpload(gridItem) {
    if (!gridItem || gridItem.type !== 'grid') return null;
    const { rows, cols } = getGridDimensions(gridItem);
    if (state.hoveredGridCell && state.hoveredGridCell.item === gridItem &&
        state.hoveredGridCell.row >= 0 && state.hoveredGridCell.row < rows &&
        state.hoveredGridCell.col >= 0 && state.hoveredGridCell.col < cols) {
        return { item: gridItem, row: state.hoveredGridCell.row, col: state.hoveredGridCell.col };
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

export function loadFilesIntoGridCells(gridItem, startRow, startCol, files) {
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
        const imageId = 'img_' + Date.now() + '_' + offset + '_' + Math.random().toString(36).slice(2, 9);
        const objUrl = registerImageBlob(imageId, file);
        if (objUrl) {
            setGridCellImage(gridItem, targetRow, targetCol, objUrl, { skipUndo: true, imageId });
            resolve(true);
            return;
        }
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

export function syncGridCellOverlay() {
    const gridCellOverlay = dom.gridCellOverlay;
    if (!gridCellOverlay) return;
    if (!state.hoveredGridCell && gridCellOverlay.hidden) return;
    const canvas = _canvasEl();
    if (!canvas) return;

    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    const modalBlocking = hasOpenModalDialog() || (dom.contextMenu && dom.contextMenu.style.display === 'block');
    const interactionBlocking = (
        !activeProject || activeProject.type !== 'moodinfinite' ||
        !state.hoveredGridCell || !state.hoveredGridCell.item ||
        !state.items.includes(state.hoveredGridCell.item) ||
        isItemHidden(state.hoveredGridCell.item) ||
        state.currentTool || state.activeGizmo ||
        state.isDragging || state.isMovingItems || state.isTransforming || state.isTransformingArrow ||
        state.isDrawing || state.isSelectingBox || state.isDraggingConnector || state.isConnectionMode ||
        state.currentlyEditingText || modalBlocking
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

    const { item, row, col, key } = state.hoveredGridCell;
    const { rows, cols } = getGridDimensions(item);
    if (row < 0 || row >= rows || col < 0 || col >= cols) {
        clearGridCellHover();
        hideOverlay();
        return;
    }

    const metrics = getGridCellScreenMetrics(item, row, col);
    if (!metrics || (!state.isTouchGridCellActive && (metrics.cellScreenW < 44 || metrics.cellScreenH < 34)) ||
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
    gridCellOverlay.classList.toggle('is-touch-active', !!state.isTouchGridCellActive);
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
            fitBtn.title = t(fitMode === 'contain' ? 'fitContainTitle' : 'fitCoverTitle');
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
    if (typeof window !== 'undefined' && (state.isTouchGridCellActive || window.innerWidth <= 768)) {
        const canvasRect = getCachedCanvasRect();
        const tabsEl = document.getElementById('tabs-bar');
        if (tabsEl) {
            const tr = tabsEl.getBoundingClientRect();
            if (tr.height > 0) minY = Math.max(minY, tr.bottom - canvasRect.top + padY);
        }
        for (const el of [dom.selectionToolbar, document.getElementById('left-bar')]) {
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

export function setupGridCellOverlayListeners() {
    const gridCellOverlay = dom.gridCellOverlay;
    const gridCellImageInput = dom.gridCellImageInput;
    if (!gridCellOverlay || gridCellOverlay._wired) return;
    gridCellOverlay._wired = true;

    gridCellOverlay.addEventListener('mouseenter', () => {
        state.isPointerOnGridOverlay = true;
    });

    gridCellOverlay.addEventListener('mouseleave', (e) => {
        state.isPointerOnGridOverlay = false;
        const canvas = _canvasEl();
        if (!state.isTouchGridCellActive && e.relatedTarget !== canvas) {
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
        const canvas = _canvasEl();
        if (e.relatedTarget === canvas || gridCellOverlay.contains(e.relatedTarget)) return;
        handleDragLeave(e);
    });

    gridCellOverlay.addEventListener('drop', (e) => {
        handleDrop(e);
    });

    gridCellOverlay.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-grid-action]');
        if (!btn || !state.hoveredGridCell || !state.hoveredGridCell.item) return;
        e.stopPropagation();
        const action = btn.dataset.gridAction;
        const target = {
            item: state.hoveredGridCell.item,
            row: state.hoveredGridCell.row,
            col: state.hoveredGridCell.col,
        };

        if (action === 'upload') {
            if (!gridCellImageInput) return;
            state.pendingGridCellTarget = target;
            gridCellImageInput.value = '';
            gridCellImageInput.click();
            if (state.isTouchGridCellActive) {
                clearGridCellHover();
                syncGridCellOverlay();
            }
        } else if (action === 'library') {
            clearGridCellHover();
            syncGridCellOverlay();
            openAssetLibrary((imgData) => {
                if (state.items.includes(target.item)) {
                    setGridCellImage(target.item, target.row, target.col, imgData);
                }
            });
        } else if (action === 'fit') {
            toggleGridCellFit(target.item, target.row, target.col);
        } else if (action === 'remove') {
            removeGridCellImage(target.item, target.row, target.col);
        }
    });

    const gridAddImgBtn = typeof document !== 'undefined' ? document.getElementById('grid-add-image-btn') : null;
    if (gridAddImgBtn && !gridAddImgBtn._wired) {
        gridAddImgBtn._wired = true;
        gridAddImgBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (state.selectedItems.length !== 1 || state.selectedItems[0].type !== 'grid' || !gridCellImageInput) return;
            const target = getTargetGridCellForUpload(state.selectedItems[0]);
            if (!target) return;
            state.pendingGridCellTarget = target;
            gridCellImageInput.value = '';
            gridCellImageInput.click();
            if (state.isTouchGridCellActive) {
                clearGridCellHover();
                syncGridCellOverlay();
            }
        });
    }

    const gridLibImgBtn = typeof document !== 'undefined' ? document.getElementById('grid-library-image-btn') : null;
    if (gridLibImgBtn && !gridLibImgBtn._wired) {
        gridLibImgBtn._wired = true;
        gridLibImgBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (state.selectedItems.length !== 1 || state.selectedItems[0].type !== 'grid') return;
            const target = getTargetGridCellForUpload(state.selectedItems[0]);
            if (!target) return;
            clearGridCellHover();
            syncGridCellOverlay();
            openAssetLibrary((imgData) => {
                if (state.items.includes(target.item)) {
                    setGridCellImage(target.item, target.row, target.col, imgData);
                }
            });
        });
    }

    if (gridCellImageInput && !gridCellImageInput._wired) {
        gridCellImageInput._wired = true;
        gridCellImageInput.addEventListener('change', (e) => {
            const target = state.pendingGridCellTarget;
            state.pendingGridCellTarget = null;
            const files = e.target.files ? Array.from(e.target.files) : [];
            if (target && files.length > 0 && state.items.includes(target.item)) {
                loadFilesIntoGridCells(target.item, target.row, target.col, files);
            }
            gridCellImageInput.value = '';
        });
    }
}

// ── Flow Node Overlay ───────────────────────────────────────────────────────

export function spawnConnectedFlowNode(sourceItem, side, dropWorldPos = null, opts = {}) {
    if (!sourceItem || !state.items.includes(sourceItem)) return null;
    const ports = getItemPorts(sourceItem);
    const sourcePort = ports.find((p) => p.side === side) || ports[0];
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
        const collides = (cx, cy) => state.items.some((it) => {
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

    const nodeColor = sourceItem.color || state.accentColor;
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
        scaleY: 1,
    };

    const newConn = {
        id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5) + '_c',
        type: 'connector',
        sourceId: sourceItem.id,
        sourcePort: sourcePort.side,
        targetId: newNode.id,
        targetPort: targetPort,
        color: nodeColor,
        arrow: 'end',
    };

    addItemToLayeredItems(newNode);
    addItemToLayeredItems(newConn);
    state.selectedItems = [newNode];
    state.hoveredFlowNode = null;
    state.isPointerOnFlowOverlay = false;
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

export function syncFlowNodeOverlay() {
    const flowNodeOverlay = dom.flowNodeOverlay;
    if (!flowNodeOverlay) return;
    if (!state.hoveredFlowNode && flowNodeOverlay.hidden) return;
    const canvas = _canvasEl();
    if (!canvas) return;

    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    const modalBlocking = hasOpenModalDialog() || (dom.contextMenu && dom.contextMenu.style.display === 'block');
    const interactionBlocking = (
        !activeProject || activeProject.type !== 'moodinfinite' ||
        !state.hoveredFlowNode || !state.items.includes(state.hoveredFlowNode) ||
        isItemHidden(state.hoveredFlowNode) ||
        (state.hoveredFlowNode.type !== 'box' && state.hoveredFlowNode.type !== 'circle') ||
        state.currentTool || state.activeGizmo ||
        state.isDragging || state.isMovingItems || state.isTransforming || state.isTransformingArrow ||
        state.isDrawing || state.isSelectingBox || state.isDraggingConnector || state.isConnectionMode ||
        state.currentlyEditingText || modalBlocking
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

    const zoom = state.cameraZoom || 1;
    const screenW = Math.abs((state.hoveredFlowNode.width || 0) * (state.hoveredFlowNode.scaleX || 1)) * zoom;
    const screenH = Math.abs((state.hoveredFlowNode.height || 0) * (state.hoveredFlowNode.scaleY || 1)) * zoom;
    if (screenW < 48 || screenH < 36) {
        hideOverlay();
        return;
    }

    if (flowNodeOverlay.hidden) flowNodeOverlay.hidden = false;
    _lastFlowOverlayCache.visible = true;

    const ports = getItemPorts(state.hoveredFlowNode);
    const canvasW = canvas.clientWidth || canvas.width;
    const canvasH = canvas.clientHeight || canvas.height;
    const offsetPx = 26;

    flowNodeOverlay.querySelectorAll('[data-flow-side]').forEach((btn) => {
        const side = btn.dataset.flowSide;
        const port = ports.find((p) => p.side === side);
        if (!port) {
            btn.hidden = true;
            return;
        }
        const dir = connectorPortDirection(side, state.hoveredFlowNode);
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

export function setupFlowNodeOverlayListeners() {
    const flowNodeOverlay = dom.flowNodeOverlay;
    if (!flowNodeOverlay || flowNodeOverlay._wired) return;
    flowNodeOverlay._wired = true;

    flowNodeOverlay.querySelectorAll('.flow-add-btn').forEach((btn) => {
        btn.addEventListener('mouseenter', () => {
            state.isPointerOnFlowOverlay = true;
        });
        btn.addEventListener('mouseleave', (e) => {
            state.isPointerOnFlowOverlay = false;
            const canvas = _canvasEl();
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
        if (!btn || !state.hoveredFlowNode || !state.items.includes(state.hoveredFlowNode)) return;
        e.stopPropagation();
        spawnConnectedFlowNode(state.hoveredFlowNode, btn.dataset.flowSide, null, { editImmediately: true });
    });
}

// ── TextList Quick-Add, Inline Edit & Overlay ───────────────────────────────

export function getTextListBottomScreenPoint(item) {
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

export function getTextListTopScreenPoint(item) {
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

export function syncTextListOverlay() {
    const textlistOverlay = dom.textlistOverlay;
    const textlistAddBtn = dom.textlistAddBtn;
    const textlistQuickAddForm = dom.textlistQuickAddForm;
    const textlistAddTitleBtn = dom.textlistAddTitleBtn;
    const textlistTitleForm = dom.textlistTitleForm;
    if (!textlistOverlay || !textlistAddBtn || !textlistQuickAddForm) return;
    const canvas = _canvasEl();
    if (!canvas) return;

    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    const modalBlocking = hasOpenModalDialog() || (dom.contextMenu && dom.contextMenu.style.display === 'block');

    let targetList = (state.activeQuickAddList && state.items.includes(state.activeQuickAddList)) ? state.activeQuickAddList : null;
    if (!targetList && state.hoveredTextList && state.items.includes(state.hoveredTextList)) {
        targetList = state.hoveredTextList;
    } else if (!targetList && state.selectedItems.length === 1 && state.selectedItems[0] && state.selectedItems[0].type === 'textList' && state.items.includes(state.selectedItems[0])) {
        targetList = state.selectedItems[0];
    }

    const interactionBlocking = (
        !activeProject || activeProject.type !== 'moodinfinite' ||
        !targetList || isItemHidden(targetList) || targetList.isPinned ||
        state.currentTool || state.activeGizmo ||
        state.isDragging || state.isMovingItems || state.isTransforming || state.isTransformingArrow ||
        state.isDrawing || state.isSelectingBox || state.isDraggingConnector || state.isConnectionMode ||
        state.isRearrangingList || state.currentlyEditingText || state.activeInlineListEdit || modalBlocking
    );

    if (interactionBlocking) {
        if (state.activeQuickAddList && (!state.items.includes(state.activeQuickAddList) || !activeProject || activeProject.type !== 'moodinfinite')) {
            state.activeQuickAddList = null;
            state.activeQuickAddMode = 'item';
            if (dom.textlistQuickAddInput) dom.textlistQuickAddInput.value = '';
            if (dom.textlistTitleInput) dom.textlistTitleInput.value = '';
        }
        textlistOverlay.hidden = true;
        textlistAddBtn.hidden = true;
        textlistQuickAddForm.hidden = true;
        if (textlistAddTitleBtn) textlistAddTitleBtn.hidden = true;
        if (textlistTitleForm) textlistTitleForm.hidden = true;
        return;
    }

    const zoom = state.cameraZoom || 1;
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

    if (state.activeQuickAddList === targetList && state.activeQuickAddMode === 'title') {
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
    } else if (state.activeQuickAddList === targetList && state.activeQuickAddMode === 'item') {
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

export function openTextListQuickAdd(item) {
    if (!item || item.type !== 'textList' || item.isPinned || !dom.textlistQuickAddForm || !dom.textlistQuickAddInput) return;
    if (state.activeInlineListEdit) finishTextListInlineEdit(true);
    state.activeQuickAddMode = 'item';
    state.activeQuickAddList = item;
    state.hoveredTextList = item;
    state.selectedItems = [item];
    if (dom.selectionToolbar) dom.selectionToolbar.style.display = 'none';
    syncTextListOverlay();
    dom.textlistQuickAddInput.value = '';
    dom.textlistQuickAddInput.focus();
    requestUpdate();
}

export function openTextListTitleInput(item) {
    if (!item || item.type !== 'textList' || item.isPinned || !dom.textlistTitleForm || !dom.textlistTitleInput) return;
    if (state.activeInlineListEdit) finishTextListInlineEdit(true);
    state.activeQuickAddMode = 'title';
    state.activeQuickAddList = item;
    state.hoveredTextList = item;
    state.selectedItems = [item];
    if (dom.selectionToolbar) dom.selectionToolbar.style.display = 'none';
    syncTextListOverlay();
    dom.textlistTitleInput.value = item.title || '';
    dom.textlistTitleInput.focus();
    dom.textlistTitleInput.select();
    requestUpdate();
}

export function closeTextListQuickAdd({ restoreToolbar = true, commitTitle = false } = {}) {
    const hadOpen = Boolean(state.activeQuickAddList);
    if (commitTitle && state.activeQuickAddList && state.activeQuickAddMode === 'title' && state.items.includes(state.activeQuickAddList)) {
        const raw = dom.textlistTitleInput ? dom.textlistTitleInput.value.trim() : '';
        if (raw && state.activeQuickAddList.title !== raw) {
            state.activeQuickAddList.title = raw;
            syncTextListProperty(state.activeQuickAddList);
            updateTextListDimensions(state.activeQuickAddList);
            saveStateForUndo();
        }
    }
    state.activeQuickAddList = null;
    state.activeQuickAddMode = 'item';
    if (dom.textlistQuickAddInput) {
        if (typeof document !== 'undefined' && document.activeElement === dom.textlistQuickAddInput) dom.textlistQuickAddInput.blur();
        dom.textlistQuickAddInput.value = '';
    }
    if (dom.textlistTitleInput) {
        if (typeof document !== 'undefined' && document.activeElement === dom.textlistTitleInput) dom.textlistTitleInput.blur();
        dom.textlistTitleInput.value = '';
    }
    if (dom.textlistQuickAddForm) dom.textlistQuickAddForm.hidden = true;
    if (dom.textlistTitleForm) dom.textlistTitleForm.hidden = true;
    syncTextListOverlay();
    if (hadOpen && restoreToolbar) {
        updateSelectionToolbar();
    }
    requestUpdate();
}

export function submitTextListQuickAdd() {
    if (!state.activeQuickAddList || !state.items.includes(state.activeQuickAddList)) {
        closeTextListQuickAdd();
        return;
    }
    const raw = dom.textlistQuickAddInput ? dom.textlistQuickAddInput.value.trim() : '';
    if (!raw) {
        closeTextListQuickAdd();
        return;
    }
    if (!Array.isArray(state.activeQuickAddList.items)) state.activeQuickAddList.items = [];
    state.activeQuickAddList.items.push({ text: raw, completed: false, indent: 0 });
    syncTextListProperty(state.activeQuickAddList);
    updateTextListDimensions(state.activeQuickAddList);
    saveStateForUndo();
    if (dom.textlistQuickAddInput) {
        dom.textlistQuickAddInput.value = '';
        dom.textlistQuickAddInput.focus();
    }
    syncTextListOverlay();
    requestUpdate();
}

export function submitTextListTitle() {
    if (!state.activeQuickAddList || !state.items.includes(state.activeQuickAddList)) {
        closeTextListQuickAdd();
        return;
    }
    const raw = dom.textlistTitleInput ? dom.textlistTitleInput.value.trim() : '';
    if (raw && state.activeQuickAddList.title !== raw) {
        state.activeQuickAddList.title = raw;
        syncTextListProperty(state.activeQuickAddList);
        updateTextListDimensions(state.activeQuickAddList);
        saveStateForUndo();
    }
    closeTextListQuickAdd({ restoreToolbar: true, commitTitle: false });
}

export function positionTextListInlineEditor() {
    if (!state.activeInlineListEdit || !dom.textlistInlineEditForm || !dom.textlistInlineEditInput) return;
    const { item, target, rowIndex } = state.activeInlineListEdit;
    const L = getTextListLayout(item);
    const zoom = state.cameraZoom || 1;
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

    dom.textlistInlineEditForm.style.left = `${Math.round(screen.x)}px`;
    dom.textlistInlineEditForm.style.top = `${Math.round(screen.y)}px`;
    dom.textlistInlineEditForm.style.width = `${Math.round(Math.max(100, rowW * zoom))}px`;
    dom.textlistInlineEditForm.style.transform = `rotate(${rot}rad)`;
    dom.textlistInlineEditForm.style.transformOrigin = 'top left';
    dom.textlistInlineEditInput.style.fontSize = `${Math.max(11, Math.round(fontPx * zoom))}px`;
    dom.textlistInlineEditInput.style.fontFamily = item.fontFamily || 'Nunito';
    dom.textlistInlineEditInput.style.fontWeight = target === 'title' ? 'bold' : (item.fontWeight || 'bold');
    dom.textlistInlineEditInput.style.fontStyle = target === 'title' ? 'normal' : (item.fontStyle || 'normal');
    dom.textlistInlineEditInput.style.background = isLightCard ? '#F4F1EA' : '#121110';
    dom.textlistInlineEditInput.style.color = ink;
}

export function openTextListInlineEdit(item, target, rowIndex = -1) {
    if (!item || item.type !== 'textList' || item.isPinned || !dom.textlistInlineEditForm || !dom.textlistInlineEditInput) return;
    if (state.activeQuickAddList) closeTextListQuickAdd({ restoreToolbar: false, commitTitle: true });
    if (state.activeInlineListEdit) finishTextListInlineEdit(true);
    const currentValue = target === 'title'
        ? (item.title == null ? '' : String(item.title))
        : ((Array.isArray(item.items) && item.items[rowIndex] && typeof item.items[rowIndex] === 'object' && item.items[rowIndex].text != null) ? String(item.items[rowIndex].text) : '');
    state.activeInlineListEdit = { item, target, rowIndex };
    state.selectedItems = [item];
    if (dom.selectionToolbar) dom.selectionToolbar.style.display = 'none';
    syncTextListOverlay();
    dom.textlistInlineEditForm.hidden = false;
    positionTextListInlineEditor();
    dom.textlistInlineEditInput.value = currentValue;
    dom.textlistInlineEditInput.focus();
    dom.textlistInlineEditInput.select();
    requestUpdate();
}

export function finishTextListInlineEdit(commit = true) {
    if (!state.activeInlineListEdit || _finishingInlineListEdit) return;
    _finishingInlineListEdit = true;
    try {
        const { item, target, rowIndex } = state.activeInlineListEdit;
        const nextVal = dom.textlistInlineEditInput ? dom.textlistInlineEditInput.value.trim() : '';
        state.activeInlineListEdit = null;
        if (dom.textlistInlineEditInput && typeof document !== 'undefined' && document.activeElement === dom.textlistInlineEditInput) dom.textlistInlineEditInput.blur();
        if (dom.textlistInlineEditForm) dom.textlistInlineEditForm.hidden = true;
        if (commit && item && state.items.includes(item)) {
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
            state.selectedItems = [item];
        }
        updateSelectionToolbar();
        syncTextListOverlay();
        requestUpdate();
    } finally {
        _finishingInlineListEdit = false;
    }
}

export function applyTextListBulkAction(kind) {
    if (state.selectedItems.length !== 1 || !state.selectedItems[0] || state.selectedItems[0].type !== 'textList') return;
    const item = state.selectedItems[0];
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
        const validRows = item.items.filter((r) => r && typeof r === 'object');
        if (!validRows.length) return;
        const allDone = validRows.every((r) => r.completed);
        validRows.forEach((r) => { r.completed = !allDone; });
        syncTextListProperty(item);
        updateSelectionToolbar();
        saveStateForUndo();
        requestUpdate();
    } else if (kind === 'clear-done') {
        const remaining = item.items.filter((r) => !(r && typeof r === 'object' && r.completed));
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
        const pending = item.items.filter((r) => !(r && typeof r === 'object' && r.completed));
        const done = item.items.filter((r) => r && typeof r === 'object' && r.completed);
        item.items = [...pending, ...done];
        syncTextListProperty(item);
        updateSelectionToolbar();
        saveStateForUndo();
        requestUpdate();
        showToast('Pending items moved to top.');
    }
}

export function setupTextListOverlayListeners() {
    const textlistOverlay = dom.textlistOverlay;
    const textlistAddBtn = dom.textlistAddBtn;
    const textlistQuickAddForm = dom.textlistQuickAddForm;
    const textlistQuickAddInput = dom.textlistQuickAddInput;
    const textlistAddTitleBtn = dom.textlistAddTitleBtn;
    const textlistTitleForm = dom.textlistTitleForm;
    const textlistTitleInput = dom.textlistTitleInput;
    const textlistInlineEditForm = dom.textlistInlineEditForm;
    const textlistInlineEditInput = dom.textlistInlineEditInput;

    if (textlistOverlay && !textlistOverlay._wired) {
        textlistOverlay._wired = true;

        [textlistAddBtn, textlistQuickAddForm, textlistAddTitleBtn, textlistTitleForm].forEach((el) => {
            if (!el) return;
            el.addEventListener('mouseenter', () => { state.isPointerOnTextListOverlay = true; });
            el.addEventListener('mouseleave', (e) => {
                state.isPointerOnTextListOverlay = false;
                const canvas = _canvasEl();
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
                const target = (state.hoveredTextList && state.items.includes(state.hoveredTextList))
                    ? state.hoveredTextList
                    : (state.selectedItems.length === 1 && state.selectedItems[0].type === 'textList' ? state.selectedItems[0] : null);
                if (target) openTextListQuickAdd(target);
            });
        }

        if (textlistAddTitleBtn) {
            textlistAddTitleBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const target = (state.hoveredTextList && state.items.includes(state.hoveredTextList))
                    ? state.hoveredTextList
                    : (state.selectedItems.length === 1 && state.selectedItems[0].type === 'textList' ? state.selectedItems[0] : null);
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
                } else if (e.key === 'Tab' && state.activeInlineListEdit && state.activeInlineListEdit.target === 'row') {
                    e.preventDefault();
                    const { item, rowIndex } = state.activeInlineListEdit;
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
    if (typeof document !== 'undefined') {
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
}

export function toggleConnectionMode() {
    if (state.selectedItems.length !== 1) {
        showToast('Select one item to start connecting.', 'error');
        return;
    }
    const item = state.selectedItems[0];
    if (['connector', 'stroke', 'measure'].includes(item.type)) {
        showToast('Cannot start connection from this item type.', 'error');
        return;
    }
    state.isConnectionMode = true;
    state.connectionSourceItem = item;
    if (dom.connectBtn) dom.connectBtn.classList.add('active');
    showToast('Connection mode: Tap a target item', 'success');
}

// ── Keyboard Shortcuts ──────────────────────────────────────────────────────

export function isTextEntryTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return !!el.isContentEditable;
}

function _isMoodpromptsUndoContext(targetEl, activeEl) {
    const mpPanel = dom.moodpromptsPanel || (typeof document !== 'undefined' ? document.getElementById('moodprompts-panel') : null);
    if (!mpPanel || mpPanel.hidden) return false;
    if (targetEl?.closest?.('#moodprompts-panel') || activeEl?.closest?.('#moodprompts-panel')) {
        return true;
    }
    return mpPanel.getAttribute('aria-modal') === 'true';
}

function _triggerMoodpromptsHistory(kind) {
    const hookName = kind === 'redo' ? 'redoMoodprompts' : 'undoMoodprompts';
    if (hasHook(hookName)) return callHook(hookName);
    if (typeof window !== 'undefined' && window.MoodpromptsManager && typeof window.MoodpromptsManager[kind] === 'function') {
        return window.MoodpromptsManager[kind]();
    }
    return undefined;
}

export function toggleGridVisibility() {
    state.showGrid = !state.showGrid;
    if (dom.showGridToggle) dom.showGridToggle.checked = state.showGrid;
    saveSettings();
    callHook('syncActiveMoodboard');
    requestUpdate();
    return state.showGrid;
}

export function toggleSnapToGrid() {
    state.snapToGrid = !state.snapToGrid;
    if (dom.snapGridToggle) dom.snapGridToggle.checked = state.snapToGrid;
    saveSettings();
    callHook('syncActiveMoodboard');
    showToast(state.snapToGrid ? 'Snap to grid enabled' : 'Snap to grid disabled');
    requestUpdate();
    return state.snapToGrid;
}

export function cropSelectedImage() {
    if (state.selectedItems.length === 1 && state.selectedItems[0]?.type === 'image' && !state.selectedItems[0]?.isPinned) {
        openImageCropMode(state.selectedItems[0]);
        return true;
    }
    showToast('Select an unpinned image first to crop.', 'info');
    return false;
}

export function handleKeyDown(e) {
    if (e.defaultPrevented) return;
    if (hasOpenModalDialog()) return;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (state.currentlyEditingText || isTextEntryTarget(activeEl) || isTextEntryTarget(e.target)) { return; }

    if (isShareReadOnly()) {
        const key = e.key.toLowerCase();
        const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
        if (key === 'escape') {
            e.preventDefault();
            const ganttPanel = document.getElementById('gantt-detail-panel');
            if (ganttPanel && ganttPanel.classList.contains('open')) { _invokeHookOrWindow('ganttCloseDetail'); return; }
            const sfFullscreen = document.getElementById('storyflow-fullscreen');
            if (sfFullscreen && !sfFullscreen.hidden) { _invokeHookOrWindow('stopStoryflowFullscreen'); return; }
            const sfLightbox = document.getElementById('storyflow-lightbox');
            if (sfLightbox && sfLightbox.classList.contains('open')) { sfLightbox.click(); return; }
            const imgLightbox = document.getElementById('image-lightbox-overlay');
            if (imgLightbox && isModalOpen(imgLightbox)) { closeModal(imgLightbox, 'cancel'); return; }
            if (dom.helpModalOverlay && isModalOpen(dom.helpModalOverlay)) { closeModal(dom.helpModalOverlay, 'cancel'); return; }
            if (callHook('closeShareCommentPopovers')) return;
            if (state.currentTool) { setCurrentTool(null); clearHoverStates(); }
            return;
        }
        const noMod = !e.ctrlKey && !e.metaKey && !e.altKey;
        if (noMod && e.key === '?') {
            e.preventDefault();
            if (dom.helpModalOverlay) openModal(dom.helpModalOverlay, { initialFocus: dom.closeHelpBtn || null });
            return;
        }
        if (activeProject && activeProject.type === 'moodgantt') {
            if (key === 'home') { e.preventDefault(); _invokeHookOrWindow('ganttJumpToToday', activeProject); return; }
            if (noMod && (key === '+' || key === '=')) { e.preventDefault(); document.getElementById('gantt-zoom-in-btn')?.click(); return; }
            if (noMod && (key === '-' || key === '_')) { e.preventDefault(); document.getElementById('gantt-zoom-out-btn')?.click(); return; }
            if (key === 'arrowleft') { e.preventDefault(); _invokeHookOrWindow('ganttShiftView', activeProject, -1); return; }
            if (key === 'arrowright') { e.preventDefault(); _invokeHookOrWindow('ganttShiftView', activeProject, 1); return; }
        }
        if (activeProject && activeProject.type === 'moodinfinite') {
            const canvas = _canvasEl();
            if (noMod && (key === '+' || key === '=')) {
                e.preventDefault();
                if (canvas) {
                    const rect = getCachedCanvasRect();
                    adjustZoom({ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }, 0.15);
                }
                return;
            }
            if (noMod && (key === '-' || key === '_')) {
                e.preventDefault();
                if (canvas) {
                    const rect = getCachedCanvasRect();
                    adjustZoom({ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }, -0.15);
                }
                return;
            }
            if ((noMod && !e.shiftKey && key === '0') || key === 'home') {
                e.preventDefault();
                if (key === '0') resetCanvasZoom({ animate: true });
                else centerView();
                return;
            }
            if (noMod && key === '.') { e.preventDefault(); focusOnSelection({ animate: true }); return; }
            if (noMod && !e.shiftKey && key === 'z') {
                e.preventDefault();
                setCurrentTool(state.currentTool === 'laser' ? null : 'laser');
                return;
            }
            if (noMod && e.shiftKey && key === 'h') {
                e.preventDefault();
                setCurrentTool(state.currentTool === 'hand' ? null : 'hand');
                return;
            }
            if (noMod && e.shiftKey && key === 'p') {
                e.preventDefault();
                callHook('enterPresentationMode', 0);
                return;
            }
            if (noMod && e.shiftKey && key === 'o') {
                e.preventDefault();
                callHook('toggleMinimapCollapsed');
                return;
            }
            if (noMod && e.shiftKey && key === 'b') {
                e.preventDefault();
                callHook('toggleBookmarksPanel');
                return;
            }
            if (noMod && e.shiftKey && key === 'k') {
                e.preventDefault();
                callHook('toggleShareCommentTool');
                return;
            }
            if (noMod && !e.shiftKey && e.key >= '1' && e.key <= '9') {
                if (callHook('jumpToCameraBookmark', Number(e.key) - 1)) {
                    e.preventDefault();
                }
                return;
            }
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
    if (e.key === 'Alt' && state.isMovingItems) {
        e.preventDefault();
    }

    const key = e.key.toLowerCase();
    const mod = e.ctrlKey || e.metaKey;
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);

    if (activeProject && activeProject.type === 'moodgantt' && !mod && !e.altKey) {
        if (key === 'home') {
            e.preventDefault();
            _invokeHookOrWindow('ganttJumpToToday', activeProject);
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
            _invokeHookOrWindow('ganttAddGroup', activeProject);
            return;
        }
        if (e.shiftKey && key === 't') {
            e.preventDefault();
            if (activeProject.data.groups.length > 0) {
                _invokeHookOrWindow('ganttAddTask', activeProject, activeProject.data.groups[activeProject.data.groups.length - 1].id);
            } else {
                showToast('Create a group first.');
            }
            return;
        }
        if (key === 'arrowleft') {
            e.preventDefault();
            _invokeHookOrWindow('ganttShiftView', activeProject, -1);
            return;
        }
        if (key === 'arrowright') {
            e.preventDefault();
            _invokeHookOrWindow('ganttShiftView', activeProject, 1);
            return;
        }
    }

    if (key === 'escape') {
        e.preventDefault();
        const deleteOverlay = document.getElementById('delete-group-modal-overlay');
        if (deleteOverlay && isModalOpen(deleteOverlay)) {
            closeModal(deleteOverlay, 'cancel');
            return;
        }
        const ganttPanel = document.getElementById('gantt-detail-panel');
        if (ganttPanel && ganttPanel.classList.contains('open')) {
            _invokeHookOrWindow('ganttCloseDetail');
            return;
        }
        clearHoverStates();
        if (_activeCropState || state.editingCropItem) { cancelImageCrop(); return; }
        if (dom.helpModalOverlay && isModalOpen(dom.helpModalOverlay)) { closeModal(dom.helpModalOverlay, 'cancel'); return; }
        if (hasOpenStudioPanel()) { closeAllStudioPanels(); return; }
        if (callHook('closeShareCommentPopovers')) return;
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
            closeAllToolGroupFlyouts(null, { dismissHover: true });
            return;
        }
        if (state.activeInlineListEdit) { finishTextListInlineEdit(false); return; }
        if (state.activeQuickAddList) { closeTextListQuickAdd(); return; }
        if (state.currentTool) { setCurrentTool(null); clearHoverStates(); }
        else if (state.selectedItems.length > 0) { state.selectedItems = []; updateSelectionToolbar(); updateLeftBarState(); clearHoverStates(); }
        return;
    }

    if (mod) {
        if (e.altKey && key === 's') { e.preventDefault(); if (typeof window !== 'undefined' && window.CloudSync) (window.CloudSync.saveActiveTarget ? window.CloudSync.saveActiveTarget(false) : window.CloudSync.saveCurrentProject(false)); return; }
        if (e.altKey && key === 'o') { e.preventDefault(); if (typeof window !== 'undefined' && window.CloudSync) window.CloudSync.openFromDrive(); return; }
        if (!e.altKey && !e.shiftKey && key === 's') { e.preventDefault(); saveProject(); return; }
        if (!e.altKey && !e.shiftKey && key === 'o') { e.preventDefault(); dom.projectInput?.click(); return; }
        if (!e.altKey && e.shiftKey && key === 'z') {
            e.preventDefault();
            if (!isTextEntryTarget(e.target) && _isMoodpromptsUndoContext(e.target, activeEl)) { _triggerMoodpromptsHistory('redo'); return; }
            _resetRepeatDupState();
            redoLastAction();
            return;
        }
        if (!e.altKey && !e.shiftKey && key === 'z') {
            e.preventDefault();
            if (!isTextEntryTarget(e.target) && _isMoodpromptsUndoContext(e.target, activeEl)) { _triggerMoodpromptsHistory('undo'); return; }
            _resetRepeatDupState();
            undoLastAction();
            return;
        }
        if (!e.altKey && !e.shiftKey && key === 'y') {
            e.preventDefault();
            if (!isTextEntryTarget(e.target) && _isMoodpromptsUndoContext(e.target, activeEl)) { _triggerMoodpromptsHistory('redo'); return; }
            _resetRepeatDupState();
            redoLastAction();
            return;
        }
    }

    if (!mod && !e.altKey) {
        if (e.key === '?') {
            e.preventDefault();
            if (dom.helpModalOverlay) openModal(dom.helpModalOverlay, { initialFocus: dom.closeHelpBtn || null });
            return;
        }
        if (e.shiftKey && key === 'l') {
            e.preventDefault();
            callHook('toggleMoodprompts');
            return;
        }
    }

    if (!activeProject || activeProject.type !== 'moodinfinite') return;
    if (shouldSuppressMiddleClickPaste()) {
        if (e && e.preventDefault) e.preventDefault();
        return;
    }

    if (state.selectedItems.length === 1 && state.selectedItems[0] && state.selectedItems[0].type === 'moodtone' && !mod && !e.altKey && typeof window !== 'undefined' && window.MoodtoneNodeManager) {
        const mtNode = state.selectedItems[0];
        if (e.code === 'Space' && !e.shiftKey && !state.pointerHeld && !state.isDragging) {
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

    if (state.selectedItems.length === 1 && state.selectedItems[0] && state.selectedItems[0].type === 'video' && !mod && !e.altKey) {
        const selVideo = state.selectedItems[0];
        if (e.code === 'Space' && !e.shiftKey && !state.pointerHeld && !state.isDragging) {
            e.preventDefault();
            toggleVideoPlayPause(selVideo);
            return;
        }
        if (key === 'arrowleft') {
            e.preventDefault();
            stepVideoFrame(selVideo, -1);
            return;
        }
        if (key === 'arrowright') {
            e.preventDefault();
            stepVideoFrame(selVideo, 1);
            return;
        }
    }

    if (!mod && !e.altKey && state.selectedItems.length === 1 && !state.selectedItems[0]?.isPinned &&
        (key === 'arrowleft' || key === 'arrowright' || key === 'arrowup' || key === 'arrowdown')) {
        const selChild = state.selectedItems[0];
        if (selChild && selChild.type !== 'frame') {
            const alFrame = findEnclosingAutoLayoutFrame(selChild, state.items, getItemBoundingBox);
            if (alFrame) {
                const delta = (key === 'arrowleft' || key === 'arrowup') ? -1 : 1;
                if (reorderAutoLayoutChild(alFrame, selChild, delta, state.items, getItemBoundingBox)?.changed) {
                    e.preventDefault();
                    syncSpatialIndex();
                    saveStateForUndo();
                    requestUpdate();
                    return;
                }
            }
        }
    }

    if (e.code === 'Space' && !mod && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        if (!state.isSpacePressed) {
            state.isSpacePressed = true;
            _setSpacePanningClass(true);
            updateCursor(e);
        }
        return;
    }

    if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey) {
        if (state.selectedItems.length === 1 && (state.selectedItems[0].type === 'box' || state.selectedItems[0].type === 'circle' || state.selectedItems[0].type === 'frame') && !state.selectedItems[0].isPinned) {
            e.preventDefault();
            editText(state.selectedItems[0]);
            return;
        }
    }
    if (!mod && !e.altKey && e.shiftKey && key === 'n') { e.preventDefault(); confirmNewBoard(); return; }
    if (!mod && !e.altKey && e.shiftKey && key === 'c') { e.preventDefault(); copyToClipboard(); return; }
    if (!mod && e.altKey && !e.shiftKey && key === 'g') { e.preventDefault(); setCurrentTool('grid'); return; }
    if (mod && !e.altKey) {
        if (e.shiftKey && key === 'a') { e.preventDefault(); autoAlignSelection(); return; }
        if (e.shiftKey && key === 'c') { if (state.selectedItems.length > 0) { e.preventDefault(); copySelectionToClipboard(); } return; }
        if (e.shiftKey && key === 'g') { e.preventDefault(); ungroupSelectedItems(); return; }
        if (e.shiftKey && key === 'o') { e.preventDefault(); groupOrderedItems(); return; }
        if (!e.shiftKey && key === 'a') { e.preventDefault(); state.selectedItems = [...state.items]; updateSelectionToolbar(); updateLeftBarState(); return; }
        if (!e.shiftKey && key === 'i') { e.preventDefault(); const selectedIds = new Set(state.selectedItems.map((item) => item.id)); state.selectedItems = state.items.filter((item) => !selectedIds.has(item.id)); updateSelectionToolbar(); updateLeftBarState(); showToast(`Selection inverted (${state.selectedItems.length} items selected).`); return; }
        if (!e.shiftKey && key === 'c') { e.preventDefault(); copyItems(); return; }
        if (!e.shiftKey && key === 'x') { e.preventDefault(); cutItems(); return; }
        if (!e.shiftKey && key === 'v') { return; }
        if (!e.shiftKey && key === 'd') { e.preventDefault(); duplicateItems(); return; }
        if (!e.shiftKey && key === 'g') { e.preventDefault(); groupSelectedItems(); return; }
        return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '#') { e.preventDefault(); setCurrentTool('counter'); return; }
    if (e.key === ';' && !e.shiftKey) { e.preventDefault(); toggleSnapToGrid(); return; }
    if (e.shiftKey && key === 's') { e.preventDefault(); saveAsPng(); return; }
    if (e.shiftKey && key === 'e') { e.preventDefault(); exportBoardAsSvg(); return; }
    if (e.shiftKey && key === 'a') { e.preventDefault(); setCurrentTool('arrow'); return; }
    if (e.shiftKey && key === 'h') { e.preventDefault(); setCurrentTool(state.currentTool === 'hand' ? null : 'hand'); return; }
    if (e.shiftKey && key === 'v') { e.preventDefault(); dom.videoInput?.click(); return; }
    if (e.shiftKey && key === 'm') { e.preventDefault(); document.getElementById('add-moodtone-btn')?.click(); return; }
    if (e.shiftKey && key === 'p') { e.preventDefault(); callHook('enterPresentationMode', 0); return; }
    if (e.shiftKey && key === 'o') { e.preventDefault(); callHook('toggleMinimapCollapsed'); return; }
    if (e.shiftKey && key === 'b') { e.preventDefault(); callHook('toggleBookmarksPanel'); return; }
    if (e.shiftKey && key === 't') { e.preventDefault(); setCurrentTool('table'); return; }
    if (e.shiftKey && key === 'r') { e.preventDefault(); callHook('openVoiceRecorderDialog'); return; }
    if (e.shiftKey && key === 'k') { e.preventDefault(); callHook('toggleShareCommentTool'); return; }
    if (e.shiftKey && key === 'x') { e.preventDefault(); resetItemTransform(); return; }
    if (e.shiftKey && key === 'g') {
        e.preventDefault();
        if (typeof window !== 'undefined' && window.ComfyGenNodeManager) {
            window.ComfyGenNodeManager.createGenNodeAtCenter();
        }
        return;
    }
    if (key === 'a' && !e.shiftKey) { e.preventDefault(); setCurrentTool(null); return; }
    if (key === 'g' && !e.shiftKey) { e.preventDefault(); toggleGridVisibility(); return; }
    if (key === 'z' && !e.shiftKey) { e.preventDefault(); setCurrentTool(state.currentTool === 'laser' ? null : 'laser'); return; }
    if (key === 'f' && !e.shiftKey) { e.preventDefault(); setCurrentTool('frame'); return; }
    if (key === 'o' && !e.shiftKey) { e.preventDefault(); callHook('toggleLayersPanel'); return; }
    if (key === 'w' && !e.shiftKey) { e.preventDefault(); setCurrentTool('portal'); return; }
    if (key === 'u' && !e.shiftKey) { e.preventDefault(); document.getElementById('pdf-input')?.click(); return; }
    if (key === 'y' && !e.shiftKey) { e.preventDefault(); callHook('toggleSnapshotsPanel'); return; }
    if (key === 't' && !e.shiftKey) { e.preventDefault(); setCurrentTool('text'); return; }
    if (key === 'n' && !e.shiftKey) { e.preventDefault(); setCurrentTool('comment'); return; }
    if (key === 'k' && !e.shiftKey) { e.preventDefault(); setCurrentTool('link'); return; }
    if (key === 'l' && !e.shiftKey) { e.preventDefault(); setCurrentTool('textList'); return; }
    if (key === 'i' && !e.shiftKey) { e.preventDefault(); dom.imageInput?.click(); return; }
    if (key === 'b' && !e.shiftKey) { e.preventDefault(); setCurrentTool('box'); return; }
    if (key === 'c' && !e.shiftKey) { e.preventDefault(); setCurrentTool('circle'); return; }
    if (key === 'm' && !e.shiftKey) { e.preventDefault(); setCurrentTool('measure'); return; }
    if (key === 'd' && !e.shiftKey) { e.preventDefault(); setCurrentTool('draw'); return; }
    if (key === 'e' && !e.shiftKey) { e.preventDefault(); setCurrentTool('eyedropper'); return; }
    if (key === '0' && !e.shiftKey) { e.preventDefault(); resetCanvasZoom({ animate: true }); return; }
    if (key === '+' || key === '=') {
        e.preventDefault();
        const canvas = _canvasEl();
        if (canvas) {
            const rect = getCachedCanvasRect();
            adjustZoom({ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }, 0.15);
        }
        return;
    }
    if (key === '-' || key === '_') {
        e.preventDefault();
        const canvas = _canvasEl();
        if (canvas) {
            const rect = getCachedCanvasRect();
            adjustZoom({ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }, -0.15);
        }
        return;
    }
    if (!e.shiftKey && e.key >= '1' && e.key <= '9') {
        if (callHook('jumpToCameraBookmark', Number(e.key) - 1)) {
            e.preventDefault();
        }
        return;
    }
    if (key === 'home') { e.preventDefault(); if (state.selectedItems.length === 0) { centerView(); } else { bringSelectedToFront(); } return; }
    if (key === '.') { e.preventDefault(); focusOnSelection(); return; }
    if (state.selectedItems.length === 0) return;
    if (key === 'x' && !e.shiftKey && state.selectedItems.length === 1 && state.selectedItems[0]?.type === 'image' && !state.selectedItems[0]?.isPinned) {
        e.preventDefault();
        openImageCropMode(state.selectedItems[0]);
        return;
    }
    if (key === 'h') { e.preventDefault(); flipHorizontal(); return; }
    if (key === 'v') { e.preventDefault(); flipVertical(); return; }
    if (key === 'end') { e.preventDefault(); sendSelectedToBack(); return; }
    if (key === 'pageup') { e.preventDefault(); moveSelectedUp(); return; }
    if (key === 'pagedown') { e.preventDefault(); moveSelectedDown(); return; }
    if (key === 'delete' || key === 'backspace') { e.preventDefault(); deleteSelectedItems(); return; }
    if (state.selectedItems.length !== 1) return;
    const item = state.selectedItems[0];
    if (key === 'p') { e.preventDefault(); togglePin(); requestUpdate(); return; }
    if (item.isPinned || ['moodtone', 'genNode', 'connector'].includes(item.type)) return;
    if (key === 'r' && item.type !== 'video') { e.preventDefault(); setActiveGizmo('rotate'); requestUpdate(); }
    else if (key === 's') { e.preventDefault(); setActiveGizmo('scale'); requestUpdate(); }
}

export function handleKeyUp(e) {
    if (e.code === 'Space') {
        state.isSpacePressed = false;
        _setSpacePanningClass(false);
        if (state.isDragging) {
            endCanvasPan();
            requestUpdate();
        }
        updateCursor(e);
    }
    if (e.key === 'Control' || e.key === 'Meta') {
        updateCursor(e);
    }
    if (e.key === 'Alt' && state.isMovingItems) {
        e.preventDefault();
    }
    if (e.key === 'Shift' && isTabSwitcherOpen) {
        executeTabSwitch();
    }
}

// ── Mouse / Pointer / Touch Handlers ────────────────────────────────────────

export function onDoubleClick(e) {
    if (isShareReadOnly()) return;
    const t = screenToWorld(getEventLocation(e));
    if (state.selectedItems.length === 1 && !state.selectedItems[0]?.isPinned) {
        const gHit = getGizmoHandleAtPosition(t);
        if (gHit && gHit.handle === 'rotate-top') {
            const targetItem = state.selectedItems[0];
            if ((Number(targetItem.rotation) || 0) !== 0) {
                targetItem.rotation = 0;
                targetItem._isDirty = true;
                delete targetItem._cachedBox;
                saveStateForUndo();
                requestUpdate();
                showToast((typeof window !== 'undefined' && window.MoodI18n?.t) ? window.MoodI18n.t('gizmoRotationReset') : 'Rotation reset to 0°.');
            }
            return;
        }
    }
    const o = getItemAtPosition(t);
    if (o && o.type === 'grid') {
        const hit = getGridCellAtPosition(o, t);
        const cell = hit && o.cells && o.cells[hit.key];
        const imgSrc = cell && (state.globalImageCache[cell.imageId] || cell.img?.src);
        if (imgSrc) {
            clearGridCellHover();
            syncGridCellOverlay();
            openLightbox(imgSrc);
            return;
        }
        if (hit) {
            state.selectedItems = [o];
            updateSelectionToolbar();
            updateLeftBarState();
            state.hoveredGridCell = hit;
            state.isTouchGridCellActive = true;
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
    if (o && o.type === 'text' && o.ganttLink && o.ganttLink.taskId && (e.ctrlKey || e.metaKey)) {
        callHook('jumpToGanttTask', o.ganttLink);
        return;
    }
    if (o && (o.type === 'text' || o.type === 'comment' || o.type === 'box' || o.type === 'circle' || o.type === 'frame') && !o.isPinned) {
        editText(o);
        return;
    }
    if (o && o.type === 'video' && !o.isPinned) {
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (o._lastPlayBtnClickAt && nowMs - o._lastPlayBtnClickAt < 350) {
            return;
        }
        toggleVideoPlayPause(o);
        return;
    }
    if (o && o.type === 'image' && !o.isPinned) {
        state.selectedItems = [o];
        state.activeGizmo = null;
        updateSelectionToolbar();
        updateLeftBarState();
        openImageCropMode(o);
        return;
    }
    if (o && o.type === 'table' && !o.isPinned) {
        callHook('openTableEditor', o);
        return;
    }
    if (o && o.type === 'portal') {
        callHook('openPortalItem', o);
        return;
    }
    if (o && o.type === 'pdf') {
        callHook('openPdfViewer', o);
        return;
    }
    if (o && o.type === 'audio') {
        callHook('toggleAudioPlayback', o);
        return;
    }
    if (o && o.type === 'counter' && !o.isPinned) {
        if (getCounterButtonHit(o, t) === 0) {
            const newVal = typeof prompt === 'function' ? prompt('Enter new counter value:', o.value || 0) : null;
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
            color: state.accentColor,
            isPinned: false,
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
            arrow: hoveredConn.arrow || 'end',
        };
        hoveredConn.targetId = rerouteNode.id;
        hoveredConn.targetPort = 'left';

        if (newConn.targetId) {
            addItemToLayeredItems(newConn);
        }

        state.selectedItems = [rerouteNode];
        saveStateForUndo();
    } else if (e && e.isTouch) {
        onContextMenu(e);
    }
}

export function beginCanvasPan(e) {
    stopCameraMotion();
    if (state.currentlyEditingText) finishEditingText();
    if (e && e.preventDefault) e.preventDefault();
    const loc = getEventLocation(e);
    const canvas = _canvasEl();
    if (!state.isDragging) {
        state.isDragging = true;
        state.dragStart.x = loc.x / (state.cameraZoom || 1) - state.cameraOffset.x;
        state.dragStart.y = loc.y / (state.cameraZoom || 1) - state.cameraOffset.y;
        _panVel = { vx: 0, vy: 0, lastX: state.cameraOffset.x, lastY: state.cameraOffset.y, lastT: _nowMs() };
        if (canvas) canvas.classList.add('grabbing');
    }
    requestUpdate();
}

export function applyCanvasPan(e) {
    if (!state.isDragging) return;
    markCanvasNavigating();
    const loc = getEventLocation(e);
    const nextX = loc.x / (state.cameraZoom || 1) - state.dragStart.x;
    const nextY = loc.y / (state.cameraZoom || 1) - state.dragStart.y;
    const now = _nowMs();
    if (_panVel) {
        const dt = now - _panVel.lastT;
        if (dt > 0 && dt < 120) {
            const vx = (nextX - _panVel.lastX) / dt;
            const vy = (nextY - _panVel.lastY) / dt;
            _panVel.vx = _panVel.vx * 0.45 + vx * 0.55;
            _panVel.vy = _panVel.vy * 0.45 + vy * 0.55;
        }
        _panVel.lastX = nextX;
        _panVel.lastY = nextY;
        _panVel.lastT = now;
    }
    state.cameraOffset.x = nextX;
    state.cameraOffset.y = nextY;
    requestUpdate();
}

function _setSpacePanningClass(active) {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('moodinfinite-container');
    if (container) container.classList.toggle('space-panning', Boolean(active));
}

export function endCanvasPan() {
    if (!state.isDragging) return;
    state.isDragging = false;
    const canvas = _canvasEl();
    if (canvas) canvas.classList.remove('grabbing');
    const vel = _panVel;
    _panVel = null;
    if (vel && (_nowMs() - vel.lastT) < 80) {
        startCameraInertia(vel.vx, vel.vy);
    }
    syncActiveMoodboard();
    scheduleVideoMaintenance();
    requestUpdate();
}

function _beginCropEdgeDrag(item, handle, worldPos) {
    if (!item || item.type !== 'image' || !handle) return;
    const rawC = item.crop || { x: 0, y: 0, w: 1, h: 1 };
    const cx = Math.max(0, Math.min(0.99, Number(rawC.x) || 0));
    const cy = Math.max(0, Math.min(0.99, Number(rawC.y) || 0));
    const cw = Math.max(0.01, Math.min(1 - cx, Number(rawC.w) > 0 ? Number(rawC.w) : 1));
    const ch = Math.max(0.01, Math.min(1 - cy, Number(rawC.h) > 0 ? Number(rawC.h) : 1));
    _cropDragState = {
        item,
        handle,
        startWorld: { x: worldPos.x, y: worldPos.y },
        origX: Number(item.x) || 0,
        origY: Number(item.y) || 0,
        origW: Number(item.width) || 100,
        origH: Number(item.height) || 100,
        sx: Number(item.scaleX) || 1,
        sy: Number(item.scaleY) || 1,
        rot: Number(item.rotation) || 0,
        origCrop: { x: cx, y: cy, w: cw, h: ch },
    };
    state.isCroppingEdge = true;
    state.croppingHandle = handle;
    beginActiveOverlayItems([item]);
    requestUpdate();
}

function _deferOpenCanvasModal(fn) {
    if (typeof window === 'undefined') {
        fn();
        return;
    }
    let fired = false;
    const events = ['pointerup', 'mouseup', 'touchend', 'pointercancel', 'touchcancel'];
    const cleanup = () => {
        events.forEach((ev) => window.removeEventListener(ev, onRelease, true));
    };
    const onRelease = () => {
        if (fired) return;
        fired = true;
        cleanup();
        setTimeout(() => fn(), 0);
    };
    events.forEach((ev) => window.addEventListener(ev, onRelease, { capture: true }));
}

export function onMouseDown(e) {
    if (e && !e.isTouch && !(e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents)) {
        state.lastInputWasTouch = false;
    }
    stopCameraMotion();
    state.pointerHeld = true;
    state.hoveredVideoPlayBtn = null;
    clearGridCellHover();
    syncGridCellOverlay();
    state.hoveredFlowNode = null;
    state.isPointerOnFlowOverlay = false;
    syncFlowNodeOverlay();
    if (state.activeQuickAddList) closeTextListQuickAdd({ restoreToolbar: false, commitTitle: true });
    if (state.activeInlineListEdit) finishTextListInlineEdit(true);
    state.hoveredTextList = null;
    state.hoveredListControl = null;
    state.isPointerOnTextListOverlay = false;
    syncTextListOverlay();
    requestUpdate();
    if (dom.contextMenu) dom.contextMenu.style.display = 'none';
    if (dom.tabContextMenu) dom.tabContextMenu.style.display = 'none';
    if (dom.iconPickerPanel) dom.iconPickerPanel.style.display = 'none';
    if (dom.palettePanel && dom.palettePanel.classList.contains('open')) closePalettePopup(false);
    if (dom.newBoardPanel && dom.newBoardPanel.classList.contains('open')) closeNewBoardPanel(false);

    if (isShareReadOnly()) {
        if (e.button === 0 && state.currentTool === 'shareComment') {
            if (e.preventDefault) e.preventDefault();
            const loc = getEventLocation(e);
            if (loc) callHook('openShareCommentComposerAt', screenToWorld(loc));
            return;
        }
        if (e.button === 0 && state.currentTool === 'laser') {
            if (e.preventDefault) e.preventDefault();
            const loc = getEventLocation(e);
            if (loc) {
                state.isLaserDrawing = true;
                LaserManager.beginStroke('canvas', screenToWorld(loc), state.cameraZoom || 1);
                requestOverlayUpdate();
            }
            return;
        }
        if (e.button === 0 || e.button === 1) {
            if (typeof window !== 'undefined') {
                window.__shareClickStart = e.button === 0 ? { x: e.clientX || 0, y: e.clientY || 0 } : null;
            }
            beginCanvasPan(e);
        }
        return;
    }

    if (e.button === 1 || (e.button === 0 && state.isSpacePressed)) {
        beginCanvasPan(e);
        return;
    }

    if (e.button === 0 && state.currentTool === 'hand') {
        beginCanvasPan(e);
        return;
    }

    if (state.isConnectionMode) {
        const t = getEventLocation(e);
        const mouseWorld = screenToWorld(t);
        const target = getItemAtPosition(mouseWorld);

        if (target && state.connectionSourceItem && target.id !== state.connectionSourceItem.id) {
            if (e.preventDefault) e.preventDefault();
            createSimpleConnector(state.connectionSourceItem, target);
        } else {
            showToast(target ? 'Cannot connect an item to itself.' : 'Connection mode cancelled.');
        }

        state.isConnectionMode = false;
        state.connectionSourceItem = null;
        if (dom.connectBtn) dom.connectBtn.classList.remove('active');
        return;
    }

    if (state.currentlyEditingText) {
        finishEditingText();
        return;
    }
    const t = getEventLocation(e);
    if (!t) return;
    const o = screenToWorld(t);

    if (e.button === 0 && state.currentTool === 'laser') {
        if (e.preventDefault) e.preventDefault();
        state.isLaserDrawing = true;
        LaserManager.beginStroke('canvas', o, state.cameraZoom || 1);
        requestOverlayUpdate();
        return;
    }

    if (e.button === 0 && state.currentTool === 'shareComment') {
        if (e.preventDefault) e.preventDefault();
        callHook('openShareCommentComposerAt', o);
        return;
    }

    if (state.currentTool === 'eyedropper') {
        const ctx = _ctx2d();
        const pixelData = ctx ? ctx.getImageData(t.x, t.y, 1, 1).data : [0, 0, 0];
        const hexColor = rgbToHex(pixelData[0], pixelData[1], pixelData[2]);

        if (state._pickingForElement && state.selectedItems.length === 1) {
            const item = state.selectedItems[0];
            if (state._pickingForElement === 'bgColor' && item.type === 'text') {
                item.bgColor = hexColor;
                unbindItemColorToken(item, 'bgColor');
                item._isDirty = true;
                if (dom.noteBgColorInput) dom.noteBgColorInput.value = hexColor;
                updateSelectionToolbar();
                saveStateForUndo();
                requestUpdate();
            } else if (state._pickingForElement === 'color' && COLORABLE_ITEM_TYPES.includes(item.type)) {
                item.color = hexColor;
                unbindItemColorToken(item, 'color');
                item._isDirty = true;
                if (dom.itemColorPicker) dom.itemColorPicker.value = hexColor;
                updateSelectionToolbar();
                saveStateForUndo();
                requestUpdate();
            }
        } else {
            state.accentColor = hexColor;
            updateUIColors();
            saveSettings();
        }

        state._pickingForElement = null;
        setCurrentTool(null);
        return;
    }

    if (e.button === 0) {
        if (state.editingCropItem) {
            const cropHandle = getCropHandleAtPosition(o);
            if (cropHandle) {
                if (e.preventDefault) e.preventDefault();
                _beginCropEdgeDrag(state.editingCropItem, cropHandle, o);
                return;
            }
            applyImageCrop();
            return;
        }
        if (!state.currentTool && state.selectedItems.length === 1 && !state.selectedItems[0]?.isPinned) {
            const selItem = state.selectedItems[0];
            if (selItem && isItemTransformable(selItem)) {
                const gizmoHit = getGizmoHandleAtPosition(o, { isTouch: Boolean(e?.isTouch || state.lastInputWasTouch) });
                if (gizmoHit) {
                    if (e.preventDefault) e.preventDefault();
                    state.isTransforming = true;
                    state.transformingGizmo = gizmoHit;
                    state.transformTelemetry = null;
                    if (dom.selectionToolbar) dom.selectionToolbar.style.display = 'none';
                    state.originalItemState = JSON.parse(JSON.stringify(selItem, storageReplacer));
                    reattachImages(selItem, state.originalItemState);
                    const frame = _getItemSelectionFrame(selItem);
                    const startLocal = worldToFrameLocal(o, frame);
                    const centerLocal = { x: (frame.left + frame.right) / 2, y: (frame.top + frame.bottom) / 2 };
                    const pivotLocal = gizmoHit.pivotLocal ? { ...gizmoHit.pivotLocal } : { ...centerLocal };
                    const pivotWorld = frameLocalToWorld(pivotLocal, frame);
                    const centerWorld = frameLocalToWorld(centerLocal, frame);
                    state.originalItemState.rotation = frame.rot;
                    state.originalItemState.centerX = frame.cx;
                    state.originalItemState.centerY = frame.cy;
                    state.originalItemState._renderW = frame.width;
                    state.originalItemState._renderH = frame.height;
                    state.originalItemState._frameLeft = frame.left;
                    state.originalItemState._frameTop = frame.top;
                    state.originalItemState._gizmoHit = gizmoHit;
                    state.originalItemState._grabOffsetLocal = {
                        x: startLocal.x - (gizmoHit.anchorLocal?.x ?? startLocal.x),
                        y: startLocal.y - (gizmoHit.anchorLocal?.y ?? startLocal.y),
                    };
                    state.originalItemState._pivotLocal = pivotLocal;
                    state.originalItemState._pivotWorld = pivotWorld;
                    state.originalItemState._centerLocal = centerLocal;
                    state.originalItemState._centerWorld = centerWorld;
                    state.originalItemState.startAngle = Math.atan2(o.y - frame.cy, o.x - frame.cx);
                    state.originalItemState.startDist = Math.hypot(o.x - frame.cx, o.y - frame.cy);
                    state.originalItemState.pivot = pivotWorld;
                    beginActiveOverlayItems(state.selectedItems);
                    requestUpdate();
                    return;
                }
            }
        }
        if (!state.currentTool && !state.activeGizmo && !state.freeScaleMode && state.selectedItems.length === 1) {
            const selImg = state.selectedItems[0];
            if (selImg && selImg.type === 'image' && !selImg.isPinned) {
                const directCropHandle = getCropHandleAtPosition(o);
                if (directCropHandle) {
                    if (e.preventDefault) e.preventDefault();
                    _beginCropEdgeDrag(selImg, directCropHandle, o);
                    return;
                }
            }
        }
        if ((e.ctrlKey || e.metaKey) && state.hoveredConnector) {
            if (e.preventDefault) e.preventDefault();
            state.items = state.items.filter((i) => i.id !== state.hoveredConnector.id);
            state.selectedItems = state.selectedItems.filter((i) => i.id !== state.hoveredConnector.id);
            updateSelectionToolbar();
            updateLeftBarState();
            saveStateForUndo();
            return;
        }

        if (state.hoveredPort) {
            if ((e.ctrlKey || e.metaKey) && state.hoveredPort.item.type === 'reroute') {
                // Bypass connector creation to allow dragging the reroute node
            } else {
                if (e.preventDefault) e.preventDefault();
                state.isDraggingConnector = true;
                state.tempConnector = {
                    id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
                    type: 'connector',
                    sourceId: state.hoveredPort.item.id,
                    sourcePort: state.hoveredPort.side,
                    computedStartX: state.hoveredPort.x,
                    computedStartY: state.hoveredPort.y,
                    endX: o.x,
                    endY: o.y,
                    color: state.accentColor,
                };
                state.selectedItems = [];
                return;
            }
        }

        if (state.selectedItems.length === 1) {
            const item = state.selectedItems[0];
            if (!item.isPinned) {
                if (item.type === 'arrow' || item.type === 'measure') {
                    const handle = getArrowHandleAtPosition(o);
                    if (handle) {
                        state.isTransformingArrow = true;
                        state.transformingHandle = handle;
                        if (dom.selectionToolbar) dom.selectionToolbar.style.display = 'none';
                        beginActiveOverlayItems(state.selectedItems);
                        requestUpdate();
                        return;
                    }
                }
            }
        }

        if (state.currentTool) {
            if (state.currentTool === 'portal') {
                state.isDrawing = false;
                const pos = { x: o.x, y: o.y };
                if (e && e.preventDefault) e.preventDefault();
                if (e && e.stopPropagation) e.stopPropagation();
                setCurrentTool(null);
                _deferOpenCanvasModal(() => callHook('openPortalPickerAt', pos));
                return;
            }
            if (state.currentTool === 'table') {
                if (e.preventDefault) e.preventDefault();
                callHook('createDefaultTableAt', o);
                setCurrentTool(null);
                return;
            }
            if (state.currentTool === 'link') {
                state.isDrawing = false;
                const lx = o.x;
                const ly = o.y;
                if (e && e.preventDefault) e.preventDefault();
                if (e && e.stopPropagation) e.stopPropagation();
                _deferOpenCanvasModal(() => showLinkInputModal(lx, ly));
                return;
            }

            state.isDrawing = true;
            let newItem;
            if (state.currentTool === 'arrow') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'arrow', startX: o.x, startY: o.y, endX: o.x, endY: o.y, rotation: 0, isPinned: false, x: o.x, y: o.y, width: 0, height: 0, opacity: 1, scaleX: 1, scaleY: 1, color: state.accentColor };
            } else if (state.currentTool === 'text') {
                const autoInk = pickReadableTextColorAt(o.x, o.y, state.items, getItemBoundingBox) || state.accentColor;
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'text', text: 'Write your note here...', title: '', x: o.x, y: o.y, width: 220, height: 180, fontSize: 16, rotation: 0, isPinned: false, opacity: 1, fontFamily: 'Nunito', color: autoInk, scaleX: 1, scaleY: 1 };
                updateNoteDimensions(newItem);
            } else if (state.currentTool === 'comment') {
                const autoInk = pickReadableTextColorAt(o.x, o.y, state.items, getItemBoundingBox) || state.accentColor;
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'comment', text: 'Note...', x: o.x, y: o.y, width: 0, height: 0, fontSize: 16, rotation: 0, isPinned: false, opacity: 1, fontFamily: 'Nunito', textAlign: 'left', fontWeight: 'bold', fontStyle: 'normal', color: autoInk, scaleX: 1, scaleY: 1, icon: 'none' };
            } else if (state.currentTool === 'box') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'box', color: state.accentColor, x: o.x, y: o.y, width: 0, height: 0, rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1 };
                Object.defineProperty(newItem, '_drawStart', { value: { x: o.x, y: o.y }, enumerable: false, configurable: true });
            } else if (state.currentTool === 'circle') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'circle', color: state.accentColor, x: o.x, y: o.y, width: 0, height: 0, rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1 };
                Object.defineProperty(newItem, '_drawStart', { value: { x: o.x, y: o.y }, enumerable: false, configurable: true });
            } else if (state.currentTool === 'measure') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'measure', startX: o.x, startY: o.y, endX: o.x, endY: o.y, unit: 'px', color: state.accentColor, isPinned: false, x: o.x, y: o.y, width: 0, height: 0, rotation: 0, opacity: 1 };
            } else if (state.currentTool === 'grid') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'grid', color: state.accentColor, x: o.x, y: o.y, width: 0, height: 0, rotation: 0, isPinned: false, opacity: 1, rows: 3, cols: 3, scaleX: 1, scaleY: 1 };
                Object.defineProperty(newItem, '_drawStart', { value: { x: o.x, y: o.y }, enumerable: false, configurable: true });
            } else if (state.currentTool === 'frame') {
                const frameCount = state.items.filter((i) => i && i.type === 'frame').length;
                newItem = {
                    id: 'frame_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
                    type: 'frame',
                    title: `Frame ${frameCount + 1}`,
                    x: o.x,
                    y: o.y,
                    width: 0,
                    height: 0,
                    order: frameCount,
                    color: state.accentColor,
                    rotation: 0,
                    isPinned: false,
                    opacity: 1,
                    scaleX: 1,
                    scaleY: 1,
                };
                Object.defineProperty(newItem, '_drawStart', { value: { x: o.x, y: o.y }, enumerable: false, configurable: true });
            } else if (state.currentTool === 'textList') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'textList', items: [{ text: 'Item 1', completed: false }], text: 'Item 1', x: o.x, y: o.y, width: 0, height: 0, fontSize: 18, rotation: 0, isPinned: false, opacity: 1, fontFamily: 'Nunito', textAlign: 'left', fontWeight: 'bold', fontStyle: 'normal', color: state.accentColor, scaleX: 1, scaleY: 1 };
                updateTextListDimensions(newItem);
            } else if (state.currentTool === 'counter') {
                newItem = { id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5), type: 'counter', value: 0, x: o.x, y: o.y, width: 140, height: 60, fontSize: 24, rotation: 0, isPinned: false, opacity: 1, fontFamily: 'Nunito', color: state.accentColor, scaleX: 1, scaleY: 1 };
            } else if (state.currentTool === 'draw') {
                const initP = (Number.isFinite(e?.pressure) && e.pressure > 0) ? e.pressure : 0.5;
                const initT = _nowMs();
                newItem = {
                    id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
                    type: 'stroke',
                    points: [{ x: o.x, y: o.y, t: initT, p: initP }],
                    color: state.accentColor,
                    strokeWidth: Number(state.activeStrokeWidth) || 6,
                    strokeStyle: 'calligraphic',
                    isPinned: false,
                    x: o.x,
                    y: o.y,
                    width: 0,
                    height: 0,
                    opacity: 1,
                    scaleX: 1,
                    scaleY: 1,
                };
                Object.defineProperty(newItem, '_drawOrigin', { value: { x: o.x, y: o.y, t: initT, p: initP }, enumerable: false, configurable: true });
            }

            if (newItem) {
                addItemToLayeredItems(newItem);
                state.selectedItems = [newItem];
                reorderSelectedToFront();
                beginActiveOverlayItems([newItem]);
                if (['textList', 'text', 'comment', 'counter'].includes(newItem.type)) {
                    setCurrentTool(null);
                }
            }
        } else {
            const itemUnderMouse = getItemAtPosition(o);
            if (!itemUnderMouse) {
                const connHit = state.hoveredConnector || getHoveredConnector(o);
                if (connHit) {
                    if (e.shiftKey) {
                        const idx = state.selectedItems.findIndex((si) => si.id === connHit.id);
                        if (idx > -1) state.selectedItems.splice(idx, 1);
                        else state.selectedItems.push(connHit);
                    } else {
                        state.selectedItems = [connHit];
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
            if (itemUnderMouse && itemUnderMouse.type === 'portal' && getPortalOpenBtnHit(itemUnderMouse, o)) {
                callHook('openPortalItem', itemUnderMouse);
                return;
            }
            if (itemUnderMouse && itemUnderMouse.type === 'table' && !itemUnderMouse.isPinned) {
                const cellHit = getTableCellHit(itemUnderMouse, o);
                if (cellHit && cellHit.column?.type === 'status') {
                    callHook('cycleTableStatusCell', itemUnderMouse, cellHit.rowIndex, cellHit.colIndex);
                    return;
                }
            }
            if (itemUnderMouse && itemUnderMouse.type === 'pdf' && getPdfActionHit(itemUnderMouse, o) === 'open') {
                if (e && e.preventDefault) e.preventDefault();
                if (e && e.stopPropagation) e.stopPropagation();
                const targetPdf = itemUnderMouse;
                _deferOpenCanvasModal(() => callHook('openPdfViewer', targetPdf));
                return;
            }
            if (itemUnderMouse && itemUnderMouse.type === 'audio' && getAudioPlayBtnHit(itemUnderMouse, o)) {
                callHook('toggleAudioPlayback', itemUnderMouse);
                return;
            }
            if (itemUnderMouse && itemUnderMouse.type === 'video' && isVideoPlayButtonHit(itemUnderMouse, o)) {
                if (e.shiftKey) {
                    if (!state.selectedItems.includes(itemUnderMouse)) state.selectedItems.push(itemUnderMouse);
                } else {
                    state.selectedItems = [itemUnderMouse];
                }
                state.hoveredVideoPlayBtn = null;
                itemUnderMouse._lastPlayBtnClickAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
                playVideoItem(itemUnderMouse);
                updateSelectionToolbar();
                updateLeftBarState();
                requestUpdate();
                return;
            }
            if (itemUnderMouse && itemUnderMouse.type === 'textList') {
                if (!itemUnderMouse.isPinned) {
                    const handleIndex = getHandleHitIndex(itemUnderMouse, o);
                    if (handleIndex !== -1) {
                        state.isRearrangingList = true;
                        state.rearrangingListObj = itemUnderMouse;
                        state.rearrangingItemIndex = handleIndex;
                        state.hoveredListControl = { item: itemUnderMouse, rowIndex: handleIndex, kind: 'handle' };
                        const canvas = _canvasEl();
                        if (canvas) canvas.style.cursor = 'row-resize';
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
                    state.hoveredListControl = null;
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
                    const idx = state.selectedItems.findIndex((si) => si.id === itemUnderMouse.id);
                    if (idx > -1) state.selectedItems.splice(idx, 1);
                    else state.selectedItems.push(itemUnderMouse);
                }
            } else {
                if (itemUnderMouse) {
                    if (!state.selectedItems.includes(itemUnderMouse)) {
                        state.selectedItems = [itemUnderMouse];
                    }
                    state.isMovingItems = true;
                    _lastMoveSnap = null;
                    _preMoveAutoLayoutFrameIds = _collectEnclosingAutoLayoutFrameIds(state.selectedItems);
                    if (_sameIdSet(state.selectedItems, _repeatDupState.ids)) {
                        _repeatDupState.anchor = _selectionAnchor(state.selectedItems);
                    } else {
                        _resetRepeatDupState();
                    }
                    state.moveStart.x = o.x;
                    state.moveStart.y = o.y;
                    state.selectedItems.forEach((si) => {
                        if (!si.isPinned) {
                            Object.defineProperty(si, '_origBox', { value: getItemBoundingBox(si), enumerable: false, configurable: true });
                        }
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
                        } else if (si.type === 'frame' && !si.isPinned) {
                            const enclosed = (typeof window !== 'undefined' && window.LayersFramesManager && typeof window.LayersFramesManager.getFrameEnclosedItems === 'function')
                                ? window.LayersFramesManager.getFrameEnclosedItems(si)
                                : [];
                            const selSet = new Set(state.selectedItems);
                            const dragChildren = enclosed.filter((ch) => ch && !ch.isPinned && !selSet.has(ch));
                            dragChildren.forEach((ch) => {
                                ch.originalX = ch.x;
                                ch.originalY = ch.y;
                                if (ch.type === 'arrow' || ch.type === 'measure') {
                                    ch.originalStartX = ch.startX;
                                    ch.originalStartY = ch.startY;
                                    ch.originalEndX = ch.endX;
                                    ch.originalEndY = ch.endY;
                                } else if (ch.type === 'stroke') {
                                    ch.originalPoints = Array.isArray(ch.points) ? JSON.parse(JSON.stringify(ch.points)) : [];
                                } else if (ch.type === 'group') {
                                    ch.originalItems = Array.isArray(ch.items) ? JSON.parse(JSON.stringify(ch.items)) : [];
                                    reattachImages(ch, { items: ch.originalItems });
                                }
                            });
                            Object.defineProperty(si, '_dragFrameChildren', { value: dragChildren, enumerable: false, configurable: true });
                        }
                    });
                    beginActiveOverlayItems(state.selectedItems);
                } else {
                    state.selectedItems = [];
                    clearHoverStates();
                    state.isSelectingBox = true;
                    state.selectionBox.startX = o.x;
                    state.selectionBox.startY = o.y;
                    state.selectionBox.endX = o.x;
                    state.selectionBox.endY = o.y;
                }
            }
            updateSelectionToolbar();
            updateLeftBarState();
        }
    }
    requestUpdate();
}

export function onMouseUp(e) {
    const isPointerCancel = !!(e && e.type === 'pointercancel');
    setPointerHeldFromEvent(isPointerCancel ? { buttons: 0 } : e);
    if (isShareReadOnly()) {
        if (state.isLaserDrawing) {
            state.isLaserDrawing = false;
            LaserManager.endStroke('canvas');
            requestOverlayUpdate();
            return;
        }
        if (e && e.button === 1 && e.preventDefault) e.preventDefault();
        endCanvasPan();
        const clickStart = typeof window !== 'undefined' ? window.__shareClickStart : null;
        if (typeof window !== 'undefined') window.__shareClickStart = null;
        if (!isPointerCancel && e && e.button === 0 && clickStart) {
            const dist = Math.hypot((e.clientX || 0) - clickStart.x, (e.clientY || 0) - clickStart.y);
            if (dist < 6) {
                const worldPos = screenToWorld(getEventLocation(e));
                const hit = getItemAtPosition(worldPos);
                if (hit && hit.type === 'link' && hit.url) {
                    openSafeUrl(hit.url);
                } else if (hit && hit.type === 'video' && hit.video) {
                    toggleVideoPlayPause(hit);
                } else if (hit && hit.type === 'portal') {
                    callHook('openPortalItem', hit);
                } else if (hit && hit.type === 'pdf') {
                    callHook('openPdfViewer', hit);
                } else if (hit && hit.type === 'audio') {
                    callHook('toggleAudioPlayback', hit);
                }
            }
        }
        return;
    }
    if (state.isLaserDrawing) {
        state.isLaserDrawing = false;
        LaserManager.endStroke('canvas');
        requestOverlayUpdate();
        return;
    }
    if ((e && e.button === 1) || (state.isDragging && !state.isMovingItems && !state.isDrawing && !state.isSelectingBox && !state.isTransforming && !state.isTransformingArrow && !state.isCroppingEdge)) {
        if (e && e.preventDefault) e.preventDefault();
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
                        DRAG_SCRATCH_KEYS.forEach((k) => { delete si[k]; });
                        delete si._origBox;
                        delete si._drawOrigin;
                    }
                }
            };
            cleanList(state.selectedItems);
            cleanList(state.items);
        };
        if (state.isRearrangingList) {
            state.isRearrangingList = false;
            state.rearrangingListObj = null;
            state.rearrangingItemIndex = -1;
            state.hoveredListControl = null;
            const canvas = _canvasEl();
            if (canvas) canvas.style.cursor = 'default';
            if (!isPointerCancel) {
                const curSnap = JSON.stringify(state.items, historyReplacer);
                const hStack = __getHistoryStack();
                const hIdx = __getHistoryIndex();
                const activeSnap = (Array.isArray(hStack) && hIdx >= 0 && hIdx < hStack.length)
                    ? hStack[hIdx]
                    : null;
                if (curSnap !== activeSnap) saveStateForUndo({ snapshotStr: curSnap });
            }
            syncTextListOverlay();
            requestUpdate();
            return;
        }
        if (state.isDraggingConnector) {
            state.isDraggingConnector = false;
            endActiveOverlayItems();
            if (!isPointerCancel && state.tempConnector) {
                if (state.tempConnector.targetId && state.tempConnector.targetPort &&
                    (state.tempConnector.sourceId !== state.tempConnector.targetId || state.tempConnector.sourcePort !== state.tempConnector.targetPort)) {
                    const newConnector = { ...state.tempConnector, arrow: state.tempConnector.arrow || 'end' };
                    addItemToLayeredItems(newConnector);
                    state._graphMutationSeq = (state._graphMutationSeq || 0) + 1;
                    saveStateForUndo();
                } else if (!state.tempConnector.targetId) {
                    const srcItem = findItemAndGroupRecursively(state.tempConnector.sourceId, state.items)?.item;
                    const dragDist = Math.hypot(
                        (state.tempConnector.endX || 0) - (state.tempConnector.computedStartX || 0),
                        (state.tempConnector.endY || 0) - (state.tempConnector.computedStartY || 0)
                    );
                    if (srcItem && srcItem.type !== 'genNode' && srcItem.type !== 'reroute' &&
                        dragDist >= 48 / (state.cameraZoom || 1)) {
                        spawnConnectedFlowNode(
                            srcItem,
                            state.tempConnector.sourcePort,
                            { x: state.tempConnector.endX, y: state.tempConnector.endY },
                            { editImmediately: false }
                        );
                        state._graphMutationSeq = (state._graphMutationSeq || 0) + 1;
                    }
                }
            }
            state.tempConnector = null;
            requestUpdate();
            return;
        }
        if (state.isCroppingEdge && _cropDragState) {
            const st = _cropDragState;
            const item = st.item;
            state.isCroppingEdge = false;
            state.croppingHandle = null;
            _cropDragState = null;
            if (item) {
                if (isPointerCancel && state.editingCropItem !== item) {
                    item.x = st.origX;
                    item.y = st.origY;
                    item.width = st.origW;
                    item.height = st.origH;
                    if (st.origCrop.x === 0 && st.origCrop.y === 0 && st.origCrop.w === 1 && st.origCrop.h === 1) {
                        delete item.crop;
                    } else {
                        item.crop = { ...st.origCrop };
                    }
                    item._isDirty = true;
                    delete item._cachedBox;
                    endActiveOverlayItems();
                    requestUpdate();
                    return;
                }
                const c = item.crop;
                if (c && Math.abs(c.x || 0) < 0.002 && Math.abs(c.y || 0) < 0.002 && Math.abs((c.w || 1) - 1) < 0.002 && Math.abs((c.h || 1) - 1) < 0.002) {
                    delete item.crop;
                }
                item._isDirty = true;
                delete item._cachedBox;
                if (state.editingCropItem === item) {
                    syncCropZoomSliderFromItem(item);
                    syncCropToolbarPosition();
                } else {
                    endActiveOverlayItems();
                    const curSnap = JSON.stringify(state.items, historyReplacer);
                    const hStack = __getHistoryStack();
                    const hIdx = __getHistoryIndex();
                    const prevSnap = (Array.isArray(hStack) && hIdx >= 0 && hIdx < hStack.length) ? hStack[hIdx] : null;
                    if (curSnap !== prevSnap) {
                        state._graphMutationSeq = (state._graphMutationSeq || 0) + 1;
                        saveStateForUndo({ snapshotStr: curSnap });
                    }
                    updateSelectionToolbar();
                }
            } else {
                endActiveOverlayItems();
            }
            requestUpdate();
            return;
        }
        if (state.isMovingItems || isPointerCancel) {
            scrubDragScratch();
        }
        if (state.isDrawing || state.isMovingItems || state.isTransforming || state.isTransformingArrow) {
            let discardedDrawing = false;
            let drawnItem = null;
            const zoom = state.cameraZoom || 1;
            if (state.isDrawing) {
                const it = state.selectedItems[0];
                drawnItem = it;
                if (it && it.type === 'stroke') {
                    delete it._strokeMinX;
                    delete it._strokeMinY;
                    delete it._strokeMaxX;
                    delete it._strokeMaxY;
                    delete it._drawOrigin;
                    delete it._cachedBox;
                    it._isDirty = true;
                    const bbox = getItemBoundingBox(it);
                    it.x = bbox.x;
                    it.y = bbox.y;
                    it.width = bbox.width;
                    it.height = bbox.height;
                }
                const tooSmallShape = it && (it.type === 'box' || it.type === 'circle' || it.type === 'grid' || it.type === 'frame') && (Math.abs(it.width) < 10 || Math.abs(it.height) < 10);
                const tooShortLine = it && (it.type === 'arrow' || it.type === 'measure') && Math.hypot(it.endX - it.startX, it.endY - it.startY) < 5 / zoom;
                if (tooSmallShape || tooShortLine) {
                    state.items = state.items.filter((t) => t.id !== it.id);
                    state.selectedItems = [];
                    discardedDrawing = true;
                } else if (!isPointerCancel && it && (it.type === 'text' || it.type === 'comment')) {
                    editText(it);
                } else if (it && (it.type === 'grid' || it.type === 'frame')) {
                    setCurrentTool(null);
                    updateSelectionToolbar();
                }
            }
            if (!isPointerCancel && state.isTransforming && ((state.transformingGizmo?.kind || state.activeGizmo) === 'scale') && state.selectedItems.length === 1) {
                const transformedItem = state.selectedItems[0];
                const didScale = !!(state.originalItemState && transformedItem && (
                    transformedItem.width !== state.originalItemState.width ||
                    transformedItem.height !== state.originalItemState.height ||
                    transformedItem.x !== state.originalItemState.x ||
                    transformedItem.y !== state.originalItemState.y ||
                    transformedItem.scaleX !== state.originalItemState.scaleX ||
                    transformedItem.scaleY !== state.originalItemState.scaleY
                ));
                if (didScale && transformedItem.type === 'text') {
                    normalizeTextNoteDimensions(transformedItem, { preserveLargerHeight: true });
                }
            }
            if (!isPointerCancel && (state.isMovingItems || state.isTransforming)) {
                if (state.isMovingItems && _sameIdSet(state.selectedItems, _repeatDupState.ids) && _repeatDupState.anchor) {
                    const nextAnchor = _selectionAnchor(state.selectedItems);
                    if (nextAnchor && (Math.abs(nextAnchor.x - _repeatDupState.anchor.x) > 0.5 || Math.abs(nextAnchor.y - _repeatDupState.anchor.y) > 0.5)) {
                        _repeatDupState.offset = {
                            x: nextAnchor.x - _repeatDupState.anchor.x,
                            y: nextAnchor.y - _repeatDupState.anchor.y,
                        };
                        _repeatDupState.anchor = nextAnchor;
                    }
                }
                const alIds = _collectEnclosingAutoLayoutFrameIds(state.selectedItems);
                _preMoveAutoLayoutFrameIds.forEach((fid) => alIds.add(fid));
                _preMoveAutoLayoutFrameIds.clear();
                _reflowAutoLayoutFrameIds(alIds);
            } else {
                _preMoveAutoLayoutFrameIds.clear();
            }
            if (!discardedDrawing) {
                state._graphMutationSeq = (state._graphMutationSeq || 0) + 1;
                const hStack = __getHistoryStack();
                const hIdx = __getHistoryIndex();
                const curSnap = !state.isDrawing ? JSON.stringify(state.items, historyReplacer) : null;
                const isNoOpInteraction = !state.isDrawing
                    && Array.isArray(hStack)
                    && hIdx >= 0
                    && hIdx < hStack.length
                    && curSnap === hStack[hIdx];
                if (!isNoOpInteraction) saveStateForUndo(curSnap ? { snapshotStr: curSnap } : undefined);
            } else {
                state._graphMutationSeq = (state._graphMutationSeq || 0) + 1;
            }
            if (state.isMovingItems || state.isTransforming || state.isTransformingArrow) {
                updateSelectionToolbar();
            } else if (!discardedDrawing && drawnItem && ['box', 'circle', 'arrow', 'measure', 'stroke', 'grid', 'frame'].includes(drawnItem.type)) {
                updateSelectionToolbar();
            }
        }
        if (state.isSelectingBox) {
            state.isSelectingBox = false;
            if (!isPointerCancel) {
                const box = getNormalizedSelectionBox();
                state.selectedItems = state.items.filter((t) => t && !isItemHidden(t) && rectsIntersect(getItemBoundingBox(t), box));
                updateSelectionToolbar();
                updateLeftBarState();
            }
        }
        endActiveOverlayItems();
        stopEdgeAutoPan();
        if (_activeGenNodeDragCleanup) _activeGenNodeDragCleanup();
        state.isDrawing = false;
        state.isMovingItems = false;
        state.isTransforming = false;
        state.isTransformingArrow = false;
        state.transformingGizmo = null;
        state.transformTelemetry = null;
        state.isSelectingBox = false;
        state.isDraggingConnector = false;
        state.isCroppingEdge = false;
        state.croppingHandle = null;
        _cropDragState = null;
        state.activeSnapGuides = [];
        state.axisLockActive = false;
        _lastMoveSnap = null;
        syncSnapIndicator(false);
        state.tempConnector = null;
        state.transformingHandle = null;
        state.originalItemState = null;
    }
    requestUpdate();
}

export function clearHoverStates(e) {
    if (e && e.type === 'mouseleave' && e.relatedTarget && (
        (dom.gridCellOverlay && dom.gridCellOverlay.contains(e.relatedTarget)) ||
        (dom.flowNodeOverlay && dom.flowNodeOverlay.contains(e.relatedTarget)) ||
        (dom.textlistOverlay && dom.textlistOverlay.contains(e.relatedTarget))
    )) {
        return;
    }
    let changed = false;
    if (_hoveredLinkItem && _hoveredLinkItem.isHovered) {
        _hoveredLinkItem.isHovered = false;
        _hoveredLinkItem = null;
        changed = true;
    }
    if (state.hoveredItem !== null) { state.hoveredItem = null; changed = true; }
    if (state.hoveredGridCell !== null || state.isTouchGridCellActive) { clearGridCellHover(); changed = true; }
    else { state.isPointerOnGridOverlay = false; }
    if (state.hoveredFlowNode !== null) { state.hoveredFlowNode = null; changed = true; }
    state.isPointerOnFlowOverlay = false;
    if (state.hoveredTextList !== null) { state.hoveredTextList = null; changed = true; }
    if (state.hoveredListControl !== null) { state.hoveredListControl = null; changed = true; }
    if (state.hoveredVideoPlayBtn !== null) { state.hoveredVideoPlayBtn = null; changed = true; }
    state.isPointerOnTextListOverlay = false;
    if (state.hoveredPort !== null) { state.hoveredPort = null; changed = true; }
    if (state.hoveredConnector !== null) { state.hoveredConnector = null; changed = true; }
    if (state.hoveredGizmo !== null) { state.hoveredGizmo = null; changed = true; }
    if (state.hoveredGizmoHandle !== null) { state.hoveredGizmoHandle = null; changed = true; }
    if (state.hoveredArrowHandle !== null) { state.hoveredArrowHandle = null; changed = true; }
    if (state.hoveredCropHandle !== null) { state.hoveredCropHandle = null; changed = true; }
    syncGridCellOverlay();
    syncFlowNodeOverlay();
    syncTextListOverlay();
    if (changed) requestUpdate();
}

function _getVisibleSnapTargets(excludeSet) {
    syncSpatialIndex();
    const canvas = _canvasEl();
    const { width: vw, height: vh } = getCanvasViewSize(canvas);
    const tl = screenToWorld({ x: 0, y: 0 });
    const br = screenToWorld({ x: vw, y: vh });
    const pad = 120 / Math.max(0.1, state.cameraZoom || 1);
    const cands = (spatialIndex && typeof spatialIndex.queryRect === 'function')
        ? spatialIndex.queryRect(
            Math.min(tl.x, br.x) - pad,
            Math.min(tl.y, br.y) - pad,
            Math.max(tl.x, br.x) + pad,
            Math.max(tl.y, br.y) + pad
        )
        : state.items;
    return collectSnapTargets(cands, excludeSet, getItemBoundingBox);
}

function _appendCalligraphicStrokePoint(item, worldPt, timeMs, pressure, shiftKey = false) {
    if (!item || item.type !== 'stroke' || !worldPt || !Number.isFinite(worldPt.x) || !Number.isFinite(worldPt.y)) return false;
    if (!Array.isArray(item.points)) item.points = [];
    const zoom = Math.max(0.1, state.cameraZoom || 1);
    const p = (Number.isFinite(pressure) && pressure > 0) ? pressure : 0.5;
    const t = Number.isFinite(timeMs) ? timeMs : _nowMs();
    const strokePad = Math.max(2, (Number(item.strokeWidth) || 6) * 0.5);

    if (shiftKey && item._drawOrigin) {
        const ox = item._drawOrigin.x;
        const oy = item._drawOrigin.y;
        const ot = item._drawOrigin.t ?? t;
        const steps = 7;
        const pts = [];
        const minX = Math.min(ox, worldPt.x);
        const minY = Math.min(oy, worldPt.y);
        const maxX = Math.max(ox, worldPt.x);
        const maxY = Math.max(oy, worldPt.y);
        for (let i = 0; i <= steps; i++) {
            const f = i / steps;
            pts.push({
                x: ox + (worldPt.x - ox) * f,
                y: oy + (worldPt.y - oy) * f,
                t: ot + (t - ot) * f,
                p,
            });
        }
        item.points = pts;
        item._strokeMinX = minX;
        item._strokeMinY = minY;
        item._strokeMaxX = maxX;
        item._strokeMaxY = maxY;
        item.x = minX - strokePad;
        item.y = minY - strokePad;
        item.width = Math.max(1, (maxX - minX) + strokePad * 2);
        item.height = Math.max(1, (maxY - minY) + strokePad * 2);
        item._cachedBox = { x: item.x, y: item.y, width: item.width, height: item.height };
        item._isDirty = false;
        return true;
    }

    const len = item.points.length;
    if (len > 0) {
        const last = item.points[len - 1];
        if (last && Math.hypot(worldPt.x - last.x, worldPt.y - last.y) < 1.2 / zoom) {
            return false;
        }
    }
    item.points.push({ x: worldPt.x, y: worldPt.y, t, p });
    if (item._strokeMinX === undefined) {
        item._strokeMinX = worldPt.x;
        item._strokeMinY = worldPt.y;
        item._strokeMaxX = worldPt.x;
        item._strokeMaxY = worldPt.y;
        if (len > 0) {
            for (let i = 0; i < len; i++) {
                const qp = item.points[i];
                if (!qp) continue;
                if (qp.x < item._strokeMinX) item._strokeMinX = qp.x;
                if (qp.y < item._strokeMinY) item._strokeMinY = qp.y;
                if (qp.x > item._strokeMaxX) item._strokeMaxX = qp.x;
                if (qp.y > item._strokeMaxY) item._strokeMaxY = qp.y;
            }
        }
    } else {
        if (worldPt.x < item._strokeMinX) item._strokeMinX = worldPt.x;
        if (worldPt.y < item._strokeMinY) item._strokeMinY = worldPt.y;
        if (worldPt.x > item._strokeMaxX) item._strokeMaxX = worldPt.x;
        if (worldPt.y > item._strokeMaxY) item._strokeMaxY = worldPt.y;
    }
    item.x = item._strokeMinX - strokePad;
    item.y = item._strokeMinY - strokePad;
    item.width = Math.max(1, (item._strokeMaxX - item._strokeMinX) + strokePad * 2);
    item.height = Math.max(1, (item._strokeMaxY - item._strokeMinY) + strokePad * 2);
    item._cachedBox = { x: item.x, y: item.y, width: item.width, height: item.height };
    item._isDirty = false;
    return true;
}

export function onMouseMove(e) {
    const canvas = _canvasEl();
    if (isShareReadOnly()) {
        if (state.isLaserDrawing) {
            const wp = screenToWorld(getEventLocation(e));
            if (wp && LaserManager.appendPoint('canvas', wp, state.cameraZoom || 1)) {
                requestOverlayUpdate();
            }
            if (canvas) canvas.style.cursor = 'crosshair';
            return;
        }
        if (state.isDragging) {
            applyCanvasPan(e);
            return;
        }
        const worldPos = screenToWorld(getEventLocation(e));
        const hit = getItemAtPosition(worldPos);
        if (canvas) {
            if (state.currentTool === 'laser' || state.currentTool === 'shareComment') canvas.style.cursor = 'crosshair';
            else canvas.style.cursor = (hit && (hit.type === 'link' || hit.type === 'video' || hit.type === 'portal' || hit.type === 'pdf' || hit.type === 'audio')) ? 'pointer' : 'grab';
        }
        return;
    }
    const prevHoveredItem = state.hoveredItem;
    const prevHoveredVideoPlayBtn = state.hoveredVideoPlayBtn;
    const prevHoveredGridCell = state.hoveredGridCell;
    const prevHoveredFlowNode = state.hoveredFlowNode;
    const prevHoveredTextList = state.hoveredTextList;
    const prevHoveredListControl = state.hoveredListControl;
    const prevHoveredPort = state.hoveredPort;
    const prevHoveredConnector = state.hoveredConnector;
    const prevHoveredGizmo = state.hoveredGizmo;
    const prevHoveredGizmoHandle = state.hoveredGizmoHandle;
    const prevHoveredArrowHandle = state.hoveredArrowHandle;
    const prevHoveredCropHandle = state.hoveredCropHandle;
    const prevHoveredLink = (_hoveredLinkItem && _hoveredLinkItem.isHovered) ? _hoveredLinkItem : null;

    const worldPos = screenToWorld(getEventLocation(e));
    if (state.isLaserDrawing) {
        if (worldPos && LaserManager.appendPoint('canvas', worldPos, state.cameraZoom || 1)) {
            requestOverlayUpdate();
        }
        return;
    }
    const isTouchSource = !!(e && (e.isTouch || (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents)));
    if (!isTouchSource && e && e.type !== 'pointermove') {
        state.lastInputWasTouch = false;
    } else if (!isTouchSource && e && e.pointerType === 'mouse') {
        state.lastInputWasTouch = false;
    }
    if (!isTouchSource && state.isTouchGridCellActive) {
        state.isTouchGridCellActive = false;
    }

    if (state.isRearrangingList) {
        const overIndex = getListRowIndexAtY(state.rearrangingListObj, worldPos, { clamp: true });
        if (overIndex !== -1 && overIndex !== state.rearrangingItemIndex) {
            const itemsList = state.rearrangingListObj.items;
            const movedItem = itemsList.splice(state.rearrangingItemIndex, 1)[0];
            itemsList.splice(overIndex, 0, movedItem);
            state.rearrangingItemIndex = overIndex;
            state.hoveredListControl = { item: state.rearrangingListObj, rowIndex: overIndex, kind: 'handle' };
            syncTextListProperty(state.rearrangingListObj);
        }
        requestUpdate();
        return;
    }

    const isActivelyManipulating = Boolean(
        state.isDragging || state.isMovingItems || state.isTransforming ||
        state.isTransformingArrow || state.isDrawing || state.isSelectingBox || state.isCroppingEdge
    );
    updateEdgeAutoPanFromEvent(e);

    if (state.isDraggingConnector) {
        const snapPort = getHoveredPort(worldPos);
        state.hoveredPort = snapPort;
        state.hoveredItem = snapPort ? snapPort.item : null;
    } else if (!isActivelyManipulating) {
        state.hoveredItem = getItemAtPosition(worldPos);
        state.hoveredPort = getHoveredPort(worldPos);
        if (state.hoveredPort) {
            state.hoveredItem = state.hoveredPort.item;
        }
        state.hoveredConnector = getHoveredConnector(worldPos);

        if (!isTouchSource && state.hoveredItem && state.hoveredItem.type === 'grid' &&
            !state.currentTool && !state.hoveredPort && !state.hoveredGizmo && !state.activeGizmo &&
            !state.isConnectionMode && !state.currentlyEditingText) {
            const hit = getGridCellAtPosition(state.hoveredItem, worldPos);
            const metrics = hit && getGridCellScreenMetrics(hit.item, hit.row, hit.col);
            state.hoveredGridCell = (hit && metrics && metrics.cellScreenW >= 44 && metrics.cellScreenH >= 34) ? hit : null;
        } else if (!state.isPointerOnGridOverlay && !state.isTouchGridCellActive) {
            state.hoveredGridCell = null;
        }

        const flowIdle = (
            !state.currentTool && !state.activeGizmo &&
            !state.isConnectionMode && !state.currentlyEditingText && !state.activeInlineListEdit
        );
        const zoom = state.cameraZoom || 1;
        if (flowIdle && state.hoveredItem && (state.hoveredItem.type === 'box' || state.hoveredItem.type === 'circle')) {
            state.hoveredFlowNode = state.hoveredItem;
        } else if (flowIdle && state.hoveredFlowNode && state.items.includes(state.hoveredFlowNode) && (!state.hoveredItem || state.hoveredItem === state.hoveredFlowNode)) {
            if (!state.isPointerOnFlowOverlay) {
                const box = getItemBoundingBox(state.hoveredFlowNode);
                const halo = 40 / zoom;
                const insideHalo = (
                    worldPos.x >= box.x - halo && worldPos.x <= box.x + box.width + halo &&
                    worldPos.y >= box.y - halo && worldPos.y <= box.y + box.height + halo
                );
                if (!insideHalo) state.hoveredFlowNode = null;
            }
        } else if (!state.isPointerOnFlowOverlay) {
            state.hoveredFlowNode = null;
        }

        if (flowIdle && state.hoveredItem && state.hoveredItem.type === 'textList' && !state.hoveredItem.isPinned) {
            state.hoveredTextList = state.hoveredItem;
        } else if (flowIdle && state.hoveredTextList && state.items.includes(state.hoveredTextList) && !state.hoveredTextList.isPinned && (!state.hoveredItem || state.hoveredItem === state.hoveredTextList)) {
            if (!state.isPointerOnTextListOverlay && state.activeQuickAddList !== state.hoveredTextList) {
                const box = getItemBoundingBox(state.hoveredTextList);
                const halo = 20 / zoom;
                const topHalo = 44 / zoom;
                const bottomHalo = 44 / zoom;
                const insideHalo = (
                    worldPos.x >= box.x - halo && worldPos.x <= box.x + box.width + halo &&
                    worldPos.y >= box.y - topHalo && worldPos.y <= box.y + box.height + bottomHalo
                );
                if (!insideHalo) state.hoveredTextList = null;
            }
        } else if (!state.isPointerOnTextListOverlay && (!state.activeQuickAddList || !state.items.includes(state.activeQuickAddList))) {
            state.hoveredTextList = null;
        }

        state.hoveredListControl = (flowIdle && state.hoveredItem && state.hoveredItem.type === 'textList' && !state.hoveredPort && !state.hoveredGizmo)
            ? getTextListHoverControl(state.hoveredItem, worldPos)
            : null;
        state.hoveredVideoPlayBtn = (flowIdle && state.hoveredItem && state.hoveredItem.type === 'video' && !state.hoveredPort && !state.hoveredGizmo && isVideoPlayButtonHit(state.hoveredItem, worldPos))
            ? state.hoveredItem
            : null;
    }

    if (state.isMovingItems || state.isTransforming || state.isTransformingArrow || state.isDrawing || state.isCroppingEdge) {
        if (dom.selectionToolbar && dom.selectionToolbar.style.display !== 'none') dom.selectionToolbar.style.display = 'none';
        state.selectedItems.forEach((item) => { item._isDirty = true; });
    }

    if (state.isDraggingConnector && state.tempConnector) {
        state.tempConnector.endX = worldPos.x;
        state.tempConnector.endY = worldPos.y;
        state.tempConnector.targetId = null;
        state.tempConnector.targetPort = null;
        if (state.hoveredPort) {
            state.tempConnector.targetId = state.hoveredPort.item.id;
            state.tempConnector.targetPort = state.hoveredPort.side;
        }
        requestOverlayUpdate();
        return;
    }

    if (state.isCroppingEdge && _cropDragState) {
        const st = _cropDragState;
        const item = st.item;
        if (!item) return;
        const dwx = worldPos.x - st.startWorld.x;
        const dwy = worldPos.y - st.startWorld.y;
        const cosNeg = Math.cos(-st.rot);
        const sinNeg = Math.sin(-st.rot);
        const dlx = dwx * cosNeg - dwy * sinNeg;
        const dly = dwx * sinNeg + dwy * cosNeg;
        const absSx = Math.abs(st.sx) || 1;
        const absSy = Math.abs(st.sy) || 1;
        const signX = st.sx < 0 ? -1 : 1;
        const signY = st.sy < 0 ? -1 : 1;
        const ew0 = st.origW * absSx;
        const eh0 = st.origH * absSy;
        const fullEw = ew0 / st.origCrop.w;
        const fullEh = eh0 / st.origCrop.h;
        const round4 = (v) => Math.round(v * 10000) / 10000;

        if (st.handle === 'pan') {
            const du = -(dlx * signX) / fullEw;
            const dv = -(dly * signY) / fullEh;
            const nextCx = Math.max(0, Math.min(1 - st.origCrop.w, st.origCrop.x + du));
            const nextCy = Math.max(0, Math.min(1 - st.origCrop.h, st.origCrop.y + dv));
            item.crop = { x: round4(nextCx), y: round4(nextCy), w: st.origCrop.w, h: st.origCrop.h };
        } else {
            const left0 = -ew0 / 2, right0 = ew0 / 2, top0 = -eh0 / 2, bottom0 = eh0 / 2;
            const imgLeft = signX > 0 ? left0 - st.origCrop.x * fullEw : (right0 + st.origCrop.x * fullEw) - fullEw;
            const imgRight = imgLeft + fullEw;
            const imgTop = signY > 0 ? top0 - st.origCrop.y * fullEh : (bottom0 + st.origCrop.y * fullEh) - fullEh;
            const imgBottom = imgTop + fullEh;
            const minVisW = Math.min(ew0, Math.max(24, fullEw * 0.05));
            const minVisH = Math.min(eh0, Math.max(24, fullEh * 0.05));
            let L = left0, R = right0, T = top0, B = bottom0;
            if (st.handle.includes('w')) L = Math.max(imgLeft, Math.min(R - minVisW, left0 + dlx));
            if (st.handle.includes('e')) R = Math.min(imgRight, Math.max(L + minVisW, right0 + dlx));
            if (st.handle.includes('n')) T = Math.max(imgTop, Math.min(B - minVisH, top0 + dly));
            if (st.handle.includes('s')) B = Math.min(imgBottom, Math.max(T + minVisH, bottom0 + dly));

            const newEw = R - L;
            const newEh = B - T;
            const shiftLx = (L + R) / 2;
            const shiftLy = (T + B) / 2;
            const cosR = Math.cos(st.rot);
            const sinR = Math.sin(st.rot);
            const origCx = st.origX + st.origW / 2;
            const origCy = st.origY + st.origH / 2;
            const newCx = origCx + (shiftLx * cosR - shiftLy * sinR);
            const newCy = origCy + (shiftLx * sinR + shiftLy * cosR);

            item.width = newEw / absSx;
            item.height = newEh / absSy;
            item.x = newCx - item.width / 2;
            item.y = newCy - item.height / 2;

            const nextCw = Math.max(0.01, Math.min(1, newEw / fullEw));
            const nextCh = Math.max(0.01, Math.min(1, newEh / fullEh));
            const rawCx = signX > 0 ? (L - imgLeft) / fullEw : (imgRight - R) / fullEw;
            const rawCy = signY > 0 ? (T - imgTop) / fullEh : (imgBottom - B) / fullEh;
            const nextCx = Math.max(0, Math.min(1 - nextCw, rawCx));
            const nextCy = Math.max(0, Math.min(1 - nextCh, rawCy));
            item.crop = { x: round4(nextCx), y: round4(nextCy), w: round4(nextCw), h: round4(nextCh) };
        }
        item._isDirty = true;
        delete item._cachedBox;
        if (state.editingCropItem === item) {
            syncCropZoomSliderFromItem(item);
            syncCropToolbarPosition();
        }
        requestOverlayUpdate();
        return;
    }

    if (state.isSelectingBox) {
        state.selectionBox.endX = worldPos.x;
        state.selectionBox.endY = worldPos.y;
        requestOverlayUpdate();
        return;
    }
    if (state.isTransformingArrow && state.selectedItems.length === 1) {
        const item = state.selectedItems[0];
        if (state.transformingHandle === 'start') {
            item.startX = worldPos.x;
            item.startY = worldPos.y;
        } else if (state.transformingHandle === 'end') {
            item.endX = worldPos.x;
            item.endY = worldPos.y;
        } else if (state.transformingHandle === 'bend') {
            const dx = (item.endX || 0) - (item.startX || 0);
            const dy = (item.endY || 0) - (item.startY || 0);
            const len = Math.hypot(dx, dy);
            if (len > 1e-4) {
                const nx = -dy / len;
                const ny = dx / len;
                const mx = ((item.startX || 0) + (item.endX || 0)) / 2;
                const my = ((item.startY || 0) + (item.endY || 0)) / 2;
                const proj = (worldPos.x - mx) * nx + (worldPos.y - my) * ny;
                const snapThresh = 8 / Math.max(0.1, state.cameraZoom || 1);
                item.curveOffset = Math.abs(proj) < snapThresh ? 0 : Math.round(proj * 10) / 10;
            }
        }
        if (item.type === 'arrow' || item.type === 'measure') {
            const bbox = getItemBoundingBox(item);
            item.x = bbox.x;
            item.y = bbox.y;
            item.width = bbox.width;
            item.height = bbox.height;
        }
        requestOverlayUpdate();
        return;
    }
    if (state.isTransforming && state.selectedItems.length === 1 && state.originalItemState) {
        const item = state.selectedItems[0];
        const orig = state.originalItemState;
        const centerX = orig.centerX;
        const centerY = orig.centerY;
        const hit = state.transformingGizmo || orig._gizmoHit || { kind: state.activeGizmo || 'scale', handle: 'se', dirX: 1, dirY: 1, axis: 'both' };

        if (hit.kind === 'rotate') {
            state.activeSnapGuides = [];
            syncSnapIndicator(false);
            const currentAngle = Math.atan2(worldPos.y - centerY, worldPos.x - centerX);
            let newRotation = orig.rotation + (currentAngle - orig.startAngle);
            const snap15 = Boolean(e.shiftKey || state.rotateSnap15);
            let snapped = false;
            if (snap15) {
                newRotation = Math.round(newRotation / (Math.PI / 12)) * (Math.PI / 12);
                snapped = true;
            } else if (!e.altKey) {
                const nearest90 = Math.round(newRotation / (Math.PI / 2)) * (Math.PI / 2);
                if (Math.abs(newRotation - nearest90) <= 0.035) {
                    newRotation = nearest90;
                    snapped = true;
                }
            }
            const displayDeg = Math.round((((newRotation * 180) / Math.PI) % 360 + 540) % 360 - 180);
            item.rotation = newRotation;
            delete item._cachedBox;
            item._isDirty = true;
            state.transformTelemetry = {
                kind: 'rotate',
                deg: displayDeg,
                startAngle: orig.rotation,
                currentAngle: newRotation,
                snapped,
            };
        } else if (hit.kind === 'scale') {
            const altCenter = Boolean(e.altKey);
            const dirX = hit.dirX ?? 1;
            const dirY = hit.dirY ?? 1;
            const isEdge = dirX === 0 || dirY === 0;
            const freeScale = isEdge
                ? !e.shiftKey
                : (state.freeScaleMode ? !e.shiftKey : Boolean(e.shiftKey));
            const useRenderFrame = (orig.type === 'text' || orig.type === 'group') && orig._renderW > 1e-4 && orig._renderH > 1e-4;
            const origW = Math.max(1e-4, useRenderFrame ? orig._renderW : (orig.width || 1));
            const origH = Math.max(1e-4, useRenderFrame ? orig._renderH : (orig.height || 1));
            const cosR = Math.cos(orig.rotation || 0);
            const sinR = Math.sin(orig.rotation || 0);
            const pivotLocal = altCenter
                ? (orig._centerLocal || { x: 0, y: 0 })
                : (orig._pivotLocal || { x: Number.isFinite(orig._frameLeft) ? orig._frameLeft : -origW / 2, y: Number.isFinite(orig._frameTop) ? orig._frameTop : -origH / 2 });
            const pivotWorld = altCenter
                ? (orig._centerWorld || { x: centerX, y: centerY })
                : (orig._pivotWorld || orig.pivot || { x: centerX, y: centerY });

            const wx = worldPos.x - pivotWorld.x;
            const wy = worldPos.y - pivotWorld.y;
            const rx = wx * cosR + wy * sinR;
            const ry = -wx * sinR + wy * cosR;
            const grabOff = orig._grabOffsetLocal || { x: 0, y: 0 };
            const dx = rx - (dirX !== 0 ? grabOff.x : 0);
            const dy = ry - (dirY !== 0 ? grabOff.y : 0);
            const mult = altCenter ? 2 : 1;
            const MIN_DIM = 8;

            let newWidth = origW;
            let newHeight = origH;
            if (isEdge) {
                if (dirX !== 0) {
                    newWidth = Math.max(MIN_DIM, dirX * dx * mult);
                    newHeight = freeScale ? origH : Math.max(MIN_DIM, newWidth * (origH / origW));
                } else {
                    newHeight = Math.max(MIN_DIM, dirY * dy * mult);
                    newWidth = freeScale ? origW : Math.max(MIN_DIM, newHeight * (origW / origH));
                }
            } else if (freeScale) {
                newWidth = Math.max(MIN_DIM, dirX * dx * mult);
                newHeight = Math.max(MIN_DIM, dirY * dy * mult);
            } else {
                const denom = Math.max(1e-4, origW * origW + origH * origH);
                const ratio = Math.max(0.05, (dirX * dx * mult * origW + dirY * dy * mult * origH) / denom);
                newWidth = Math.max(MIN_DIM, origW * ratio);
                newHeight = Math.max(MIN_DIM, origH * ratio);
            }

            if ((e.ctrlKey || e.metaKey) && Math.abs(orig.rotation || 0) < 0.02 && !altCenter && dirX >= 0 && dirY >= 0) {
                const targets = _getVisibleSnapTargets(new Set([item]));
                const snapX = dirX > 0 ? pivotWorld.x : (orig.centerX - origW / 2);
                const snapY = dirY > 0 ? pivotWorld.y : (orig.centerY - origH / 2);
                const sRes = computeScaleSnap(
                    { x: snapX, y: snapY, width: origW, height: origH },
                    { x: snapX, y: snapY, width: newWidth, height: newHeight },
                    targets,
                    state.cameraZoom || 1,
                    { proportional: !freeScale }
                );
                if (!freeScale) {
                    const sr = Math.max(0.05, sRes.scaleRatio);
                    newWidth = Math.max(MIN_DIM, origW * sr);
                    newHeight = Math.max(MIN_DIM, origH * sr);
                } else {
                    if (dirX > 0) newWidth = Math.max(MIN_DIM, sRes.width);
                    if (dirY > 0) newHeight = Math.max(MIN_DIM, sRes.height);
                }
                state.activeSnapGuides = Array.isArray(sRes.guides) ? sRes.guides : [];
                syncSnapIndicator(true, { ctrlKey: true, shiftKey: freeScale, isScaling: true });
            } else {
                state.activeSnapGuides = [];
                syncSnapIndicator(false);
            }

            const sxRatio = newWidth / origW;
            const syRatio = newHeight / origH;
            if (item.type === 'group') {
                const newModelW = (orig.width || 0) * sxRatio;
                const newModelH = (orig.height || 0) * syRatio;
                const spX = pivotLocal.x * sxRatio;
                const spY = pivotLocal.y * syRatio;
                const newCenterX = pivotWorld.x - (spX * cosR - spY * sinR);
                const newCenterY = pivotWorld.y - (spX * sinR + spY * cosR);

                item.width = newModelW;
                item.height = newModelH;
                item.x = newCenterX - newModelW / 2;
                item.y = newCenterY - newModelH / 2;

                if (Number.isFinite(sxRatio) && Number.isFinite(syRatio) && sxRatio > 0 && syRatio > 0) {
                    const scaleGroupChildren = (children, origChildren) => {
                        if (!Array.isArray(children) || !Array.isArray(origChildren)) return;
                        children.forEach((subItem, idx) => {
                            const origItem = origChildren[idx];
                            if (!subItem || !origItem) return;
                            subItem.x = (Number(origItem.x) || 0) * sxRatio;
                            subItem.y = (Number(origItem.y) || 0) * syRatio;
                            subItem.width = (Number(origItem.width) || 0) * sxRatio;
                            subItem.height = (Number(origItem.height) || 0) * syRatio;
                            if (subItem.type === 'text') {
                                const rawFont = (typeof origItem.fontSize !== 'boolean') ? Number(origItem.fontSize) : NaN;
                                const baseFontSize = (Number.isFinite(rawFont) && rawFont > 0) ? rawFont : 14;
                                subItem.fontSize = Math.max(8, baseFontSize * Math.min(sxRatio, syRatio));
                            } else if (subItem.type === 'arrow' || subItem.type === 'measure') {
                                subItem.startX = (Number(origItem.startX) || 0) * sxRatio;
                                subItem.startY = (Number(origItem.startY) || 0) * syRatio;
                                subItem.endX = (Number(origItem.endX) || 0) * sxRatio;
                                subItem.endY = (Number(origItem.endY) || 0) * syRatio;
                            } else if (subItem.type === 'stroke' && Array.isArray(origItem.points)) {
                                subItem.points = origItem.points.map((p) => (p && typeof p === 'object' ? { x: (Number(p.x) || 0) * sxRatio, y: (Number(p.y) || 0) * syRatio } : { x: 0, y: 0 }));
                            } else if (subItem.type === 'group') {
                                scaleGroupChildren(subItem.items, origItem.items);
                            }
                            delete subItem._cachedBox;
                            subItem._isDirty = true;
                        });
                    };
                    scaleGroupChildren(item.items, orig.items);
                }
            } else {
                const newPivotLocalX = altCenter ? 0 : (-dirX * newWidth / 2);
                const newPivotLocalY = altCenter ? 0 : (-dirY * newHeight / 2);
                const newCenterX = pivotWorld.x - (newPivotLocalX * cosR - newPivotLocalY * sinR);
                const newCenterY = pivotWorld.y - (newPivotLocalX * sinR + newPivotLocalY * cosR);

                item.width = newWidth;
                item.height = newHeight;
                item.x = newCenterX - newWidth / 2;
                item.y = newCenterY - newHeight / 2;
            }
            delete item._cachedBox;
            item._isDirty = true;
            state.transformTelemetry = {
                kind: 'scale',
                width: Math.round(newWidth),
                height: Math.round(newHeight),
                free: freeScale,
                centered: altCenter,
                snapped: state.activeSnapGuides.length > 0,
            };
        }
    } else if (state.isMovingItems && state.selectedItems.length > 0) {
        const deltaX = worldPos.x - state.moveStart.x;
        const deltaY = worldPos.y - state.moveStart.y;
        const ctrlSnap = Boolean(e.ctrlKey || e.metaKey);
        const shiftLock = Boolean(e.shiftKey);
        const altToggleSnap = Boolean(e.altKey);
        const effectiveSnapToGrid = altToggleSnap ? !state.snapToGrid : state.snapToGrid;
        state.axisLockActive = shiftLock;
        syncSnapIndicator(true, { ctrlKey: ctrlSnap, shiftKey: shiftLock, altKey: altToggleSnap });

        let currentDeltaX = deltaX;
        let currentDeltaY = deltaY;
        let axisLock = null;
        if (shiftLock) {
            if (Math.abs(deltaX) >= Math.abs(deltaY)) {
                currentDeltaY = 0;
                axisLock = 'x';
            } else {
                currentDeltaX = 0;
                axisLock = 'y';
            }
        }

        const movableItems = state.selectedItems.filter((i) => !i.isPinned);
        const guides = [];
        if (movableItems.length > 0) {
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (let i = 0; i < movableItems.length; i++) {
                const mi = movableItems[i];
                const b = mi._origBox || {
                    x: Number(mi.originalX) || 0,
                    y: Number(mi.originalY) || 0,
                    width: Number(mi.width) || 0,
                    height: Number(mi.height) || 0,
                };
                if (b.x < minX) minX = b.x;
                if (b.y < minY) minY = b.y;
                if (b.x + b.width > maxX) maxX = b.x + b.width;
                if (b.y + b.height > maxY) maxY = b.y + b.height;
            }
            const startW = Math.max(0, maxX - minX);
            const startH = Math.max(0, maxY - minY);

            if (ctrlSnap) {
                const excludeSet = new Set(state.selectedItems);
                for (let i = 0; i < movableItems.length; i++) {
                    const mi = movableItems[i];
                    if (mi.type === 'frame' && Array.isArray(mi._dragFrameChildren)) {
                        for (let ci = 0; ci < mi._dragFrameChildren.length; ci++) {
                            excludeSet.add(mi._dragFrameChildren[ci]);
                        }
                    }
                }
                const targets = _getVisibleSnapTargets(excludeSet);
                const candBox = { x: minX + currentDeltaX, y: minY + currentDeltaY, width: startW, height: startH };
                const res = computeMoveSnap(candBox, targets, state.cameraZoom || 1, {
                    axisLock,
                    gridSize: state.gridSize,
                    useGridFallback: effectiveSnapToGrid,
                    prevSnap: _lastMoveSnap,
                });
                currentDeltaX += res.dx;
                currentDeltaY += res.dy;
                _lastMoveSnap = { snapPosX: res.snapPosX, snapPosY: res.snapPosY };
                if (Array.isArray(res.guides)) guides.push(...res.guides);
            } else {
                _lastMoveSnap = null;
                if (effectiveSnapToGrid) {
                    const anchor = movableItems[0];
                    if (axisLock !== 'y') {
                        const snappedX = Math.round((anchor.originalX + currentDeltaX) / state.gridSize) * state.gridSize;
                        currentDeltaX = snappedX - anchor.originalX;
                    }
                    if (axisLock !== 'x') {
                        const snappedY = Math.round((anchor.originalY + currentDeltaY) / state.gridSize) * state.gridSize;
                        currentDeltaY = snappedY - anchor.originalY;
                    }
                }
            }

            if (shiftLock) {
                const startCx = minX + startW / 2;
                const startCy = minY + startH / 2;
                guides.push({
                    type: 'axis',
                    axis: axisLock,
                    x1: startCx,
                    y1: startCy,
                    x2: startCx + currentDeltaX,
                    y2: startCy + currentDeltaY,
                });
            }
        }
        state.activeSnapGuides = guides;

        state.selectedItems.forEach((item) => {
            if (item.isPinned) return;

            item.x = item.originalX + currentDeltaX;
            item.y = item.originalY + currentDeltaY;

            if (item.type === 'arrow' || item.type === 'measure') {
                item.startX = item.originalStartX + currentDeltaX;
                item.startY = item.originalStartY + currentDeltaY;
                item.endX = item.originalEndX + currentDeltaX;
                item.endY = item.originalEndY + currentDeltaY;
            } else if (item.type === 'stroke' && Array.isArray(item.originalPoints)) {
                item.points = item.originalPoints.map((p) => (p && typeof p === 'object' ? { x: (Number(p.x) || 0) + currentDeltaX, y: (Number(p.y) || 0) + currentDeltaY, t: p.t ?? null, p: p.p ?? null } : { x: 0, y: 0 }));
            } else if (item.type === 'frame' && Array.isArray(item._dragFrameChildren)) {
                item._dragFrameChildren.forEach((ch) => {
                    if (!ch || ch.isPinned) return;
                    ch.x = ch.originalX + currentDeltaX;
                    ch.y = ch.originalY + currentDeltaY;
                    if (ch.type === 'arrow' || ch.type === 'measure') {
                        ch.startX = ch.originalStartX + currentDeltaX;
                        ch.startY = ch.originalStartY + currentDeltaY;
                        ch.endX = ch.originalEndX + currentDeltaX;
                        ch.endY = ch.originalEndY + currentDeltaY;
                    } else if (ch.type === 'stroke' && Array.isArray(ch.originalPoints)) {
                        ch.points = ch.originalPoints.map((p) => (p && typeof p === 'object' ? { x: (Number(p.x) || 0) + currentDeltaX, y: (Number(p.y) || 0) + currentDeltaY, t: p.t ?? null, p: p.p ?? null } : { x: 0, y: 0 }));
                    }
                    ch._isDirty = true;
                    delete ch._cachedBox;
                    if (ch.type === 'genNode' || ch.type === 'moodtone') _syncDomNodePositionIfMoved(ch);
                });
            }
            item._isDirty = true;
            delete item._cachedBox;
            if (item.type === 'genNode' || item.type === 'moodtone') _syncDomNodePositionIfMoved(item);
        });
    } else if (state.isDrawing && state.selectedItems.length === 1) {
        const item = state.selectedItems[0];
        if (item.type === 'arrow' || item.type === 'measure') {
            if (e.shiftKey) {
                const dx = worldPos.x - item.startX;
                const dy = worldPos.y - item.startY;
                const angle = Math.atan2(dy, dx);
                const dist = Math.hypot(dx, dy);
                const snappedAngle = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
                item.endX = item.startX + dist * Math.cos(snappedAngle);
                item.endY = item.startY + dist * Math.sin(snappedAngle);
            } else {
                item.endX = worldPos.x;
                item.endY = worldPos.y;
            }
            const bbox = getItemBoundingBox(item);
            item.x = bbox.x;
            item.y = bbox.y;
            item.width = bbox.width;
            item.height = bbox.height;
        } else if (item.type === 'box' || item.type === 'circle' || item.type === 'grid' || item.type === 'frame') {
            const startX = item._drawStart ? item._drawStart.x : item.x;
            const startY = item._drawStart ? item._drawStart.y : item.y;
            const currentX = worldPos.x;
            const currentY = worldPos.y;

            let finalX = Math.min(startX, currentX);
            let finalY = Math.min(startY, currentY);
            let finalWidth = Math.abs(startX - currentX);
            let finalHeight = Math.abs(startY - currentY);

            if (e.shiftKey) {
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
            _appendCalligraphicStrokePoint(
                item,
                worldPos,
                _nowMs(),
                (Number.isFinite(e?.pressure) && e.pressure > 0) ? e.pressure : 0.5,
                Boolean(e?.shiftKey)
            );
        }
    } else if (state.isDragging) {
        applyCanvasPan(e);
    }

    let linkHoverChanged = false;
    if (!isActivelyManipulating && !state.isDraggingConnector) {
        const currentGizmoHit = getGizmoHandleAtPosition(worldPos, { isTouch: isTouchSource });
        const currentArrowHandle = getArrowHandleAtPosition(worldPos);
        const currentCropHandle = getCropHandleAtPosition(worldPos);

        if (_hoveredLinkItem && _hoveredLinkItem.isHovered) {
            _hoveredLinkItem.isHovered = false;
        }
        _hoveredLinkItem = null;

        state.hoveredGizmoHandle = currentGizmoHit;
        state.hoveredGizmo = currentGizmoHit ? currentGizmoHit.kind : null;
        state.hoveredArrowHandle = currentArrowHandle;
        state.hoveredCropHandle = currentCropHandle;
        updateCursor(e, worldPos);
        if (state.hoveredItem && state.hoveredItem.type === 'link' && state.hoveredItem.isHovered) {
            _hoveredLinkItem = state.hoveredItem;
        }
        linkHoverChanged = prevHoveredLink !== _hoveredLinkItem;
    }

    const overlayActiveInteraction = state.isMovingItems || state.isTransforming || state.isTransformingArrow || state.isDrawing || state.isSelectingBox || state.isDraggingConnector || state.isCroppingEdge;
    const gridCellChanged =
        (state.hoveredGridCell?.item !== prevHoveredGridCell?.item) ||
        (state.hoveredGridCell?.row !== prevHoveredGridCell?.row) ||
        (state.hoveredGridCell?.col !== prevHoveredGridCell?.col);
    const flowNodeChanged = state.hoveredFlowNode !== prevHoveredFlowNode;
    const textListChanged = state.hoveredTextList !== prevHoveredTextList;
    const listControlChanged =
        (state.hoveredListControl?.item !== prevHoveredListControl?.item) ||
        (state.hoveredListControl?.rowIndex !== prevHoveredListControl?.rowIndex) ||
        (state.hoveredListControl?.kind !== prevHoveredListControl?.kind);
    const hoverChanged =
        state.hoveredItem !== prevHoveredItem ||
        state.hoveredVideoPlayBtn !== prevHoveredVideoPlayBtn ||
        gridCellChanged ||
        flowNodeChanged ||
        textListChanged ||
        listControlChanged ||
        state.hoveredConnector !== prevHoveredConnector ||
        state.hoveredGizmo !== prevHoveredGizmo ||
        state.hoveredGizmoHandle?.handle !== prevHoveredGizmoHandle?.handle ||
        state.hoveredArrowHandle !== prevHoveredArrowHandle ||
        state.hoveredCropHandle !== prevHoveredCropHandle ||
        (state.hoveredPort?.item !== prevHoveredPort?.item || state.hoveredPort?.side !== prevHoveredPort?.side) ||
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

    if (overlayActiveInteraction) {
        requestOverlayUpdate();
    } else if (state.isDragging) {
        requestUpdate();
    } else if (hoverChanged) {
        if (state.hoveredVideoPlayBtn !== prevHoveredVideoPlayBtn || listControlChanged || linkHoverChanged) {
            requestUpdate();
        } else {
            requestOverlayUpdate();
        }
    }
}

export function updateCursor(e, precomputedWorldPos) {
    const canvas = _canvasEl();
    if (!canvas) return;
    if (state.isDragging) {
        canvas.style.cursor = 'grabbing';
        return;
    }
    if (state.isSpacePressed || state.currentTool === 'hand') {
        canvas.style.cursor = 'grab';
        return;
    }
    if (state.currentTool === 'laser' || state.currentTool === 'shareComment') {
        canvas.style.cursor = 'crosshair';
        return;
    }
    const cropHandle = state.isCroppingEdge ? state.croppingHandle : state.hoveredCropHandle;
    if (cropHandle === 'nw' || cropHandle === 'se') {
        canvas.style.cursor = 'nwse-resize';
        return;
    }
    if (cropHandle === 'ne' || cropHandle === 'sw') {
        canvas.style.cursor = 'nesw-resize';
        return;
    }
    if (cropHandle === 'n' || cropHandle === 's') {
        canvas.style.cursor = 'ns-resize';
        return;
    }
    if (cropHandle === 'e' || cropHandle === 'w') {
        canvas.style.cursor = 'ew-resize';
        return;
    }
    if (cropHandle === 'pan') {
        canvas.style.cursor = state.isCroppingEdge ? 'grabbing' : 'grab';
        return;
    }
    if (state.isTransforming && state.transformingGizmo) {
        const selItem = state.selectedItems[0];
        canvas.style.cursor = getTransformCursor(state.transformingGizmo, selItem?.rotation || 0, selItem?.scaleX || 1, selItem?.scaleY || 1);
        return;
    }
    if (state.hoveredConnector && (e.ctrlKey || e.metaKey)) {
        canvas.style.cursor = `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="red" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><line x1="20" y1="4" x2="8.12" y2="15.88"></line><line x1="14.47" y1="14.48" x2="20" y2="20"></line><line x1="8.12" y1="8.12" x2="12" y2="12"></line></svg>') 10 10, crosshair`;
    } else if (state.hoveredPort && (e.ctrlKey || e.metaKey) && state.hoveredPort.item.type === 'reroute') {
        canvas.style.cursor = 'move';
    } else if (state.hoveredPort) {
        canvas.style.cursor = 'crosshair';
    } else if (state.hoveredConnector) {
        canvas.style.cursor = 'pointer';
    } else if (state.hoveredGizmoHandle) {
        const selItem = state.selectedItems[0];
        canvas.style.cursor = getTransformCursor(state.hoveredGizmoHandle, selItem?.rotation || 0, selItem?.scaleX || 1, selItem?.scaleY || 1);
    } else if (state.hoveredGizmo || state.hoveredArrowHandle) {
        canvas.style.cursor = 'pointer';
    } else if (state.hoveredItem) {
        const curWorldPos = precomputedWorldPos || screenToWorld(getEventLocation(e));
        if (state.hoveredItem.type === 'link' && isLinkButtonHit(state.hoveredItem, curWorldPos)) {
            state.hoveredItem.isHovered = true;
            canvas.style.cursor = 'pointer';
        } else if (state.hoveredItem.type === 'video' && (state.hoveredVideoPlayBtn === state.hoveredItem || isVideoPlayButtonHit(state.hoveredItem, curWorldPos))) {
            canvas.style.cursor = 'pointer';
        } else if (state.hoveredItem.type === 'textList' && state.hoveredListControl && state.hoveredListControl.item === state.hoveredItem) {
            if (state.hoveredListControl.kind === 'handle' && !state.hoveredItem.isPinned) canvas.style.cursor = 'grab';
            else if (state.hoveredListControl.kind === 'checkbox' || state.hoveredListControl.kind === 'delete') canvas.style.cursor = 'pointer';
            else canvas.style.cursor = 'move';
        } else {
            canvas.style.cursor = 'move';
        }
    } else if (state.currentTool) {
        canvas.style.cursor = 'crosshair';
    } else {
        canvas.style.cursor = 'default';
    }
}

export function isLinkButtonHit(item, pos) {
    if (!item || item.type !== 'link') return false;
    const zoom = state.cameraZoom || 1;
    const btnSize = 24 / zoom;
    const btnPadding = 8 / zoom;
    const btnX_rel = item.width / 2 - btnSize - btnPadding;
    const btnY_rel = -btnSize / 2;
    const cx = item.x + item.width / 2;
    const cy = item.y + item.height / 2;
    const dx = pos.x - cx;
    const dy = pos.y - cy;
    const cos = Math.cos(-(item.rotation || 0));
    const sin = Math.sin(-(item.rotation || 0));
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    return rx >= btnX_rel && rx <= btnX_rel + btnSize && ry >= btnY_rel && ry <= btnY_rel + btnSize;
}

export function onContextMenu(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (isShareReadOnly()) return;
    clearGridCellHover();
    state.touchGridTapCandidate = null;
    syncGridCellOverlay();
    state.hoveredFlowNode = null;
    state.isPointerOnFlowOverlay = false;
    syncFlowNodeOverlay();

    let t;
    if (e && e.isFake && state.selectedItems.length > 0) {
        t = state.selectedItems[0];
    } else {
        t = getItemAtPosition(screenToWorld(getEventLocation(e)));
    }
    if (t && !state.selectedItems.includes(t)) {
        state.selectedItems = [t];
        updateSelectionToolbar();
        updateLeftBarState();
    }
    const ctxBlendRow = typeof document !== 'undefined' ? document.getElementById('context-blend-mode-row') : null;
    const ctxBlendSel = typeof document !== 'undefined' ? document.getElementById('context-blend-mode-select') : null;
    const delSep = typeof document !== 'undefined' ? document.getElementById('delete-separator') : null;
    if (state.selectedItems.length > 0) {
        if (dom.opacitySliderContainer) dom.opacitySliderContainer.style.display = 'flex';
        if (dom.opacitySeparator) dom.opacitySeparator.style.display = 'block';
        const op = state.selectedItems[0].opacity ?? 1;
        if (dom.itemOpacitySlider) dom.itemOpacitySlider.value = op;
        if (dom.itemOpacityValue) dom.itemOpacityValue.textContent = `${Math.round(op * 100)}%`;
        if (ctxBlendRow) ctxBlendRow.style.display = 'flex';
        if (ctxBlendSel) ctxBlendSel.value = normalizeBlendMode(state.selectedItems[0].blendMode);
        if (dom.deleteItemBtn) dom.deleteItemBtn.style.display = 'flex';
        if (delSep) delSep.style.display = 'block';
    } else {
        if (dom.opacitySliderContainer) dom.opacitySliderContainer.style.display = 'none';
        if (dom.opacitySeparator) dom.opacitySeparator.style.display = 'none';
        if (ctxBlendRow) ctxBlendRow.style.display = 'none';
        if (dom.deleteItemBtn) dom.deleteItemBtn.style.display = 'none';
        if (delSep) delSep.style.display = 'none';
    }
    const isImg = state.selectedItems.length === 1 && state.selectedItems[0].type === 'image';
    if (dom.downloadImageBtn) dom.downloadImageBtn.style.display = isImg ? 'flex' : 'none';
    if (dom.downloadSeparator) dom.downloadSeparator.style.display = isImg ? 'block' : 'none';
    const genMetaOpenBtn = typeof document !== 'undefined' ? document.getElementById('gen-meta-open-btn') : null;
    if (genMetaOpenBtn) genMetaOpenBtn.style.display = isImg ? 'flex' : 'none';

    const aiEditBtn = typeof document !== 'undefined' ? document.getElementById('context-ai-edit-btn') : null;
    if (aiEditBtn) aiEditBtn.style.display = isImg ? 'flex' : 'none';

    const localRemoveBgBtn = typeof document !== 'undefined' ? document.getElementById('context-local-remove-bg-btn') : null;
    if (localRemoveBgBtn) localRemoveBgBtn.style.display = isImg ? 'flex' : 'none';

    const aiRemoveBgBtn = typeof document !== 'undefined' ? document.getElementById('context-ai-remove-bg-btn') : null;
    if (aiRemoveBgBtn) aiRemoveBgBtn.style.display = isImg ? 'flex' : 'none';

    const aiRegenerateBtn = typeof document !== 'undefined' ? document.getElementById('context-ai-regenerate-btn') : null;
    if (aiRegenerateBtn) {
        let canRegen = false;
        if (isImg) {
            const img = state.selectedItems[0];
            if (img.genSourceNodeId || (img.genMeta && (img.genMeta.prompt || img.genMeta.tool))) {
                canRegen = true;
            } else if (Array.isArray(state.items)) {
                canRegen = state.items.some((c) =>
                    c && c.type === 'connector' &&
                    (c.targetId === img.id || c.sourceId === img.id) &&
                    state.items.some((n) => n && (n.id === c.sourceId || n.id === c.targetId) && n.type === 'genNode')
                );
            }
        }
        aiRegenerateBtn.style.display = canRegen ? 'flex' : 'none';
    }

    const canConnect = state.selectedItems.length === 1 && !['connector', 'stroke', 'measure'].includes(state.selectedItems[0].type);
    if (dom.contextConnectBtn) dom.contextConnectBtn.style.display = canConnect ? 'flex' : 'none';

    if (dom.contextCopySelectionBtn) {
        dom.contextCopySelectionBtn.style.display = state.selectedItems.length > 0 ? 'flex' : 'none';
    }
    if (dom.contextExportSelectionBtn) {
        dom.contextExportSelectionBtn.style.display = state.selectedItems.length > 0 ? 'flex' : 'none';
    }

    if (dom.contextMenu) showAndPositionMenu(dom.contextMenu, e);
}

// ── File Upload, Paste, Drag & Drop, Clipboard & Deletion ───────────────────

export function handleImageUpload(e) {
    if (!e.target || !e.target.files) return;
    const canvas = _canvasEl();
    const viewSize = canvas ? getCanvasViewSize(canvas) : null;
    const t = screenToWorld({ x: (viewSize?.width || 1280) / 2, y: (viewSize?.height || 800) / 2 });
    processFiles(e.target.files, t);
    if (dom.imageInput) dom.imageInput.value = '';
}

export function handleVideoUpload(e) {
    if (!e.target || !e.target.files) return;
    const canvas = _canvasEl();
    const viewSize = canvas ? getCanvasViewSize(canvas) : null;
    const t = screenToWorld({ x: (viewSize?.width || 1280) / 2, y: (viewSize?.height || 800) / 2 });
    processVideoFiles(e.target.files, t);
    if (dom.videoInput) dom.videoInput.value = '';
}

export function handlePaste(e) {
    if (isShareReadOnly()) return;
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    const focus = typeof document !== 'undefined' ? document.activeElement : null;
    if (isTextEntryTarget(focus)) return;

    if (!activeProject || activeProject.type !== 'moodinfinite') return;
    if (shouldSuppressMiddleClickPaste()) {
        if (e && e.preventDefault) e.preventDefault();
        return;
    }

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
            if (e.preventDefault) e.preventDefault();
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
                            let imgKey = hasValidKey ? item.imageId : _allocateUniqueCacheKey(state.globalImageCache, 'img');
                            if (Object.prototype.hasOwnProperty.call(state.globalImageCache, imgKey) && state.globalImageCache[imgKey] !== safeSrc) {
                                imgKey = _allocateUniqueCacheKey(state.globalImageCache, 'img');
                            }
                            item.imageId = imgKey;
                            item.imgSrc = safeSrc;
                            state.globalImageCache[imgKey] = safeSrc;
                            markMediaCacheDirty('image');
                        } else {
                            delete item.imgSrc;
                            if (!item.imageId || !Object.prototype.hasOwnProperty.call(state.globalImageCache, item.imageId) || !_isSafeImageRenderSrc(state.globalImageCache[item.imageId])) {
                                delete item.imageId;
                            }
                        }
                    } else if (item.imageId && (!Object.prototype.hasOwnProperty.call(state.globalImageCache, item.imageId) || !_isSafeImageRenderSrc(state.globalImageCache[item.imageId]))) {
                        delete item.imageId;
                    }
                } else if (item.type === 'video') {
                    if (!_isSafeImportedCacheKey(item.videoId)) delete item.videoId;
                    if (item.videoSrc != null) {
                        if (_isSafeInlineVideoDataUrl(item.videoSrc)) {
                            const safeVid = item.videoSrc.trim();
                            let vidKey = item.videoId || _allocateUniqueCacheKey(state.globalVideoCache, 'video');
                            if (Object.prototype.hasOwnProperty.call(state.globalVideoCache, vidKey) && state.globalVideoCache[vidKey] !== safeVid) {
                                vidKey = _allocateUniqueCacheKey(state.globalVideoCache, 'video');
                            }
                            item.videoId = vidKey;
                            state.globalVideoCache[vidKey] = safeVid;
                            markMediaCacheDirty('video');
                        }
                        delete item.videoSrc;
                    }
                    if (item.videoId && !Object.prototype.hasOwnProperty.call(state.globalVideoCache, item.videoId)) {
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
                                let cellKey = validCellKey ? nextCell.imageId : _allocateUniqueCacheKey(state.globalImageCache, 'img');
                                if (Object.prototype.hasOwnProperty.call(state.globalImageCache, cellKey) && state.globalImageCache[cellKey] !== safeSrc) {
                                    cellKey = _allocateUniqueCacheKey(state.globalImageCache, 'img');
                                }
                                nextCell.imageId = cellKey;
                                nextCell.imgSrc = safeSrc;
                                state.globalImageCache[cellKey] = safeSrc;
                                markMediaCacheDirty('image');
                                cleanCells[key] = nextCell;
                            } else {
                                delete nextCell.imgSrc;
                                if (nextCell.imageId && Object.prototype.hasOwnProperty.call(state.globalImageCache, nextCell.imageId) && _isSafeImageRenderSrc(state.globalImageCache[nextCell.imageId])) {
                                    cleanCells[key] = nextCell;
                                }
                            }
                        } else if (nextCell.imageId && Object.prototype.hasOwnProperty.call(state.globalImageCache, nextCell.imageId) && _isSafeImageRenderSrc(state.globalImageCache[nextCell.imageId])) {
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

            data.items.forEach((raw) => {
                const clean = sanitizeClipboardItem(raw);
                if (clean) sanitizedClipboard.push(clean);
            });

            state.clipboard = sanitizedClipboard;
            state.internalClipboardTimestamp = Date.now();

            if (state.clipboard.length > 0) {
                const centerInViewport = Boolean(data.placeAtViewportCenter || data.source === 'moodtone-app');
                pasteItems({ centerInViewport });
            }
            return;
        }
        if (data && data.type === 'moodtone-palette' && window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager.importExternalPalette === 'function') {
            if (e.preventDefault) e.preventDefault();
            window.MoodtoneNodeManager.importExternalPalette(data);
            return;
        }
    }

    const clipItems = Array.from(e.clipboardData?.items || []);
    const imageFiles = clipItems
        .filter((item) => item && typeof item.type === 'string' && item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter(Boolean);
    const videoFiles = clipItems
        .filter((item) => item && typeof item.type === 'string' && item.type.startsWith('video/'))
        .map((item) => item.getAsFile())
        .filter(Boolean);
    const isInternalClipboardOld = (Date.now() - state.internalClipboardTimestamp) > 500;
    if ((imageFiles.length > 0 || videoFiles.length > 0) && isInternalClipboardOld) {
        if (imageFiles.length > 0 && state.hoveredGridCell && state.items.includes(state.hoveredGridCell.item)) {
            loadFilesIntoGridCells(state.hoveredGridCell.item, state.hoveredGridCell.row, state.hoveredGridCell.col, imageFiles);
            return;
        }
        const canvas = _canvasEl();
        const viewSize = canvas ? getCanvasViewSize(canvas) : null;
        const center = screenToWorld({ x: (viewSize?.width || 1280) / 2, y: (viewSize?.height || 800) / 2 });
        if (imageFiles.length > 0) processFiles(imageFiles, center);
        if (videoFiles.length > 0) processVideoFiles(videoFiles, center);
        return;
    }
    if (Array.isArray(state.clipboard) && state.clipboard.length > 0) {
        pasteItems();
    }
}

export function handleDragOver(e) {
    e.preventDefault();
    if (isShareReadOnly()) return;
    const canvas = _canvasEl();
    if (canvas) {
        canvas.style.outline = `2px dashed ${state.accentColor}`;
        canvas.style.outlineOffset = '-10px';
    }
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    let nextDragCell = null;
    if (activeProject && activeProject.type === 'moodinfinite') {
        const worldPos = screenToWorld(getEventLocation(e));
        const target = getItemAtPosition(worldPos);
        if (target && target.type === 'grid') {
            nextDragCell = getGridCellAtPosition(target, worldPos);
        }
    }
    const changed =
        (state.dragOverGridCell?.item !== nextDragCell?.item) ||
        (state.dragOverGridCell?.row !== nextDragCell?.row) ||
        (state.dragOverGridCell?.col !== nextDragCell?.col);
    if (changed) {
        state.dragOverGridCell = nextDragCell;
        requestUpdate();
    }
}

export function handleDragLeave(e) {
    e.preventDefault();
    const canvas = _canvasEl();
    if (e && e.target === canvas && dom.gridCellOverlay && e.relatedTarget && dom.gridCellOverlay.contains(e.relatedTarget)) {
        return;
    }
    if (canvas) canvas.style.outline = 'none';
    if (state.dragOverGridCell) {
        state.dragOverGridCell = null;
        requestUpdate();
    }
}

export function handleDrop(e) {
    e.preventDefault();
    if (isShareReadOnly()) return;
    const hadDragCell = !!state.dragOverGridCell;
    state.dragOverGridCell = null;
    const canvas = _canvasEl();
    if (canvas) canvas.style.outline = 'none';
    if (hadDragCell) requestUpdate();
    if (!e.dataTransfer || !e.dataTransfer.files) return;
    const t = e.dataTransfer.files[0];
    if (t && (t.name.endsWith('.json') || t.name.endsWith('.zip') || t.name.endsWith('.mood') || t.name.endsWith('.moodbundle'))) {
        const activeProj = state.projects.find((p) => p.id === state.activeProjectId);
        const dropWorldPos = screenToWorld(getEventLocation(e));
        if (t.name.endsWith('.json') && activeProj && activeProj.type === 'moodinfinite' && window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager.importExternalPalette === 'function') {
            t.text().then((rawTxt) => {
                try {
                    const parsed = JSON.parse(rawTxt);
                    if (parsed && (parsed.type === 'moodtone-palette' || /\.moodtone\.json$/i.test(t.name))) {
                        window.MoodtoneNodeManager.importExternalPalette(parsed, { x: dropWorldPos.x, y: dropWorldPos.y });
                        return;
                    }
                } catch (_) {
                    // fall through to standard loader
                }
                loadFileFromObject(t);
            }).catch(() => loadFileFromObject(t));
        } else {
            loadFileFromObject(t);
        }
    } else {
        const files = Array.from(e.dataTransfer.files);
        const fontFiles = files.filter((f) => /\.(woff2?|ttf|otf)$/i.test(f.name || ''));
        const cubeFiles = files.filter((f) => /\.cube$/i.test(f.name || ''));
        const imageFiles = files.filter((f) => f.type.startsWith('image/'));
        const videoFiles = files.filter((f) => f.type.startsWith('video/'));
        const pdfFiles = files.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''));
        const audioFiles = files.filter((f) => f.type.startsWith('audio/'));
        const worldPos = screenToWorld(getEventLocation(e));
        if (fontFiles.length > 0) {
            fontFiles.forEach((f) => {
                importLocalFontFile(f).then((res) => {
                    if (res && res.ok && state.selectedItems.length === 1 && ['text', 'comment', 'textList'].includes(state.selectedItems[0].type)) {
                        _applyFontFamilyToSelection(res.family);
                    }
                }).catch(() => {});
            });
        }
        if (cubeFiles.length > 0) {
            const targetImg = state.selectedItems.length === 1 && state.selectedItems[0]?.type === 'image' ? state.selectedItems[0] : null;
            if (targetImg) {
                cubeFiles[0].text().then((txt) => {
                    const parsed = parseCubeLut(txt, cubeFiles[0].name);
                    if (!parsed) throw new Error('invalid');
                    const fx = normalizeImageFx(targetImg.fx);
                    fx.customLut = parsed;
                    fx.lutPreset = '';
                    targetImg.fx = fx;
                    evictImageFxCache(targetImg.id);
                    targetImg._isDirty = true;
                    saveStateForUndo();
                    requestUpdate();
                    showToast(t('fxCubeImported', { name: parsed.name || cubeFiles[0].name }));
                }).catch(() => showToast(t('fxCubeInvalid'), 'error'));
            } else {
                showToast(t('selectSingleImageHint'), 'info');
            }
        }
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
        if (pdfFiles.length > 0) callHook('importPdfFiles', pdfFiles, worldPos);
        if (audioFiles.length > 0) callHook('importAudioFiles', audioFiles, worldPos);
    }
}

export function processFiles(files, worldPos, explicitGenMeta = null) {
    const wasEmpty = !Array.isArray(state.items) || state.items.length === 0;
    const filePromises = Array.from(files).map((file, index) => new Promise((resolve) => {
        if (!file || !file.type.startsWith('image/')) return resolve(null);
        const bufferPromise = (file.arrayBuffer ? file.arrayBuffer() : Promise.resolve(null)).catch(() => null);
        const imageId = Date.now() + '_' + index + '_' + Math.random().toString(36).substr(2, 9);
        const objUrl = registerImageBlob(imageId, file);

        const placeWithSrc = (srcUrl) => {
            const img = new Image();
            img.decoding = 'async';
            img.onload = () => {
                const finish = (genMeta) => {
                    const aspectRatio = (img.width || 1) / (img.height || 1);
                    const initialWidth = 250;
                    const initialHeight = Math.max(40, initialWidth / aspectRatio);
                    state.globalImageCache[imageId] = srcUrl;
                    markMediaCacheDirty('image');
                    const item = {
                        id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5) + index,
                        type: 'image',
                        imageId: imageId,
                        img: img,
                        x: worldPos.x - initialWidth / 2,
                        y: worldPos.y - initialHeight / 2,
                        width: initialWidth,
                        height: initialHeight,
                        originalWidth: initialWidth,
                        originalHeight: initialHeight,
                        rotation: 0,
                        isPinned: false,
                        opacity: 1,
                        scaleX: 1,
                        scaleY: 1,
                    };
                    const finalMeta = explicitGenMeta || genMeta;
                    if (finalMeta) item.genMeta = finalMeta;
                    resolve(item);
                };
                if (explicitGenMeta) {
                    finish(explicitGenMeta);
                    return;
                }
                bufferPromise.then((buf) => {
                    if (!buf || typeof window === 'undefined' || !window.GenMeta || typeof window.GenMeta.readGenMetaFromBuffer !== 'function') {
                        finish(null);
                        return null;
                    }
                    return Promise.resolve(window.GenMeta.readGenMetaFromBuffer(buf)).then((genMeta) => {
                        finish(genMeta || null);
                    }).catch(() => finish(null));
                }).catch(() => finish(null));
            };
            img.onerror = () => resolve(null);
            img.src = srcUrl;
        };

        if (objUrl) {
            placeWithSrc(objUrl);
        } else {
            const reader = new FileReader();
            reader.onload = (readEvent) => placeWithSrc(readEvent.target.result);
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(file);
        }
    }));
    return Promise.all(filePromises).then((items) => {
        const created = items.filter(Boolean);
        if (created.length === 0) return;
        if (created.length >= 2) {
            const gap = 20;
            const cols = Math.ceil(Math.sqrt(created.length));
            const rows = Math.ceil(created.length / cols);
            const rowHeights = new Array(rows).fill(0);
            const colWidths = new Array(cols).fill(0);
            created.forEach((it, idx) => {
                const r = Math.floor(idx / cols);
                const c = idx % cols;
                colWidths[c] = Math.max(colWidths[c], it.width);
                rowHeights[r] = Math.max(rowHeights[r], it.height);
            });
            const totalW = colWidths.reduce((s, w) => s + w, 0) + gap * (cols - 1);
            const totalH = rowHeights.reduce((s, h) => s + h, 0) + gap * (rows - 1);
            const startX = worldPos.x - totalW / 2;
            const startY = worldPos.y - totalH / 2;
            const colX = [];
            let cx = startX;
            for (let c = 0; c < cols; c++) { colX.push(cx); cx += colWidths[c] + gap; }
            const rowY = [];
            let ry = startY;
            for (let r = 0; r < rows; r++) { rowY.push(ry); ry += rowHeights[r] + gap; }
            created.forEach((it, idx) => {
                const r = Math.floor(idx / cols);
                const c = idx % cols;
                it.x = colX[c] + (colWidths[c] - it.width) / 2;
                it.y = rowY[r] + (rowHeights[r] - it.height) / 2;
            });
        }
        created.forEach((it) => addItemToLayeredItems(it));
        state.selectedItems = created;
        bringSelectedToFront();
        updateSelectionToolbar();
        if (wasEmpty && created.length >= 2) {
            fitAllToView({ animate: false });
        }
        saveStateForUndo();
        requestUpdate();
    });
}

export function processVideoFiles(files, worldPos) {
    const videoPromises = Array.from(files).map((file, index) => new Promise((resolve) => {
        if (!file || !file.type.startsWith('video/')) return resolve(false);

        const videoId = 'video_' + Date.now() + '_' + index + '_' + Math.random().toString(36).substr(2, 9);
        state.globalVideoCache[videoId] = file;
        markMediaCacheDirty('video');

        const video = document.createElement('video');
        const objectURL = URL.createObjectURL(file);
        const newItem = {
            id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5) + index,
            type: 'video',
            videoId: videoId,
            videoSrc: objectURL,
            video: video,
            x: worldPos.x,
            y: worldPos.y,
            width: 320,
            height: 180,
            originalWidth: 320,
            originalHeight: 180,
            rotation: 0,
            isPinned: false,
            opacity: 1,
            scaleX: 1,
            scaleY: 1,
            isPlaying: true,
            isMuted: true,
        };
        configureVideoElement(video, newItem);

        video.addEventListener('loadedmetadata', () => {
            const aspectRatio = video.videoWidth / video.videoHeight || 16 / 9;
            const initialWidth = 320;
            const initialHeight = initialWidth / aspectRatio;
            newItem.x = worldPos.x - initialWidth / 2 + index * 20;
            newItem.y = worldPos.y - initialHeight / 2 + index * 20;
            newItem.width = initialWidth;
            newItem.height = initialHeight;
            newItem.originalWidth = initialWidth;
            newItem.originalHeight = initialHeight;

            addItemToLayeredItems(newItem);

            playVideoItem(newItem);
            bringSelectedToFront();
            resolve(true);
        }, { once: true });

        video.addEventListener('error', () => {
            URL.revokeObjectURL(objectURL);
            resolve(false);
        }, { once: true });

        video.src = objectURL;
    }));
    return Promise.all(videoPromises).then((results) => {
        if (results.some(Boolean)) saveStateForUndo();
    });
}

export function downloadSourceImage() {
    if (isShareReadOnly()) return;
    if (state.selectedItems.length !== 1 || state.selectedItems[0].type !== 'image') return;
    const e = state.selectedItems[0];
    if (!e.img) return;
    const t = document.createElement('a');
    t.href = e.img.src;
    try {
        const parsed = new URL(t.href);
        const parts = parsed.pathname.split('/');
        t.download = parts[parts.length - 1] || 'source_image';
    } catch (_) {
        t.download = 'source_image.png';
    }
    document.body.appendChild(t);
    t.click();
    document.body.removeChild(t);
    showToast('Source image download started.');
}

export function _generateFreshItemId(itemType) {
    const prefix = itemType === 'genNode' ? 'gen' : 'item';
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `${prefix}_${crypto.randomUUID()}`;
    }
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

export function copyItems(showNotify = true) {
    if (state.selectedItems.length === 0) return;
    state.clipboard = state.selectedItems.map((srcItem) => {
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
                const cached = source.imageId && Object.prototype.hasOwnProperty.call(state.globalImageCache, source.imageId)
                    ? state.globalImageCache[source.imageId]
                    : null;
                if (_isSafeInlineImageDataUrl(cached)) item.imgSrc = cached.trim();
                else delete item.imgSrc;
                delete item.img;
            } else if (item.type === 'video') {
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
                        const cached = Object.prototype.hasOwnProperty.call(state.globalImageCache, imgId) ? state.globalImageCache[imgId] : null;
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
    state.internalClipboardTimestamp = Date.now();

    try {
        const exportData = {
            type: 'moodinfinite-items',
            items: state.clipboard,
        };
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            Promise.resolve(navigator.clipboard.writeText(JSON.stringify(exportData))).catch((err) => {
                console.warn('[Clipboard] Failed to write to system clipboard:', err);
            });
        }
    } catch (err) {
        console.warn('[Clipboard] Failed to write to system clipboard:', err);
    }

    if (showNotify) {
        showToast(`${state.selectedItems.length} item${state.selectedItems.length > 1 ? 's' : ''} copied.`);
    }
}

export function cutItems() {
    if (state.selectedItems.length === 0) return;
    copyItems(false);
    const e = state.clipboard.length;
    deleteSelectedItems();
    showToast(`${e} item${e > 1 ? 's' : ''} cut to clipboard.`);
}

export function pasteItems(opts = {}) {
    if (!Array.isArray(state.clipboard) || state.clipboard.length === 0) {
        showToast('Clipboard is empty.', 'error');
        return;
    }
    const centerInViewport = Boolean(opts && opts.centerInViewport);
    const pasted = [];
    const offset = centerInViewport ? 0 : (20 / (state.cameraZoom || 1));

    const idMap = new Map();
    const reserveIds = (list) => {
        if (!Array.isArray(list)) return;
        list.forEach((entry) => {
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
    reserveIds(state.clipboard);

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
            img.decoding = 'async';
            img.onload = () => requestUpdate();
            const safeCached = (_isSafeImportedCacheKey(node.imageId) && Object.prototype.hasOwnProperty.call(state.globalImageCache, node.imageId))
                ? state.globalImageCache[node.imageId]
                : null;
            if (_isSafeImageRenderSrc(safeCached)) {
                img.src = safeCached.trim();
            } else if (_isSafeInlineImageDataUrl(node.imgSrc)) {
                const safeSrc = node.imgSrc.trim();
                const newKey = _isSafeImportedCacheKey(node.imageId) ? node.imageId : _allocateUniqueCacheKey(state.globalImageCache, 'img');
                node.imageId = newKey;
                state.globalImageCache[newKey] = safeSrc;
                markMediaCacheDirty('image');
                img.src = safeSrc;
            }
            delete node.imgSrc;
            node.img = img;
            sanitizeStoredGenMeta(node);
        } else if (node.type === 'video') {
            const video = document.createElement('video');
            const muted = node.isMuted !== false;
            node.isMuted = muted;
            node.isPlaying = node.isPlaying !== false;
            delete node.videoSrc;
            node.video = video;
            configureVideoElement(video, node);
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
            node.items.forEach((child) => {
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
                node.points.forEach((pt) => { if (pt && typeof pt === 'object') { pt.x += offset; pt.y += offset; } });
            }
        }
        return node;
    };

    state.clipboard.forEach((raw) => {
        if (!raw || typeof raw !== 'object') return;
        const cloned = JSON.parse(JSON.stringify(raw, storageReplacer));
        if (!cloned || typeof cloned !== 'object') return;
        const item = hydrateClonedItem(cloned, true);
        addItemToLayeredItems(item);
        pasted.push(item);
    });
    if (pasted.length === 0) return;
    if (centerInViewport) {
        const canvas = _canvasEl();
        const viewSize = canvas ? getCanvasViewSize(canvas) : null;
        const target = screenToWorld({
            x: (viewSize?.width || 1280) / 2,
            y: (viewSize?.height || 800) / 2,
        });
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        pasted.forEach((it) => {
            if (!it || typeof it.x !== 'number' || typeof it.y !== 'number') return;
            const w = Number.isFinite(it.width) ? it.width : 0;
            const h = Number.isFinite(it.height) ? it.height : 0;
            minX = Math.min(minX, it.x);
            minY = Math.min(minY, it.y);
            maxX = Math.max(maxX, it.x + w);
            maxY = Math.max(maxY, it.y + h);
        });
        if (Number.isFinite(minX) && Number.isFinite(minY)) {
            const dx = Math.round(target.x - (minX + maxX) / 2);
            const dy = Math.round(target.y - (minY + maxY) / 2);
            pasted.forEach((it) => {
                if (typeof it.x === 'number') it.x += dx;
                if (typeof it.y === 'number') it.y += dy;
            });
        }
    }
    state.selectedItems = pasted;
    updateSelectionToolbar();
    updateLeftBarState();
    saveStateForUndo();
    showToast(`${pasted.length} item${pasted.length > 1 ? 's' : ''} pasted.`);
}

export function duplicateItems() {
    if (state.selectedItems.length === 0) return;
    const e = state.selectedItems, t = [], defOff = 20 / (state.cameraZoom || 1);
    const useRepeatOffset = _sameIdSet(e, _repeatDupState.ids) && _repeatDupState.offset !== null;
    const dx = useRepeatOffset ? _repeatDupState.offset.x : defOff;
    const dy = useRepeatOffset ? _repeatDupState.offset.y : defOff;
    const carriedOffset = useRepeatOffset ? { x: dx, y: dy } : null;
    e.forEach((src) => {
        const a = JSON.parse(JSON.stringify(src, storageReplacer));
        const reattach = (item, clone) => {
            if (item.type === 'image') {
                clone.imageId = item.imageId;
                const img = new Image();
                img.decoding = 'async';
                img.onload = () => requestUpdate();
                if (item.imageId && state.globalImageCache[item.imageId]) {
                    img.src = state.globalImageCache[item.imageId];
                } else if (item.img && item.img.src && _isSafeImageRenderSrc(item.img.src)) {
                    img.src = item.img.src;
                }
                clone.img = img;
            } else if (item.type === 'video') {
                clone.videoId = item.videoId;
                delete clone.videoSrc;
                const video = document.createElement('video');
                const muted = item.isMuted !== false;
                clone.isMuted = muted;
                clone.isPlaying = item.isPlaying !== false;
                clone.video = video;
                configureVideoElement(video, clone);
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
        };
        reattach(src, a);

        delete a._cachedBox;
        a._isDirty = true;
        a.id = _generateFreshItemId(a.type);
        if (a.type === 'genNode') {
            a.outputs = [];
            delete a._runtime;
        }
        a.isPinned = false;
        if (typeof a.x === 'number') a.x += dx;
        if (typeof a.y === 'number') a.y += dy;
        if (a.type === 'arrow' || a.type === 'measure') { a.startX += dx; a.startY += dy; a.endX += dx; a.endY += dy; }
        else if (a.type === 'stroke' && Array.isArray(a.points)) { a.points.forEach((pt) => { if (pt && typeof pt === 'object') { pt.x += dx; pt.y += dy; } }); }
        addItemToLayeredItems(a);
        t.push(a);
    });
    state.selectedItems = t;
    const alFrames = _collectEnclosingAutoLayoutFrameIds(t);
    _reflowAutoLayoutFrameIds(alFrames);
    _repeatDupState = {
        ids: new Set(t.map((it) => it.id)),
        anchor: _selectionAnchor(t),
        offset: carriedOffset,
    };
    updateSelectionToolbar();
    updateLeftBarState();
    saveStateForUndo();
    showToast(`${t.length} item${t.length > 1 ? 's' : ''} duplicated.`);
}

export function rejoinConnectorsAround(removedIds) {
    const original = new Set(removedIds);
    const connectors = state.items.filter((i) => i.type === 'connector' && !original.has(i.id));
    connectors.forEach((conn) => {
        if (!conn.targetId || !original.has(conn.targetId)) return;
        const targetItem = state.items.find((i) => i.id === conn.targetId);
        if (!targetItem || targetItem.type !== 'reroute') return;
        let guard = 0;
        let hopId = conn.targetId;
        while (hopId && original.has(hopId) && guard < 24) {
            const hop = state.items.find((i) => i.id === hopId);
            if (!hop || hop.type !== 'reroute') break;
            const next = state.items.find((i) => i.type === 'connector' && i.sourceId === hopId && !original.has(i.id));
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

export function deleteSelectedItems() {
    if (state.selectedItems.length === 0) return;
    const removedIds = new Set(state.selectedItems.map((item) => item.id));
    if (state.hoveredGridCell && removedIds.has(state.hoveredGridCell.item?.id)) {
        clearGridCellHover();
        syncGridCellOverlay();
    }
    if (state.hoveredFlowNode && removedIds.has(state.hoveredFlowNode.id)) {
        state.hoveredFlowNode = null;
        state.isPointerOnFlowOverlay = false;
        syncFlowNodeOverlay();
    }
    if (state.hoveredTextList && removedIds.has(state.hoveredTextList.id)) {
        state.hoveredTextList = null;
        state.hoveredListControl = null;
        state.isPointerOnTextListOverlay = false;
    }
    if (state.hoveredVideoPlayBtn && removedIds.has(state.hoveredVideoPlayBtn.id)) {
        state.hoveredVideoPlayBtn = null;
    }
    if (state.activeQuickAddList && removedIds.has(state.activeQuickAddList.id)) {
        state.activeQuickAddList = null;
        state.activeQuickAddMode = 'item';
        if (dom.textlistQuickAddInput) dom.textlistQuickAddInput.value = '';
        if (dom.textlistTitleInput) dom.textlistTitleInput.value = '';
    }
    if (state.activeInlineListEdit && state.activeInlineListEdit.item && removedIds.has(state.activeInlineListEdit.item.id)) {
        state.activeInlineListEdit = null;
        if (dom.textlistInlineEditForm) dom.textlistInlineEditForm.hidden = true;
    }
    const affectedAlFrames = _collectEnclosingAutoLayoutFrameIds(state.selectedItems);
    _resetRepeatDupState();
    syncTextListOverlay();
    rejoinConnectorsAround(removedIds);
    state.items = state.items.filter((item) => !removedIds.has(item.id));
    state.items = state.items.filter((item) => !(item.type === 'connector' && (removedIds.has(item.sourceId) || removedIds.has(item.targetId))));
    _reflowAutoLayoutFrameIds(affectedAlFrames);
    state.selectedItems = [];
    updateSelectionToolbar();
    updateLeftBarState();
    saveStateForUndo();
}

export function deleteItem(itemOrId) {
    const id = typeof itemOrId === 'string' ? itemOrId : itemOrId?.id;
    if (!id) return;
    if (state.hoveredGridCell && state.hoveredGridCell.item?.id === id) {
        clearGridCellHover();
        syncGridCellOverlay();
    }
    if (state.hoveredFlowNode && state.hoveredFlowNode.id === id) {
        state.hoveredFlowNode = null;
        state.isPointerOnFlowOverlay = false;
        syncFlowNodeOverlay();
    }
    if (state.hoveredVideoPlayBtn && state.hoveredVideoPlayBtn.id === id) {
        state.hoveredVideoPlayBtn = null;
    }
    const removedIds = new Set([id]);
    rejoinConnectorsAround(removedIds);
    state.items = state.items.filter((item) => item.id !== id);
    state.items = state.items.filter((item) => !(item.type === 'connector' && (removedIds.has(item.sourceId) || removedIds.has(item.targetId))));
    state.selectedItems = state.selectedItems.filter((item) => item.id !== id);
    updateSelectionToolbar();
    updateLeftBarState();
    saveStateForUndo();
    requestUpdate();
}

// ── Tools, Toolbar & Text/Note Editing ──────────────────────────────────────

export function setCurrentTool(e) {
    if (state.currentTool === e && e !== null) {
        _invokeHookOrWindow('syncToolActiveOverlays');
        return;
    }
    if (state.currentTool !== 'laser' && state.isLaserDrawing) {
        state.isLaserDrawing = false;
        LaserManager.endStroke('canvas');
    }
    state.currentTool = e;
    _invokeHookOrWindow('syncToolActiveOverlays');
    _invokeHookOrWindow('syncCanvasChrome');
    requestUpdate();

    if (typeof document === 'undefined') return;
    const buttons = document.querySelectorAll('#left-bar .tool-button');
    buttons.forEach((btn) => btn.classList.remove('active'));

    const activeCanvas = document.getElementById('moodboard-canvas');
    if (activeCanvas) activeCanvas.classList.remove('eyedropper-active');

    if (state.currentTool === null) {
        const selectBtn = document.getElementById('select-tool-btn');
        if (selectBtn) selectBtn.classList.add('active');
    } else if (state.currentTool === 'hand') {
        const handBtn = document.getElementById('hand-tool-btn');
        if (handBtn) handBtn.classList.add('active');
    } else if (state.currentTool === 'laser') {
        const laserBtn = document.getElementById('laser-tool-btn');
        if (laserBtn) laserBtn.classList.add('active');
    } else if (state.currentTool === 'arrow') {
        const arrowBtn = document.getElementById('add-arrow-btn');
        if (arrowBtn) arrowBtn.classList.add('active');
    } else if (state.currentTool === 'text') {
        const textBtn = document.getElementById('add-text-btn');
        if (textBtn) textBtn.classList.add('active');
    } else if (state.currentTool === 'comment') {
        const commentBtn = document.getElementById('add-comment-btn');
        if (commentBtn) commentBtn.classList.add('active');
    } else if (state.currentTool === 'link') {
        const linkBtn = document.getElementById('add-link-btn');
        if (linkBtn) linkBtn.classList.add('active');
    } else if (state.currentTool === 'box') {
        const boxBtn = document.getElementById('add-box-btn');
        if (boxBtn) boxBtn.classList.add('active');
    } else if (state.currentTool === 'circle') {
        const circleBtn = document.getElementById('add-circle-btn');
        if (circleBtn) circleBtn.classList.add('active');
    } else if (state.currentTool === 'measure') {
        const measureBtn = document.getElementById('add-measure-btn');
        if (measureBtn) measureBtn.classList.add('active');
    } else if (state.currentTool === 'grid') {
        const gridBtn = document.getElementById('add-grid-btn');
        if (gridBtn) gridBtn.classList.add('active');
    } else if (state.currentTool === 'textList') {
        const addTextListBtn = document.getElementById('add-text-list-btn') || document.getElementById('add-textList-btn');
        if (addTextListBtn) addTextListBtn.classList.add('active');
    } else if (state.currentTool === 'counter') {
        const counterBtn = document.getElementById('add-counter-btn');
        if (counterBtn) counterBtn.classList.add('active');
    } else if (state.currentTool === 'draw') {
        const drawBtn = document.getElementById('draw-btn');
        if (drawBtn) drawBtn.classList.add('active');
    } else if (state.currentTool === 'frame') {
        const frameBtn = dom.addFrameBtn || document.getElementById('add-frame-btn');
        if (frameBtn) frameBtn.classList.add('active');
    } else if (state.currentTool === 'portal') {
        const portalBtn = document.getElementById('add-portal-btn');
        if (portalBtn) portalBtn.classList.add('active');
    } else if (state.currentTool === 'table') {
        const tableBtn = document.getElementById('add-table-btn');
        if (tableBtn) tableBtn.classList.add('active');
    } else if (state.currentTool === 'shareComment') {
        const commentToggleBtn = document.getElementById('share-comments-toggle-btn');
        if (commentToggleBtn) commentToggleBtn.classList.add('active');
    } else if (state.currentTool === 'eyedropper') {
        const eyedropBtn = document.getElementById('eyedropper-btn');
        if (eyedropBtn) {
            eyedropBtn.classList.add('active');
            if (activeCanvas) activeCanvas.classList.add('eyedropper-active');
        }
    }

    const laserBarBtn = document.getElementById('laser-tool-btn');
    if (laserBarBtn) laserBarBtn.setAttribute('aria-pressed', state.currentTool === 'laser' ? 'true' : 'false');
    const handBarBtn = document.getElementById('hand-tool-btn');
    if (handBarBtn) handBarBtn.setAttribute('aria-pressed', state.currentTool === 'hand' ? 'true' : 'false');
    const commentBarBtn = document.getElementById('share-comments-toggle-btn');
    if (commentBarBtn) commentBarBtn.setAttribute('aria-pressed', state.currentTool === 'shareComment' ? 'true' : 'false');
    const shareLaserBtn = document.getElementById('share-viewer-laser-btn');
    if (shareLaserBtn) {
        const isLaser = state.currentTool === 'laser';
        shareLaserBtn.classList.toggle('active', isLaser);
        shareLaserBtn.setAttribute('aria-pressed', isLaser ? 'true' : 'false');
    }
    const shareCommentPinBtn = document.getElementById('share-viewer-comment-pin-btn');
    if (shareCommentPinBtn) {
        const isCommentPin = state.currentTool === 'shareComment';
        shareCommentPinBtn.classList.toggle('active', isCommentPin);
        shareCommentPinBtn.setAttribute('aria-pressed', isCommentPin ? 'true' : 'false');
    }

    const ptrBtn = document.getElementById('pointer-tools-btn');
    const ptrIcon = document.getElementById('pointer-tools-icon');
    if (ptrBtn) {
        ptrBtn.classList.toggle('laser-active', state.currentTool === 'laser');
    }
    if (ptrIcon) {
        const nextIcon = state.currentTool === 'hand'
            ? 'lucide:hand'
            : (state.currentTool === 'laser' ? 'lucide:flame' : 'lucide:mouse-pointer-2');
        if (ptrIcon.getAttribute('icon') !== nextIcon) {
            ptrIcon.setAttribute('icon', nextIcon);
        }
    }

    const layersPanelEl = document.getElementById('layers-panel');
    const layersOpen = Boolean(layersPanelEl && !layersPanelEl.hidden);
    const layersBtnEl = document.getElementById('layers-toggle-btn');
    if (layersBtnEl) {
        layersBtnEl.classList.toggle('active', layersOpen);
        layersBtnEl.setAttribute('aria-pressed', layersOpen ? 'true' : 'false');
    }

    document.querySelectorAll('.tool-group').forEach((group) => {
        const flyout = group.querySelector('.tool-group-flyout');
        if (flyout && flyout.querySelector('.tool-button.active')) {
            const groupBtn = group.querySelector('.tool-button:not(.tool-group-flyout .tool-button)');
            if (groupBtn) groupBtn.classList.add('active');
        }
    });
    updateCursor({});
}

export function setActiveGizmo(e) {
    state.activeGizmo = state.activeGizmo === e ? null : e;
    updateSelectionToolbar();
}

export function toggleBoxStyle() {
    let changed = false;
    state.selectedItems.forEach((item) => {
        if (item.type === 'box' || item.type === 'circle') {
            item.style = item.style === 'fill' ? 'outline' : 'fill';
            changed = true;
        }
    });
    if (changed) saveStateForUndo();
}

export function resetItemTransform() {
    if (state.selectedItems.length === 0) return;
    state.selectedItems.forEach((item) => {
        if (item.isPinned) return;
        item.rotation = 0;
        item.scaleX = 1;
        item.scaleY = 1;
        if (item.type === 'image') {
            item.width = item.originalWidth || item.width;
            item.height = item.originalHeight || item.height;
            delete item.crop;
            item._isDirty = true;
            delete item._cachedBox;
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

export function togglePin() {
    if (state.selectedItems.length > 0) {
        const e = !state.selectedItems[0].isPinned;
        state.selectedItems.forEach((t) => { t.isPinned = e; });
        updateSelectionToolbar();
        syncTextListOverlay();
        saveStateForUndo();
    }
}

export function setTextAlign(e) {
    if (state.selectedItems.length === 1 && (state.selectedItems[0].type === 'text' || state.selectedItems[0].type === 'comment' || state.selectedItems[0].type === 'textList')) {
        state.selectedItems[0].textAlign = e;
        updateSelectionToolbar();
        saveStateForUndo();
    }
}

export function updateGridDimension(e, t) {
    if (state.selectedItems.length === 1 && state.selectedItems[0].type === 'grid') {
        const o = state.selectedItems[0];
        const parsed = parseInt(t, 10);
        if (parsed > 0) {
            const clamped = Math.max(1, Math.min(50, parsed));
            o[e] = clamped;
            if (e === 'rows' && dom.gridRowsInput) dom.gridRowsInput.value = clamped;
            if (e === 'cols' && dom.gridColsInput) dom.gridColsInput.value = clamped;
            saveStateForUndo();
            syncGridCellOverlay();
        }
    }
}

export function updateMeasureUnit(e) {
    if (state.selectedItems.length === 1 && state.selectedItems[0].type === 'measure') {
        state.selectedItems[0].unit = e.target.value;
        saveStateForUndo();
    }
}

export function setTextFontFamily(e) {
    if (state.selectedItems.length === 1 && (state.selectedItems[0].type === 'text' || state.selectedItems[0].type === 'comment' || state.selectedItems[0].type === 'textList')) {
        const fam = e.target.value;
        state.selectedItems[0].fontFamily = fam;
        syncFontFamilySelectOptions(fam);
        ensureFontLoaded(fam);
        ensureCanvasFontLoaded(fam);
        if (state.selectedItems[0].type === 'comment') updateCommentDimensions(state.selectedItems[0]);
        else if (state.selectedItems[0].type === 'textList') updateTextListDimensions(state.selectedItems[0]);
        else if (state.selectedItems[0].type === 'text') normalizeTextNoteDimensions(state.selectedItems[0], { preserveLargerHeight: true });
        saveStateForUndo();
    }
}

export function toggleTextStyleBold() {
    if (state.selectedItems.length === 1 && (state.selectedItems[0].type === 'text' || state.selectedItems[0].type === 'comment' || state.selectedItems[0].type === 'textList')) {
        const e = state.selectedItems[0];
        e.fontWeight = e.fontWeight === 'bold' ? 'normal' : 'bold';
        if (e.type === 'comment') updateCommentDimensions(e);
        else if (e.type === 'textList') updateTextListDimensions(e);
        updateSelectionToolbar();
        saveStateForUndo();
    }
}

export function toggleTextStyleItalic() {
    if (state.selectedItems.length === 1 && (state.selectedItems[0].type === 'text' || state.selectedItems[0].type === 'comment' || state.selectedItems[0].type === 'textList')) {
        const e = state.selectedItems[0];
        e.fontStyle = e.fontStyle === 'italic' ? 'normal' : 'italic';
        if (e.type === 'comment') updateCommentDimensions(e);
        else if (e.type === 'textList') updateTextListDimensions(e);
        updateSelectionToolbar();
        saveStateForUndo();
    }
}

export function updateCommentDimensions(e) {
    const ctx = _ctx2d();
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
        i.forEach((line) => { const m = ctx.measureText(line); if (m.width > r) r = m.width; });
        let extraW = 30;
        if (e.icon && e.icon !== 'none') extraW += fs * 1.2 + 10;
        e.width = r + extraW;
        const numLines = i.length || 1;
        e.height = numLines * (fs * 1.4) + 16;
    } finally {
        ctx.restore();
    }
}

export function updateTextListDimensions(e) {
    const ctx = _ctx2d();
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
                badgeW = ctx.measureText(`${listItems.filter((it) => it && typeof it === 'object' && it.completed).length}/${listItems.length}`).width + 12;
            }
            maxW = Math.max(maxW, titleW + badgeW);
        }

        ctx.font = `${t} ${o} ${L.fontSize}px '${a}', sans-serif`;
        const rowLeadW = L.handleSize + L.checkboxGap + L.checkboxSize + L.deleteGap + L.deleteSize + L.textGap;
        listItems.forEach((item) => {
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

export function syncTextListProperty(item) {
    if (!item || item.type !== 'textList') return;
    const lines = [];
    if (item.title != null && item.title !== '') {
        lines.push(`# ${String(item.title)}`);
    }
    (Array.isArray(item.items) ? item.items : []).forEach((it) => {
        if (!it || typeof it !== 'object') return;
        const safeIndent = Math.max(0, Math.min(20, Math.floor(Number(it.indent) || 0)));
        const indentStr = '-'.repeat(safeIndent);
        lines.push(`${indentStr}${it.text == null ? '' : String(it.text)}`);
    });
    item.text = lines.join('\n');
}

function _syncGanttLinkToolbarButton() {
    const single = state.selectedItems.length === 1 ? state.selectedItems[0] : null;
    const hasGanttLink = Boolean(single && single.type === 'text' && single.ganttLink && single.ganttLink.taskId);
    const btn = dom.openGanttLinkBtn || (typeof document !== 'undefined' ? document.getElementById('open-gantt-link-btn') : null);
    if (btn) btn.style.display = hasGanttLink ? 'flex' : 'none';
}

export function updateSelectionToolbar() {
    if (!dom.selectionToolbar) return;
    const isBoxOrCircle = state.selectedItems.some((item) => item.type === 'box' || item.type === 'circle');
    const isAllBoxes = state.selectedItems.length > 0 && state.selectedItems.every((item) => item.type === 'box');
    const isAllStrokes = state.selectedItems.length > 0 && state.selectedItems.every((item) => item && item.type === 'stroke');
    const isConnector = state.selectedItems.length === 1 && state.selectedItems[0].type === 'connector';
    const isLink = state.selectedItems.length === 1 && state.selectedItems[0].type === 'link';
    const isComment = state.selectedItems.length === 1 && state.selectedItems[0].type === 'comment';
    const isTextList = state.selectedItems.length === 1 && state.selectedItems[0].type === 'textList';
    const isTextOrComment = state.selectedItems.length === 1 && (state.selectedItems[0].type === 'text' || state.selectedItems[0].type === 'comment');
    const isTextOrCommentOrList = isTextOrComment || isTextList;
    const isGrid = state.selectedItems.length === 1 && state.selectedItems[0].type === 'grid';
    const isMeasure = state.selectedItems.length === 1 && state.selectedItems[0].type === 'measure';
    const canHaveColor = state.selectedItems.length === 1 && COLORABLE_ITEM_TYPES.includes(state.selectedItems[0].type);
    const isMultiple = state.selectedItems.length > 1;
    const isGroup = state.selectedItems.length === 1 && state.selectedItems[0].type === 'group';

    const hasToolbarItems = state.selectedItems.some((item) => item.type !== 'reroute');

    if (state.selectedItems.length > 0 && hasToolbarItems) {
        dom.selectionToolbar.style.display = (state.activeQuickAddList || state.activeInlineListEdit || state.editingCropItem) ? 'none' : 'flex';
        if (dom.textToolsContainer) dom.textToolsContainer.style.display = isTextOrCommentOrList ? 'flex' : 'none';
        if (dom.textlistToolsContainer) {
            dom.textlistToolsContainer.style.display = isTextList ? 'flex' : 'none';
            if (isTextList && typeof document !== 'undefined') {
                const listItem = state.selectedItems[0];
                const listRows = Array.isArray(listItem.items) ? listItem.items : [];
                const doneCount = listRows.filter((r) => r && r.completed).length;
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
                    const nextTip = t(allDone ? 'uncheckAll' : 'checkAll');
                    toggleBtn.title = nextTip;
                    toggleBtn.setAttribute('aria-label', nextTip);
                }
            }
        }
        if (dom.iconToolsContainer) dom.iconToolsContainer.style.display = isComment ? 'flex' : 'none';
        if (dom.linkToolsContainer) dom.linkToolsContainer.style.display = isLink ? 'flex' : 'none';
        if (dom.gridToolsContainer) dom.gridToolsContainer.style.display = isGrid ? 'flex' : 'none';
        if (dom.connectorToolsContainer) {
            dom.connectorToolsContainer.style.display = isConnector ? 'flex' : 'none';
            if (isConnector) {
                const conn = state.selectedItems[0];
                if (dom.connectorLabelInput && typeof document !== 'undefined' && document.activeElement !== dom.connectorLabelInput) {
                    dom.connectorLabelInput.value = conn.label || '';
                }
                if (dom.connectorArrowBtn) {
                    const arrowMode = conn.arrow || 'end';
                    const iconEl = dom.connectorArrowBtn.querySelector('iconify-icon');
                    if (arrowMode === 'both') {
                        if (iconEl) iconEl.setAttribute('icon', 'lucide:move-horizontal');
                        const arrowTip = t('arrowStyleBoth');
                        dom.connectorArrowBtn.title = arrowTip;
                        dom.connectorArrowBtn.setAttribute('aria-label', arrowTip);
                    } else if (arrowMode === 'none') {
                        if (iconEl) iconEl.setAttribute('icon', 'lucide:minus');
                        const arrowTip = t('arrowStyleLine');
                        dom.connectorArrowBtn.title = arrowTip;
                        dom.connectorArrowBtn.setAttribute('aria-label', arrowTip);
                    } else {
                        if (iconEl) iconEl.setAttribute('icon', 'lucide:move-right');
                        const arrowTip = t('arrowStyleEnd');
                        dom.connectorArrowBtn.title = arrowTip;
                        dom.connectorArrowBtn.setAttribute('aria-label', arrowTip);
                    }
                }
            }
        }
        if (dom.boxShapeContainer) {
            dom.boxShapeContainer.style.display = isAllBoxes ? 'flex' : 'none';
            if (isAllBoxes) {
                const activeShape = state.selectedItems[0].shape || 'rect';
                dom.boxShapeContainer.querySelectorAll('[data-box-shape]').forEach((btn) => {
                    btn.classList.toggle('active', btn.dataset.boxShape === activeShape);
                });
            }
        }
        if (isGrid) {
            const g = state.selectedItems[0];
            if (dom.gridRowsInput && typeof document !== 'undefined' && document.activeElement !== dom.gridRowsInput) {
                dom.gridRowsInput.value = g.rows || 1;
            }
            if (dom.gridColsInput && typeof document !== 'undefined' && document.activeElement !== dom.gridColsInput) {
                dom.gridColsInput.value = g.cols || 1;
            }
        }
        if (dom.measureToolsContainer) dom.measureToolsContainer.style.display = isMeasure ? 'flex' : 'none';
        const strokeToolsEl = dom.strokeToolsContainer || (typeof document !== 'undefined' ? document.getElementById('stroke-tools-container') : null);
        if (strokeToolsEl) {
            strokeToolsEl.style.display = isAllStrokes ? 'flex' : 'none';
            if (isAllStrokes) {
                const w = Number(state.selectedItems[0].strokeWidth) || Number(state.activeStrokeWidth) || 6;
                const nearest = w <= 4.5 ? 2 : (w >= 9.5 ? 12 : 7);
                strokeToolsEl.querySelectorAll('.stroke-width-btn[data-stroke-width]').forEach((btn) => {
                    const match = Number(btn.dataset.strokeWidth) === nearest;
                    btn.setAttribute('aria-pressed', match ? 'true' : 'false');
                    btn.classList.toggle('active', match);
                });
            }
        }
        if (dom.itemColorToolContainer) dom.itemColorToolContainer.style.display = canHaveColor ? 'flex' : 'none';

        const isVideo = state.selectedItems.length === 1 && state.selectedItems[0].type === 'video';
        const isAllVideos = state.selectedItems.length > 0 && state.selectedItems.every((item) => item && item.type === 'video');
        const isImage = state.selectedItems.length === 1 && state.selectedItems[0].type === 'image';
        const isFrame = state.selectedItems.length === 1 && state.selectedItems[0].type === 'frame';
        if (isAllVideos && state.activeGizmo === 'rotate') state.activeGizmo = null;
        if (dom.videoToolsContainer) dom.videoToolsContainer.style.display = isVideo ? 'flex' : 'none';
        if (dom.imageCaptionContainer) {
            dom.imageCaptionContainer.style.display = isImage ? 'flex' : 'none';
            if (isImage && dom.imageCaptionInput && typeof document !== 'undefined' && document.activeElement !== dom.imageCaptionInput) {
                dom.imageCaptionInput.value = state.selectedItems[0].caption || '';
            }
        }
        if (dom.frameTitleContainer) {
            dom.frameTitleContainer.style.display = isFrame ? 'flex' : 'none';
            if (isFrame && dom.frameTitleInput) {
                if (typeof document !== 'undefined' && document.activeElement !== dom.frameTitleInput) {
                    dom.frameTitleInput.value = state.selectedItems[0].title || '';
                }
                dom.frameTitleInput.disabled = Boolean(state.selectedItems[0].isPinned);
            }
        }
        if (isVideo && state.selectedItems[0].video) {
            syncVideoToolbarPlayback(state.selectedItems[0], { force: true });
        }

        if (isTextOrCommentOrList) {
            const e = state.selectedItems[0];
            if (dom.fontFamilySelect) dom.fontFamilySelect.value = e.fontFamily || 'Nunito';
            [dom.textAlignLeftBtn, dom.textAlignCenterBtn, dom.textAlignRightBtn].forEach((el) => {
                if (!el) return;
                el.classList.remove('active');
                el.style.display = 'flex';
            });
            if (e.textAlign === 'right' && dom.textAlignRightBtn) dom.textAlignRightBtn.classList.add('active');
            else if (e.textAlign === 'center' && dom.textAlignCenterBtn) dom.textAlignCenterBtn.classList.add('active');
            else if (dom.textAlignLeftBtn) dom.textAlignLeftBtn.classList.add('active');
            if (dom.textStyleBoldBtn) {
                dom.textStyleBoldBtn.classList.toggle('active', e.fontWeight === 'bold');
                dom.textStyleBoldBtn.style.display = (isTextList || state.selectedItems[0].type === 'text') ? 'none' : 'flex';
            }
            if (dom.textStyleItalicBtn) {
                dom.textStyleItalicBtn.classList.toggle('active', e.fontStyle === 'italic');
                dom.textStyleItalicBtn.style.display = (isTextList || state.selectedItems[0].type === 'text') ? 'none' : 'flex';
            }
        }
        if (canHaveColor) {
            if (dom.itemColorPicker) dom.itemColorPicker.value = state.selectedItems[0].color || state.accentColor;
            if (state.selectedItems[0].type === 'text') {
                if (dom.noteBgColorWrapper) dom.noteBgColorWrapper.style.display = 'flex';
                if (dom.noteBgColorInput) dom.noteBgColorInput.value = state.selectedItems[0].bgColor || '#ffffff';
            } else {
                if (dom.noteBgColorWrapper) dom.noteBgColorWrapper.style.display = 'none';
            }
        }

        if (dom.toggleBoxStyleBtn) dom.toggleBoxStyleBtn.style.display = isBoxOrCircle ? 'flex' : 'none';
        if (dom.scaleBtn) dom.scaleBtn.style.display = (state.selectedItems.length > 0 && !isComment && !isLink && !isTextList) ? 'flex' : 'none';
        if (dom.rotateBtn) dom.rotateBtn.style.display = (state.selectedItems.length > 0 && !isTextList && !isAllVideos) ? 'flex' : 'none';
        if (dom.resetTransformBtn) dom.resetTransformBtn.style.display = (state.selectedItems.length > 0 && !isTextList && !isAllVideos) ? 'flex' : 'none';
        if (dom.flipHorizontalBtn) dom.flipHorizontalBtn.style.display = (state.selectedItems.length > 0 && !isComment && !isLink && !isTextList && !isAllVideos) ? 'flex' : 'none';
        if (dom.flipVerticalBtn) dom.flipVerticalBtn.style.display = (state.selectedItems.length > 0 && !isComment && !isLink && !isTextList && !isAllVideos) ? 'flex' : 'none';
        if (dom.pinBtn) dom.pinBtn.style.display = (state.selectedItems.length > 0) ? 'flex' : 'none';
        if (dom.bringFrontBtn) dom.bringFrontBtn.style.display = (state.selectedItems.length > 0) ? 'flex' : 'none';
        if (dom.sendBackBtn) dom.sendBackBtn.style.display = (state.selectedItems.length > 0) ? 'flex' : 'none';
        if (dom.groupBtn) dom.groupBtn.style.display = isMultiple ? 'flex' : 'none';
        if (dom.groupOrderedBtn) dom.groupOrderedBtn.style.display = isMultiple ? 'flex' : 'none';
        if (dom.connectBtn) dom.connectBtn.style.display = (state.selectedItems.length === 1 && !['connector', 'stroke', 'measure'].includes(state.selectedItems[0].type)) ? 'flex' : 'none';
        if (dom.ungroupBtn) dom.ungroupBtn.style.display = isGroup ? 'flex' : 'none';

        if (dom.scaleBtn) dom.scaleBtn.classList.toggle('active', state.activeGizmo === 'scale');
        if (dom.rotateBtn) dom.rotateBtn.classList.toggle('active', state.activeGizmo === 'rotate');
        if (dom.pinBtn) dom.pinBtn.classList.toggle('pinned', state.selectedItems.every((e) => e.isPinned));

        const canTransformSingle = state.selectedItems.length === 1 && isItemTransformable(state.selectedItems[0]);
        const canScaleSingle = state.selectedItems.length === 1 && isItemScalable(state.selectedItems[0]);
        const isCoarseOrNarrow = typeof window !== 'undefined' && (
            Boolean(state.lastInputWasTouch) ||
            window.innerWidth <= 768 ||
            Boolean(window.matchMedia?.('(pointer: coarse)').matches)
        );
        const scaleAspectLockBtn = typeof document !== 'undefined' ? document.getElementById('scale-aspect-lock-btn') : null;
        if (scaleAspectLockBtn) {
            const showFreeScale = canScaleSingle && (state.activeGizmo === 'scale' || state.freeScaleMode || isCoarseOrNarrow);
            scaleAspectLockBtn.style.display = showFreeScale ? 'flex' : 'none';
            const isFree = Boolean(state.freeScaleMode);
            scaleAspectLockBtn.classList.toggle('is-cobalt-active', isFree);
            scaleAspectLockBtn.setAttribute('aria-pressed', isFree ? 'true' : 'false');
            const label = t(isFree ? 'gizmoLockAspect' : 'gizmoFreeScale');
            scaleAspectLockBtn.title = label;
            scaleAspectLockBtn.setAttribute('aria-label', label);
            const iconEl = scaleAspectLockBtn.querySelector('iconify-icon');
            if (iconEl) iconEl.setAttribute('icon', isFree ? 'lucide:lock-open' : 'lucide:lock');
        }
        const rotateSnapBtn = typeof document !== 'undefined' ? document.getElementById('rotate-snap-btn') : null;
        if (rotateSnapBtn) {
            const showRotateSnap = canTransformSingle && state.selectedItems[0].type !== 'video' && state.activeGizmo === 'rotate';
            rotateSnapBtn.style.display = showRotateSnap ? 'flex' : 'none';
            const isSnap = Boolean(state.rotateSnap15);
            rotateSnapBtn.classList.toggle('active', isSnap);
            rotateSnapBtn.setAttribute('aria-pressed', isSnap ? 'true' : 'false');
        }

        const countBadge = typeof document !== 'undefined' ? document.getElementById('selection-count-badge') : null;
        if (countBadge) {
            countBadge.style.display = state.selectedItems.length > 1 ? 'inline-flex' : 'none';
            countBadge.textContent = String(state.selectedItems.length);
        }
        if (dom.duplicateSelectionBtn) dom.duplicateSelectionBtn.style.display = state.selectedItems.length > 0 ? 'flex' : 'none';
        if (dom.copySelectionClipboardBtn) dom.copySelectionClipboardBtn.style.display = state.selectedItems.length > 0 ? 'flex' : 'none';
        if (dom.exportSelectionPngBtn) dom.exportSelectionPngBtn.style.display = (state.selectedItems.length > 0 && !isVideo) ? 'flex' : 'none';

        const selRegenBtn = typeof document !== 'undefined' ? document.getElementById('sel-ai-regenerate-btn') : null;
        if (selRegenBtn) {
            let canRegen = false;
            if (state.selectedItems.length === 1 && state.selectedItems[0].type === 'image') {
                const img = state.selectedItems[0];
                if (img.genSourceNodeId || (img.genMeta && (img.genMeta.prompt || img.genMeta.tool))) {
                    canRegen = true;
                } else if (Array.isArray(state.items)) {
                    canRegen = state.items.some((c) =>
                        c && c.type === 'connector' &&
                        (c.targetId === img.id || c.sourceId === img.id) &&
                        state.items.some((n) => n && (n.id === c.sourceId || n.id === c.targetId) && n.type === 'genNode')
                    );
                }
            }
            selRegenBtn.style.display = canRegen ? 'flex' : 'none';
        }

        const isGenNode = state.selectedItems.length === 1 && state.selectedItems[0].type === 'genNode';
        const isMoodtone = state.selectedItems.length === 1 && state.selectedItems[0].type === 'moodtone';
        if (isGenNode || isMoodtone || isConnector) {
            state.activeGizmo = null;
            if (dom.toggleBoxStyleBtn) dom.toggleBoxStyleBtn.style.display = 'none';
            if (dom.boxShapeContainer) dom.boxShapeContainer.style.display = 'none';
            if (dom.textlistToolsContainer) dom.textlistToolsContainer.style.display = 'none';
            if (dom.scaleBtn) dom.scaleBtn.style.display = 'none';
            if (scaleAspectLockBtn) scaleAspectLockBtn.style.display = 'none';
            if (dom.rotateBtn) dom.rotateBtn.style.display = 'none';
            if (rotateSnapBtn) rotateSnapBtn.style.display = 'none';
            if (dom.resetTransformBtn) dom.resetTransformBtn.style.display = 'none';
            if (dom.flipHorizontalBtn) dom.flipHorizontalBtn.style.display = 'none';
            if (dom.flipVerticalBtn) dom.flipVerticalBtn.style.display = 'none';
            if (dom.bringFrontBtn) dom.bringFrontBtn.style.display = isMoodtone ? 'flex' : 'none';
            if (dom.sendBackBtn) dom.sendBackBtn.style.display = isMoodtone ? 'flex' : 'none';
            if (dom.connectBtn) dom.connectBtn.style.display = isMoodtone ? 'flex' : 'none';
            if (dom.groupBtn) dom.groupBtn.style.display = 'none';
            if (dom.groupOrderedBtn) dom.groupOrderedBtn.style.display = 'none';
            if (dom.ungroupBtn) dom.ungroupBtn.style.display = 'none';
            if (dom.copySelectionClipboardBtn) dom.copySelectionClipboardBtn.style.display = isMoodtone ? 'flex' : 'none';
            if (dom.exportSelectionPngBtn) dom.exportSelectionPngBtn.style.display = isMoodtone ? 'flex' : 'none';
            if (selRegenBtn) selRegenBtn.style.display = 'none';
            if (dom.pinBtn) dom.pinBtn.style.display = isConnector ? 'none' : 'flex';
            if (dom.duplicateSelectionBtn) dom.duplicateSelectionBtn.style.display = isConnector ? 'none' : 'flex';
            const delBtn = typeof document !== 'undefined' ? document.getElementById('delete-selection-btn') : null;
            if (delBtn) delBtn.style.display = 'flex';
        }

        _syncGanttLinkToolbarButton();
        _syncProSelectionToolbarButtons();
        _toolbarSizeDirty = true;
        updateToolbarPosition();
    } else {
        dom.selectionToolbar.style.display = 'none';
        _toolbarSizeDirty = true;
        _lastToolbarPos.left = '';
        _lastToolbarPos.top = '';
        state.isScrubbingVideoSlider = false;
        state.wasPlayingBeforeScrub = false;
        const countBadge = typeof document !== 'undefined' ? document.getElementById('selection-count-badge') : null;
        if (countBadge) countBadge.style.display = 'none';
        const scaleAspectLockBtn = typeof document !== 'undefined' ? document.getElementById('scale-aspect-lock-btn') : null;
        if (scaleAspectLockBtn) scaleAspectLockBtn.style.display = 'none';
        const rotateSnapBtn = typeof document !== 'undefined' ? document.getElementById('rotate-snap-btn') : null;
        if (rotateSnapBtn) rotateSnapBtn.style.display = 'none';
        if (dom.duplicateSelectionBtn) dom.duplicateSelectionBtn.style.display = 'none';
        if (dom.copySelectionClipboardBtn) dom.copySelectionClipboardBtn.style.display = 'none';
        if (dom.exportSelectionPngBtn) dom.exportSelectionPngBtn.style.display = 'none';
        if (dom.itemColorToolContainer) dom.itemColorToolContainer.style.display = 'none';
        if (dom.textToolsContainer) dom.textToolsContainer.style.display = 'none';
        if (dom.textlistToolsContainer) dom.textlistToolsContainer.style.display = 'none';
        if (dom.gridToolsContainer) dom.gridToolsContainer.style.display = 'none';
        if (dom.connectorToolsContainer) dom.connectorToolsContainer.style.display = 'none';
        if (dom.boxShapeContainer) dom.boxShapeContainer.style.display = 'none';
        if (dom.measureToolsContainer) dom.measureToolsContainer.style.display = 'none';
        const strokeToolsEl = dom.strokeToolsContainer || (typeof document !== 'undefined' ? document.getElementById('stroke-tools-container') : null);
        if (strokeToolsEl) strokeToolsEl.style.display = 'none';
        if (dom.iconToolsContainer) dom.iconToolsContainer.style.display = 'none';
        if (dom.videoToolsContainer) dom.videoToolsContainer.style.display = 'none';
        if (dom.linkToolsContainer) dom.linkToolsContainer.style.display = 'none';
        if (dom.imageCaptionContainer) dom.imageCaptionContainer.style.display = 'none';
        if (dom.frameTitleContainer) dom.frameTitleContainer.style.display = 'none';
        _syncGanttLinkToolbarButton();
        _syncProSelectionToolbarButtons();
        state.activeGizmo = null;
    }
    callHook('updateLeftBarState');
}

let _activeCropState = null;

function _syncProSelectionToolbarButtons() {
    const single = state.selectedItems.length === 1 ? state.selectedItems[0] : null;
    const isSingleImage = !!(single && single.type === 'image');
    const isSingleFrame = !!(single && single.type === 'frame');
    const cropBtn = dom.cropImageBtn || (typeof document !== 'undefined' ? document.getElementById('crop-image-btn') : null);
    const expFramePng = dom.exportFramePngBtn || (typeof document !== 'undefined' ? document.getElementById('export-frame-png-btn') : null);
    const expFrameSvg = dom.exportFrameSvgBtn || (typeof document !== 'undefined' ? document.getElementById('export-frame-svg-btn') : null);
    if (cropBtn) cropBtn.style.display = isSingleImage ? 'flex' : 'none';
    if (expFramePng) expFramePng.style.display = isSingleFrame ? 'flex' : 'none';
    if (expFrameSvg) expFrameSvg.style.display = isSingleFrame ? 'flex' : 'none';
    _syncStudioToolbarState(single, state.selectedItems.length > 0 && state.selectedItems.some((it) => it && it.type !== 'reroute'));
}

function syncCropZoomSliderFromItem(item) {
    if (typeof document === 'undefined' || !item) return;
    const slider = dom.cropZoomSlider || document.getElementById('crop-zoom-slider');
    const valEl = dom.cropZoomValue || document.getElementById('crop-zoom-value');
    const c = item.crop || { x: 0, y: 0, w: 1, h: 1 };
    const cw = Math.max(0.01, Math.min(1, Number(c.w) > 0 ? Number(c.w) : 1));
    const ch = Math.max(0.01, Math.min(1, Number(c.h) > 0 ? Number(c.h) : 1));
    const z = Math.max(1, Math.min(4, 1 / Math.max(cw, ch)));
    const zStr = z.toFixed(2);
    const pct = `${Math.round(z * 100)}%`;
    if (slider) {
        slider.value = zStr;
        slider.style.setProperty('--attr-min', '1');
        slider.style.setProperty('--attr-max', '4');
        slider.style.setProperty('--control-value', zStr);
        slider.setAttribute('aria-valuetext', pct);
    }
    if (valEl) valEl.textContent = pct;
}

export function applyCropZoomFromSlider(rawVal) {
    const item = state.editingCropItem;
    if (!item || item.type !== 'image') return;
    const z = Math.max(1, Math.min(4, Number(rawVal) || 1));
    const c = item.crop || { x: 0, y: 0, w: 1, h: 1 };
    const cx = Math.max(0, Math.min(0.99, Number(c.x) || 0));
    const cy = Math.max(0, Math.min(0.99, Number(c.y) || 0));
    const cw = Math.max(0.01, Math.min(1 - cx, Number(c.w) > 0 ? Number(c.w) : 1));
    const ch = Math.max(0.01, Math.min(1 - cy, Number(c.h) > 0 ? Number(c.h) : 1));
    const maxSide = Math.max(cw, ch);
    const baseW = cw / maxSide;
    const baseH = ch / maxSide;

    const round4 = (v) => Math.round(v * 10000) / 10000;
    const nextCw = round4(Math.max(0.02, Math.min(1, baseW / z)));
    const nextCh = round4(Math.max(0.02, Math.min(1, baseH / z)));
    const midU = cx + cw / 2;
    const midV = cy + ch / 2;
    const nextCx = round4(Math.max(0, Math.min(1 - nextCw, midU - nextCw / 2)));
    const nextCy = round4(Math.max(0, Math.min(1 - nextCh, midV - nextCh / 2)));

    if (Math.abs(nextCx) < 0.002 && Math.abs(nextCy) < 0.002 && Math.abs(nextCw - 1) < 0.002 && Math.abs(nextCh - 1) < 0.002) {
        delete item.crop;
    } else {
        item.crop = { x: nextCx, y: nextCy, w: nextCw, h: nextCh };
    }
    item._isDirty = true;
    delete item._cachedBox;

    if (typeof document !== 'undefined') {
        const slider = dom.cropZoomSlider || document.getElementById('crop-zoom-slider');
        const valEl = dom.cropZoomValue || document.getElementById('crop-zoom-value');
        const zStr = z.toFixed(2);
        const pct = `${Math.round(z * 100)}%`;
        if (slider) {
            slider.value = zStr;
            slider.style.setProperty('--attr-min', '1');
            slider.style.setProperty('--attr-max', '4');
            slider.style.setProperty('--control-value', zStr);
            slider.setAttribute('aria-valuetext', pct);
        }
        if (valEl) valEl.textContent = pct;
    }
    requestOverlayUpdate();
}

export function syncCropToolbarPosition() {
    if (typeof document === 'undefined') return;
    const item = state.editingCropItem;
    const toolbar = dom.imageCropToolbar || document.getElementById('image-crop-toolbar');
    if (!item || !toolbar || toolbar.hidden) return;
    const canvas = _canvasEl();
    if (!canvas) return;
    const bbox = getItemBoundingBox(item);
    const tl = worldToScreen({ x: bbox.x, y: bbox.y });
    const br = worldToScreen({ x: bbox.x + bbox.width, y: bbox.y + bbox.height });
    const { width: viewW, height: viewH } = getCanvasViewSize(canvas);
    const tbW = toolbar.offsetWidth || 320;
    const tbH = toolbar.offsetHeight || 40;
    const centerScreenX = (tl.x + br.x) / 2;
    let left = Math.round(centerScreenX - tbW / 2);
    left = Math.max(12, Math.min(Math.max(12, viewW - tbW - 12), left));
    let top = Math.round(Math.max(tl.y, br.y) + 12);
    if (top + tbH > viewH - 12) {
        top = Math.max(12, Math.round(Math.min(tl.y, br.y) - tbH - 12));
    }
    toolbar.style.left = `${left}px`;
    toolbar.style.top = `${top}px`;
}

export function resetImageCrop() {
    const item = state.editingCropItem || (state.selectedItems.length === 1 && state.selectedItems[0]?.type === 'image' ? state.selectedItems[0] : null);
    if (!item || item.type !== 'image' || isShareReadOnly()) return;
    if (item.crop) {
        const cx = Math.max(0, Math.min(0.99, Number(item.crop.x) || 0));
        const cy = Math.max(0, Math.min(0.99, Number(item.crop.y) || 0));
        const cw = Math.max(0.01, Math.min(1 - cx, Number(item.crop.w) > 0 ? Number(item.crop.w) : 1));
        const ch = Math.max(0.01, Math.min(1 - cy, Number(item.crop.h) > 0 ? Number(item.crop.h) : 1));
        const maxSide = Math.max(cw, ch);
        const baseW = cw / maxSide;
        const baseH = ch / maxSide;
        const oldW = Number(item.width) || 100;
        const oldH = Number(item.height) || 100;
        const newW = oldW / baseW;
        const newH = oldH / baseH;
        const sx = Number(item.scaleX) || 1;
        const sy = Number(item.scaleY) || 1;
        const signX = sx < 0 ? -1 : 1;
        const signY = sy < 0 ? -1 : 1;
        const localShiftX = signX * ((0.5 - (cx + cw / 2)) * newW * Math.abs(sx));
        const localShiftY = signY * ((0.5 - (cy + ch / 2)) * newH * Math.abs(sy));
        const rot = Number(item.rotation) || 0;
        const cosR = Math.cos(rot), sinR = Math.sin(rot);
        const oldCx = (Number(item.x) || 0) + oldW / 2;
        const oldCy = (Number(item.y) || 0) + oldH / 2;
        const newCx = oldCx + (localShiftX * cosR - localShiftY * sinR);
        const newCy = oldCy + (localShiftX * sinR + localShiftY * cosR);
        item.width = newW;
        item.height = newH;
        item.x = newCx - newW / 2;
        item.y = newCy - newH / 2;
        delete item.crop;
    }
    delete item.maskShape;
    delete item.maskRadius;
    item._isDirty = true;
    delete item._cachedBox;
    syncCropZoomSliderFromItem(item);
    _syncCropMaskControls(item);
    syncCropToolbarPosition();
    requestUpdate();
}

export function cancelImageCrop() {
    const st = _activeCropState;
    if (st) {
        if (st.keyHandler && typeof document !== 'undefined') {
            document.removeEventListener('keydown', st.keyHandler, true);
        }
        if (st.item) {
            st.item.x = st.origX;
            st.item.y = st.origY;
            st.item.width = st.origW;
            st.item.height = st.origH;
            if (st.origCrop) {
                st.item.crop = { ...st.origCrop };
            } else {
                delete st.item.crop;
            }
            if (st.origMaskShape && st.origMaskShape !== 'rect') {
                st.item.maskShape = st.origMaskShape;
                if (st.origMaskRadius != null) st.item.maskRadius = st.origMaskRadius;
            } else {
                delete st.item.maskShape;
                delete st.item.maskRadius;
            }
            st.item._isDirty = true;
            delete st.item._cachedBox;
        }
    }
    _activeCropState = null;
    state.editingCropItem = null;
    state.isCroppingEdge = false;
    state.croppingHandle = null;
    state.hoveredCropHandle = null;
    _cropDragState = null;

    if (typeof document !== 'undefined') {
        const overlay = dom.cropOverlay || document.getElementById('crop-overlay');
        if (overlay) {
            overlay.hidden = true;
            overlay.replaceChildren();
        }
        const toolbar = dom.imageCropToolbar || document.getElementById('image-crop-toolbar');
        if (toolbar) toolbar.hidden = true;
    }
    endActiveOverlayItems();
    updateSelectionToolbar();
    requestUpdate();
}

export function applyImageCrop() {
    const st = _activeCropState;
    const item = st?.item || state.editingCropItem;
    if (!item) return;
    if (st && st.keyHandler && typeof document !== 'undefined') {
        document.removeEventListener('keydown', st.keyHandler, true);
    }
    if (item.crop) {
        const round4 = (v) => Math.round(v * 10000) / 10000;
        const cx = round4(Math.max(0, Math.min(0.99, Number(item.crop.x) || 0)));
        const cy = round4(Math.max(0, Math.min(0.99, Number(item.crop.y) || 0)));
        const cw = round4(Math.max(0.01, Math.min(1 - cx, Number(item.crop.w) || 1)));
        const ch = round4(Math.max(0.01, Math.min(1 - cy, Number(item.crop.h) || 1)));
        if (Math.abs(cx) < 0.002 && Math.abs(cy) < 0.002 && Math.abs(cw - 1) < 0.002 && Math.abs(ch - 1) < 0.002) {
            delete item.crop;
        } else {
            item.crop = { x: cx, y: cy, w: cw, h: ch };
        }
    }
    item._isDirty = true;
    delete item._cachedBox;
    _activeCropState = null;
    state.editingCropItem = null;
    state.isCroppingEdge = false;
    state.croppingHandle = null;
    state.hoveredCropHandle = null;
    _cropDragState = null;

    if (typeof document !== 'undefined') {
        const overlay = dom.cropOverlay || document.getElementById('crop-overlay');
        if (overlay) {
            overlay.hidden = true;
            overlay.replaceChildren();
        }
        const toolbar = dom.imageCropToolbar || document.getElementById('image-crop-toolbar');
        if (toolbar) toolbar.hidden = true;
    }
    endActiveOverlayItems();
    saveStateForUndo();
    syncActiveMoodboard();
    updateSelectionToolbar();
    requestUpdate();
    showToast('Image crop applied.');
}

export function openImageCropMode(item) {
    if (!item || item.type !== 'image' || item.isPinned || isShareReadOnly()) return;
    if (typeof document === 'undefined') return;
    cancelImageCrop();

    const origCrop = (item.crop && Number.isFinite(item.crop.w) && Number.isFinite(item.crop.h))
        ? {
            x: Math.max(0, Math.min(0.99, Number(item.crop.x) || 0)),
            y: Math.max(0, Math.min(0.99, Number(item.crop.y) || 0)),
            w: Math.max(0.01, Math.min(1, Number(item.crop.w))),
            h: Math.max(0.01, Math.min(1, Number(item.crop.h))),
        }
        : null;

    const keyHandler = (e) => {
        if (!state.editingCropItem && !_activeCropState) return;
        if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            applyImageCrop();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            cancelImageCrop();
        }
    };
    document.addEventListener('keydown', keyHandler, true);

    _activeCropState = {
        item,
        origX: Number(item.x) || 0,
        origY: Number(item.y) || 0,
        origW: Number(item.width) || 100,
        origH: Number(item.height) || 100,
        origCrop,
        origMaskShape: item.maskShape || null,
        origMaskRadius: item.maskRadius != null ? item.maskRadius : null,
        keyHandler,
    };
    state.editingCropItem = item;
    state.activeGizmo = null;
    closeAllStudioPanels();

    if (dom.selectionToolbar) dom.selectionToolbar.style.display = 'none';
    beginActiveOverlayItems([item]);

    const overlay = dom.cropOverlay || document.getElementById('crop-overlay');
    if (overlay) {
        overlay.hidden = true;
        overlay.replaceChildren();
    }
    const toolbar = dom.imageCropToolbar || document.getElementById('image-crop-toolbar');
    if (toolbar) toolbar.hidden = false;

    syncCropZoomSliderFromItem(item);
    _syncCropMaskControls(item);
    syncCropToolbarPosition();
    requestUpdate();
}

export function openSafeUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return;
    try {
        const parsed = new URL(rawUrl.trim(), typeof window !== 'undefined' ? window.location.href : 'https://example.com');
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            window.open(parsed.href, '_blank', 'noopener,noreferrer');
        } else {
            showToast('Blocked unsafe link protocol.', 'error');
        }
    } catch (_) {
        showToast('Invalid URL.', 'error');
    }
}

export function _realUpdateToolbarPosition() {
    if (!dom.selectionToolbar || state.selectedItems.length === 0) return;
    if (dom.selectionToolbar.style.display === 'none' && !state.activeQuickAddList && !state.activeInlineListEdit) {
        dom.selectionToolbar.style.display = 'flex';
        _toolbarSizeDirty = true;
    }
    _syncGanttLinkToolbarButton();
    _syncProSelectionToolbarButtons();
    const e = getCollectiveBoundingBox(state.selectedItems);
    const t = worldToScreen({ x: e.x + e.width / 2, y: e.y + e.height });

    const margin = 12;
    if (_toolbarSizeDirty || !_cachedToolbarSize.w || !_cachedToolbarSize.h) {
        const rect = dom.selectionToolbar.getBoundingClientRect();
        const w = rect.width || dom.selectionToolbar.offsetWidth;
        const h = rect.height || dom.selectionToolbar.offsetHeight;
        _cachedToolbarSize.w = w || 300;
        _cachedToolbarSize.h = h || 44;
        if (w > 0 && h > 0) _toolbarSizeDirty = false;
    }
    const tbWidth = _cachedToolbarSize.w;
    const tbHeight = _cachedToolbarSize.h;
    const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 800;

    let posX = t.x;
    const halfW = tbWidth / 2;
    if (tbWidth >= winW - 2 * margin) {
        posX = winW / 2;
    } else if (posX - halfW < margin) {
        posX = margin + halfW;
    } else if (posX + halfW > winW - margin) {
        posX = winW - margin - halfW;
    }

    let posY = t.y;
    if (state.selectedItems.length === 1 && state.selectedItems[0] && state.selectedItems[0].type === 'textList' && !state.selectedItems[0].isPinned && !state.activeQuickAddList) {
        posY += 36;
    }
    if (state.selectedItems.length === 1 && state.selectedItems[0] && state.selectedItems[0].type === 'genNode') {
        const genDom = document.getElementById(`gen-dom-${state.selectedItems[0].id}`);
        if (genDom) {
            const cardRect = genDom.getBoundingClientRect();
            const parentRect = dom.selectionToolbar.offsetParent
                ? dom.selectionToolbar.offsetParent.getBoundingClientRect()
                : { top: 0 };
            if (cardRect.height > 0) {
                posY = Math.max(posY, (cardRect.bottom - parentRect.top) + 4);
            }
        }
    }
    if (posY + 10 < margin) {
        posY = margin - 10;
    } else if (posY + 10 + tbHeight > winH - margin) {
        posY = winH - margin - tbHeight - 10;
    }

    const leftStr = `${posX}px`;
    const topStr = `${posY}px`;
    if (_lastToolbarPos.left !== leftStr) {
        _lastToolbarPos.left = leftStr;
        dom.selectionToolbar.style.left = leftStr;
    }
    if (_lastToolbarPos.top !== topStr) {
        _lastToolbarPos.top = topStr;
        dom.selectionToolbar.style.top = topStr;
    }
}

let _updateToolbarPositionImpl = _realUpdateToolbarPosition;

export function updateToolbarPosition(...args) {
    return _updateToolbarPositionImpl.apply(this, args);
}

export function __getUpdateToolbarPosition() {
    return _updateToolbarPositionImpl;
}

export function __setUpdateToolbarPosition(next) {
    _updateToolbarPositionImpl = typeof next === 'function' ? next : _realUpdateToolbarPosition;
}

export function editText(e) {
    if (!e) return;
    if (state.activeQuickAddList) closeTextListQuickAdd({ restoreToolbar: false, commitTitle: true });
    if (state.activeInlineListEdit) finishTextListInlineEdit(false);
    if (e.type === 'text') {
        state.currentlyEditingText = e;
        e.isHidden = true;
        const resolved = (e.ganttLink && typeof e.ganttLink === 'object') ? _resolveGanttLinkDisplay(e) : null;
        const rawTitle = resolved ? resolved.title : e.title;
        if (dom.noteTitleInput) dom.noteTitleInput.value = _coerceNoteStr(rawTitle);
        const rawBody = resolved ? resolved.text : e.text;
        const safeBody = _coerceNoteStr(rawBody);
        if (dom.noteBodyInput) dom.noteBodyInput.value = safeBody === 'Write your note here...' ? '' : safeBody;
        if (dom.noteEditorOverlay) {
            openModal(dom.noteEditorOverlay, {
                initialFocus: dom.noteTitleInput || null,
                onCancel: () => cancelNoteEditing(),
            });
        }
        if (dom.noteBodyInput) {
            dom.noteBodyInput.style.height = 'auto';
            setTimeout(() => {
                if (!dom.noteBodyInput) return;
                dom.noteBodyInput.style.height = dom.noteBodyInput.scrollHeight + 'px';
                dom.noteBodyInput.focus();
                dom.noteBodyInput.setSelectionRange(dom.noteBodyInput.value.length, dom.noteBodyInput.value.length);
            }, 10);
        }
        if (dom.noteTitleInput) dom.noteTitleInput.focus();
        return;
    }
    if (e.type === 'frame') {
        state.currentlyEditingText = e;
        const pos = worldToScreen({ x: e.x, y: e.y });
        const zoom = state.cameraZoom || 1;
        const color = (typeof e.color === 'string' && e.color) ? e.color : (state.accentColor || '#D4A359');
        const textColor = getDarkMineralInk(color);
        const editorW = Math.max(140, Math.min(Math.abs((e.width || 300) * zoom), 360));
        if (dom.textEditor) {
            Object.assign(dom.textEditor.style, {
                display: 'block',
                left: `${pos.x}px`,
                top: `${pos.y}px`,
                width: `${editorW}px`,
                height: '24px',
                transform: `rotate(${e.rotation || 0}rad)`,
                transformOrigin: 'top left',
                color: textColor,
                backgroundColor: color,
                borderRadius: '0px',
                padding: '3px 8px',
                fontSize: '12px',
                fontFamily: "'Plus Jakarta Sans', sans-serif",
                textAlign: 'left',
                fontWeight: '700',
                fontStyle: 'normal',
                lineHeight: '1.4',
            });
            dom.textEditor.placeholder = 'Frame title...';
            dom.textEditor.value = e.title == null ? '' : String(e.title);
            dom.textEditor.focus();
            dom.textEditor.select();
        }
        state.selectedItems = [];
        updateSelectionToolbar();
        updateLeftBarState();
        requestUpdate();
        return;
    }
    if (e.type === 'box' || e.type === 'circle') {
        state.currentlyEditingText = e;
        state.hoveredFlowNode = null;
        state.isPointerOnFlowOverlay = false;
        syncFlowNodeOverlay();
        const center = worldToScreen({ x: e.x + e.width / 2, y: e.y + e.height / 2 });
        const zoom = state.cameraZoom || 1;
        const widthFactor = e.shape === 'diamond' ? 0.68 : (e.type === 'circle' ? 0.76 : 0.86);
        const editorW = Math.max(96, Math.abs(e.width * zoom) * widthFactor);
        const isFilled = !e.style || e.style === 'fill';
        const textColor = isFilled
            ? getDarkMineralInk(e.color || state.accentColor)
            : getDarkMineralInk(state.canvasBackgroundColor);
        if (dom.textEditor) {
            Object.assign(dom.textEditor.style, {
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
                lineHeight: '1.3',
            });
            dom.textEditor.placeholder = 'Label...';
            dom.textEditor.value = e.text == null ? '' : String(e.text);
            dom.textEditor.focus();
            dom.textEditor.select();
            autoResizeTextEditor();
        }
        state.selectedItems = [];
        updateSelectionToolbar();
        updateLeftBarState();
        requestUpdate();
        return;
    }

    state.currentlyEditingText = e;
    e.isHidden = true;
    const zoom = state.cameraZoom || 1;
    const safeX = Number.isFinite(Number(e.x)) ? Number(e.x) : 0;
    const safeY = Number.isFinite(Number(e.y)) ? Number(e.y) : 0;
    const safeW = Number.isFinite(Number(e.width)) ? Number(e.width) : 0;
    const safeRot = (typeof e.rotation !== 'boolean' && Number.isFinite(Number(e.rotation))) ? Number(e.rotation) : 0;
    const rawFs = (typeof e.fontSize !== 'boolean') ? Number(e.fontSize) : NaN;
    const safeFs = (Number.isFinite(rawFs) && rawFs > 0) ? rawFs : 16;
    const safeColor = (typeof e.color === 'string' && e.color) ? e.color : state.accentColor;
    const t = worldToScreen({ x: safeX, y: safeY }), o = Math.max(Math.abs(safeW * zoom), 150);
    if (dom.textEditor) {
        Object.assign(dom.textEditor.style, {
            display: 'block',
            left: `${t.x}px`,
            top: `${t.y}px`,
            width: `${o}px`,
            height: 'auto',
            transform: `rotate(${safeRot}rad)`,
            transformOrigin: 'top left',
            color: e.type === 'comment' ? (getLuminance(safeColor) > 0.5 ? '#111' : '#fff') : safeColor,
            backgroundColor: e.type === 'comment' ? safeColor : hexToRgba(safeColor, 0.1),
            borderRadius: '0px',
            padding: e.type === 'comment' ? '8px 15px' : '0px',
            paddingLeft: e.type === 'comment' && e.icon && e.icon !== 'none' ? `${safeFs * 1.2 * zoom + 20}px` : (e.type === 'comment' ? '15px' : '0px'),
            fontSize: `${safeFs * zoom}px`,
            fontFamily: (typeof e.fontFamily === 'string' && e.fontFamily) ? e.fontFamily : 'Nunito',
            textAlign: (typeof e.textAlign === 'string' && e.textAlign) ? e.textAlign : 'center',
            fontWeight: (typeof e.fontWeight === 'string' && e.fontWeight) ? e.fontWeight : 'bold',
            fontStyle: (typeof e.fontStyle === 'string' && e.fontStyle) ? e.fontStyle : 'normal',
            lineHeight: e.type === 'comment' ? '1.4' : 'normal',
        });
        const rawEditVal = e.text == null ? '' : String(e.text);
        dom.textEditor.value = rawEditVal === 'Type...' || rawEditVal === 'Note...' ? '' : rawEditVal;
        dom.textEditor.focus();
        autoResizeTextEditor();
    }
    state.selectedItems = [];
    updateSelectionToolbar();
    updateToolbarPosition();
    updateLeftBarState();
}

export function cancelNoteEditing() {
    const shouldClose = Boolean(dom.noteEditorOverlay && isModalOpen(dom.noteEditorOverlay));
    if (state.currentlyEditingText) {
        const editing = state.currentlyEditingText;
        state.currentlyEditingText = null;
        editing.isHidden = false;
        if (_coerceNoteStr(editing.text).trim() === '' && _coerceNoteStr(editing.title).trim() === '') {
            state.items = state.items.filter((i) => i.id !== editing.id);
        }
    }
    if (shouldClose) {
        closeModal(dom.noteEditorOverlay, 'cancel');
    }
    if (dom.noteTitleInput && typeof document !== 'undefined' && document.activeElement === dom.noteTitleInput) dom.noteTitleInput.blur();
    if (dom.noteBodyInput && typeof document !== 'undefined' && document.activeElement === dom.noteBodyInput) dom.noteBodyInput.blur();
    requestUpdate();
}

export function finishNoteEditing() {
    const editing = state.currentlyEditingText;
    if (editing) {
        editing.title = dom.noteTitleInput ? dom.noteTitleInput.value.trim() : '';
        editing.text = (dom.noteBodyInput ? dom.noteBodyInput.value.trim() : '') || 'No content';
        editing.isHidden = false;

        updateNoteDimensions(editing);

        state.currentlyEditingText = null;
        saveStateForUndo();
        state.selectedItems = [editing];
    }
    if (dom.noteEditorOverlay) {
        closeModal(dom.noteEditorOverlay, 'confirm');
    }
    updateSelectionToolbar();
    if (dom.noteTitleInput && typeof document !== 'undefined' && document.activeElement === dom.noteTitleInput) dom.noteTitleInput.blur();
    if (dom.noteBodyInput && typeof document !== 'undefined' && document.activeElement === dom.noteBodyInput) dom.noteBodyInput.blur();
    requestUpdate();
}

export function updateNoteDimensions(item) {
    if (!item || item.type !== 'text') return;
    normalizeTextNoteDimensions(item, { preserveLargerHeight: false, padding: 50 });
}

export function finishEditingText() {
    if (finishingTextEdit) return;
    finishingTextEdit = true;
    try {
        if (state.currentlyEditingText) {
            if (state.currentlyEditingText.type === 'text') {
                finishNoteEditing();
                return;
            }
            const e = state.currentlyEditingText;
            const rawVal = dom.textEditor ? dom.textEditor.value : '';
            if (e.type === 'frame') {
                const nextTitle = rawVal.replace(/\r?\n/g, ' ').trim();
                e.title = nextTitle || 'Frame';
                e._isDirty = true;
                delete e._cachedBox;
                callHook('syncLayersPanelIfOpen');
            } else if (e.type === 'box' || e.type === 'circle') {
                e.text = rawVal.trim();
            } else {
                e.text = rawVal.trim() || (e.type === 'comment' ? 'Note...' : 'Type...');
            }
            if (e.type === 'comment') {
                updateCommentDimensions(e);
            } else if (e.type === 'textList') {
                const lines = rawVal.split('\n');
                const listItems = [];
                let title = '';
                const oldItems = Array.isArray(state.currentlyEditingText.items) ? state.currentlyEditingText.items : [];
                lines.forEach((line, idx) => {
                    if (idx === 0 && line.startsWith('# ')) {
                        title = line.substring(2).trim();
                    } else if (line.trim() !== '') {
                        const indentMatch = line.match(/^(-+)/);
                        const indentStr = indentMatch ? indentMatch[0] : '';
                        const indent = indentStr.length;
                        const text = line.substring(indentStr.length).trim();
                        const oldItem = oldItems.find((oi) => oi && typeof oi === 'object' && String(oi.text ?? '') === text);
                        listItems.push({ text: text, completed: oldItem ? Boolean(oldItem.completed) : false, indent: indent });
                    }
                });
                if (listItems.length === 0 && !title) listItems.push({ text: 'Item 1', completed: false, indent: 0 });
                state.currentlyEditingText.items = listItems;
                state.currentlyEditingText.title = title;
                updateTextListDimensions(state.currentlyEditingText);
            } else if (e.type !== 'box' && e.type !== 'circle' && e.type !== 'frame') {
                const ctx = _ctx2d();
                const zoom = state.cameraZoom || 1;
                const t = e.fontStyle || 'normal', o = e.fontWeight || 'bold', a = e.fontFamily || 'Nunito';
                if (ctx) {
                    ctx.font = `${t} ${o} ${e.fontSize}px '${a}', sans-serif`;
                    const i = rawVal.split('\n');
                    let r = 0;
                    i.forEach((line) => { const measured = ctx.measureText(line); if (measured.width > r) r = measured.width; });
                    e.width = r + 20;
                }
                if (dom.textEditor) e.height = dom.textEditor.scrollHeight / zoom;
            }
            state.currentlyEditingText.isHidden = false;
            state.selectedItems = [state.currentlyEditingText];
            saveStateForUndo();
            state.currentlyEditingText = null;
        }
        if (dom.textEditor) {
            dom.textEditor.style.display = 'none';
            dom.textEditor.style.padding = '0';
            dom.textEditor.style.lineHeight = 'normal';
            dom.textEditor.style.transform = '';
            dom.textEditor.style.transformOrigin = 'top left';
            dom.textEditor.placeholder = '';
            if (typeof document !== 'undefined' && document.activeElement === dom.textEditor) dom.textEditor.blur();
        }
        updateSelectionToolbar();
    } finally {
        if (state.currentlyEditingText && state.currentlyEditingText.type !== 'text') {
            state.currentlyEditingText.isHidden = false;
            state.currentlyEditingText = null;
            if (dom.textEditor) dom.textEditor.style.display = 'none';
        }
        finishingTextEdit = false;
    }
}

export function autoResizeTextEditor() {
    if (!dom.textEditor) return;
    dom.textEditor.style.height = 'auto';
    dom.textEditor.style.height = dom.textEditor.scrollHeight + 'px';
}

export function applyNoteFormat(fmt) {
    if (!dom.noteBodyInput) return;
    const start = dom.noteBodyInput.selectionStart;
    const end = dom.noteBodyInput.selectionEnd;
    const text = dom.noteBodyInput.value;
    const selectedText = text.substring(start, end);
    let replacement = '';

    switch (fmt) {
        case 'bold': replacement = `**${selectedText || 'text'}**`; break;
        case 'italic': replacement = `*${selectedText || 'text'}*`; break;
        case 'h1': replacement = `\n# ${selectedText || 'Heading 1'}`; break;
        case 'h2': replacement = `\n## ${selectedText || 'Heading 2'}`; break;
        case 'bullet': replacement = `\n- ${selectedText || 'Item'}`; break;
        case 'code': replacement = `\`${selectedText || 'code'}\``; break;
    }

    dom.noteBodyInput.value = text.substring(0, start) + replacement + text.substring(end);
    dom.noteBodyInput.focus();
    dom.noteBodyInput.setSelectionRange(start + replacement.length, start + replacement.length);
}

// ── Touch Gestures ──────────────────────────────────────────────────────────

export function getPinchDistance(e) {
    const t = e.touches[0], o = e.touches[1];
    return Math.hypot(t.clientX - o.clientX, t.clientY - o.clientY);
}

export function getPinchCenter(e) {
    const t = e.touches[0], o = e.touches[1];
    return { x: (t.clientX + o.clientX) / 2, y: (t.clientY + o.clientY) / 2 };
}

export function normalizeTouchEvent(e) {
    let t;
    if (e.touches && e.touches.length > 0) { t = e.touches[0]; }
    else if (e.changedTouches && e.changedTouches.length > 0) { t = e.changedTouches[0]; }
    else { return { clientX: 0, clientY: 0, button: 0, target: e.target, isTouch: true }; }
    return { clientX: t.clientX, clientY: t.clientY, button: 0, target: e.target, isTouch: true };
}

export function onTouchStart(e) {
    if (e.preventDefault) e.preventDefault();
    clearTimeout(longPressTimer);
    if (isShareReadOnly()) {
        if (e.touches.length === 1 && !isPinching) {
            const ne = normalizeTouchEvent(e);
            if (typeof window !== 'undefined') window.__shareTouchStart = { x: ne.clientX, y: ne.clientY, moved: false };
            beginCanvasPan(ne);
            return;
        }
        if (e.touches.length === 2) {
            if (typeof window !== 'undefined') window.__shareTouchStart = null;
            endCanvasPan();
            isPinching = true;
            state.isPinching = true;
            initialPinchDistance = getPinchDistance(e);
            lastPinchCenter = getPinchCenter(e);
            initialCameraZoomOnPinch = state.cameraZoom;
        }
        return;
    }
    if (e.touches.length === 1 && !isPinching) {
        state.lastInputWasTouch = true;
        const ne = normalizeTouchEvent(e);
        const currentTime = Date.now();
        const tapLength = currentTime - state.lastTap;
        const nearLastTap = !!(lastTapPos && Math.hypot(ne.clientX - lastTapPos.x, ne.clientY - lastTapPos.y) <= 36);
        if (tapLength < 300 && tapLength > 0 && nearLastTap) {
            state.touchGridTapCandidate = null;
            state.touchMoveStartScreen = null;
            onDoubleClick(ne);
            state.lastTap = 0;
            lastTapPos = null;
            return;
        }
        state.lastTap = currentTime;
        lastTapPos = { x: ne.clientX, y: ne.clientY };
        state.touchMoveStartScreen = { x: ne.clientX, y: ne.clientY, moved: false };
        longPressTimer = setTimeout(() => {
            state.lastTap = 0;
            lastTapPos = null;
            const contextEvent = { preventDefault: () => {}, ...normalizeTouchEvent(e) };
            onContextMenu(contextEvent);
            if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(50);
        }, 750);
        onMouseMove(ne);
        if (!state.currentTool && !state.activeGizmo && !state.isConnectionMode && !state.currentlyEditingText && !state.hoveredPort) {
            const worldPos = screenToWorld(getEventLocation(ne));
            const hitItem = getItemAtPosition(worldPos);
            if (hitItem && hitItem.type === 'grid') {
                const hitCell = getGridCellAtPosition(hitItem, worldPos);
                state.touchGridTapCandidate = hitCell ? { ...hitCell, startX: ne.clientX, startY: ne.clientY, moved: false } : null;
            } else {
                state.touchGridTapCandidate = null;
            }
        } else {
            state.touchGridTapCandidate = null;
        }
        onMouseDown(ne);
        if (state.isTransforming || state.isTransformingArrow || state.isCroppingEdge) {
            clearTimeout(longPressTimer);
        }
    } else if (e.touches.length === 2) {
        state.lastTap = 0;
        lastTapPos = null;
        state.touchGridTapCandidate = null;
        state.touchMoveStartScreen = null;
        clearGridCellHover();
        syncGridCellOverlay();
        state.isDrawing = false;
        state.isMovingItems = false;
        state.isTransforming = false;
        state.transformingGizmo = null;
        state.transformTelemetry = null;
        state.isTransformingArrow = false;
        state.isSelectingBox = false;
        endActiveOverlayItems();
        isPinching = true;
        state.isPinching = true;
        initialPinchDistance = getPinchDistance(e);
        lastPinchCenter = getPinchCenter(e);
        initialCameraZoomOnPinch = state.cameraZoom;
    }
}

export function onTouchMove(e) {
    if (e.preventDefault) e.preventDefault();
    clearTimeout(longPressTimer);
    if (isShareReadOnly()) {
        if (e.touches.length === 1 && !isPinching) {
            const ne = normalizeTouchEvent(e);
            if (typeof window !== 'undefined' && window.__shareTouchStart && Math.hypot(ne.clientX - window.__shareTouchStart.x, ne.clientY - window.__shareTouchStart.y) >= 6) {
                window.__shareTouchStart.moved = true;
            }
            applyCanvasPan(ne);
            return;
        }
        if (e.touches.length === 2 && isPinching) {
            markCanvasNavigating();
            const center = getPinchCenter(e);
            const deltaX = center.x - lastPinchCenter.x;
            const deltaY = center.y - lastPinchCenter.y;
            state.cameraOffset.x += deltaX / (state.cameraZoom || 1);
            state.cameraOffset.y += deltaY / (state.cameraZoom || 1);
            const dist = getPinchDistance(e);
            const zoomFactor = dist / (initialPinchDistance || 1);
            const newZoom = initialCameraZoomOnPinch * zoomFactor;
            const worldPosBeforeZoom = screenToWorld(center);
            const floor = Math.min(0.1, state.cameraZoom || 0.1);
            state.cameraZoom = Math.max(floor, Math.min(5, newZoom));
            const worldPosAfterZoom = screenToWorld(center);
            state.cameraOffset.x += worldPosAfterZoom.x - worldPosBeforeZoom.x;
            state.cameraOffset.y += worldPosAfterZoom.y - worldPosBeforeZoom.y;
            lastPinchCenter = center;
            requestUpdate();
        }
        return;
    }
    if (e.touches.length === 1 && !isPinching) {
        const ne = normalizeTouchEvent(e);
        if (state.touchMoveStartScreen && Math.hypot(ne.clientX - state.touchMoveStartScreen.x, ne.clientY - state.touchMoveStartScreen.y) > 8) {
            state.touchMoveStartScreen.moved = true;
            state.lastTap = 0;
            lastTapPos = null;
            if (state.touchGridTapCandidate) state.touchGridTapCandidate.moved = true;
        }
        if (state.isMovingItems && state.touchMoveStartScreen && !state.touchMoveStartScreen.moved) {
            return;
        }
        onMouseMove(ne);
    } else if (e.touches.length === 2 && isPinching) {
        markCanvasNavigating();
        const center = getPinchCenter(e);
        const deltaX = center.x - lastPinchCenter.x;
        const deltaY = center.y - lastPinchCenter.y;
        state.cameraOffset.x += deltaX / (state.cameraZoom || 1);
        state.cameraOffset.y += deltaY / (state.cameraZoom || 1);
        const dist = getPinchDistance(e);
        const zoomFactor = dist / (initialPinchDistance || 1);
        const newZoom = initialCameraZoomOnPinch * zoomFactor;
        const worldPosBeforeZoom = screenToWorld(center);
        const floor = Math.min(0.1, state.cameraZoom || 0.1);
        state.cameraZoom = Math.max(floor, Math.min(5, newZoom));
        const worldPosAfterZoom = screenToWorld(center);
        state.cameraOffset.x += worldPosAfterZoom.x - worldPosBeforeZoom.x;
        state.cameraOffset.y += worldPosAfterZoom.y - worldPosBeforeZoom.y;
        lastPinchCenter = center;
        requestUpdate();
    }
}

export function onTouchEnd(e) {
    if (e.preventDefault) e.preventDefault();
    clearTimeout(longPressTimer);
    if (isShareReadOnly()) {
        if (e.touches.length < 2) { isPinching = false; state.isPinching = false; initialPinchDistance = null; lastPinchCenter = null; }
        if (e.touches.length === 0) {
            const startInfo = typeof window !== 'undefined' ? window.__shareTouchStart : null;
            if (typeof window !== 'undefined') window.__shareTouchStart = null;
            endCanvasPan();
            if (startInfo && !startInfo.moved) {
                const ne = normalizeTouchEvent(e);
                const worldPos = screenToWorld(getEventLocation(ne));
                const hit = getItemAtPosition(worldPos);
                if (hit && hit.type === 'link' && hit.url) {
                    openSafeUrl(hit.url);
                } else if (hit && hit.type === 'video' && hit.video) {
                    toggleVideoPlayPause(hit);
                }
            }
        }
        return;
    }
    if (e.touches.length < 2) { isPinching = false; state.isPinching = false; initialPinchDistance = null; lastPinchCenter = null; }
    if (e.touches.length === 0) {
        const ne = normalizeTouchEvent(e);
        const tapCandidate = state.touchGridTapCandidate;
        state.touchGridTapCandidate = null;
        state.touchMoveStartScreen = null;
        onMouseUp(ne);
        if (tapCandidate && !tapCandidate.moved && !state.activeGizmo && !state.currentTool &&
            !state.isConnectionMode && !state.currentlyEditingText &&
            (!dom.contextMenu || dom.contextMenu.style.display !== 'block') &&
            state.items.includes(tapCandidate.item)) {
            const freshHit = getGridCellAtPosition(tapCandidate.item, screenToWorld(getEventLocation(ne))) || tapCandidate;
            state.hoveredGridCell = freshHit;
            state.isTouchGridCellActive = true;
            syncGridCellOverlay();
            requestUpdate();
        }
    }
}

// ── Link Modal & TextList/Counter Hit Testing ───────────────────────────────

function _getLinkModalErrorEl() {
    if (typeof document === 'undefined') return null;
    let errEl = document.getElementById('link-url-error');
    if (!errEl && dom.linkUrlInput && dom.linkUrlInput.parentElement) {
        errEl = document.createElement('div');
        errEl.id = 'link-url-error';
        errEl.className = 'input-modal-error';
        errEl.setAttribute('role', 'alert');
        errEl.hidden = true;
        dom.linkUrlInput.parentElement.appendChild(errEl);
    }
    return errEl;
}

function _setLinkModalError(message) {
    const errEl = _getLinkModalErrorEl();
    if (!errEl) return;
    if (message) {
        errEl.textContent = message;
        errEl.hidden = false;
        if (dom.linkUrlInput) {
            dom.linkUrlInput.setAttribute('aria-invalid', 'true');
            dom.linkUrlInput.setAttribute('aria-describedby', 'link-url-error');
        }
    } else {
        errEl.textContent = '';
        errEl.hidden = true;
        if (dom.linkUrlInput) {
            dom.linkUrlInput.removeAttribute('aria-invalid');
            dom.linkUrlInput.removeAttribute('aria-describedby');
        }
    }
}

export function validateAndNormalizeLinkUrl(rawInput) {
    const raw = String(rawInput || '').trim();
    if (!raw) return { ok: false, error: 'Please enter a URL.' };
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

export function showLinkInputModal(x, y, existingItem = null) {
    activeLinkEdit = existingItem ? { item: existingItem } : { x, y };
    if (dom.inputModalTitle) dom.inputModalTitle.textContent = existingItem ? 'Edit Link' : 'Add Link';
    if (dom.linkUrlInput) dom.linkUrlInput.value = existingItem ? existingItem.url : '';
    if (dom.linkTitleInput) dom.linkTitleInput.value = existingItem ? existingItem.title : '';
    _setLinkModalError('');
    if (dom.inputModalOverlay) {
        openModal(dom.inputModalOverlay, {
            initialFocus: dom.linkUrlInput || null,
            onCancel: () => hideLinkInputModal(),
        });
    }
}

export function hideLinkInputModal() {
    if (!activeLinkEdit && (!dom.inputModalOverlay || !isModalOpen(dom.inputModalOverlay))) return;
    const shouldClose = Boolean(dom.inputModalOverlay && isModalOpen(dom.inputModalOverlay));
    _setLinkModalError('');
    activeLinkEdit = null;
    if (shouldClose) closeModal(dom.inputModalOverlay, 'cancel');
}

export function submitLinkInputModal() {
    if (!activeLinkEdit) return;
    const validation = validateAndNormalizeLinkUrl(dom.linkUrlInput ? dom.linkUrlInput.value : '');
    if (!validation.ok) {
        _setLinkModalError(validation.error);
        if (dom.linkUrlInput) dom.linkUrlInput.focus();
        return;
    }
    _setLinkModalError('');
    const url = validation.url;

    let title = dom.linkTitleInput ? dom.linkTitleInput.value.trim() : '';
    if (!title) {
        try {
            title = new URL(url).hostname.replace('www.', '');
        } catch (_) {
            title = 'Link';
        }
    }

    if (activeLinkEdit.item) {
        activeLinkEdit.item.url = url;
        activeLinkEdit.item.title = title;
        activeLinkEdit.item.iconImage = null;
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
            color: state.accentColor,
        };
        addItemToLayeredItems(newItem);
        state.selectedItems = [newItem];
        bringSelectedToFront();
        saveStateForUndo();
    }
    activeLinkEdit = null;
    if (dom.inputModalOverlay) {
        closeModal(dom.inputModalOverlay, 'confirm');
    }
    setCurrentTool(null);
}

export function worldToLocalTextList(item, worldPos) {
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

export function getCheckboxHitIndex(item, worldPos) {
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

export function getDeleteHitIndex(item, worldPos) {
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

export function getHandleHitIndex(item, worldPos) {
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

export function getListRowIndexAtY(item, worldPos, { clamp = false } = {}) {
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

export function getListTitleHit(item, worldPos) {
    if (!item || item.type !== 'textList' || !item.title) return false;
    const { localX, localY } = worldToLocalTextList(item, worldPos);
    const L = getTextListLayout(item);
    return localX >= 0 && localX <= item.width && localY >= L.padding - 6 && localY <= L.itemsStartY - 2;
}

export function getTextListHoverControl(item, worldPos) {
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

export function getCounterButtonHit(item, worldPos) {
    if (!item || item.type !== 'counter') return 0;
    const dx = worldPos.x - (item.x + item.width / 2);
    const dy = worldPos.y - (item.y + item.height / 2);
    const cos = Math.cos(-(item.rotation || 0));
    const sin = Math.sin(-(item.rotation || 0));
    const localX = dx * cos - dy * sin;

    const thirdW = item.width / 3;
    if (localX < -thirdW / 2) return -1;
    if (localX > thirdW / 2) return 1;
    return 0;
}

// ── Flyout Positioning & GenNode/Comfy Helpers ──────────────────────────────

function _syncGroupAriaExpanded(group) {
    if (!group) return;
    const trigger = group.querySelector(':scope > .tool-button') || group.querySelector('.tool-button');
    if (trigger && trigger.hasAttribute('aria-haspopup')) {
        const isOpen = (group.classList.contains('flyout-open') || group.classList.contains('flyout-hover-open'))
            && !group.classList.contains('flyout-dismissed');
        trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    }
}

function _closeToolGroup(group, { keepClickOpen = false, dismissHover = false } = {}) {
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
    _syncGroupAriaExpanded(group);
}

export function closeAllToolGroupFlyouts(exceptGroup = null, opts = {}) {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('#left-bar .tool-group').forEach((g) => {
        if (g !== exceptGroup) _closeToolGroup(g, opts);
    });
}

export const _closeAllToolGroupFlyouts = closeAllToolGroupFlyouts;

export function positionToolGroupFlyout(group) {
    if (!group || typeof document === 'undefined' || typeof window === 'undefined') return;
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

export function startMovingGenNode(node, e) {
    if (!node) return;
    if (e && e.pointerType === 'mouse' && e.button !== 0) return;
    if (!state.selectedItems.includes(node)) {
        if (e && e.shiftKey) {
            state.selectedItems.push(node);
        } else {
            state.selectedItems = [node];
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
    state.isMovingItems = true;
    _lastMoveSnap = null;
    _preMoveAutoLayoutFrameIds = _collectEnclosingAutoLayoutFrameIds(state.selectedItems);
    state.moveStart.x = worldPos.x;
    state.moveStart.y = worldPos.y;
    state.selectedItems.forEach((si) => {
        if (!si.isPinned) {
            Object.defineProperty(si, '_origBox', { value: getItemBoundingBox(si), enumerable: false, configurable: true });
        }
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
    beginActiveOverlayItems(state.selectedItems);
    updateSelectionToolbar();
    updateLeftBarState();
    requestUpdate();

    if (_activeGenNodeDragCleanup) _activeGenNodeDragCleanup();
    const activePointerId = (e && typeof e.pointerId === 'number') ? e.pointerId : null;
    const captureEl = (e && e.currentTarget && typeof e.currentTarget.setPointerCapture === 'function')
        ? e.currentTarget
        : ((e && e.target && typeof e.target.setPointerCapture === 'function') ? e.target : null);
    if (captureEl && activePointerId !== null) {
        try { captureEl.setPointerCapture(activePointerId); } catch (_) { /* synthetic event */ }
    }
    const onGenPointerMove = (ev) => {
        if (activePointerId !== null && ev && typeof ev.pointerId === 'number' && ev.pointerId !== activePointerId) return;
        if (state.isMovingItems) onMouseMove(ev);
    };
    const cleanupGenListeners = () => {
        if (typeof window !== 'undefined') {
            window.removeEventListener('pointermove', onGenPointerMove);
            window.removeEventListener('pointerup', onGenPointerUp);
            window.removeEventListener('pointercancel', onGenPointerUp);
            window.removeEventListener('blur', onGenBlur);
        }
        if (captureEl && activePointerId !== null && typeof captureEl.releasePointerCapture === 'function') {
            try { captureEl.releasePointerCapture(activePointerId); } catch (_) { /* already released */ }
        }
        if (_activeGenNodeDragCleanup === cleanupGenListeners) _activeGenNodeDragCleanup = null;
    };
    const onGenPointerUp = (ev) => {
        if (ev && (ev.type === 'pointerup' || ev.type === 'pointercancel')) {
            if (activePointerId !== null && typeof ev.pointerId === 'number' && ev.pointerId !== activePointerId && ev.pointerId !== 0) {
                return;
            }
        }
        cleanupGenListeners();
        if (state.isMovingItems) onMouseUp(ev || { button: 0, type: 'pointercancel', buttons: 0 });
    };
    const onGenBlur = () => {
        cleanupGenListeners();
        if (state.isMovingItems) onMouseUp({ button: 0, type: 'pointercancel', buttons: 0 });
    };
    _activeGenNodeDragCleanup = cleanupGenListeners;
    if (typeof window !== 'undefined') {
        window.addEventListener('pointermove', onGenPointerMove);
        window.addEventListener('pointerup', onGenPointerUp);
        window.addEventListener('pointercancel', onGenPointerUp);
        window.addEventListener('blur', onGenBlur);
    }
}

export function openComfySettings() {
    if (typeof window !== 'undefined' && window.MoodComfy && typeof window.MoodComfy.openSettingsDialog === 'function') {
        window.MoodComfy.openSettingsDialog();
    } else if (typeof document !== 'undefined') {
        const dialog = document.getElementById('comfy-settings-dialog');
        if (dialog && typeof dialog.showModal === 'function') dialog.showModal();
    }
}

// ── Listener Registration ───────────────────────────────────────────────────

export function setupCanvasInteractListeners() {
    setupCanvasCoreListeners();
    setupCanvasExportListeners();

    if (_interactListenersBound || typeof document === 'undefined') return;
    _interactListenersBound = true;

    const canvas = _canvasEl();

    if (dom.imageCaptionInput) {
        let captionEditOpen = false;
        dom.imageCaptionInput.addEventListener('focus', () => {
            captionEditOpen = false;
        });
        dom.imageCaptionInput.addEventListener('input', () => {
            if (state.selectedItems.length !== 1 || state.selectedItems[0].type !== 'image') return;
            if (!captionEditOpen) {
                saveStateForUndo();
                captionEditOpen = true;
            }
            state.selectedItems[0].caption = dom.imageCaptionInput.value;
            state.selectedItems[0]._isDirty = true;
            markBoardDirty(state.activeProjectId);
            scheduleAutoSave();
            requestUpdate();
        });
        dom.imageCaptionInput.addEventListener('change', () => {
            if (state.selectedItems.length !== 1 || state.selectedItems[0].type !== 'image') return;
            saveStateForUndo();
            captionEditOpen = false;
        });
    }

    if (dom.frameTitleInput) {
        let frameTitleEditOpen = false;
        dom.frameTitleInput.addEventListener('focus', () => {
            frameTitleEditOpen = false;
        });
        dom.frameTitleInput.addEventListener('input', () => {
            if (state.selectedItems.length !== 1 || state.selectedItems[0].type !== 'frame') return;
            const frame = state.selectedItems[0];
            if (frame.isPinned) return;
            if (!frameTitleEditOpen) {
                saveStateForUndo();
                frameTitleEditOpen = true;
            }
            frame.title = dom.frameTitleInput.value;
            frame._isDirty = true;
            delete frame._cachedBox;
            markBoardDirty(state.activeProjectId);
            callHook('syncLayersPanelIfOpen');
            scheduleAutoSave();
            requestUpdate();
        });
        dom.frameTitleInput.addEventListener('change', () => {
            if (state.selectedItems.length !== 1 || state.selectedItems[0].type !== 'frame') return;
            const frame = state.selectedItems[0];
            if (frame.isPinned) return;
            frame.title = dom.frameTitleInput.value.trim() || 'Frame';
            dom.frameTitleInput.value = frame.title;
            frame._isDirty = true;
            delete frame._cachedBox;
            saveStateForUndo();
            callHook('syncLayersPanelIfOpen');
            requestUpdate();
            frameTitleEditOpen = false;
        });
        dom.frameTitleInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                dom.frameTitleInput.blur();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                dom.frameTitleInput.blur();
            }
        });
    }

    const addMoodtoneBtn = document.getElementById('add-moodtone-btn');
    if (addMoodtoneBtn) {
        addMoodtoneBtn.addEventListener('click', () => {
            if (typeof window !== 'undefined' && window.MoodtoneNodeManager) {
                window.MoodtoneNodeManager.createAtCenter();
            }
        });
    }

    if (typeof window !== 'undefined') {
        window.getCurrentTool = () => state.currentTool;
    }
    LaserManager.setDirtyCallback('canvas', requestOverlayUpdate);

    if (canvas) {
        canvas.addEventListener('mousedown', onMouseDown);
        canvas.addEventListener('mouseup', onMouseUp);
        canvas.addEventListener('mouseleave', clearHoverStates);
        canvas.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
        canvas.addEventListener('mousemove', onMouseMove);
        canvas.addEventListener('pointerdown', (e) => {
            if (e.button !== 1) return;
            e.preventDefault();
            state.pointerHeld = true;
            try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* already released */ }
            beginCanvasPan(e);
        }, true);
        canvas.addEventListener('pointermove', (e) => {
            if (state.isLaserDrawing) {
                const coalesced = (typeof e.getCoalescedEvents === 'function') ? e.getCoalescedEvents() : null;
                const events = (coalesced && coalesced.length > 0) ? coalesced : [e];
                const zoom = state.cameraZoom || 1;
                let added = false;
                for (let i = 0; i < events.length; i++) {
                    const loc = getEventLocation(events[i]);
                    if (!loc) continue;
                    const wp = screenToWorld(loc);
                    if (LaserManager.appendPoint('canvas', wp, zoom)) added = true;
                }
                if (added) requestOverlayUpdate();
                return;
            }
            if (state.isDrawing && state.selectedItems.length === 1 && state.selectedItems[0]?.type === 'stroke') {
                const item = state.selectedItems[0];
                const coalesced = (typeof e.getCoalescedEvents === 'function') ? e.getCoalescedEvents() : null;
                const events = (coalesced && coalesced.length > 0) ? coalesced : [e];
                const frameNow = _nowMs();
                const stepMs = 16 / Math.max(1, events.length);
                let added = false;
                for (let i = 0; i < events.length; i++) {
                    const ce = events[i];
                    const loc = getEventLocation(ce);
                    if (!loc) continue;
                    const wp = screenToWorld(loc);
                    const p = (Number.isFinite(ce.pressure) && ce.pressure > 0) ? ce.pressure : 0.5;
                    const ts = frameNow - (events.length - 1 - i) * stepMs;
                    if (_appendCalligraphicStrokePoint(item, wp, ts, p, Boolean(e.shiftKey || ce.shiftKey))) {
                        added = true;
                    }
                }
                if (added) requestOverlayUpdate();
                return;
            }
            if (!state.isDragging || (e.buttons & 4) === 0) return;
            applyCanvasPan(e);
        });
        canvas.addEventListener('pointerup', (e) => {
            if (e.button !== 1) return;
            e.preventDefault();
            endCanvasPan();
            setPointerHeldFromEvent(e);
        });
        const handleGlobalPointerCancel = (e) => {
            _isMiddleMouseDown = false;
            endCanvasPan();
            stopEdgeAutoPan();
            state.pointerHeld = false;
            if (state.isLaserDrawing) {
                state.isLaserDrawing = false;
                LaserManager.endStroke('canvas');
                requestOverlayUpdate();
            }
            if (state.isMovingItems || state.isTransforming || state.isTransformingArrow || state.isDrawing || state.isSelectingBox || state.isDraggingConnector || state.isRearrangingList || state.isCroppingEdge) {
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
        if (typeof window !== 'undefined') window.addEventListener('pointercancel', handleGlobalPointerCancel);
        canvas.addEventListener('dblclick', onDoubleClick);
        canvas.addEventListener('wheel', (e) => { e.preventDefault(); adjustZoom(e, -e.deltaY * SCROLL_SENSITIVITY); }, { passive: false });
        canvas.addEventListener('contextmenu', onContextMenu);
        canvas.addEventListener('touchstart', onTouchStart, { passive: false });
        canvas.addEventListener('touchend', onTouchEnd, { passive: false });
        canvas.addEventListener('touchmove', onTouchMove, { passive: false });
        canvas.addEventListener('touchcancel', onTouchEnd, { passive: false });
        canvas.addEventListener('dragover', handleDragOver);
        canvas.addEventListener('dragleave', handleDragLeave);
        canvas.addEventListener('drop', handleDrop);
    }

    if (typeof window !== 'undefined') {
        window.addEventListener('resize', resizeCanvas);
        window.addEventListener('pointerdown', (e) => {
            if (e.button === 1) {
                _isMiddleMouseDown = true;
                _lastMiddleMouseAt = _nowMs();
                if (!isTextEntryTarget(e.target)) e.preventDefault();
            }
        }, true);
        window.addEventListener('pointerup', (e) => {
            if (e.button === 1) {
                _isMiddleMouseDown = false;
                _lastMiddleMouseAt = _nowMs();
                if (!isTextEntryTarget(e.target)) e.preventDefault();
            }
        }, true);
        window.addEventListener('keydown', (e) => {
            const k = (e.key || '').toLowerCase();
            if (((e.ctrlKey || e.metaKey) && !e.altKey && k === 'v') ||
                (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Insert')) {
                _lastKeyboardPasteAt = _nowMs();
                if (!_isMiddleMouseDown) _lastMiddleMouseAt = -Infinity;
            }
        }, true);
        window.addEventListener('paste', (e) => {
            const focus = typeof document !== 'undefined' ? document.activeElement : null;
            if (isTextEntryTarget(focus) || isTextEntryTarget(e.target)) return;
            if (shouldSuppressMiddleClickPaste()) {
                e.preventDefault();
                e.stopImmediatePropagation();
            }
        }, true);
        window.addEventListener('paste', handlePaste);
        window.addEventListener('mousedown', (e) => {
            if (e.button === 1) {
                _isMiddleMouseDown = true;
                _lastMiddleMouseAt = _nowMs();
                if (!isTextEntryTarget(e.target)) e.preventDefault();
            }
        }, true);
        window.addEventListener('mouseup', (e) => {
            if (e.button === 1 || (e.button === 0 && state.isDragging && !state.isMovingItems && !state.isDrawing && !state.isSelectingBox && !state.isTransforming && !state.isTransformingArrow)) {
                if (e.button === 1) {
                    _isMiddleMouseDown = false;
                    _lastMiddleMouseAt = _nowMs();
                    if (!isTextEntryTarget(e.target)) e.preventDefault();
                }
                endCanvasPan();
            } else if (e.button === 0 && e.target !== canvas && (state.isDraggingConnector || state.isSelectingBox || state.isMovingItems || state.isTransforming || state.isTransformingArrow || state.isDrawing || state.isRearrangingList)) {
                onMouseUp(e);
            }
            setPointerHeldFromEvent(e);
        }, true);
        window.addEventListener('auxclick', (e) => {
            if (e.button === 1) {
                _isMiddleMouseDown = false;
                _lastMiddleMouseAt = _nowMs();
                if (!isTextEntryTarget(e.target)) e.preventDefault();
            }
        }, true);
        window.addEventListener('mousemove', (e) => {
            if (state.isDragging && ((e.buttons & 4) || (state.isSpacePressed && (e.buttons & 1)))) applyCanvasPan(e);
        }, true);
        window.addEventListener('blur', () => {
            _isMiddleMouseDown = false;
            state.pointerHeld = false;
            state.isSpacePressed = false;
            _setSpacePanningClass(false);
            endCanvasPan();
        });
    }

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);

    document.addEventListener('click', (e) => {
        if (dom.contextMenu && !dom.contextMenu.contains(e.target)) dom.contextMenu.style.display = 'none';
        if (dom.tabContextMenu && !dom.tabContextMenu.contains(e.target)) dom.tabContextMenu.style.display = 'none';
        if (dom.sfContextMenu && !dom.sfContextMenu.contains(e.target)) dom.sfContextMenu.style.display = 'none';
        if (dom.mobileTabsPopup && dom.mobileTabsPopup.style.display === 'block' && !dom.mobileTabsPopup.contains(e.target) && e.target !== dom.mobileTabsBtn && (!dom.mobileTabsBtn || !dom.mobileTabsBtn.contains(e.target))) {
            dom.mobileTabsPopup.style.display = 'none';
        }
        if (dom.palettePanel && dom.palettePanel.classList.contains('open') && !dom.palettePanel.contains(e.target) && e.target !== dom.paletteBtn && (!dom.paletteBtn || !dom.paletteBtn.contains(e.target))) {
            closePalettePopup(false);
        }
        if (dom.newBoardPanel && dom.newBoardPanel.classList.contains('open') && !dom.newBoardPanel.contains(e.target) && e.target !== dom.addMoodinfiniteTabBtn && (!dom.addMoodinfiniteTabBtn || !dom.addMoodinfiniteTabBtn.contains(e.target))) {
            closeNewBoardPanel(false);
        }
        if (dom.iconPickerPanel && dom.iconPickerPanel.style.display === 'flex' && !dom.iconPickerPanel.contains(e.target) && e.target !== dom.commentIconBtn && (!dom.commentIconBtn || !dom.commentIconBtn.contains(e.target))) {
            dom.iconPickerPanel.style.display = 'none';
        }
    });

    document.addEventListener('touchstart', (e) => {
        if (dom.contextMenu && !dom.contextMenu.contains(e.target)) dom.contextMenu.style.display = 'none';
        if (dom.tabContextMenu && !dom.tabContextMenu.contains(e.target)) dom.tabContextMenu.style.display = 'none';
        if (dom.sfContextMenu && !dom.sfContextMenu.contains(e.target)) dom.sfContextMenu.style.display = 'none';
        if (dom.palettePanel && dom.palettePanel.classList.contains('open') && !dom.palettePanel.contains(e.target) && e.target !== dom.paletteBtn && (!dom.paletteBtn || !dom.paletteBtn.contains(e.target))) {
            closePalettePopup(false);
        }
        if (dom.newBoardPanel && dom.newBoardPanel.classList.contains('open') && !dom.newBoardPanel.contains(e.target) && e.target !== dom.addMoodinfiniteTabBtn && (!dom.addMoodinfiniteTabBtn || !dom.addMoodinfiniteTabBtn.contains(e.target))) {
            closeNewBoardPanel(false);
        }
        if (dom.iconPickerPanel && dom.iconPickerPanel.style.display === 'flex' && !dom.iconPickerPanel.contains(e.target) && e.target !== dom.commentIconBtn && (!dom.commentIconBtn || !dom.commentIconBtn.contains(e.target))) {
            dom.iconPickerPanel.style.display = 'none';
        }
        if (state.isTouchGridCellActive && dom.gridCellOverlay && !dom.gridCellOverlay.contains(e.target) && e.target !== canvas && (!dom.selectionToolbar || !dom.selectionToolbar.contains(e.target))) {
            clearGridCellHover();
            syncGridCellOverlay();
        }
    }, { capture: true, passive: true });

    setupGridCellOverlayListeners();
    setupFlowNodeOverlayListeners();
    setupTextListOverlayListeners();

    if (dom.addImageBtn) dom.addImageBtn.addEventListener('click', () => dom.imageInput?.click());
    if (dom.imageInput) dom.imageInput.addEventListener('change', handleImageUpload);
    if (dom.addVideoBtn) dom.addVideoBtn.addEventListener('click', () => dom.videoInput?.click());
    if (dom.videoInput) dom.videoInput.addEventListener('change', handleVideoUpload);

    if (dom.videoPlayAllBtn) {
        dom.videoPlayAllBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            let changed = false;
            const process = (itemList) => {
                if (!Array.isArray(itemList)) return;
                itemList.forEach((item) => {
                    if (!item || typeof item !== 'object') return;
                    if (item.type === 'video') {
                        playVideoItem(item);
                        changed = true;
                    } else if (item.type === 'group' && Array.isArray(item.items)) {
                        process(item.items);
                    }
                });
            };
            process(state.items);
            if (changed) {
                updateSelectionToolbar();
                requestUpdate();
                saveStateForUndo();
            }
        });
    }
    if (dom.videoPauseAllBtn) {
        dom.videoPauseAllBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            let changed = false;
            const process = (itemList) => {
                if (!Array.isArray(itemList)) return;
                itemList.forEach((item) => {
                    if (!item || typeof item !== 'object') return;
                    if (item.type === 'video') {
                        pauseVideoItem(item);
                        changed = true;
                    } else if (item.type === 'group' && Array.isArray(item.items)) {
                        process(item.items);
                    }
                });
            };
            process(state.items);
            if (changed) {
                updateSelectionToolbar();
                requestUpdate();
                saveStateForUndo();
            }
        });
    }

    if (dom.connectBtn) {
        dom.connectBtn.addEventListener('pointerdown', (ev) => {
            ev.stopPropagation();
            toggleConnectionMode();
        });
    }
    if (dom.contextConnectBtn) {
        dom.contextConnectBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            toggleConnectionMode();
        });
    }
    const openGanttLinkBtnEl = dom.openGanttLinkBtn || (typeof document !== 'undefined' ? document.getElementById('open-gantt-link-btn') : null);
    if (openGanttLinkBtnEl) {
        openGanttLinkBtnEl.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const single = state.selectedItems.length === 1 ? state.selectedItems[0] : null;
            if (single && single.type === 'text' && single.ganttLink && single.ganttLink.taskId) {
                callHook('jumpToGanttTask', single.ganttLink);
            }
        });
    }
    if (dom.mobileContextBtn) {
        dom.mobileContextBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const fakeEvent = {
                preventDefault: () => {},
                clientX: (typeof window !== 'undefined' ? window.innerWidth : 1280) / 2,
                clientY: (typeof window !== 'undefined' ? window.innerHeight : 800) / 2,
                isFake: true,
            };
            onContextMenu(fakeEvent);
        });
    }

    if (typeof window !== 'undefined') {
        window._closeAllToolGroupFlyouts = closeAllToolGroupFlyouts;
    }

    document.querySelectorAll('#left-bar .tool-group').forEach((group) => {
        group.addEventListener('mouseenter', () => {
            if (group._flyoutCloseTimer) {
                clearTimeout(group._flyoutCloseTimer);
                group._flyoutCloseTimer = null;
            }
            group.classList.remove('flyout-dismissed');
            if (typeof window !== 'undefined' && typeof window._hideRailTooltip === 'function') window._hideRailTooltip();
            closeAllToolGroupFlyouts(group, { keepClickOpen: true });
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
                _syncGroupAriaExpanded(group);
            }
        });
        if (typeof MutationObserver !== 'undefined') {
            const mo = new MutationObserver(() => {
                if (group.classList.contains('flyout-open') || group.classList.contains('flyout-hover-open')) {
                    positionToolGroupFlyout(group);
                }
                _syncGroupAriaExpanded(group);
            });
            mo.observe(group, { attributes: true, attributeFilter: ['class'] });
        }
        _syncGroupAriaExpanded(group);
    });

    const leftBarEl = document.getElementById('left-bar');
    const leftBarTrackEl = document.querySelector('#left-bar > .h-scroll-track');
    const repositionAllFlyouts = () => {
        document.querySelectorAll('#left-bar .tool-group').forEach((g) => positionToolGroupFlyout(g));
    };
    if (leftBarEl) leftBarEl.addEventListener('scroll', repositionAllFlyouts, { passive: true });
    if (leftBarTrackEl) leftBarTrackEl.addEventListener('scroll', repositionAllFlyouts, { passive: true });
    if (typeof window !== 'undefined') window.addEventListener('resize', repositionAllFlyouts);
    repositionAllFlyouts();

    document.body.addEventListener('click', (e) => {
        const leftBar = document.getElementById('left-bar');
        if (!leftBar || !leftBar.contains(e.target)) {
            closeAllToolGroupFlyouts();
            return;
        }
        const flyout = e.target.closest('#left-bar .tool-group-flyout');
        const btn = e.target.closest('#left-bar .tool-button');
        const group = e.target.closest('#left-bar .tool-group');
        if (group && !flyout) {
            group.classList.remove('flyout-dismissed');
            const willOpen = !group.classList.contains('flyout-open');
            closeAllToolGroupFlyouts(group);
            group.classList.toggle('flyout-open', willOpen);
            if (willOpen) positionToolGroupFlyout(group);
            _syncGroupAriaExpanded(group);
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
        else if (btn.id === 'hand-tool-btn') setCurrentTool('hand');
        else if (btn.id === 'laser-tool-btn') setCurrentTool('laser');
        else if (btn.id === 'add-portal-btn') setCurrentTool('portal');
        else if (btn.id === 'add-table-btn') setCurrentTool('table');
        else if (btn.id === 'add-pdf-btn') document.getElementById('pdf-input')?.click();
        else if (btn.id === 'add-audio-btn') callHook('openVoiceRecorderDialog');
        else if (btn.id === 'bookmarks-toggle-btn') callHook('toggleBookmarksPanel');
        else if (btn.id === 'snapshots-toggle-btn') callHook('toggleSnapshotsPanel');
        else if (btn.id === 'share-comments-toggle-btn') callHook('toggleShareCommentTool');
        else if (btn.id === 'select-tool-btn') setCurrentTool(null);
        if (flyout && document.activeElement && flyout.contains(document.activeElement) && document.activeElement.blur) {
            document.activeElement.blur();
        }
        closeAllToolGroupFlyouts(null, { dismissHover: true });
    });

    if (dom.alignBtn) dom.alignBtn.addEventListener('click', autoAlignSelection);
    document.getElementById('align-grid-btn')?.addEventListener('click', autoAlignSelection);
    document.getElementById('align-row-btn')?.addEventListener('click', alignHorizontalRow);
    document.getElementById('align-col-btn')?.addEventListener('click', alignVerticalColumn);
    document.getElementById('align-left-btn')?.addEventListener('click', alignLeft);
    document.getElementById('align-center-h-btn')?.addEventListener('click', alignCenterH);
    document.getElementById('align-right-btn')?.addEventListener('click', alignRight);
    document.getElementById('align-top-btn')?.addEventListener('click', alignTop);
    document.getElementById('align-middle-v-btn')?.addEventListener('click', alignMiddleV);
    document.getElementById('align-bottom-btn')?.addEventListener('click', alignBottom);
    document.getElementById('distribute-h-btn')?.addEventListener('click', distributeHorizontally);
    document.getElementById('distribute-v-btn')?.addEventListener('click', distributeVertically);

    if (dom.showGridToggle) dom.showGridToggle.addEventListener('change', (e) => { state.showGrid = e.target.checked; saveSettings(); requestUpdate(); });
    if (dom.snapGridToggle) dom.snapGridToggle.addEventListener('change', (e) => { state.snapToGrid = e.target.checked; saveSettings(); });
    if (dom.dropShadowToggle) dom.dropShadowToggle.addEventListener('change', (e) => { state.showDropShadow = e.target.checked; saveSettings(); requestUpdate(); });
    if (dom.showNotificationsToggle) dom.showNotificationsToggle.addEventListener('change', (e) => { state.showNotifications = e.target.checked; saveSettings(); });

    if (dom.gridSizeSlider) dom.gridSizeSlider.addEventListener('input', (e) => { state.gridSize = parseInt(e.target.value, 10); if (dom.gridSizeValue) dom.gridSizeValue.textContent = `${state.gridSize}px`; saveSettings(); requestUpdate(); });
    if (dom.gridOpacitySlider) dom.gridOpacitySlider.addEventListener('input', (e) => { state.gridOpacity = parseFloat(e.target.value); if (dom.gridOpacityValue) dom.gridOpacityValue.textContent = `${Math.round(state.gridOpacity * 100)}%`; saveSettings(); requestUpdate(); });

    if (dom.deleteItemBtn) dom.deleteItemBtn.addEventListener('click', deleteSelectedItems);

    const updateColor = (key, value) => {
        const proj = state.projects.find((p) => p.id === state.activeProjectId);
        if (proj) {
            proj.data[key] = value;
            if (key === 'canvasBackgroundColor') state.canvasBackgroundColor = value;
            else if (key === 'accentColor') state.accentColor = value;
            else if (key === 'gridColor') state.gridColor = value;
            markBoardDirty(proj.id);
            updateUIColors();
            requestUpdate();
            scheduleAutoSave();
        }
    };

    if (dom.bgColorPicker) dom.bgColorPicker.addEventListener('input', (e) => updateColor('canvasBackgroundColor', e.target.value));
    if (dom.accentColorPicker) dom.accentColorPicker.addEventListener('input', (e) => updateColor('accentColor', e.target.value));
    if (dom.toolbarAccentColorPicker) dom.toolbarAccentColorPicker.addEventListener('input', (e) => updateColor('accentColor', e.target.value));
    if (dom.gridColorPicker) dom.gridColorPicker.addEventListener('input', (e) => updateColor('gridColor', e.target.value));

    if (dom.itemOpacitySlider) {
        dom.itemOpacitySlider.addEventListener('input', (e) => {
            const t = parseFloat(e.target.value);
            state.selectedItems.forEach((it) => { it.opacity = t; });
            if (dom.itemOpacityValue) dom.itemOpacityValue.textContent = `${Math.round(t * 100)}%`;
            requestUpdate();
        });
        dom.itemOpacitySlider.addEventListener('change', () => { saveStateForUndo(); });
    }

    if (dom.selectionToolbar && typeof ResizeObserver !== 'undefined' && !dom.selectionToolbar._sizeObserverBound) {
        dom.selectionToolbar._sizeObserverBound = true;
        new ResizeObserver(() => { _toolbarSizeDirty = true; }).observe(dom.selectionToolbar);
    }

    if (dom.toggleBoxStyleBtn) dom.toggleBoxStyleBtn.addEventListener('click', toggleBoxStyle);
    if (dom.videoPlayPauseBtn) {
        dom.videoPlayPauseBtn.addEventListener('click', () => {
            const item = getSelectedVideoItem();
            if (item) toggleVideoPlayPause(item);
        });
    }
    if (dom.videoPrevFrameBtn) {
        dom.videoPrevFrameBtn.addEventListener('click', () => {
            const item = getSelectedVideoItem();
            if (item) stepVideoFrame(item, -1);
        });
    }
    if (dom.videoNextFrameBtn) {
        dom.videoNextFrameBtn.addEventListener('click', () => {
            const item = getSelectedVideoItem();
            if (item) stepVideoFrame(item, 1);
        });
    }
    if (dom.videoExtractFrameBtn) {
        dom.videoExtractFrameBtn.addEventListener('click', () => {
            const item = getSelectedVideoItem();
            if (item) extractVideoFrame(item);
        });
    }
    if (dom.videoSeekSlider) {
        const beginVideoScrub = () => {
            if (state.isScrubbingVideoSlider) return;
            state.isScrubbingVideoSlider = true;
            const item = getSelectedVideoItem();
            state.wasPlayingBeforeScrub = Boolean(item && item.video && (!item.video.paused || item.video._playPending));
            if (item && item.video) {
                if (!item.video.paused) item.video.pause();
                item.video._playPending = false;
                item.isPlaying = false;
            }
        };
        const finishVideoScrub = (fromChange = false) => {
            const wasScrubbing = state.isScrubbingVideoSlider;
            if (!wasScrubbing && !fromChange) return;
            state.isScrubbingVideoSlider = false;
            const shouldResume = wasScrubbing && state.wasPlayingBeforeScrub;
            state.wasPlayingBeforeScrub = false;
            const item = getSelectedVideoItem();
            if (!item || !item.video) return;
            if (shouldResume) {
                playVideoItem(item);
            } else {
                if (item.video.paused && item.video.readyState >= 2) captureVideoFrameCache(item);
                syncVideoToolbarPlayback(item, { force: true });
                requestUpdate();
            }
        };
        dom.videoSeekSlider.addEventListener('pointerdown', beginVideoScrub);
        dom.videoSeekSlider.addEventListener('mousedown', beginVideoScrub);
        dom.videoSeekSlider.addEventListener('touchstart', beginVideoScrub, { passive: true });
        dom.videoSeekSlider.addEventListener('input', () => {
            const item = getSelectedVideoItem();
            if (!item || !item.video) return;
            ensureVideoSrc(item);
            const dur = Number.isFinite(item.video.duration) && item.video.duration > 0 ? item.video.duration : 0;
            const raw = parseFloat(dom.videoSeekSlider.value);
            if (!Number.isFinite(raw)) return;
            const clamped = Math.max(0, dur > 0 ? Math.min(dur, raw) : raw);
            item._hasCachedFrame = false;
            if (item.video.readyState >= 1) {
                item.video.currentTime = clamped;
            } else {
                item._savedTime = clamped;
            }
            syncVideoToolbarPlayback(item, { overrideTime: clamped, force: true });
            requestUpdate();
        });
        dom.videoSeekSlider.addEventListener('change', () => finishVideoScrub(true));
        dom.videoSeekSlider.addEventListener('pointerup', () => finishVideoScrub(false));
        dom.videoSeekSlider.addEventListener('blur', () => finishVideoScrub(false));
    }
    if (dom.videoMuteBtn) {
        dom.videoMuteBtn.addEventListener('click', () => {
            const item = getSelectedVideoItem();
            if (item && item.video) {
                item.video.muted = !item.video.muted;
                item.isMuted = item.video.muted;
                syncVideoToolbarPlayback(item, { force: true });
                saveStateForUndo();
                requestUpdate();
            }
        });
    }

    if (dom.groupBtn) dom.groupBtn.addEventListener('click', groupSelectedItems);
    if (dom.groupOrderedBtn) dom.groupOrderedBtn.addEventListener('click', groupOrderedItems);
    if (dom.ungroupBtn) dom.ungroupBtn.addEventListener('click', ungroupSelectedItems);

    if (dom.scaleBtn) dom.scaleBtn.addEventListener('click', () => setActiveGizmo('scale'));
    const scaleAspectLockBtn = typeof document !== 'undefined' ? document.getElementById('scale-aspect-lock-btn') : null;
    if (scaleAspectLockBtn) {
        scaleAspectLockBtn.addEventListener('click', () => {
            state.freeScaleMode = !state.freeScaleMode;
            updateSelectionToolbar();
            showToast(t(state.freeScaleMode ? 'gizmoFreeScaleOnToast' : 'gizmoFreeScaleOffToast'));
            requestUpdate();
        });
    }
    if (dom.rotateBtn) dom.rotateBtn.addEventListener('click', () => setActiveGizmo('rotate'));
    const rotateSnapBtn = typeof document !== 'undefined' ? document.getElementById('rotate-snap-btn') : null;
    if (rotateSnapBtn) {
        rotateSnapBtn.addEventListener('click', () => {
            state.rotateSnap15 = !state.rotateSnap15;
            updateSelectionToolbar();
            requestUpdate();
        });
    }
    if (dom.resetTransformBtn) dom.resetTransformBtn.addEventListener('click', resetItemTransform);
    if (dom.flipHorizontalBtn) dom.flipHorizontalBtn.addEventListener('click', flipHorizontal);
    if (dom.flipVerticalBtn) dom.flipVerticalBtn.addEventListener('click', flipVertical);
    if (dom.pinBtn) dom.pinBtn.addEventListener('click', togglePin);
    if (dom.duplicateSelectionBtn) dom.duplicateSelectionBtn.addEventListener('click', duplicateItems);
    if (dom.deleteSelectionBtn) dom.deleteSelectionBtn.addEventListener('click', deleteSelectedItems);
    if (dom.bringFrontBtn) dom.bringFrontBtn.addEventListener('click', bringSelectedToFront);
    if (dom.sendBackBtn) dom.sendBackBtn.addEventListener('click', sendSelectedToBack);

    if (dom.fontFamilySelect) dom.fontFamilySelect.addEventListener('change', setTextFontFamily);
    if (dom.textAlignLeftBtn) dom.textAlignLeftBtn.addEventListener('click', () => setTextAlign('left'));
    if (dom.textAlignCenterBtn) dom.textAlignCenterBtn.addEventListener('click', () => setTextAlign('center'));
    if (dom.textAlignRightBtn) dom.textAlignRightBtn.addEventListener('click', () => setTextAlign('right'));
    if (dom.textStyleBoldBtn) dom.textStyleBoldBtn.addEventListener('click', toggleTextStyleBold);
    if (dom.textStyleItalicBtn) dom.textStyleItalicBtn.addEventListener('click', toggleTextStyleItalic);

    if (dom.gridRowsInput) dom.gridRowsInput.addEventListener('change', (e) => updateGridDimension('rows', e.target.value));
    if (dom.gridColsInput) dom.gridColsInput.addEventListener('change', (e) => updateGridDimension('cols', e.target.value));

    if (dom.measureUnitSelect) dom.measureUnitSelect.addEventListener('change', updateMeasureUnit);

    if (dom.textEditor) {
        dom.textEditor.addEventListener('blur', finishEditingText);
        dom.textEditor.addEventListener('input', autoResizeTextEditor);
        dom.textEditor.addEventListener('keydown', (e) => {
            const commitInline = (e.key === 'Enter' && !e.shiftKey && state.currentlyEditingText && (state.currentlyEditingText.type === 'box' || state.currentlyEditingText.type === 'circle' || state.currentlyEditingText.type === 'frame'));
            if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) || (commitInline && !e.isComposing && e.keyCode !== 229)) {
                e.preventDefault();
                finishEditingText();
            }
        });
    }

    if (dom.itemColorPicker) {
        dom.itemColorPicker.addEventListener('input', (e) => {
            if (state.selectedItems.length === 1 && COLORABLE_ITEM_TYPES.includes(state.selectedItems[0].type)) {
                state.selectedItems[0].color = e.target.value;
                unbindItemColorToken(state.selectedItems[0], 'color');
                state.selectedItems[0]._isDirty = true;
                requestUpdate();
            }
        });
        dom.itemColorPicker.addEventListener('change', () => {
            if (state.selectedItems.length === 1 && COLORABLE_ITEM_TYPES.includes(state.selectedItems[0].type)) {
                updateSelectionToolbar();
                saveStateForUndo();
            }
        });
    }

    if (dom.boxShapeContainer) {
        dom.boxShapeContainer.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-box-shape]');
            if (!btn) return;
            const nextShape = btn.dataset.boxShape;
            let changed = false;
            state.selectedItems.forEach((item) => {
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

    if (dom.connectorLabelInput) {
        let connLabelEditOpen = false;
        dom.connectorLabelInput.addEventListener('focus', () => {
            connLabelEditOpen = false;
        });
        dom.connectorLabelInput.addEventListener('input', () => {
            if (state.selectedItems.length !== 1 || state.selectedItems[0].type !== 'connector') return;
            if (!connLabelEditOpen) {
                saveStateForUndo();
                connLabelEditOpen = true;
            }
            state.selectedItems[0].label = dom.connectorLabelInput.value;
            markBoardDirty(state.activeProjectId);
            scheduleAutoSave();
            requestUpdate();
        });
        dom.connectorLabelInput.addEventListener('change', () => {
            if (state.selectedItems.length !== 1 || state.selectedItems[0].type !== 'connector') return;
            saveStateForUndo();
            connLabelEditOpen = false;
        });
        dom.connectorLabelInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (e.isComposing || e.keyCode === 229) return;
                dom.connectorLabelInput.blur();
            }
        });
    }

    if (dom.connectorArrowBtn) {
        dom.connectorArrowBtn.addEventListener('click', () => {
            if (state.selectedItems.length !== 1 || state.selectedItems[0].type !== 'connector') return;
            const conn = state.selectedItems[0];
            const cur = conn.arrow || 'end';
            conn.arrow = cur === 'end' ? 'both' : (cur === 'both' ? 'none' : 'end');
            updateSelectionToolbar();
            saveStateForUndo();
            requestUpdate();
        });
    }

    if (dom.noteBgColorInput) {
        dom.noteBgColorInput.addEventListener('input', (e) => {
            if (state.selectedItems.length === 1 && state.selectedItems[0].type === 'text') {
                state.selectedItems[0].bgColor = e.target.value;
                unbindItemColorToken(state.selectedItems[0], 'bgColor');
                state.selectedItems[0]._isDirty = true;
                requestUpdate();
            }
        });
        dom.noteBgColorInput.addEventListener('change', () => {
            if (state.selectedItems.length === 1 && state.selectedItems[0].type === 'text') {
                updateSelectionToolbar();
                saveStateForUndo();
            }
        });
    }

    const itemColorEyedropper = document.getElementById('item-color-eyedropper');
    if (itemColorEyedropper) {
        itemColorEyedropper.addEventListener('click', async () => {
            if (typeof window !== 'undefined' && window.EyeDropper) {
                const eyeDropper = new window.EyeDropper();
                try {
                    const result = await eyeDropper.open();
                    const hexColor = result.sRGBHex;
                    if (state.selectedItems.length === 1 && COLORABLE_ITEM_TYPES.includes(state.selectedItems[0].type)) {
                        state.selectedItems[0].color = hexColor;
                        unbindItemColorToken(state.selectedItems[0], 'color');
                        state.selectedItems[0]._isDirty = true;
                        if (dom.itemColorPicker) dom.itemColorPicker.value = hexColor;
                        updateSelectionToolbar();
                        saveStateForUndo();
                        requestUpdate();
                    }
                } catch (_) {
                    // EyeDropper closed or cancelled
                }
            } else {
                state._pickingForElement = 'color';
                setCurrentTool('eyedropper');
            }
        });
    }

    const noteBgEyedropper = document.getElementById('note-bg-eyedropper');
    if (noteBgEyedropper) {
        noteBgEyedropper.addEventListener('click', async () => {
            if (typeof window !== 'undefined' && window.EyeDropper) {
                const eyeDropper = new window.EyeDropper();
                try {
                    const result = await eyeDropper.open();
                    const hexColor = result.sRGBHex;
                    if (state.selectedItems.length === 1 && state.selectedItems[0].type === 'text') {
                        state.selectedItems[0].bgColor = hexColor;
                        unbindItemColorToken(state.selectedItems[0], 'bgColor');
                        if (dom.noteBgColorInput) dom.noteBgColorInput.value = hexColor;
                        updateSelectionToolbar();
                        saveStateForUndo();
                        requestUpdate();
                    }
                } catch (_) {
                    // EyeDropper closed or cancelled
                }
            } else {
                state._pickingForElement = 'bgColor';
                setCurrentTool('eyedropper');
            }
        });
    }

    if (dom.downloadImageBtn) dom.downloadImageBtn.addEventListener('click', downloadSourceImage);

    const cropBtn = dom.cropImageBtn || document.getElementById('crop-image-btn');
    if (cropBtn) {
        cropBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (state.selectedItems.length === 1 && state.selectedItems[0]?.type === 'image') {
                openImageCropMode(state.selectedItems[0]);
            }
        });
    }

    const cropSlider = dom.cropZoomSlider || document.getElementById('crop-zoom-slider');
    if (cropSlider) {
        cropSlider.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        cropSlider.addEventListener('mousedown', (ev) => ev.stopPropagation());
        cropSlider.addEventListener('input', (ev) => {
            ev.stopPropagation();
            applyCropZoomFromSlider(cropSlider.value);
        });
    }
    const cropResetBtn = dom.cropResetBtn || document.getElementById('crop-reset-btn');
    if (cropResetBtn) {
        cropResetBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            resetImageCrop();
        });
    }
    const cropApplyBtn = dom.cropApplyBtn || document.getElementById('crop-apply-btn');
    if (cropApplyBtn) {
        cropApplyBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            applyImageCrop();
        });
    }
    const cropCancelBtn = dom.cropCancelBtn || document.getElementById('crop-cancel-btn');
    if (cropCancelBtn) {
        cropCancelBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            cancelImageCrop();
        });
    }

    const strokeToolsContainer = dom.strokeToolsContainer || document.getElementById('stroke-tools-container');
    if (strokeToolsContainer) {
        strokeToolsContainer.addEventListener('click', (ev) => {
            const btn = ev.target && typeof ev.target.closest === 'function'
                ? ev.target.closest('.stroke-width-btn[data-stroke-width]')
                : null;
            if (!btn) return;
            ev.stopPropagation();
            const width = Number(btn.dataset.strokeWidth);
            if (!Number.isFinite(width) || width <= 0) return;
            state.activeStrokeWidth = width;
            let changed = false;
            state.selectedItems.forEach((it) => {
                if (it && it.type === 'stroke' && !it.isPinned) {
                    it.strokeWidth = width;
                    delete it._cachedBox;
                    it._isDirty = true;
                    changed = true;
                }
            });
            strokeToolsContainer.querySelectorAll('.stroke-width-btn[data-stroke-width]').forEach((el) => {
                const active = el === btn;
                el.setAttribute('aria-pressed', active ? 'true' : 'false');
                el.classList.toggle('active', active);
            });
            if (changed) {
                saveStateForUndo();
                syncActiveMoodboard();
                requestUpdate();
            }
        });
    }

    if (dom.iconPickerPanel && dom.commentIconBtn) {
        if (!dom.iconPickerPanel.children.length) {
            const iconOptions = ['none', 'star', 'eyedropper', 'sparkles', 'cursor', 'info'];
            iconOptions.forEach((icon) => {
                const btn = document.createElement('button');
                btn.className = 'icon-picker-btn';
                btn.dataset.icon = icon;
                if (icon === 'none') {
                    btn.innerHTML = '<iconify-icon icon="lucide:ban" width="18" height="18"></iconify-icon><span>None</span>';
                } else {
                    const lucideMap = {
                        star: 'lucide:star',
                        eyedropper: 'lucide:pipette',
                        sparkles: 'lucide:sparkles',
                        cursor: 'lucide:mouse-pointer-2',
                        info: 'lucide:info',
                    };
                    btn.innerHTML = `<iconify-icon icon="${lucideMap[icon]}" width="18" height="18"></iconify-icon>`;
                }
                btn.onclick = () => {
                    if (state.selectedItems.length === 1 && state.selectedItems[0].type === 'comment') {
                        state.selectedItems[0].icon = icon;
                        updateCommentDimensions(state.selectedItems[0]);
                        saveStateForUndo();
                    }
                    dom.iconPickerPanel.style.display = 'none';
                };
                dom.iconPickerPanel.appendChild(btn);
            });
        }

        dom.commentIconBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const isVisible = dom.iconPickerPanel.style.display === 'flex';
            if (isVisible) {
                dom.iconPickerPanel.style.display = 'none';
                return;
            }
            const rect = dom.commentIconBtn.getBoundingClientRect();
            dom.iconPickerPanel.style.display = 'flex';
            const panelWidth = dom.iconPickerPanel.offsetWidth;
            const panelHeight = dom.iconPickerPanel.offsetHeight;
            const screenPadding = 8;
            const clampedLeft = Math.max(screenPadding, Math.min(rect.left, window.innerWidth - panelWidth - screenPadding));
            const clampedTop = Math.max(screenPadding, Math.min(rect.bottom + 5, window.innerHeight - panelHeight - screenPadding));
            dom.iconPickerPanel.style.left = `${clampedLeft}px`;
            dom.iconPickerPanel.style.top = `${clampedTop}px`;
        });
    }

    if (dom.editLinkBtn) {
        dom.editLinkBtn.onclick = () => {
            if (state.selectedItems.length === 1 && state.selectedItems[0].type === 'link') {
                showLinkInputModal(0, 0, state.selectedItems[0]);
            }
        };
    }

    if (dom.openLinkBtn) {
        dom.openLinkBtn.onclick = () => {
            if (state.selectedItems.length === 1 && state.selectedItems[0].type === 'link') {
                openSafeUrl(state.selectedItems[0].url);
            }
        };
    }

    if (dom.cancelInputBtn) dom.cancelInputBtn.onclick = hideLinkInputModal;
    if (dom.confirmInputBtn) dom.confirmInputBtn.onclick = submitLinkInputModal;
    if (dom.linkUrlInput) {
        dom.linkUrlInput.addEventListener('input', () => _setLinkModalError(''));
        dom.linkUrlInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (e.isComposing || e.keyCode === 229) return;
                submitLinkInputModal();
            }
        });
    }
    if (dom.linkTitleInput) {
        dom.linkTitleInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (e.isComposing || e.keyCode === 229) return;
                submitLinkInputModal();
            }
        });
    }
    if (dom.inputModalOverlay && !isDialogElement(dom.inputModalOverlay)) {
        dom.inputModalOverlay.addEventListener('click', (e) => {
            if (e.target === dom.inputModalOverlay) hideLinkInputModal();
        });
    }

    if (dom.cancelNoteBtn) dom.cancelNoteBtn.onclick = cancelNoteEditing;
    if (dom.confirmNoteBtn) dom.confirmNoteBtn.onclick = finishNoteEditing;

    if (dom.noteFmtBtns && dom.noteFmtBtns.forEach) {
        dom.noteFmtBtns.forEach((btn) => {
            btn.onclick = () => applyNoteFormat(btn.dataset.fmt);
        });
    }

    if (dom.noteBodyInput) {
        dom.noteBodyInput.addEventListener('input', () => {
            dom.noteBodyInput.style.height = 'auto';
            dom.noteBodyInput.style.height = dom.noteBodyInput.scrollHeight + 'px';
        });
        dom.noteBodyInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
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

    if (dom.noteTitleInput) {
        dom.noteTitleInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                cancelNoteEditing();
                return;
            }
            if (e.key === 'Tab') {
                e.preventDefault();
                if (dom.noteBodyInput) dom.noteBodyInput.focus();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                finishNoteEditing();
            }
        });
    }

    setupCanvasStudioListeners();
}

// ── Canvas Studio Suite (A1-A5, B6-B9, D13-D15) ─────────────────────────────

let _repeatDupState = { ids: null, anchor: null, offset: null };
let _preMoveAutoLayoutFrameIds = new Set();
let _edgeAutoPan = { rafId: 0, lastEvent: null, screenX: 0, screenY: 0, active: false };
let _inEdgeAutoPanTick = false;
let _studioListenersBound = false;
let _activeTokenTarget = { prop: 'color', shaderSlot: null };
let _lastStudioSelSig = '';

function _resetRepeatDupState() {
    _repeatDupState = { ids: null, anchor: null, offset: null };
}

function _sameIdSet(items, idSet) {
    if (!idSet || !Array.isArray(items) || items.length === 0 || items.length !== idSet.size) return false;
    return items.every((it) => it && idSet.has(it.id));
}

function _selectionAnchor(items) {
    if (!Array.isArray(items) || items.length === 0) return null;
    const b = getCollectiveBoundingBox(items);
    return b ? { x: Number(b.x) || 0, y: Number(b.y) || 0 } : null;
}

function _collectEnclosingAutoLayoutFrameIds(targetItems) {
    const ids = new Set();
    if (!Array.isArray(targetItems) || !Array.isArray(state.items)) return ids;
    for (const it of targetItems) {
        if (!it || it.type === 'frame') continue;
        const fr = findEnclosingAutoLayoutFrame(it, state.items, getItemBoundingBox);
        if (fr && fr.id) ids.add(fr.id);
    }
    return ids;
}

function _reflowAutoLayoutFrameIds(frameIds) {
    if (!frameIds || frameIds.size === 0 || !Array.isArray(state.items)) return false;
    let changed = false;
    for (const fid of frameIds) {
        const fr = state.items.find((i) => i && i.id === fid && i.type === 'frame');
        if (fr && fr.autoLayout && fr.autoLayout.enabled) {
            if (applyFrameAutoLayout(fr, state.items, getItemBoundingBox)?.changed) changed = true;
        }
    }
    if (changed) {
        syncSpatialIndex();
        requestUpdate();
    }
    return changed;
}

function _getEdgeAutoPanVelocity(clientX, clientY) {
    const canvas = _canvasEl();
    if (!canvas) return { vx: 0, vy: 0 };
    const rect = canvas.getBoundingClientRect();
    const EDGE = 42;
    const MAX = 18;
    let vx = 0;
    let vy = 0;
    if (clientX < rect.left + EDGE) vx = -MAX * Math.min(1, (rect.left + EDGE - clientX) / EDGE);
    else if (clientX > rect.right - EDGE) vx = MAX * Math.min(1, (clientX - (rect.right - EDGE)) / EDGE);
    if (clientY < rect.top + EDGE) vy = -MAX * Math.min(1, (rect.top + EDGE - clientY) / EDGE);
    else if (clientY > rect.bottom - EDGE) vy = MAX * Math.min(1, (clientY - (rect.bottom - EDGE)) / EDGE);
    return { vx, vy };
}

function stopEdgeAutoPan() {
    if (_edgeAutoPan.rafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(_edgeAutoPan.rafId);
    }
    _edgeAutoPan.rafId = 0;
    _edgeAutoPan.active = false;
    _edgeAutoPan.lastEvent = null;
}

function _tickEdgeAutoPan() {
    _edgeAutoPan.rafId = 0;
    const dragging = Boolean(
        state.isMovingItems || state.isSelectingBox || state.isDraggingConnector ||
        state.isDrawing || state.isTransforming || state.isTransformingArrow || state.isCroppingEdge
    );
    if (!dragging || !_edgeAutoPan.lastEvent || typeof requestAnimationFrame !== 'function') {
        stopEdgeAutoPan();
        return;
    }
    const { vx, vy } = _getEdgeAutoPanVelocity(_edgeAutoPan.screenX, _edgeAutoPan.screenY);
    if (Math.abs(vx) < 0.25 && Math.abs(vy) < 0.25) {
        _edgeAutoPan.active = false;
        return;
    }
    state.cameraOffset.x -= vx;
    state.cameraOffset.y -= vy;
    _inEdgeAutoPanTick = true;
    try {
        onMouseMove(_edgeAutoPan.lastEvent);
    } finally {
        _inEdgeAutoPanTick = false;
    }
    requestUpdate();
    _edgeAutoPan.rafId = requestAnimationFrame(_tickEdgeAutoPan);
}

function updateEdgeAutoPanFromEvent(e) {
    if (_inEdgeAutoPanTick || !e || typeof requestAnimationFrame !== 'function') return;
    const dragging = Boolean(
        state.isMovingItems || state.isSelectingBox || state.isDraggingConnector ||
        state.isDrawing || state.isTransforming || state.isTransformingArrow || state.isCroppingEdge
    );
    if (!dragging) {
        if (_edgeAutoPan.active || _edgeAutoPan.rafId) stopEdgeAutoPan();
        return;
    }
    const cx = Number(e.clientX);
    const cy = Number(e.clientY);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
    _edgeAutoPan.screenX = cx;
    _edgeAutoPan.screenY = cy;
    _edgeAutoPan.lastEvent = {
        clientX: cx,
        clientY: cy,
        pageX: e.pageX,
        pageY: e.pageY,
        shiftKey: Boolean(e.shiftKey),
        ctrlKey: Boolean(e.ctrlKey),
        metaKey: Boolean(e.metaKey),
        altKey: Boolean(e.altKey),
        buttons: e.buttons,
        target: e.target,
    };
    const { vx, vy } = _getEdgeAutoPanVelocity(cx, cy);
    if (Math.abs(vx) >= 0.25 || Math.abs(vy) >= 0.25) {
        _edgeAutoPan.active = true;
        if (!_edgeAutoPan.rafId) {
            _edgeAutoPan.rafId = requestAnimationFrame(_tickEdgeAutoPan);
        }
    } else if (_edgeAutoPan.rafId) {
        cancelAnimationFrame(_edgeAutoPan.rafId);
        _edgeAutoPan.rafId = 0;
        _edgeAutoPan.active = false;
    }
}

const STUDIO_PANEL_IDS = [
    'image-fx-panel',
    'image-mask-popover',
    'shader-fill-panel',
    'frame-autolayout-panel',
    'token-bind-popover',
    'frame-link-popover',
];

const STUDIO_PANEL_BUTTON_MAP = {
    'image-fx-panel': 'image-fx-btn',
    'image-mask-popover': 'image-mask-btn',
    'shader-fill-panel': 'shader-fill-btn',
    'frame-autolayout-panel': 'frame-autolayout-btn',
    'token-bind-popover': 'item-token-bind-btn',
    'frame-link-popover': 'item-frame-link-btn',
};

export function hasOpenStudioPanel() {
    if (typeof document === 'undefined') return false;
    return STUDIO_PANEL_IDS.some((id) => {
        const el = document.getElementById(id);
        return Boolean(el && !el.hidden);
    });
}

export function closeAllStudioPanels() {
    if (typeof document === 'undefined') return;
    STUDIO_PANEL_IDS.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.hidden = true;
        const btnId = STUDIO_PANEL_BUTTON_MAP[id];
        const btn = btnId ? document.getElementById(btnId) : null;
        if (btn) btn.setAttribute('aria-expanded', 'false');
    });
}

function positionStudioPanel(panel, anchorEl) {
    if (!panel || typeof window === 'undefined') return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    if (vw <= 768) {
        panel.style.left = '';
        panel.style.top = '';
        return;
    }
    const anchor = (anchorEl && typeof anchorEl.getBoundingClientRect === 'function')
        ? anchorEl.getBoundingClientRect()
        : (dom.selectionToolbar?.getBoundingClientRect?.() || { left: vw / 2 - 150, bottom: 100, top: 60 });
    const leftBar = typeof document !== 'undefined' ? document.getElementById('left-bar')?.getBoundingClientRect() : null;
    const minLeft = (leftBar && leftBar.right > 0 && leftBar.width < vw / 2) ? Math.round(leftBar.right + 12) : 12;
    const pw = panel.offsetWidth || 312;
    const ph = Math.min(panel.offsetHeight || 360, vh - 88);
    let left = Math.round(anchor.left);
    left = Math.max(minLeft, Math.min(vw - pw - 12, left));
    let top = Math.round((anchor.bottom || 80) + 8);
    if (top + ph > vh - 16) {
        top = Math.max(52, Math.min(vh - ph - 16, Math.round((anchor.top || vh - ph) - ph - 8)));
    }
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
}

function _toggleStudioPanel(panelId, anchorId, populateFn) {
    if (typeof document === 'undefined') return;
    const panel = document.getElementById(panelId);
    if (!panel) return;
    const wasOpen = !panel.hidden;
    closeAllStudioPanels();
    if (wasOpen) return;
    if (typeof populateFn === 'function') populateFn();
    panel.hidden = false;
    const btn = anchorId ? document.getElementById(anchorId) : null;
    if (btn) btn.setAttribute('aria-expanded', 'true');
    positionStudioPanel(panel, btn);
}

function _applyFontFamilyToSelection(family) {
    if (!family || state.selectedItems.length !== 1) return;
    const it = state.selectedItems[0];
    if (!['text', 'comment', 'textList'].includes(it.type)) return;
    ensureFontLoaded(family);
    syncFontFamilySelectOptions(family);
    it.fontFamily = family;
    if (dom.fontFamilySelect) dom.fontFamilySelect.value = family;
    if (it.type === 'comment') updateCommentDimensions(it);
    else if (it.type === 'textList') updateTextListDimensions(it);
    else if (it.type === 'text') normalizeTextNoteDimensions(it, { preserveLargerHeight: true });
    it._isDirty = true;
    saveStateForUndo();
    requestUpdate();
}

export function openFontStudioForSelection() {
    openFontStudioDialog({ onApply: _applyFontFamilyToSelection });
}

export function removeBgLocalSelected() {
    const img = state.selectedItems.length === 1 && state.selectedItems[0]?.type === 'image' ? state.selectedItems[0] : null;
    if (!img) {
        showToast(t('selectSingleImageHint'), 'info');
        return Promise.resolve(null);
    }
    return removeImageBackgroundLocal(img);
}

function _syncCropMaskControls(item) {
    if (typeof document === 'undefined') return;
    const shape = normalizeMaskShape(item?.maskShape);
    const radius = Number.isFinite(Number(item?.maskRadius)) ? Math.round(Number(item.maskRadius)) : 24;
    document.querySelectorAll('[data-crop-mask]').forEach((btn) => {
        btn.setAttribute('aria-pressed', btn.dataset.cropMask === shape ? 'true' : 'false');
    });
    const rWrap = document.getElementById('crop-mask-radius-wrap');
    const rSlider = document.getElementById('crop-mask-radius-slider');
    if (rWrap) rWrap.hidden = shape !== 'rounded';
    if (rSlider) rSlider.value = String(radius);
}

function _syncMaskPopoverFromItem(item) {
    if (typeof document === 'undefined' || !item) return;
    const shape = normalizeMaskShape(item.maskShape);
    const radius = Number.isFinite(Number(item.maskRadius)) ? Math.round(Number(item.maskRadius)) : 24;
    document.querySelectorAll('#image-mask-popover [data-mask-shape]').forEach((btn) => {
        btn.setAttribute('aria-pressed', btn.dataset.maskShape === shape ? 'true' : 'false');
    });
    const rRow = document.getElementById('mask-radius-row');
    const rSlider = document.getElementById('mask-radius-slider');
    const rVal = document.getElementById('mask-radius-val');
    if (rRow) rRow.hidden = shape !== 'rounded';
    if (rSlider) rSlider.value = String(radius);
    if (rVal) rVal.textContent = `${radius}px`;
}

function _setImageMask(item, shape, radius) {
    if (!item || item.type !== 'image' || isShareReadOnly()) return;
    const norm = normalizeMaskShape(shape);
    if (norm === 'rect') {
        delete item.maskShape;
        delete item.maskRadius;
    } else {
        item.maskShape = norm;
        if (norm === 'rounded') {
            item.maskRadius = Math.max(0, Math.min(120, Math.round(Number(radius ?? item.maskRadius ?? 24) || 24)));
        }
    }
    item._isDirty = true;
    _syncMaskPopoverFromItem(item);
    _syncCropMaskControls(item);
    requestUpdate();
}

function _syncImageFxPanelFromItem(item) {
    if (typeof document === 'undefined' || !item) return;
    const fx = normalizeImageFx(item.fx);
    document.querySelectorAll('#image-fx-panel [data-fx-key]').forEach((input) => {
        const k = input.dataset.fxKey;
        const v = Number(fx[k]) || 0;
        input.value = String(v);
        const readout = document.querySelector(`#image-fx-panel [data-fx-val="${k}"]`);
        if (readout) readout.textContent = k === 'blur' ? `${v.toFixed(1)}px` : `${Math.round(v * 100)}`;
    });
    const bwBtn = document.getElementById('fx-bw-toggle');
    if (bwBtn) bwBtn.setAttribute('aria-pressed', fx.bw ? 'true' : 'false');

    document.querySelectorAll('#fx-lut-grid [data-lut-id]').forEach((el) => {
        el.setAttribute('aria-pressed', el.dataset.lutId === fx.lutPreset ? 'true' : 'false');
    });
    const lutStr = document.getElementById('fx-lut-strength');
    const lutStrVal = document.getElementById('fx-lut-strength-val');
    if (lutStr) lutStr.value = String(fx.lutStrength ?? 1);
    if (lutStrVal) lutStrVal.textContent = `${Math.round((fx.lutStrength ?? 1) * 100)}%`;

    const cubeName = document.getElementById('fx-cube-name');
    if (cubeName) cubeName.textContent = fx.customLut?.name || '';

    document.querySelectorAll('#fx-duotone-grid [data-duotone-id]').forEach((el) => {
        el.setAttribute('aria-pressed', el.dataset.duotoneId === fx.duotonePreset ? 'true' : 'false');
    });
    const duoStr = document.getElementById('fx-duotone-strength');
    const duoStrVal = document.getElementById('fx-duotone-strength-val');
    if (duoStr) duoStr.value = String(fx.duotoneStrength ?? 1);
    if (duoStrVal) duoStrVal.textContent = `${Math.round((fx.duotoneStrength ?? 1) * 100)}%`;

    const matchStr = document.getElementById('fx-match-strength');
    const matchStrVal = document.getElementById('fx-match-strength-val');
    const ms = fx.matchColor?.strength ?? 0.8;
    if (matchStr) matchStr.value = String(ms);
    if (matchStrVal) matchStrVal.textContent = `${Math.round(ms * 100)}%`;

    const matchList = document.getElementById('fx-match-list');
    if (matchList) {
        matchList.replaceChildren();
        const others = (state.items || []).filter((i) => i && i.type === 'image' && i.id !== item.id && i.img);
        if (others.length === 0) {
            const p = document.createElement('p');
            p.className = 'studio-empty-note';
            p.textContent = t('fxMatchEmpty');
            matchList.appendChild(p);
        } else {
            others.forEach((other, idx) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'studio-list-btn';
                const otherLabel = (other.caption || other.label || `Image ${idx + 1}`).slice(0, 32);
                btn.setAttribute('aria-pressed', fx.matchColor?.sourceLabel === otherLabel ? 'true' : 'false');
                const label = document.createElement('span');
                label.textContent = otherLabel;
                btn.appendChild(label);
                btn.addEventListener('click', () => {
                    const stats = computeMatchColorStats(other.img);
                    if (!stats) {
                        showToast(t('fxMatchFailed'), 'error');
                        return;
                    }
                    const nextFx = normalizeImageFx(item.fx);
                    const curStr = Number(document.getElementById('fx-match-strength')?.value) || 0.8;
                    nextFx.matchColor = { mean: stats.mean, std: stats.std, strength: curStr, sourceLabel: otherLabel };
                    item.fx = nextFx;
                    evictImageFxCache(item.id);
                    item._isDirty = true;
                    _syncImageFxPanelFromItem(item);
                    saveStateForUndo();
                    requestUpdate();
                });
                matchList.appendChild(btn);
            });
        }
    }
}

export function openImageFxPanel() {
    const img = state.selectedItems.length === 1 && state.selectedItems[0]?.type === 'image' ? state.selectedItems[0] : null;
    if (!img) {
        showToast(t('selectSingleImageHint'), 'info');
        return;
    }
    _toggleStudioPanel('image-fx-panel', 'image-fx-btn', () => _syncImageFxPanelFromItem(img));
}

function _syncShaderPanelFromItem(item) {
    if (typeof document === 'undefined' || !item) return;
    const sh = item.shaderFill ? normalizeShaderFill(item.shaderFill) : null;
    document.querySelectorAll('#shader-preset-grid [data-shader-preset]').forEach((btn) => {
        btn.setAttribute('aria-pressed', sh && btn.dataset.shaderPreset === sh.preset ? 'true' : 'false');
    });
    const ref = sh || SHADER_PRESETS[0];
    const setColor = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
    setColor('shader-color-a', ref.colorA);
    setColor('shader-color-b', ref.colorB);
    setColor('shader-color-c', ref.colorC);
    const setRange = (id, valId, val, fmt) => {
        const el = document.getElementById(id);
        const vEl = document.getElementById(valId);
        if (el) el.value = String(val);
        if (vEl) vEl.textContent = fmt(val);
    };
    setRange('shader-scale', 'shader-scale-val', ref.scale, (v) => Number(v).toFixed(2));
    setRange('shader-intensity', 'shader-intensity-val', ref.intensity, (v) => `${Math.round(v * 100)}%`);
    setRange('shader-seed', 'shader-seed-val', ref.seed, (v) => String(Math.round(v)));
    setRange('shader-opacity', 'shader-opacity-val', ref.opacity, (v) => `${Math.round(v * 100)}%`);
}

export function openShaderFillPanel() {
    const it = state.selectedItems.length === 1 ? state.selectedItems[0] : null;
    if (!it || !['frame', 'box', 'circle'].includes(it.type)) {
        showToast(t('selectShapeOrFrameHint'), 'info');
        return;
    }
    _toggleStudioPanel('shader-fill-panel', 'shader-fill-btn', () => _syncShaderPanelFromItem(it));
}

function _syncAutoLayoutPanelFromFrame(frame) {
    if (typeof document === 'undefined' || !frame) return;
    const al = normalizeFrameAutoLayout(frame.autoLayout);
    const en = document.getElementById('autolayout-enabled-toggle');
    if (en) en.checked = Boolean(al.enabled);
    document.querySelectorAll('#frame-autolayout-panel [data-al-mode]').forEach((btn) => {
        btn.setAttribute('aria-pressed', btn.dataset.alMode === al.mode ? 'true' : 'false');
    });
    const gap = document.getElementById('autolayout-gap-input');
    const pad = document.getElementById('autolayout-padding-input');
    if (gap) gap.value = String(al.gap);
    if (pad) pad.value = String(al.padding);
    document.querySelectorAll('#frame-autolayout-panel [data-al-align]').forEach((btn) => {
        btn.setAttribute('aria-pressed', btn.dataset.alAlign === al.align ? 'true' : 'false');
    });
    const hug = document.getElementById('autolayout-hug-toggle');
    if (hug) hug.checked = al.hug !== false;
}

export function openFrameAutoLayoutPanel() {
    const fr = state.selectedItems.length === 1 && state.selectedItems[0]?.type === 'frame' ? state.selectedItems[0] : null;
    if (!fr) {
        showToast(t('selectFrameHint'), 'info');
        return;
    }
    _toggleStudioPanel('frame-autolayout-panel', 'frame-autolayout-btn', () => _syncAutoLayoutPanelFromFrame(fr));
}

function _populateTokenBindPopover(item) {
    if (typeof document === 'undefined' || !item) return;
    const targetRow = document.getElementById('token-target-row');
    if (targetRow) {
        targetRow.hidden = Boolean(_activeTokenTarget.shaderSlot || item.type !== 'text');
        targetRow.querySelectorAll('[data-token-prop]').forEach((btn) => {
            btn.setAttribute('aria-pressed', btn.dataset.tokenProp === _activeTokenTarget.prop ? 'true' : 'false');
        });
    }
    const list = document.getElementById('token-bind-list');
    if (!list) return;
    list.replaceChildren();
    const palettes = getBoardMoodtonePalettes(state.items);
    if (palettes.length === 0) {
        const p = document.createElement('p');
        p.className = 'studio-empty-note';
        p.textContent = t('tokenEmptyPalettes');
        list.appendChild(p);
        return;
    }
    const currentBinding = _activeTokenTarget.shaderSlot
        ? item.shaderFill?.colorTokens?.[_activeTokenTarget.shaderSlot]
        : (_activeTokenTarget.prop === 'bgColor' ? item.bgColorToken : item.colorToken);
    palettes.forEach((pal) => {
        const groupLabel = document.createElement('div');
        groupLabel.className = 'studio-token-group-label';
        groupLabel.textContent = pal.label;
        list.appendChild(groupLabel);
        const row = document.createElement('div');
        row.className = 'studio-token-swatches';
        pal.colors.forEach((hex, idx) => {
            const sw = document.createElement('button');
            sw.type = 'button';
            sw.className = 'studio-token-swatch';
            sw.style.backgroundColor = hex;
            sw.title = `${pal.label} · ${idx + 1} (${hex})`;
            const isBound = Boolean(currentBinding && String(currentBinding.paletteId) === String(pal.id) && Number(currentBinding.swatchIndex) === idx);
            sw.setAttribute('aria-pressed', isBound ? 'true' : 'false');
            sw.addEventListener('click', () => {
                const targetProp = _activeTokenTarget.shaderSlot || _activeTokenTarget.prop || 'color';
                bindItemColorToken(item, pal.id, idx, targetProp, state.items);
                if (dom.itemColorPicker && !_activeTokenTarget.shaderSlot && _activeTokenTarget.prop === 'color') {
                    dom.itemColorPicker.value = item.color || hex;
                }
                if (dom.noteBgColorInput && !_activeTokenTarget.shaderSlot && _activeTokenTarget.prop === 'bgColor') {
                    dom.noteBgColorInput.value = item.bgColor || hex;
                }
                if (_activeTokenTarget.shaderSlot && item.shaderFill) {
                    _syncShaderPanelFromItem(item);
                }
                updateSelectionToolbar();
                _populateTokenBindPopover(item);
                saveStateForUndo();
                requestUpdate();
            });
            row.appendChild(sw);
        });
        list.appendChild(row);
    });
}

export function openTokenBindPopover(opts = {}) {
    const it = state.selectedItems.length === 1 ? state.selectedItems[0] : null;
    if (!it || (!COLORABLE_ITEM_TYPES.includes(it.type) && !opts.shaderSlot)) {
        showToast(t('selectColorableHint'), 'info');
        return;
    }
    _activeTokenTarget = {
        prop: opts.prop || 'color',
        shaderSlot: opts.shaderSlot || null,
    };
    const anchorId = opts.shaderSlot ? 'shader-fill-btn' : 'item-token-bind-btn';
    _toggleStudioPanel('token-bind-popover', anchorId, () => _populateTokenBindPopover(it));
}

function _populateFrameLinkPopover(item) {
    if (typeof document === 'undefined' || !item) return;
    const list = document.getElementById('frame-link-list');
    if (!list) return;
    list.replaceChildren();
    const frames = (state.items || []).filter((i) => i && i.type === 'frame' && i.id !== item.id);
    if (frames.length === 0) {
        const p = document.createElement('p');
        p.className = 'studio-empty-note';
        p.textContent = t('frameLinkEmpty');
        list.appendChild(p);
        return;
    }
    frames.forEach((fr, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'studio-list-btn';
        btn.setAttribute('aria-pressed', item.presentationLinkFrameId === fr.id ? 'true' : 'false');
        btn.textContent = (fr.title && fr.title.trim()) ? fr.title.trim() : `Frame ${idx + 1}`;
        btn.addEventListener('click', () => {
            item.presentationLinkFrameId = fr.id;
            item._isDirty = true;
            updateSelectionToolbar();
            _populateFrameLinkPopover(item);
            saveStateForUndo();
            showToast(t('frameLinkSaved'));
        });
        list.appendChild(btn);
    });
}

function _syncStudioToolbarState(single, hasAny) {
    if (typeof document === 'undefined') return;
    const group = document.getElementById('studio-toolbar-group');
    const isSelBlocked = !hasAny || Boolean(single && ['genNode', 'moodtone', 'connector', 'reroute'].includes(single.type));
    if (group) group.style.display = isSelBlocked ? 'none' : 'flex';

    const isSingleImage = Boolean(single && single.type === 'image');
    const isSingleFrame = Boolean(single && single.type === 'frame');
    const isShaderTarget = Boolean(single && ['frame', 'box', 'circle'].includes(single.type));
    const canLinkFrame = Boolean(single && !['connector', 'reroute'].includes(single.type));

    const blendSel = document.getElementById('item-blend-mode-select');
    if (blendSel) {
        blendSel.style.display = isSelBlocked ? 'none' : 'block';
        if (single) blendSel.value = normalizeBlendMode(single.blendMode);
        else if (hasAny) blendSel.value = normalizeBlendMode(state.selectedItems[0]?.blendMode);
    }
    const fxBtn = document.getElementById('image-fx-btn');
    if (fxBtn) fxBtn.style.display = isSingleImage ? 'flex' : 'none';
    const maskBtn = document.getElementById('image-mask-btn');
    if (maskBtn) maskBtn.style.display = isSingleImage ? 'flex' : 'none';
    const localCutBtn = document.getElementById('remove-bg-local-btn');
    if (localCutBtn) localCutBtn.style.display = isSingleImage ? 'flex' : 'none';
    const shaderBtn = document.getElementById('shader-fill-btn');
    if (shaderBtn) {
        shaderBtn.style.display = isShaderTarget ? 'flex' : 'none';
        shaderBtn.classList.toggle('is-studio-active', Boolean(isShaderTarget && single.shaderFill?.preset));
    }
    const linkBtn = document.getElementById('item-frame-link-btn');
    if (linkBtn) {
        linkBtn.style.display = canLinkFrame ? 'flex' : 'none';
        linkBtn.classList.toggle('is-studio-active', Boolean(canLinkFrame && single.presentationLinkFrameId));
    }
    const alBtn = document.getElementById('frame-autolayout-btn');
    if (alBtn) {
        alBtn.classList.toggle('is-studio-active', Boolean(isSingleFrame && single.autoLayout?.enabled));
    }
    const badge = document.getElementById('item-token-badge');
    if (badge) {
        const label = single && single.colorToken ? getTokenBindingLabel(single.colorToken, state.items) : '';
        badge.textContent = label;
        badge.hidden = !label;
    }

    const sig = hasAny ? state.selectedItems.map((i) => i.id).join('|') : '';
    if (!hasAny || state.editingCropItem || (sig && _lastStudioSelSig && sig !== _lastStudioSelSig)) {
        closeAllStudioPanels();
    }
    _lastStudioSelSig = sig;
}

function _buildDynamicStudioGrids() {
    const lutGrid = document.getElementById('fx-lut-grid');
    if (lutGrid && lutGrid.children.length === 0) {
        LUT_PRESETS.forEach((p) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'studio-preset-chip';
            btn.dataset.lutId = p.id;
            btn.setAttribute('aria-pressed', 'false');
            btn.textContent = p.label;
            btn.addEventListener('click', () => {
                const img = state.selectedItems[0];
                if (!img || img.type !== 'image') return;
                const fx = normalizeImageFx(img.fx);
                if (fx.lutPreset === p.id) {
                    fx.lutPreset = '';
                } else {
                    fx.lutPreset = p.id;
                    fx.customLut = null;
                }
                img.fx = fx;
                evictImageFxCache(img.id);
                img._isDirty = true;
                _syncImageFxPanelFromItem(img);
                saveStateForUndo();
                requestUpdate();
            });
            lutGrid.appendChild(btn);
        });
    }

    const duoGrid = document.getElementById('fx-duotone-grid');
    if (duoGrid && duoGrid.children.length === 0) {
        DUOTONE_PRESETS.forEach((p) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'studio-preset-chip';
            btn.dataset.duotoneId = p.id;
            btn.setAttribute('aria-pressed', 'false');
            const bar = document.createElement('span');
            bar.className = 'studio-duotone-bar';
            bar.style.background = `linear-gradient(90deg, ${p.stops[0]}, ${p.stops[1]}, ${p.stops[2]})`;
            const txt = document.createElement('span');
            txt.textContent = p.label;
            btn.append(bar, txt);
            btn.addEventListener('click', () => {
                const img = state.selectedItems[0];
                if (!img || img.type !== 'image') return;
                const fx = normalizeImageFx(img.fx);
                fx.duotonePreset = fx.duotonePreset === p.id ? '' : p.id;
                img.fx = fx;
                evictImageFxCache(img.id);
                img._isDirty = true;
                _syncImageFxPanelFromItem(img);
                saveStateForUndo();
                requestUpdate();
            });
            duoGrid.appendChild(btn);
        });
    }

    const shGrid = document.getElementById('shader-preset-grid');
    if (shGrid && shGrid.children.length === 0) {
        SHADER_PRESETS.forEach((p) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'studio-preset-chip';
            btn.dataset.shaderPreset = p.id;
            btn.setAttribute('aria-pressed', 'false');
            const bar = document.createElement('span');
            bar.className = 'studio-duotone-bar';
            bar.style.background = `linear-gradient(90deg, ${p.colorA}, ${p.colorB}, ${p.colorC})`;
            const txt = document.createElement('span');
            txt.textContent = p.label;
            btn.append(bar, txt);
            btn.addEventListener('click', () => {
                const it = state.selectedItems[0];
                if (!it || !['frame', 'box', 'circle'].includes(it.type)) return;
                const existingTokens = it.shaderFill?.colorTokens;
                it.shaderFill = normalizeShaderFill({ ...p, preset: p.id, ...(existingTokens ? { colorTokens: existingTokens } : {}) });
                it._isDirty = true;
                _syncShaderPanelFromItem(it);
                updateSelectionToolbar();
                saveStateForUndo();
                requestUpdate();
            });
            shGrid.appendChild(btn);
        });
    }
}

export function setupCanvasStudioListeners() {
    if (_studioListenersBound || typeof document === 'undefined') return;
    _studioListenersBound = true;
    _buildDynamicStudioGrids();

    if (typeof window !== 'undefined') {
        window.addEventListener('blur', stopEdgeAutoPan);
    }

    document.addEventListener('pointerdown', (e) => {
        if (!hasOpenStudioPanel()) return;
        const target = e.target;
        if (target && typeof target.closest === 'function' && target.closest('.studio-panel, #selection-toolbar')) return;
        closeAllStudioPanels();
    });

    document.querySelectorAll('[data-studio-close]').forEach((btn) => {
        btn.addEventListener('click', closeAllStudioPanels);
    });

    const fontStudioBtn = document.getElementById('font-studio-btn');
    if (fontStudioBtn) fontStudioBtn.addEventListener('click', openFontStudioForSelection);

    const localBgBtn = document.getElementById('remove-bg-local-btn');
    if (localBgBtn) localBgBtn.addEventListener('click', () => { void removeBgLocalSelected(); });

    const ctxLocalBgBtn = document.getElementById('context-local-remove-bg-btn');
    if (ctxLocalBgBtn) {
        ctxLocalBgBtn.addEventListener('click', () => {
            if (dom.contextMenu) dom.contextMenu.style.display = 'none';
            void removeBgLocalSelected();
        });
    }

    const applyBlend = (rawVal) => {
        if (state.selectedItems.length === 0) return;
        const norm = normalizeBlendMode(rawVal);
        state.selectedItems.forEach((it) => {
            if (!it || it.type === 'connector') return;
            if (norm === 'normal') delete it.blendMode;
            else it.blendMode = norm;
            it._isDirty = true;
        });
        const selA = document.getElementById('item-blend-mode-select');
        const selB = document.getElementById('context-blend-mode-select');
        if (selA) selA.value = norm;
        if (selB) selB.value = norm;
        saveStateForUndo();
        requestUpdate();
    };
    const blendSel = document.getElementById('item-blend-mode-select');
    if (blendSel) blendSel.addEventListener('change', (e) => applyBlend(e.target.value));
    const ctxBlendSel = document.getElementById('context-blend-mode-select');
    if (ctxBlendSel) ctxBlendSel.addEventListener('change', (e) => applyBlend(e.target.value));

    const fxBtn = document.getElementById('image-fx-btn');
    if (fxBtn) fxBtn.addEventListener('click', openImageFxPanel);
    const maskBtn = document.getElementById('image-mask-btn');
    if (maskBtn) {
        maskBtn.addEventListener('click', () => {
            const img = state.selectedItems[0];
            if (!img || img.type !== 'image') return;
            _toggleStudioPanel('image-mask-popover', 'image-mask-btn', () => _syncMaskPopoverFromItem(img));
        });
    }
    const shaderBtn = document.getElementById('shader-fill-btn');
    if (shaderBtn) shaderBtn.addEventListener('click', openShaderFillPanel);
    const alBtn = document.getElementById('frame-autolayout-btn');
    if (alBtn) alBtn.addEventListener('click', openFrameAutoLayoutPanel);
    const tokenBtn = document.getElementById('item-token-bind-btn');
    if (tokenBtn) tokenBtn.addEventListener('click', () => openTokenBindPopover({ prop: 'color' }));
    const linkBtn = document.getElementById('item-frame-link-btn');
    if (linkBtn) {
        linkBtn.addEventListener('click', () => {
            const it = state.selectedItems[0];
            if (!it) return;
            _toggleStudioPanel('frame-link-popover', 'item-frame-link-btn', () => _populateFrameLinkPopover(it));
        });
    }

    // Image FX tabs & sliders
    document.querySelectorAll('#image-fx-panel [data-fx-tab]').forEach((tab) => {
        tab.addEventListener('click', () => {
            const key = tab.dataset.fxTab;
            document.querySelectorAll('#image-fx-panel [data-fx-tab]').forEach((tEl) => {
                tEl.setAttribute('aria-selected', tEl === tab ? 'true' : 'false');
            });
            document.querySelectorAll('#image-fx-panel [data-fx-pane]').forEach((pane) => {
                pane.hidden = pane.dataset.fxPane !== key;
            });
        });
    });

    document.querySelectorAll('#image-fx-panel [data-fx-key]').forEach((input) => {
        const k = input.dataset.fxKey;
        input.addEventListener('input', () => {
            const img = state.selectedItems[0];
            if (!img || img.type !== 'image') return;
            const fx = normalizeImageFx(img.fx);
            fx[k] = Number(input.value);
            img.fx = fx;
            const readout = document.querySelector(`#image-fx-panel [data-fx-val="${k}"]`);
            if (readout) readout.textContent = k === 'blur' ? `${fx[k].toFixed(1)}px` : `${Math.round(fx[k] * 100)}`;
            evictImageFxCache(img.id);
            img._isDirty = true;
            requestUpdate();
        });
        input.addEventListener('change', () => { saveStateForUndo(); });
    });

    const bwBtn = document.getElementById('fx-bw-toggle');
    if (bwBtn) {
        bwBtn.addEventListener('click', () => {
            const img = state.selectedItems[0];
            if (!img || img.type !== 'image') return;
            const fx = normalizeImageFx(img.fx);
            fx.bw = !fx.bw;
            img.fx = fx;
            evictImageFxCache(img.id);
            img._isDirty = true;
            _syncImageFxPanelFromItem(img);
            saveStateForUndo();
            requestUpdate();
        });
    }

    const bindFxStrength = (id, valId, applyFn) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('input', () => {
            const img = state.selectedItems[0];
            if (!img || img.type !== 'image') return;
            const fx = normalizeImageFx(img.fx);
            const v = Number(el.value);
            applyFn(fx, v);
            img.fx = fx;
            const vEl = document.getElementById(valId);
            if (vEl) vEl.textContent = `${Math.round(v * 100)}%`;
            evictImageFxCache(img.id);
            img._isDirty = true;
            requestUpdate();
        });
        el.addEventListener('change', () => saveStateForUndo());
    };
    bindFxStrength('fx-lut-strength', 'fx-lut-strength-val', (fx, v) => { fx.lutStrength = v; });
    bindFxStrength('fx-duotone-strength', 'fx-duotone-strength-val', (fx, v) => { fx.duotoneStrength = v; });
    bindFxStrength('fx-match-strength', 'fx-match-strength-val', (fx, v) => {
        if (fx.matchColor) fx.matchColor.strength = v;
    });

    const cubeBtn = document.getElementById('fx-cube-upload-btn');
    const cubeInput = document.getElementById('fx-cube-file-input');
    if (cubeBtn && cubeInput) {
        cubeBtn.addEventListener('click', () => cubeInput.click());
        cubeInput.addEventListener('change', async () => {
            const file = cubeInput.files?.[0];
            const img = state.selectedItems[0];
            cubeInput.value = '';
            if (!file || !img || img.type !== 'image') return;
            try {
                const txt = await file.text();
                const parsed = parseCubeLut(txt, file.name);
                if (!parsed) throw new Error('invalid');
                const fx = normalizeImageFx(img.fx);
                fx.customLut = parsed;
                fx.lutPreset = '';
                img.fx = fx;
                evictImageFxCache(img.id);
                img._isDirty = true;
                _syncImageFxPanelFromItem(img);
                saveStateForUndo();
                requestUpdate();
                showToast(t('fxCubeImported', { name: parsed.name || file.name }));
            } catch (_) {
                showToast(t('fxCubeInvalid'), 'error');
            }
        });
    }

    const matchClearBtn = document.getElementById('fx-match-clear-btn');
    if (matchClearBtn) {
        matchClearBtn.addEventListener('click', () => {
            const img = state.selectedItems[0];
            if (!img || img.type !== 'image') return;
            const fx = normalizeImageFx(img.fx);
            fx.matchColor = null;
            img.fx = fx;
            evictImageFxCache(img.id);
            img._isDirty = true;
            _syncImageFxPanelFromItem(img);
            saveStateForUndo();
            requestUpdate();
        });
    }

    const fxResetBtn = document.getElementById('fx-reset-btn');
    if (fxResetBtn) {
        fxResetBtn.addEventListener('click', () => {
            const img = state.selectedItems[0];
            if (!img || img.type !== 'image') return;
            delete img.fx;
            evictImageFxCache(img.id);
            img._isDirty = true;
            _syncImageFxPanelFromItem(img);
            saveStateForUndo();
            requestUpdate();
        });
    }

    // Shape clip masks (popover + crop toolbar)
    document.querySelectorAll('#image-mask-popover [data-mask-shape]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const img = state.selectedItems[0];
            _setImageMask(img, btn.dataset.maskShape);
            saveStateForUndo();
        });
    });
    const maskRadiusSlider = document.getElementById('mask-radius-slider');
    if (maskRadiusSlider) {
        maskRadiusSlider.addEventListener('input', () => {
            _setImageMask(state.selectedItems[0], 'rounded', Number(maskRadiusSlider.value));
        });
        maskRadiusSlider.addEventListener('change', () => saveStateForUndo());
    }
    document.querySelectorAll('[data-crop-mask]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const img = state.editingCropItem || state.selectedItems[0];
            _setImageMask(img, btn.dataset.cropMask);
        });
    });
    const cropRadiusSlider = document.getElementById('crop-mask-radius-slider');
    if (cropRadiusSlider) {
        cropRadiusSlider.addEventListener('input', () => {
            const img = state.editingCropItem || state.selectedItems[0];
            _setImageMask(img, 'rounded', Number(cropRadiusSlider.value));
        });
    }

    // Shader fill controls
    const ensureShader = (it) => {
        if (!it.shaderFill) it.shaderFill = normalizeShaderFill({ ...SHADER_PRESETS[0], preset: SHADER_PRESETS[0].id });
        return it.shaderFill;
    };
    [
        ['shader-color-a', 'colorA'],
        ['shader-color-b', 'colorB'],
        ['shader-color-c', 'colorC'],
    ].forEach(([id, key]) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('input', () => {
            const it = state.selectedItems[0];
            if (!it || !['frame', 'box', 'circle'].includes(it.type)) return;
            const sh = ensureShader(it);
            sh[key] = el.value;
            unbindItemColorToken(it, key);
            it._isDirty = true;
            requestUpdate();
        });
        el.addEventListener('change', () => saveStateForUndo());
    });
    document.querySelectorAll('[data-shader-token-slot]').forEach((btn) => {
        btn.addEventListener('click', () => {
            openTokenBindPopover({ shaderSlot: btn.dataset.shaderTokenSlot });
        });
    });
    [
        ['shader-scale', 'shader-scale-val', 'scale', (v) => Number(v).toFixed(2)],
        ['shader-intensity', 'shader-intensity-val', 'intensity', (v) => `${Math.round(v * 100)}%`],
        ['shader-seed', 'shader-seed-val', 'seed', (v) => String(Math.round(v))],
        ['shader-opacity', 'shader-opacity-val', 'opacity', (v) => `${Math.round(v * 100)}%`],
    ].forEach(([id, valId, key, fmt]) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('input', () => {
            const it = state.selectedItems[0];
            if (!it || !['frame', 'box', 'circle'].includes(it.type)) return;
            const sh = ensureShader(it);
            sh[key] = Number(el.value);
            const vEl = document.getElementById(valId);
            if (vEl) vEl.textContent = fmt(sh[key]);
            it._isDirty = true;
            requestUpdate();
        });
        el.addEventListener('change', () => saveStateForUndo());
    });
    const shRandBtn = document.getElementById('shader-randomize-btn');
    if (shRandBtn) {
        shRandBtn.addEventListener('click', () => {
            const it = state.selectedItems[0];
            if (!it || !['frame', 'box', 'circle'].includes(it.type)) return;
            const preset = SHADER_PRESET_MAP[it.shaderFill?.preset] || SHADER_PRESETS[Math.floor(Math.random() * SHADER_PRESETS.length)];
            const sh = ensureShader(it);
            sh.preset = preset.id;
            sh.seed = 1 + Math.floor(Math.random() * 998);
            it._isDirty = true;
            _syncShaderPanelFromItem(it);
            saveStateForUndo();
            requestUpdate();
        });
    }
    const shClearBtn = document.getElementById('shader-clear-btn');
    if (shClearBtn) {
        shClearBtn.addEventListener('click', () => {
            const it = state.selectedItems[0];
            if (!it) return;
            delete it.shaderFill;
            it._isDirty = true;
            _syncShaderPanelFromItem(it);
            updateSelectionToolbar();
            saveStateForUndo();
            requestUpdate();
        });
    }

    // Auto-layout frame controls
    const mutateAutoLayout = (fn, commit = true) => {
        const fr = state.selectedItems[0];
        if (!fr || fr.type !== 'frame') return;
        const al = normalizeFrameAutoLayout(fr.autoLayout);
        fn(al);
        fr.autoLayout = al;
        if (al.enabled) applyFrameAutoLayout(fr, state.items, getItemBoundingBox);
        fr._isDirty = true;
        _syncAutoLayoutPanelFromFrame(fr);
        updateSelectionToolbar();
        if (commit) saveStateForUndo();
        requestUpdate();
    };
    const alEn = document.getElementById('autolayout-enabled-toggle');
    if (alEn) alEn.addEventListener('change', () => mutateAutoLayout((al) => { al.enabled = alEn.checked; }));
    const alHug = document.getElementById('autolayout-hug-toggle');
    if (alHug) alHug.addEventListener('change', () => mutateAutoLayout((al) => { al.hug = alHug.checked; }));
    const alGap = document.getElementById('autolayout-gap-input');
    if (alGap) alGap.addEventListener('change', () => mutateAutoLayout((al) => { al.gap = Math.max(0, Number(alGap.value) || 0); }));
    const alPad = document.getElementById('autolayout-padding-input');
    if (alPad) alPad.addEventListener('change', () => mutateAutoLayout((al) => { al.padding = Math.max(0, Number(alPad.value) || 0); }));
    document.querySelectorAll('#frame-autolayout-panel [data-al-mode]').forEach((btn) => {
        btn.addEventListener('click', () => mutateAutoLayout((al) => { al.mode = btn.dataset.alMode; al.enabled = true; }));
    });
    document.querySelectorAll('#frame-autolayout-panel [data-al-align]').forEach((btn) => {
        btn.addEventListener('click', () => mutateAutoLayout((al) => { al.align = btn.dataset.alAlign; }));
    });
    const alReflow = document.getElementById('autolayout-reflow-btn');
    if (alReflow) {
        alReflow.addEventListener('click', () => {
            const fr = state.selectedItems[0];
            if (!fr || fr.type !== 'frame') return;
            const al = normalizeFrameAutoLayout(fr.autoLayout);
            al.enabled = true;
            fr.autoLayout = al;
            applyFrameAutoLayout(fr, state.items, getItemBoundingBox);
            _syncAutoLayoutPanelFromFrame(fr);
            saveStateForUndo();
            requestUpdate();
        });
    }

    // Token target switch & unbind
    document.querySelectorAll('#token-target-row [data-token-prop]').forEach((btn) => {
        btn.addEventListener('click', () => {
            _activeTokenTarget.prop = btn.dataset.tokenProp || 'color';
            _activeTokenTarget.shaderSlot = null;
            _populateTokenBindPopover(state.selectedItems[0]);
        });
    });
    const unbindBtn = document.getElementById('token-unbind-btn');
    if (unbindBtn) {
        unbindBtn.addEventListener('click', () => {
            const it = state.selectedItems[0];
            if (!it) return;
            const targetProp = _activeTokenTarget.shaderSlot || _activeTokenTarget.prop || 'color';
            unbindItemColorToken(it, targetProp);
            updateSelectionToolbar();
            _populateTokenBindPopover(it);
            saveStateForUndo();
        });
    }

    // Frame link clear
    const linkClearBtn = document.getElementById('frame-link-clear-btn');
    if (linkClearBtn) {
        linkClearBtn.addEventListener('click', () => {
            const it = state.selectedItems[0];
            if (!it) return;
            delete it.presentationLinkFrameId;
            it._isDirty = true;
            updateSelectionToolbar();
            _populateFrameLinkPopover(it);
            saveStateForUndo();
        });
    }
}

